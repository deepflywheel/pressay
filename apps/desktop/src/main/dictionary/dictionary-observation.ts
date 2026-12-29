import { clientEventOutbox } from '../telemetry/client-event-outbox/index.js';
import { randomUUID } from 'node:crypto';
import { APP_VERSION } from '../app-version.js';

import { diffChars } from 'diff';
import { hasNewDictionaryPreedit, type DictionaryCandidatesRequestBody } from '@pressay/contracts';

import { apiClient } from '../api/api-client.js';
import { authStore } from '../account/auth-store.js';
import { dictionaryStore } from './dictionary-store.js';
import { ownerEpoch } from '../storage/local-data.js';
import { logger } from '../diagnostics/logger.js';
import { nativeHelper, type FieldSnapshot } from '../system/native-helper.js';

/**
 * Direct observation window.
 *
 * After the oral dictation is successfully completed, observe the user's modifications to the text just written. The boundary should be aligned with Typeless:
 * The windowing condition is met when the target box is editable and the snapshot contains written text; it ends when the focus or input box changes, the snapshot is cleared, or the Enter key is pressed.
 * No activity for 15 seconds since the last modification; when cleared, it will be settled based on the last non-empty snapshot before clearing; no changes or major changes will be submitted for learning words; the request body for learning words includes written text, window snapshot, end snapshot, and the current application.
 *
 * The observation window is not active during the run: The run ends as soon as the writing is completed. This is just a piece of background observation for dictionary learning.
 * Do not occupy a capsule, do not block a spoken line; start writing directly again and end and settle the previous window at the same time, with at most one window at a time.
 * The read text exists only within the memory of this object: the reading is processed through native helper responses, and does not get stored on disk, nor is it recorded in history or logs.
 */

export const OBSERVATION_IDLE_MS = 15_000;
export const OBSERVATION_POLL_MS = 400;
/**
 * Wait for 200ms after writing to read the input again to check the window conditions. Read only once without retrying (dictionary「Observation Window», consistent with Typeless):
 * After a Chromium-based application is pasted, the AXValue updates after a delay. Reading the value immediately after writing will result in an incorrect reading, as it appears that the snapshot does not contain the written data.
 */
export const OBSERVATION_OPEN_DELAY_MS = 200;
/** Major changes are calculated based on the first 1000 characters. */
const MODIFICATION_SAMPLE_LENGTH = 1_000;

export type ObservationEndReason =
  | 'switch_input_box'
  | 'clear_input_box'
  | 'press_enter'
  | 'track_timeout';
export type ObservationSkipReason =
  | 'field_unreadable'
  | 'not_editable'
  | 'secure'
  | 'inserted_text_missing'
  | 'selection_too_long'
  | 'target_changed';
export type ObservationOutcome =
  | 'not_modified'
  | 'large_modify'
  | 'learned'
  | 'nothing_learned'
  | 'request_failed'
  | 'signed_out';

interface ActiveObservation {
  readonly requestId: string;
  readonly ownerGuard: ReturnType<typeof ownerEpoch.guard>;
  readonly runId: string | null;
  readonly startKeyPressedAt?: string;
  readonly insertedText: string;
  readonly focusTargetId: string;
  readonly appBundleId: string | null;
  readonly application: { readonly name: string; readonly identifier: string } | null;
  readonly before: DictionaryCandidatesRequestBody['before'];
  readonly openedAt: number;
  lastContent: string;
  lastEditAt: number;
  pollTimer: NodeJS.Timeout | null;
  ended: boolean;
}

export interface ModificationAnalysis {
  readonly isLargeModify: boolean;
  readonly addedCount: number;
  readonly removedCount: number;
  readonly changedCount: number;
}

/** Remove line breaks and zero-width characters before comparison (same as Typeless): The application splits paragraphs into nodes or inserts zero-width markers, which are not modifications by the user. */
function normalizeText(text: string): string {
  return text.replace(/[\r\n]/gu, '').replace(/[\u200B-\u200F\uFEFF]/gu, '');
}

/** Whether the snapshot still contains written text: The window condition and the "unchanged" criterion share the same judgment. */
export function containsInsertedText(content: string, insertedText: string): boolean {
  return normalizeText(content).includes(normalizeText(insertedText));
}

function normalizeForDiff(text: string): string {
  return normalizeText(text.slice(0, MODIFICATION_SAMPLE_LENGTH));
}

/**
 * Major criteria for judgment (dictionary "Judgment and Reference", aligned with Typeless item by item):
 * If the new text is less than 20% of the original text, or exceeds 50% of the original text, or the amount of change exceeds twice that of the original text, it is counted based on the first 1000 characters.
 */
export function analyzeModification(original: string, current: string): ModificationAnalysis {
  const sampledOriginal = normalizeForDiff(original);
  const sampledCurrent = normalizeForDiff(current);
  let addedCount = 0;
  let removedCount = 0;
  for (const part of diffChars(sampledOriginal, sampledCurrent)) {
    if (part.added) addedCount += part.count ?? part.value.length;
    else if (part.removed) removedCount += part.count ?? part.value.length;
  }
  const changedCount = addedCount + removedCount;
  const baseline = sampledOriginal.length;
  const isLargeModify =
    current.length < original.length * 0.2 ||
    removedCount > baseline * 0.5 ||
    changedCount > baseline * 2;
  return { isLargeModify, addedCount, removedCount, changedCount };
}

/** Whether the input box snapshot can be windowed during windowing; if not, clearly state the reason. This time, it will not be learned. The ineffective direction is due to missed learning. */
export function observationSkipReason(
  snapshot: FieldSnapshot | null,
  insertedText: string,
  targetId: string,
): ObservationSkipReason | null {
  if (snapshot?.reason === 'target_changed') return 'target_changed';
  if (snapshot?.reason === 'selection_too_long') return 'selection_too_long';
  if (snapshot?.secure) return 'secure';
  if (!snapshot || !snapshot.readable || !snapshot.focusTargetId) return 'field_unreadable';
  if (snapshot.focusTargetId !== targetId) return 'target_changed';
  if (!snapshot.editable) return 'not_editable';
  if (!containsInsertedText(snapshot.fullFieldContent, insertedText))
    return 'inserted_text_missing';
  return null;
}

export class DictionaryObservation {
  private active: ActiveObservation | null = null;
  private keysListener: ((pressed: readonly string[]) => void) | null = null;
  /** Close cancels the first sampling that was pending. */
  private openGeneration = 0;

  /** Is there an observation window running currently; only for diagnosis and testing. */
  get observing(): boolean {
    return this.active !== null;
  }

  async open(input: {
    readonly insertedText: string;
    readonly targetId: string;
    readonly runId: string | null;
    readonly startKeyPressedAt?: string;
  }): Promise<void> {
    // At most one window at a time: The new direct writing starts, and the "Switch Input Box" button is pressed to end and settle the previous window.
    this.close('switch_input_box');
    const generation = this.openGeneration;
    const ownerGuard = ownerEpoch.guard();
    await new Promise<void>((resolve) => setTimeout(resolve, OBSERVATION_OPEN_DELAY_MS));
    // Another direct writing during the waiting period: This window is invalid, decided by the new one.
    if (this.openGeneration !== generation || !ownerGuard.valid()) return;
    const snapshot = await nativeHelper.fieldContext(input.targetId);
    if (this.openGeneration !== generation || !ownerGuard.valid()) return;
    const skip = observationSkipReason(snapshot, input.insertedText, input.targetId);
    if (skip || !snapshot) {
      logger.event('info', {
        eventName: 'dictionary.observation.skipped',
        ...(input.runId ? { operationId: input.runId } : {}),
        attrs: { 'dictionary.observation_skip_reason': skip ?? 'field_unreadable' },
      });
      return;
    }
    if (this.active) return;

    const content = snapshot.fullFieldContent;
    const now = Date.now();
    const active: ActiveObservation = {
      requestId: randomUUID(),
      ownerGuard,
      runId: input.runId,
      startKeyPressedAt: input.startKeyPressedAt,
      insertedText: input.insertedText,
      focusTargetId: input.targetId,
      appBundleId: snapshot.appBundleId,
      application:
        snapshot.appBundleId || snapshot.appName
          ? { name: snapshot.appName ?? '', identifier: snapshot.appBundleId ?? '' }
          : null,
      before: {
        fullFieldContent: content,
      },
      openedAt: now,
      lastContent: content,
      lastEditAt: now,
      pollTimer: null,
      ended: false,
    };
    this.active = active;
    // Enter reports only when the window is open, and stops when the window ends (data standby sentinel boundary).
    await nativeHelper.setReturnObservation(true);
    if (this.active !== active) return;
    this.keysListener = (pressed) => {
      if (pressed.includes('Return') || pressed.includes('KeypadEnter')) this.close('press_enter');
    };
    nativeHelper.on('keys', this.keysListener);
    active.pollTimer = setTimeout(() => void this.poll(active), OBSERVATION_POLL_MS);
    logger.event('info', {
      eventName: 'dictionary.observation.opened',
      ...(input.runId ? { operationId: input.runId } : {}),
      attrs: { 'dictionary.field_chars': content.length },
    });
  }

  private async poll(active: ActiveObservation): Promise<void> {
    if (this.active !== active || active.ended) return;
    const snapshot = await nativeHelper.fieldContext(active.focusTargetId);
    if (this.active !== active || active.ended) return;
    // The sampling failed once (could not be read, selection exceeded limit), so this window ends. The learning results are calculated based on the last valid snapshot, consistent with Typeless.
    //: Corrected errors that have been captured will not be lost due to a single read failure; the observation confirmation remains unchanged.
    if (!snapshot || snapshot.reason === 'selection_too_long') {
      this.close('switch_input_box');
      return;
    }
    if (
      snapshot.focusTargetId !== active.focusTargetId ||
      (active.appBundleId !== null && snapshot.appBundleId !== active.appBundleId)
    ) {
      this.close('switch_input_box');
      return;
    }
    // Same box becomes secure input: No snapshots of this box will be reported anymore.
    if (snapshot.secure) {
      active.lastContent = '';
      this.close('switch_input_box');
      return;
    }
    // Never fall back to a stale correction after seeing a provisional edit.
    // Keep polling for a commit, bounded by the existing idle deadline.
    if (
      snapshot.reason === 'composing' ||
      hasNewDictionaryPreedit(active.before.fullFieldContent, snapshot.fullFieldContent)
    ) {
      active.lastContent = '';
      if (Date.now() - active.lastEditAt >= OBSERVATION_IDLE_MS) this.close('track_timeout');
      else active.pollTimer = setTimeout(() => void this.poll(active), OBSERVATION_POLL_MS);
      return;
    }
    if (!snapshot.readable) {
      this.close('switch_input_box');
      return;
    }
    if (snapshot.fullFieldContent.length === 0) {
      // Clearing may be due to pressing the send button: The same action as clearing after pressing Enter. The settlement is based on the last non-empty snapshot before clearing the word.
      // That snapshot still contains the written text, meaning it hasn't been changed. It's confirmed that nothing has changed.
      this.close('clear_input_box');
      return;
    }
    if (snapshot.fullFieldContent !== active.lastContent) {
      active.lastContent = snapshot.fullFieldContent;
      active.lastEditAt = Date.now();
    }
    if (Date.now() - active.lastEditAt >= OBSERVATION_IDLE_MS) {
      this.close('track_timeout');
      return;
    }
    active.pollTimer = setTimeout(() => void this.poll(active), OBSERVATION_POLL_MS);
  }

  /** End the current observation window and settle the account; do nothing if there are no windows. Settlement occurs asynchronously, without blocking the caller's delivery. */
  close(reason: ObservationEndReason): void {
    ++this.openGeneration;
    const active = this.active;
    if (!active || active.ended) return;
    active.ended = true;
    if (active.pollTimer) clearTimeout(active.pollTimer);
    active.pollTimer = null;
    this.active = null;
    if (this.keysListener) nativeHelper.off('keys', this.keysListener);
    this.keysListener = null;
    void nativeHelper.setReturnObservation(false);
    void this.settle(active, reason);
  }

  private async settle(active: ActiveObservation, reason: ObservationEndReason): Promise<void> {
    let after = active.lastContent;
    if (reason === 'press_enter' && active.ownerGuard.valid()) {
      // Enter may be immediately followed by modifications, or may trigger clearing after sending; word learning and statistics only judge the same snapshot.
      const snapshot = await nativeHelper.fieldContext(active.focusTargetId).catch(() => null);
      const sameField =
        snapshot?.focusTargetId === active.focusTargetId &&
        snapshot.appBundleId === active.appBundleId;
      // As in polling, discard the whole observation if this field became secure.
      if (
        sameField &&
        (snapshot.secure ||
          snapshot.reason === 'composing' ||
          hasNewDictionaryPreedit(active.before.fullFieldContent, snapshot.fullFieldContent))
      )
        return;
      if (sameField && snapshot.readable && snapshot.fullFieldContent) {
        after = snapshot.fullFieldContent;
      } else if (containsInsertedText(after, active.insertedText)) {
        // The old snapshot does not guarantee that no modifications were made in the end; the captured corrections will not be lost due to a failure to read after Entering.
        after = '';
      }
    }
    if (!active.ownerGuard.valid()) return;
    if (reason === 'track_timeout' || reason === 'press_enter')
      void this.reportObservation(active, after);
    let outcome: ObservationOutcome;
    let learnedCount = 0;
    if (!after || containsInsertedText(after, active.insertedText)) {
      outcome = 'not_modified';
    } else if (analyzeModification(active.before.fullFieldContent, after).isLargeModify) {
      outcome = 'large_modify';
    } else {
      outcome = await this.judge(active, after);
      if (outcome === 'learned') learnedCount = this.lastLearnedCount;
    }
    logger.event('info', {
      eventName: 'dictionary.observation.ended',
      ...(active.runId ? { operationId: active.runId } : {}),
      attrs: {
        'dictionary.observation_end_reason': reason,
        'dictionary.observation_outcome_kind': outcome,
        'dictionary.learned_count': learnedCount,
        'dictionary.observation_ms': Date.now() - active.openedAt,
      },
    });
  }

  private async reportObservation(active: ActiveObservation, content: string): Promise<void> {
    if (!active.runId || !content || !active.ownerGuard.valid()) return;
    try {
      await clientEventOutbox.enqueue({
        eventId: active.runId,
        startKeyPressedAt: active.startKeyPressedAt,
        name: 'run_editable_inserted',
        mode: 'dictation',
        productMode: 'dictation',
        platform: process.platform === 'win32' ? 'windows' : 'macos',
        clientVersion: APP_VERSION,
        dictationObservation: containsInsertedText(content, active.insertedText)
          ? 'unmodified'
          : 'modified',
      });
    } catch {
      logger.log('voice', '客户端观察事件持久化失败');
    }
  }

  private lastLearnedCount = 0;

  private async judge(active: ActiveObservation, after: string): Promise<ObservationOutcome> {
    // Field inspection: The account was changed during the judgment period, and the words learned do not belong to any existing directory.
    const guard = ownerEpoch.guard();
    const token = await authStore.accessToken();
    if (!token || guard.ownerId === null) return 'signed_out';
    const result = await apiClient.dictionaryCandidates(token, {
      requestId: active.requestId,
      insertedText: active.insertedText,
      before: active.before,
      after: { fullFieldContent: after },
      ...(active.application ? { application: active.application } : {}),
    });
    if (!result.ok) {
      // Learning is a value-added path: Failure only prevents learning this time, no retrying, no hints.
      logger.event('warn', {
        eventName: 'dictionary.candidates.failed',
        attrs: { action: result.action, status: result.status },
      });
      return 'request_failed';
    }
    if (!guard.valid()) return 'signed_out';
    const learned = dictionaryStore.learn(result.data.candidates);
    this.lastLearnedCount = learned.length;
    // Learned words and silent misheard-form additions are local commits; they reach the account through
    // the debounced sync entry. Nothing changed means nothing to sync.
    if (learned.length === 0) return 'nothing_learned';
    // Learn and enter the dictionary immediately, no receipt required: Users see and delete it on the dictionary page.
    return 'learned';
  }
}

export const dictionaryObservation = new DictionaryObservation();
