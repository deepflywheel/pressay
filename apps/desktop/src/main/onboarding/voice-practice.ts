import { performance } from 'node:perf_hooks';

import type { SpeechRunConfig } from '@pressay/contracts';
import type { OwnerGuard } from '@pressay/local-storage';

import type {
  DeliveryResult,
  DesktopInputMode,
  OnboardingPracticeResult,
  OnboardingPracticeTarget,
  VoiceRunResult,
} from '../../shared/ipc-contract.js';
import type { RunOutcome } from '../voice/voice-delivery.js';
import { canInsertWritingResult } from '../voice/writing-delivery.js';

interface PracticePage {
  readonly id: string;
  readonly target: OnboardingPracticeTarget;
  readonly expectedMode?: DesktopInputMode;
  selection: string | null;
}

interface PracticeRun {
  readonly runId: string;
  readonly practiceId: string;
  readonly target: OnboardingPracticeTarget;
}

interface PracticeResultContext {
  readonly mode: OnboardingPracticeResult['mode'];
  readonly inputMode: DesktopInputMode;
  readonly commandDelivery: OnboardingPracticeResult['delivery'];
  readonly outputLanguage: SpeechRunConfig['outputLanguage'];
  readonly capturedSelection: string | null;
  readonly ownerGuard: OwnerGuard | null;
}

type PracticeCompletion = { readonly result: OnboardingPracticeResult } & (
  | { readonly delivery: DeliveryResult }
  | {
      readonly deliveredAt: Promise<number | null>;
      readonly pendingDelivery: Promise<DeliveryResult>;
    }
);

/** Manage the page status, task assignment, and delivery receipts for guided exercises. */
export class VoicePractice {
  private page: PracticePage | null = null;
  // Press to lock the practice instance and writability; switching focus or asynchronous rewriting does not change the task ownership.
  private run: PracticeRun | null = null;
  private noticeId: string | null = null;
  private shortcutDemoActive = false;
  private readonly deliveryWaiters = new Map<string, (at: number | null) => void>();

  constructor(
    private readonly effects: {
      readonly hasFocus: () => boolean;
      readonly cancelRun: (runId: string) => void;
      readonly dismissNotice: (noticeId: string) => void;
      readonly copyFallback: (outcome: RunOutcome) => DeliveryResult;
    },
  ) {}

  get active(): boolean {
    return this.page !== null;
  }

  get selection(): string | null {
    return this.page?.selection ?? null;
  }

  get hasRun(): boolean {
    return this.run !== null;
  }

  get shortcutDemoFocused(): boolean {
    return this.shortcutDemoActive && this.effects.hasFocus();
  }

  setShortcutDemoActive(active: boolean): void {
    this.shortcutDemoActive = active;
  }

  setActive(
    active: boolean,
    target: OnboardingPracticeTarget,
    practiceId: string | null,
    expectedMode?: DesktopInputMode,
  ): void {
    if (active && !practiceId) return;
    if (
      this.active === active &&
      (this.page?.target ?? 'editable') === target &&
      (this.page?.id ?? null) === practiceId &&
      this.page?.expectedMode === expectedMode
    )
      return;

    if (this.run) this.effects.cancelRun(this.run.runId);
    if (this.noticeId !== null) {
      this.effects.dismissNotice(this.noticeId);
      this.noticeId = null;
    }
    // The pending confirmation task is determined whether it can still be delivered based on the updated page instance.
    this.page =
      active && practiceId ? { id: practiceId, target, expectedMode, selection: null } : null;
    for (const finish of this.deliveryWaiters.values()) finish(null);
    this.run = null;
  }

  setSelection(selection: string | null): void {
    if (this.page) this.page.selection = selection;
  }

  bindRun(runId: string): void {
    const page = this.page;
    this.run =
      page && this.effects.hasFocus() ? { runId, practiceId: page.id, target: page.target } : null;
  }

  ownsRun(runId: string | null): boolean {
    return this.run !== null && this.run.runId === runId;
  }

  get focusedPageId(): string | null {
    return this.page && this.effects.hasFocus() ? this.page.id : null;
  }

  wrongModePracticeId(mode: DesktopInputMode, setupPageId?: string | null): string | null {
    const page = this.page;
    if (!page?.expectedMode || page.expectedMode === mode) return null;
    const id = setupPageId === undefined ? this.run?.practiceId : setupPageId;
    return id === page.id ? id : null;
  }

  clearRun(runId: string | null): void {
    if (this.ownsRun(runId)) this.run = null;
  }

  setNotice(noticeId: string | null): void {
    this.noticeId = noticeId;
  }

  reportDelivered(runId: string, blocked: boolean): void {
    this.deliveryWaiters.get(runId)?.(blocked ? null : performance.now());
  }

  /** Read-only exercises use clipboard backup for delivery, writable exercises wait for a confirmation from the guidance window. */
  complete(
    payload: VoiceRunResult,
    context: PracticeResultContext,
    selection?: string,
  ): PracticeCompletion | null {
    if (this.run?.runId !== payload.runId) return null;
    const { practiceId, target } = this.run;
    const { mode, inputMode, commandDelivery, outputLanguage, capturedSelection, ownerGuard } =
      context;
    const notice =
      target === 'readonly' ||
      (commandDelivery === 'insert' &&
        !canInsertWritingResult({
          selection: capturedSelection,
          selectionKnownEmpty: capturedSelection === null,
          editable: true,
          stable: true,
        }));
    const result: OnboardingPracticeResult = {
      practiceId,
      inputMode,
      delivery: commandDelivery,
      ...(outputLanguage !== 'auto' ? { outputLanguage } : {}),
      destination: notice ? 'notice' : 'field',
      runId: payload.runId,
      mode,
      selection: selection ?? null,
      transcript: payload.transcript,
      refinedText: payload.refinedText,
      detectedLanguage: payload.detectedLanguage,
      durationMs: payload.durationMs,
    };
    const outcome: RunOutcome = {
      practiceId,
      runId: payload.runId,
      serverRunId: payload.serverRunId,
      text: payload.refinedText,
      durationMs: payload.durationMs,
      detectedLanguage: payload.detectedLanguage,
      wordCount: payload.wordCount ?? undefined,
      ...(selection !== undefined ? { selection, instruction: payload.transcript } : {}),
    };
    if (notice) {
      return {
        result,
        delivery: this.effects.copyFallback({
          ...outcome,
          text: payload.refinedText || payload.transcript,
        }),
      };
    }

    const fieldOutcome: RunOutcome = {
      ...outcome,
      inputMode,
      ...(commandDelivery ? { delivery: commandDelivery } : {}),
    };
    let settleDelivery!: (delivery: DeliveryResult) => void;
    const pendingDelivery = new Promise<DeliveryResult>((resolve) => {
      settleDelivery = resolve;
    });
    const deliveredAt = new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => finish(null), 20_000);
      const finish = (at: number | null): void => {
        clearTimeout(timer);
        this.deliveryWaiters.delete(payload.runId);
        if (at !== null && ownerGuard?.valid()) settleDelivery({ outcome: 'inserted' });
        else if (this.page?.id === practiceId && ownerGuard?.valid()) {
          settleDelivery(this.effects.copyFallback(fieldOutcome));
        } else settleDelivery({ outcome: 'aborted' });
        resolve(at);
      };
      this.deliveryWaiters.set(payload.runId, finish);
    });
    return { result, deliveredAt, pendingDelivery };
  }
}
