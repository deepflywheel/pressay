import type { DevlogTraceContext } from '@deepflywheel/devlog';
import type { HistoryEntry } from '@pressay/local-storage';

import type {
  DeliveryFallbackReason,
  DeliveryResult,
  DesktopInputMode,
} from '../../shared/ipc-contract.js';
import { writingContext } from './dictation-context.js';
import { canInsertWritingResult } from './writing-delivery.js';
import { desktopNotifications } from '../notifications/desktop-notifications.js';
import { dictionaryObservation } from '../dictionary/dictionary-observation.js';
import {
  deliveryBlockReason,
  parseFocusObservation,
  type FocusTargetSnapshot,
} from './focus-target.js';
import { hostGateway } from '../system/host-gateway.js';
import { recordDeliveryIssue } from '../diagnostics/delivery-diagnostics.js';
import { logger } from '../diagnostics/logger.js';
import { nativeHelper, type TextInsertionResult } from '../system/native-helper.js';
import {
  insertIntoOwnWindow,
  ownWindowStillFocused,
  probeOwnEditableFocus,
  type OwnWindowProbeFailure,
} from './own-window-insert.js';
import { windowManager } from '../windows/window-manager.js';

export interface RunOutcome {
  readonly rawRecovery?: boolean;
  readonly practiceId?: string;
  readonly inputMode?: DesktopInputMode;
  readonly delivery?: 'replace' | 'insert';
  readonly runId: string | null;
  readonly serverRunId: string | null;
  readonly text: string;
  readonly durationMs: number;
  readonly detectedLanguage: string | null;
  /** The fact that the owner is on the server side; when the local fallback path does not have it, it is recalculated according to the same rules. */
  readonly wordCount?: number;
  /**
   * Frozen material for this rewrite: Distinguish between edited and oral delivery receipts, and compare each word with the current selected text before writing back.
   *. The oral description does not include this item.
   */
  readonly selection?: string;
  readonly instruction?: string;
  /**
   * Full transcription of the ASR raw data from this run: Only saved with historical lines, only generated in response to user active feedback.
   * Do not deliver, display, or log anything. If the original path cannot be obtained, do not include this item. Do not pretend to have a completed manuscript or an empty string.
   */
  readonly transcript?: string;
  /**
   * The last context sent to the model during this oral narration: Only recorded with historical rows, only sent in response to user feedback.
   * Do not deliver, display, or log anything. The results are taken from the current snapshot at the moment they are formed, without relying on the run state that remains during delivery. Instructions and runs without context are not included.
   */
  readonly context?: HistoryEntry['context'];
}

/**
 * The reason for exiting without a conclusion is only for diagnosis: `aborted` is a type of termination like Esc, `voided` is a type of invalidation like account clearance.
 * `superseded` indicates that run has been replaced, `run-ended` indicates that run has reached the final state first. The first two are written by the canceling party, and the last two are determined during inspection.
 */
type DeliveryAbortCause = 'aborted' | 'voided' | 'superseded' | 'run-ended';

/** The delivery placeholder and cancellation status share the same owner; once the native write is issued, it can only wait for it to be finalized. */
export interface DeliveryAttempt {
  readonly initialSelectionEmpty: boolean;
  commandTargetId?: string;
  dispatchTarget?: {
    expectedAppPid?: number;
    expectedWindowId?: string;
    expectedTargetId?: string;
  };
  commandContext?: ReturnType<typeof writingContext>;
  readonly outcome: RunOutcome;
  readonly target: FocusTargetSnapshot | null;
  /** During the delivery period, the run may be terminated and the trace cleared; the diagnosis remains associated with this delivery. */
  readonly trace: DevlogTraceContext | null;
  cancelled: boolean;
  abortCause: DeliveryAbortCause | null;
  injecting: boolean;
}

/** Reasons for being unable to write during pre-check; reasons for injection and clipboard stage are provided on their respective paths. */
type DeliveryPreflightFailure = Extract<
  DeliveryFallbackReason,
  'secure' | 'accessibility-denied' | 'pressay-surface' | 'target-lost'
>;

interface VoiceDeliveryEffects {
  recordHistory(
    outcome: RunOutcome,
    status: HistoryEntry['status'],
    appName: string | null,
  ): string | null;
  markDeliveryTime(runId: string | null, at?: number | Promise<number | null>): void;
  isTimingRun(runId: string | null): boolean;
  isOnboardingPracticeRun(runId: string | null): boolean;
  setPracticeNotice(noticeId: string | null): void;
  getStartKeyPressedAt(): string | undefined;
}

/** Responsible for final target checks, writing, and clipboard rollback. The task controller is responsible for canceling judgments and result settlement. */
export class VoiceDelivery {
  constructor(private readonly effects: VoiceDeliveryEffects) {}

  async perform(attempt: DeliveryAttempt, isCancelled: () => boolean): Promise<DeliveryResult> {
    const { outcome } = attempt;
    const text = outcome.text;
    if (!text) return { outcome: 'inserted' };
    // Direct writing observation window: The new direct writing starts by pressing "Switch Input Box" to end and settle the previous window.
    dictionaryObservation.close('switch_input_box');

    const preflight = await this.resolveDeliveryTarget(attempt, isCancelled);
    if (!preflight || isCancelled()) return { outcome: 'aborted' };
    if (!preflight.ok) {
      if (preflight.reason === 'pressay-surface' && this.acceptsOwnWindowDelivery(outcome)) {
        const own = await this.deliverIntoOwnWindow(attempt, isCancelled);
        if (own === 'aborted') return { outcome: 'aborted' };
        if (own === 'inserted') {
          this.effects.markDeliveryTime(outcome.runId);
          this.effects.recordHistory(outcome, 'inserted', preflight.appName);
          // The home window does not have a host input box for accessibility observation: no observation window for learning words.
          return { outcome: 'inserted' };
        }
      }
      logger.log('delivery', `outcome=auto_write_failed reason=${preflight.reason}`);
      return this.copyFallback(
        outcome,
        preflight.reason,
        preflight.appName,
        preflight.reason === 'pressay-surface',
      );
    }

    /*
     * Oral and translation follow the current focus, no editable evidence required:
     * For Document controls like Windows Word text documents, no Value/TextEdit evidence is available. Therefore, write them as usual.
     * Only when the focus is clearly set, no injection occurs when reading-only: Chromium also uses the paste key on read-only text to access the clipboard.
     * Paste and it is deemed written, the result hidden in history; now handed over to the clipboard and notifications.
     * Oral instruction only recognizes explicit read-only (readOnlyFocus) reported in three states: the false value of the macOS helper still cannot be determined.
     */
    if (
      outcome.selection !== undefined ? preflight.explicitlyNonEditable : preflight.readOnlyFocus
    ) {
      logger.log('delivery', 'outcome=read_only_focus');
      return this.copyFallback(outcome, 'target-unwritable', preflight.appName, true);
    }

    if (outcome.delivery !== undefined || outcome.selection !== undefined) {
      if (
        !preflight.target ||
        preflight.target.id !== attempt.target?.id ||
        preflight.target.appBundleId !== attempt.target?.appBundleId
      ) {
        return this.copyFallback(outcome, 'target-lost', preflight.appName);
      }
      if (attempt.commandContext) {
        const current = writingContext(
          await nativeHelper.dictationContext('input', preflight.target.id),
        );
        if (isCancelled()) return { outcome: 'aborted' };
        if (
          current?.before !== attempt.commandContext.before ||
          current?.after !== attempt.commandContext.after
        ) {
          return this.copyFallback(outcome, 'target-lost', preflight.appName);
        }
      }
      const selection = await nativeHelper.selectionSnapshot();
      if (isCancelled()) return { outcome: 'aborted' };
      const after = await nativeHelper.focusContext();
      if (isCancelled()) return { outcome: 'aborted' };
      const target = parseFocusObservation(after, process.pid).target;
      const stable =
        target !== null &&
        preflight.target.id === target.id &&
        preflight.target.appBundleId === target.appBundleId;
      const selectionMatches =
        outcome.delivery === 'replace'
          ? Boolean(outcome.selection) && selection.text === outcome.selection
          : outcome.delivery === 'insert' &&
            attempt.initialSelectionEmpty &&
            (outcome.selection ?? '') === '' &&
            canInsertWritingResult({
              selection: selection.text,
              selectionKnownEmpty: selection.reason === 'empty',
              stable,
              editable: target !== null,
            });
      if (!target || !stable || !selectionMatches) {
        return this.copyFallback(outcome, 'target-unwritable', preflight.appName, true);
      }
      attempt.commandTargetId = target.id;
    }
    // The focus of the input box and selection area is determined by the host during this paste operation.
    attempt.injecting = true;
    const captureObservationTarget =
      outcome.selection === undefined && outcome.inputMode !== 'translation';
    const result = await this.injectText(text, attempt, captureObservationTarget);
    if (isCancelled()) return { outcome: 'aborted' };
    if (result.inserted) {
      this.effects.markDeliveryTime(outcome.runId);
      this.effects.recordHistory(outcome, 'inserted', preflight.appName);
      // Observe only a successful dictation, never command-mode edits.
      if (captureObservationTarget && result.observationTargetId) {
        void dictionaryObservation.open({
          insertedText: text,
          targetId: result.observationTargetId,
          runId: outcome.runId,
          startKeyPressedAt: this.effects.getStartKeyPressedAt(),
        });
      }
      return { outcome: 'inserted' };
    }
    // The native clipboard guard rejected the write. Retrying via Electron would overwrite user data.
    if (result.reason === 'clipboard_protected' || result.reason === 'helper_error') {
      return this.blockedDelivery(outcome, preflight.appName, preflight.explicitlyNonEditable);
    }
    return this.copyFallback(
      outcome,
      'injection-failed',
      preflight.appName,
      preflight.explicitlyNonEditable,
      result.clipboardCopied,
    );
  }

  /** Only the results of oral narration and translation are written in the local window; both the command mode and the guidance exercises have designated exits, and this path is not taken. */
  private acceptsOwnWindowDelivery(outcome: RunOutcome): boolean {
    return (
      outcome.selection === undefined &&
      outcome.inputMode !== 'command' &&
      outcome.delivery === undefined &&
      outcome.practiceId === undefined &&
      !this.effects.isOnboardingPracticeRun(outcome.runId)
    );
  }

  /**
   * Frontend is the writing by Pressay himself: In the window that holds the focus, within the own window.
   * The focus element allows for editable text input, which is then inserted into the page by the main process. If any of these steps fail, the process will revert to the backup plan, ensuring that no text is lost.
   * Diagnostics only record cause codes, no result text is logged.
   */
  private async deliverIntoOwnWindow(
    attempt: DeliveryAttempt,
    isCancelled: () => boolean,
  ): Promise<'inserted' | 'fallback' | 'aborted'> {
    const text = attempt.outcome.text;
    const report = (
      reason: OwnWindowProbeFailure | 'focus-lost' | 'insert-failed' | null,
    ): void => {
      logger.event(reason === null ? 'info' : 'warn', {
        eventName: 'voice.delivery.injection',
        ...(attempt.outcome.runId ? { operationId: attempt.outcome.runId } : {}),
        traceContext: attempt.trace,
        attrs: {
          'voice.injection_outcome': reason === null ? 'injected' : 'failed',
          'voice.injection_reader_app': 'pressay',
          ...(reason === null ? {} : { 'voice.injection_reason': reason }),
        },
      });
    };
    const probe = await probeOwnEditableFocus(text.length);
    if (isCancelled()) return 'aborted';
    if (!probe.ok) {
      report(probe.reason);
      return 'fallback';
    }
    if (!ownWindowStillFocused(probe.window)) {
      report('focus-lost');
      return 'fallback';
    }
    // The issued write continuation placeholder is set to avoid concurrency with the next delivery (same as native injection).
    attempt.injecting = true;
    const inserted = await insertIntoOwnWindow(probe.window, text);
    if (isCancelled()) return 'aborted';
    report(inserted ? null : 'insert-failed');
    return inserted ? 'inserted' : 'fallback';
  }

  private isPractice(outcome: RunOutcome): boolean {
    return outcome.practiceId !== undefined || this.effects.isOnboardingPracticeRun(outcome.runId);
  }

  private blockedDelivery(
    outcome: RunOutcome,
    appName: string | null,
    nonEditable: boolean,
  ): DeliveryResult {
    recordDeliveryIssue('clipboard-write-failed');
    this.effects.markDeliveryTime(outcome.runId);
    const practice = this.isPractice(outcome);
    const historyId = practice ? undefined : this.effects.recordHistory(outcome, 'failed', appName);
    const noticeId =
      outcome.selection !== undefined
        ? desktopNotifications.showCommandModeResultBlocked(outcome.text, historyId ?? undefined)
        : desktopNotifications.showDeliveryBlocked(
            outcome.text,
            historyId ?? undefined,
            ...(outcome.rawRecovery ? ([true] as const) : ([] as const)),
          );
    if (practice) this.effects.setPracticeNotice(noticeId);
    return {
      outcome: 'blocked',
      reason: 'clipboard-write-failed',
      ...(nonEditable ? { nonEditable: true } : {}),
      ...(historyId ? { historyStored: true } : {}),
    };
  }

  copyFallback(
    outcome: RunOutcome,
    reason: Exclude<DeliveryFallbackReason, 'clipboard-write-failed' | 'delivery-in-flight'>,
    appName: string | null,
    nonEditable = reason === 'target-unwritable',
    clipboardCopied = false,
  ): DeliveryResult {
    try {
      if (reason !== 'injection-failed') recordDeliveryIssue(reason);
      if (!clipboardCopied) hostGateway.writeClipboard(outcome.text);
      if (!nonEditable) this.effects.markDeliveryTime(outcome.runId);
    } catch (error) {
      logger.log(
        'delivery',
        `outcome=blocked reason=clipboard-write-failed source=${reason} error=${error instanceof Error ? error.message : String(error)}`,
      );
      return this.blockedDelivery(outcome, appName, nonEditable);
    }

    // Practice results stay out of history. The practice page owns their notices.
    const practice = this.isPractice(outcome);
    const historyId = practice ? undefined : this.effects.recordHistory(outcome, 'copied', appName);
    // Snapshot handed over to the prompt center along with the receipt: The user wants to switch windows to find the cursor, and it's entirely possible to stop midway.
    // Copy other things and clear the clipboard. The "recopy" must still be able to obtain this copy.
    // The result of the command mode is something the user has never seen before: the full text is displayed in the notification.
    const noticeId =
      outcome.selection !== undefined
        ? desktopNotifications.showCommandModeResultCopied(outcome.text, historyId ?? undefined)
        : desktopNotifications.showDeliveryCopied(
            outcome.text,
            historyId ?? undefined,
            ...(outcome.rawRecovery ? ([true] as const) : ([] as const)),
          );
    if (practice) this.effects.setPracticeNotice(noticeId);
    if (nonEditable && this.effects.isTimingRun(outcome.runId)) {
      this.effects.markDeliveryTime(
        outcome.runId,
        noticeId ? windowManager.whenAlertVisible(noticeId) : Promise.resolve(null),
      );
    }
    logger.log('delivery', `outcome=clipboard_fallback reason=${reason}`);
    return { outcome: 'clipboard', reason, ...(nonEditable ? { nonEditable: true } : {}) };
  }

  /**
   * The writing position is determined only once at the time of finalization.
   *
   * First, check the permissions for the current foreground, secure input fields, and accessibility features. The command then verifies the initiating application and the current selection.
   * Oral and translation continue with the current cursor position.
   * Wait for Esc to cancel the task.
   */
  private async resolveDeliveryTarget(
    attempt: DeliveryAttempt,
    isCancelled: () => boolean,
  ): Promise<
    | {
        ok: true;
        /** Helper reported editable=false: Windows is clearly read-only, while macOS does not have a clear status. */
        explicitlyNonEditable: boolean;
        /** Only explicit read-only evidence blocks dictation. Opaque macOS editors remain eligible. */
        readOnlyFocus: boolean;
        target: FocusTargetSnapshot | null;
        appName: string | null;
      }
    | { ok: false; reason: DeliveryPreflightFailure; appName: string | null }
    | null
  > {
    const { outcome, target: frozen } = attempt;
    const raw = await nativeHelper.focusContext();
    if (isCancelled()) return null;
    const block = deliveryBlockReason(raw, process.pid);
    const observation = parseFocusObservation(raw, process.pid);
    const appName = frozen?.appName ?? null;
    // Every pre-check should be documented: the first question for troubleshooting submission failures is "Who is the front-end user at the time of submission".
    // The attribute name must end with the suffix of the diagnostic word table (_app, _reason, is_). Otherwise, the masking tool will discard the entire entry, leaving the event as an empty shell.
    logger.event('info', {
      eventName: 'voice.delivery.preflight',
      ...(outcome.runId ? { operationId: outcome.runId } : {}),
      traceContext: attempt.trace,
      attrs: {
        'voice.delivery_frontmost_app': observation.appBundleId ?? 'unknown',
        'voice.delivery_block_reason': block ?? 'none',
        'voice.delivery_frozen_app': frozen?.appBundleId ?? 'none',
        ...(typeof raw['editable'] === 'boolean'
          ? { 'voice.is_target_editable': raw['editable'] }
          : {}),
      },
    });

    if (block === 'secure' || block === 'accessibility-denied')
      return { ok: false, reason: block, appName };
    if (block === 'pressay') return { ok: false, reason: 'pressay-surface', appName };
    if (block === 'no-external-app') return { ok: false, reason: 'target-lost', appName };
    if (process.platform === 'darwin' && observation.appPid) {
      attempt.dispatchTarget = {
        expectedAppPid: observation.appPid,
        ...(observation.target ? { expectedTargetId: observation.target.id } : {}),
      };
    }
    if (process.platform === 'win32') {
      attempt.dispatchTarget = {
        ...(typeof raw['windowId'] === 'string' ? { expectedWindowId: raw['windowId'] } : {}),
        ...(typeof raw['focusTargetId'] === 'string'
          ? { expectedTargetId: raw['focusTargetId'] }
          : {}),
      };
    }
    const explicitlyNonEditable = raw['editable'] === false || raw['readOnly'] === true;
    return {
      ok: true,
      explicitlyNonEditable,
      readOnlyFocus:
        raw['readOnly'] === true || (explicitlyNonEditable && process.platform === 'win32'),
      target: observation.target,
      appName,
    };
  }

  private async injectText(
    text: string,
    attempt: DeliveryAttempt,
    captureObservationTarget: boolean,
  ): Promise<TextInsertionResult> {
    const result = await nativeHelper.insertText(
      text,
      attempt.commandTargetId
        ? {
            ...attempt.dispatchTarget,
            expectedTargetId: attempt.commandTargetId,
            ...(attempt.outcome.delivery === 'replace'
              ? { expectedSelection: attempt.outcome.selection ?? '' }
              : { requireEmptySelection: true }),
          }
        : { ...attempt.dispatchTarget, captureObservationTarget },
    );
    if (
      !result.inserted ||
      result.waited ||
      result.stage === 'reader_unknown' ||
      result.renderFailures
    ) {
      recordDeliveryIssue(result);
    }
    logger.event(result.inserted ? 'info' : 'warn', {
      eventName: 'voice.delivery.injection',
      ...(attempt.outcome.runId ? { operationId: attempt.outcome.runId } : {}),
      traceContext: attempt.trace,
      attrs: {
        // A pasteboard read confirms handoff only. The host may consume the data without editing.
        'voice.injection_outcome': !result.inserted
          ? 'failed'
          : result.readWaitMs !== undefined
            ? 'paste_read'
            : 'injected',
        ...(result.inserted ? {} : { 'voice.injection_reason': result.reason ?? 'unknown' }),
        // Delayed splitting: Is the security check slow, or is it slow to retrieve the target text ("Show only after audio completion")?
        ...(result.precheckMs === undefined
          ? {}
          : { 'voice.injection_precheck_ms': result.precheckMs }),
        ...(result.readWaitMs === undefined
          ? {}
          : { 'voice.injection_read_wait_ms': result.readWaitMs }),
        ...(result.readerApp === undefined
          ? {}
          : { 'voice.injection_reader_app': result.readerApp }),
        ...(result.skippedReaderApp === undefined
          ? {}
          : { 'voice.injection_skipped_reader_app': result.skippedReaderApp }),
        ...(result.renderFailures === undefined
          ? {}
          : { 'voice.injection_render_failure_count': result.renderFailures }),
        ...(result.renderError === undefined
          ? {}
          : { 'voice.injection_render_win32_status_code': result.renderError }),
      },
    });
    return result;
  }
}
