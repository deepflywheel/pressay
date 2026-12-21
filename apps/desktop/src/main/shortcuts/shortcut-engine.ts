import { EventEmitter } from 'node:events';

import {
  shortcutBindingAcceptsPhysicalKey,
  shortcutBindingHasPrefix,
  shortcutBindingMatchesPressed,
  SHORTCUT_HOLD_HINT_MS,
  type ShortcutBinding,
} from '../../shared/shortcuts.js';

import type { NativeKeyTiming } from '../system/native-helper.js';

/**
 * Reduce the current set of pressed keys to one arbitration decision.
 *
 * The engine only reports the pressing facts, without knowing or having any reason to know whether a run is ongoing.
 *
 * Once done the opposite: divide windows into two categories based on whether they are currently running, and then decide what to send based on that.
 * Event. This means that the engine and the run controller each hold a version of the truth, and during the few milliseconds the window is open, that version of the truth is used.
 * It may start from elsewhere, or it may complete its journey on its own. Once the two versions of the truth are not synchronized, the consequences will be...
 * A silent defect where the button does not respond during the setup period, without any visual alerts.
 *
 * There is only one truth at present: the session phase belongs to `VoiceRunController`. The same `tap` event occurs in the idle state.
 * It confirms the start, stops during recording, and rejects and returns during organization. It is adjudicated according to the current stage.
 *
 * There is only one gesture: tapping. Holding down beyond the threshold does nothing, it only produces a `hint` fact.
 * The subsequent release is `holdRelease`, and it shall not be reclassified as a point-and-click operation based on the same duration.
 *
 * Keys that are pressed outside the window do not trigger any actions: During the “run” phase, the bound key must be released. Users can still type, undo actions, etc.
 * Copy is unrelated to this engine. The comparison always results in a full equality: no key missing, no keys duplicated, and no duplicate keys detected.
 */

export interface ShortcutGestureTiming {
  readonly pressAtTicks: number;
  readonly eventAtTicks: number;
  readonly clockId: string;
}

export type DesktopInputMode = 'dictation' | 'translation' | 'command';
type TimedIntent = { readonly timing?: ShortcutGestureTiming; readonly mode?: DesktopInputMode };

export type ShortcutEngineEvent = TimedIntent &
  /** Start memory pre-recording and connection preparation immediately. Audio upload is not allowed yet. */
  (| { type: 'arm'; replacesExpiredCandidate?: true }
    /**
     * Tap: Release before the prompt threshold. Candidate **not destroyed**—is it a confirmation by session arbitration:
     * During idle time, it is confirmed as "run" (audio retained from `T_press`). During recording, it is stopped; during organization, it is rejected.
     */
    | { type: 'tap' }
    /** Hold down the button to exceed the threshold: This does not mean confirmation. When there is no run session, a message indicating “no need to hold down the button” will be displayed. */
    | { type: 'hint' }
    /** Clean release after threshold: The recording stops; no run will cause the session to be destroyed and the prompt to be retracted. */
    | { type: 'holdRelease' }
    /** Silently destroys unconfirmed local pre-recording (combination key veto, Esc, reset, etc.). */
    | { type: 'discard'; rejected?: boolean }
  );

type ArmingState = {
  name: 'arming';
  pressedKeys: readonly string[];
  hintTimer: NodeJS.Timeout | null;
  pressTiming?: NativeKeyTiming;
};

type EngineState =
  | { name: 'idle' }
  /** Not fully bound yet; will not speak, waiting for the remaining combination keys. */
  | { name: 'forming'; pressedKeys: readonly string[] }
  | ArmingState
  /** The short combination has timed out, but the long combination can still be completed; the pre-recorded version of the old candidate has been invalidated. */
  | { name: 'hinting'; pressedKeys: readonly string[]; pressTiming?: NativeKeyTiming }
  /** The current key sequence is no longer valid; all keys must be released before the next determination can begin. */
  | { name: 'suppressed' };

/** Conclusions to be announced during the interval from "first lift" to "all released" when the combination binding releases keys one by one. */
type PendingRelease = 'tap' | 'holdRelease';

export class ShortcutEngine extends EventEmitter {
  private state: EngineState = { name: 'idle' };
  private binding: ShortcutBinding;
  private bindings: Partial<Record<DesktopInputMode, ShortcutBinding>>;
  private mode: DesktopInputMode = 'dictation';
  /**
   * The release of the combined binding is physically key-by-key: the conclusion is formed when the first key is lifted.
   * But the announcement can only be made after all keys have been removed from the keyboard. This marker spans the gap between those moments.
   * If the non-bonded key is reached within the gap, it will be rejudged as a veto (candidate for destruction).
   */
  private pendingReleaseTimer: NodeJS.Timeout | null = null;
  private deadlineAt = 0;
  private deadlineTiming: NativeKeyTiming | undefined;
  private pendingRelease: PendingRelease | null = null;
  private pendingReleaseTiming: ShortcutGestureTiming | undefined;
  /** When recording shortcut keys, suspend the trigger and only pass the key combinations back to the interface. */
  private capturing = false;
  private captureKeys: string[] = [];

  constructor(
    binding: ShortcutBinding,
    private readonly observeOnly: () => boolean = () => false,
  ) {
    super();
    this.binding = binding;
    this.bindings = { dictation: binding };
  }

  /** Is there a candidate press that has not been finalized yet (including the hint state)? */
  get isActive(): boolean {
    return (
      this.state.name === 'arming' || this.state.name === 'hinting' || this.pendingRelease !== null
    );
  }

  setBindings(bindings: Partial<Record<DesktopInputMode, ShortcutBinding>>): void {
    this.setBinding(bindings.dictation ?? this.binding);
    this.bindings = bindings;
  }

  setBinding(binding: ShortcutBinding): void {
    this.discardActive();
    this.binding = binding;
    this.bindings = { dictation: binding };
  }

  startCapture(): void {
    this.discardActive();
    this.capturing = true;
    this.captureKeys = [];
  }

  stopCapture(): void {
    this.capturing = false;
    this.captureKeys = [];
  }

  /** A newly mounted observer may arrive in the middle of a chord. Preserve the release
   * barrier even if the window loses focus before the remaining keys arrive. */
  observeHeldKeys(): void {
    if (this.state.name === 'idle' || !this.observeOnly()) return;
    this.reset();
    this.state = { name: 'suppressed' };
  }

  /** Unique entrance: The native helper is called every time the button state changes. */
  handleKeys(pressedKeys: readonly string[], timing?: NativeKeyTiming): void {
    if (this.capturing) {
      this.handleCapture(pressedKeys);
      return;
    }

    // When the main process is busy, the timer may execute late. The native time and monotonic deadline still need to be used to prevent timeout release.
    const elapsed =
      timing && this.deadlineTiming?.clockId === timing.clockId
        ? timing.atTicks - this.deadlineTiming.atTicks
        : null;
    if (
      (this.state.name === 'arming' || this.pendingRelease === 'tap') &&
      ((elapsed !== null && elapsed >= SHORTCUT_HOLD_HINT_MS) ||
        performance.now() >= this.deadlineAt)
    ) {
      this.expireCandidate();
    }
    switch (this.state.name) {
      case 'idle':
        this.handleIdle(pressedKeys, timing);
        return;
      case 'forming':
        this.handleForming(pressedKeys, timing);
        return;
      case 'arming':
        this.handleHeld(this.state, pressedKeys, timing);
        return;
      case 'hinting':
        this.handleHeld(this.state, pressedKeys, timing);
        return;
      case 'suppressed':
        // Release a key other than the binding key midway: the conclusion is invalid, and the candidate is terminated.
        if (
          this.pendingRelease !== null &&
          pressedKeys.some((key) => !shortcutBindingAcceptsPhysicalKey(this.binding, key))
        ) {
          this.pendingRelease = null;
          this.pendingReleaseTiming = undefined;
          this.emitEvent({ type: 'discard', rejected: true });
        }
        if (pressedKeys.length === 0) {
          if (this.pendingReleaseTimer) clearTimeout(this.pendingReleaseTimer);
          this.pendingReleaseTimer = null;
          this.state = { name: 'idle' };
          if (this.pendingRelease !== null) {
            const conclusion = this.pendingRelease;
            this.pendingRelease = null;
            // A partial release cannot authorize a stop. A later unrelated key can still veto it.
            const pending = this.pendingReleaseTiming;
            this.emitEvent({
              type: conclusion,
              ...(pending && timing && pending.clockId === timing.clockId
                ? { timing: { ...pending, eventAtTicks: timing.atTicks } }
                : {}),
            });
            this.pendingReleaseTiming = undefined;
          }
        }
        return;
    }
  }

  /** Esc silently terminates during the candidate period (including prompt state); Esc at the run level does not pass through the engine. */
  handleEscape(): void {
    this.discardActive();
  }

  /** When the capsule UI is finalized, any candidates that may still be pressed are cleared; the stop of the run is handled by the controller itself. */
  finishFromUi(): void {
    this.discardActive();
  }

  cancelFromUi(): void {
    this.discardActive();
  }

  reset(): void {
    this.clearHintTimer();
    if (this.pendingReleaseTimer) clearTimeout(this.pendingReleaseTimer);
    this.pendingReleaseTimer = null;
    this.pendingRelease = null;
    this.pendingReleaseTiming = undefined;
    this.state = { name: 'idle' };
  }

  /**
   * When the status of buttons such as helper restart and sleep recovery is unreliable, the current candidate is terminated.
   * The engine never holds confirmed runs; termination of candidates completes convergence.
   */
  invalidate(): void {
    this.discardActive();
  }

  private handleIdle(pressedKeys: readonly string[], timing?: NativeKeyTiming): void {
    if (pressedKeys.length === 0) return;
    // The raw key stream still reaches the UI. Keep the entire chord here until all keys
    // are up, even if the user changes focus or advances to a practice while holding a key.
    if (!this.isBindingPrefix(pressedKeys) || this.observeOnly()) {
      this.state = { name: 'suppressed' };
      return;
    }
    if (this.chooseBinding(pressedKeys)) this.enterArming(pressedKeys, timing);
    else this.state = { name: 'forming', pressedKeys: [...pressedKeys] };
  }

  private handleForming(pressedKeys: readonly string[], timing?: NativeKeyTiming): void {
    const state = this.state;
    if (state.name !== 'forming') return;
    if (pressedKeys.length === 0) {
      this.state = { name: 'idle' };
      return;
    }
    if (!this.isSupersetOf(pressedKeys, state.pressedKeys) || !this.isBindingPrefix(pressedKeys)) {
      this.state = { name: 'suppressed' };
      return;
    }
    if (this.chooseBinding(pressedKeys)) {
      this.enterArming(pressedKeys, timing);
      return;
    }
    this.state = { name: 'forming', pressedKeys: [...pressedKeys] };
  }

  /** `arming` and `hinting` share the key handling: the difference lies only in the conclusion of the release. */
  private handleHeld(
    state: ArmingState | Extract<EngineState, { name: 'hinting' }>,
    pressedKeys: readonly string[],
    timing?: NativeKeyTiming,
  ): void {
    const conclusion: PendingRelease = state.name === 'arming' ? 'tap' : 'holdRelease';
    const pureRelease =
      pressedKeys.length < state.pressedKeys.length &&
      pressedKeys.every((key) => state.pressedKeys.includes(key));
    if (pressedKeys.length === 0 || pureRelease) {
      if (!shortcutBindingMatchesPressed(this.binding, state.pressedKeys)) {
        this.clearHintTimer();
        this.state = { name: pressedKeys.length ? 'suppressed' : 'idle' };
        this.emitTimedEvent({ type: 'discard', rejected: true }, state.pressTiming, timing);
        return;
      }
      this.concludeRelease(conclusion, pressedKeys, timing);
      return;
    }
    if (!this.isSupersetOf(pressedKeys, state.pressedKeys) || !this.isBindingPrefix(pressedKeys)) {
      // Combined Key Rejection: The candidate destruction is canceled, and the original system actions are performed as before.
      this.clearHintTimer();
      this.state = { name: 'suppressed' };
      this.emitTimedEvent({ type: 'discard', rejected: true }, state.pressTiming, timing);
      return;
    }
    if (sameKeySet(pressedKeys, state.pressedKeys)) return;
    const matched = this.chooseBinding(pressedKeys);
    if (matched && state.name === 'hinting') {
      this.enterArming(pressedKeys, timing, true);
      return;
    }
    state.pressedKeys = [...pressedKeys];
    if (matched && state.name === 'arming') this.restartDeadline(state, timing);
  }

  private enterArming(
    pressedKeys: readonly string[],
    timing?: NativeKeyTiming,
    replacesExpiredCandidate = false,
  ): void {
    const state: ArmingState = {
      name: 'arming',
      pressedKeys: [...pressedKeys],
      hintTimer: null,
      ...(timing ? { pressTiming: timing } : {}),
    };
    this.state = state;
    this.restartDeadline(state, timing);
    this.emitTimedEvent(
      { type: 'arm', ...(replacesExpiredCandidate ? { replacesExpiredCandidate: true } : {}) },
      timing,
      timing,
    );
  }

  private restartDeadline(state: ArmingState, timing?: NativeKeyTiming): void {
    this.clearHintTimer();
    this.deadlineAt = performance.now() + SHORTCUT_HOLD_HINT_MS;
    this.deadlineTiming = timing;
    state.hintTimer = setTimeout(() => this.expireCandidate(), SHORTCUT_HOLD_HINT_MS);
  }

  private expireCandidate(): void {
    if (this.state.name === 'suppressed' && this.pendingRelease === 'tap') {
      if (this.pendingReleaseTimer) clearTimeout(this.pendingReleaseTimer);
      this.pendingReleaseTimer = null;
      this.pendingRelease = 'holdRelease';
      this.emitEvent({ type: 'hint' });
      return;
    }
    if (this.state.name !== 'arming') return;
    const { pressedKeys, pressTiming } = this.state;
    this.clearHintTimer();
    this.state = { name: 'hinting', pressedKeys, ...(pressTiming ? { pressTiming } : {}) };
    const matchedAt = this.deadlineTiming;
    this.emitTimedEvent(
      { type: 'hint' },
      pressTiming,
      matchedAt ? { ...matchedAt, atTicks: matchedAt.atTicks + SHORTCUT_HOLD_HINT_MS } : undefined,
    );
  }

  /** Clean Release: Declare the conclusion after all have left, and note the conclusions to be announced during each key step. */
  private concludeRelease(
    conclusion: PendingRelease,
    pressedKeys: readonly string[],
    timing?: NativeKeyTiming,
  ): void {
    const pressTiming =
      this.state.name === 'arming' || this.state.name === 'hinting'
        ? this.state.pressTiming
        : undefined;
    const released = pressedKeys.length === 0;
    // The first key release does not terminate the countdown; all keys must be released to count as a valid click.
    if (!released && this.state.name === 'arming') {
      this.pendingReleaseTimer = this.state.hintTimer;
      this.state.hintTimer = null;
    }
    this.clearHintTimer();
    this.state = released ? { name: 'idle' } : { name: 'suppressed' };
    if (released) {
      this.emitTimedEvent({ type: conclusion }, pressTiming, timing);
      return;
    }
    this.pendingRelease = conclusion;
    this.pendingReleaseTiming =
      pressTiming && timing && pressTiming.clockId === timing.clockId
        ? {
            pressAtTicks: pressTiming.atTicks,
            eventAtTicks: timing.atTicks,
            clockId: timing.clockId,
          }
        : undefined;
  }

  private discardActive(): void {
    const active = this.isActive;
    this.reset();
    if (active) this.emitEvent({ type: 'discard' });
  }

  private clearHintTimer(): void {
    if (this.state.name !== 'arming') return;
    if (this.state.hintTimer) clearTimeout(this.state.hintTimer);
  }

  private isBindingPrefix(pressedKeys: readonly string[]): boolean {
    return Object.values(this.bindings).some((binding) =>
      shortcutBindingHasPrefix(binding, pressedKeys),
    );
  }

  private chooseBinding(keys: readonly string[]): boolean {
    for (const [mode, binding] of Object.entries(this.bindings)) {
      if (shortcutBindingMatchesPressed(binding, keys)) {
        this.binding = binding;
        this.mode = mode as DesktopInputMode;
        return true;
      }
    }
    return false;
  }

  private isSupersetOf(keys: readonly string[], previous: readonly string[]): boolean {
    const current = new Set(keys);
    return previous.every((key) => current.has(key));
  }

  private handleCapture(pressedKeys: readonly string[]): void {
    if (pressedKeys.length > 0) {
      // Record the maximum combination that has been pressed this time, and send it back when releasing the button.
      if (pressedKeys.length >= this.captureKeys.length) this.captureKeys = [...pressedKeys];
      return;
    }
    if (this.captureKeys.length > 0) {
      const binding = [...this.captureKeys];
      this.captureKeys = [];
      this.emit('captured', binding);
    }
  }

  private emitEvent(event: ShortcutEngineEvent): void {
    this.emit(
      'intent',
      Object.keys(this.bindings).length > 1 ? { ...event, mode: this.mode } : event,
    );
  }

  private emitTimedEvent(
    event: ShortcutEngineEvent,
    press: NativeKeyTiming | undefined,
    current: NativeKeyTiming | undefined,
  ): void {
    if (!press || !current || press.clockId !== current.clockId) {
      this.emitEvent(event as ShortcutEngineEvent);
      return;
    }
    this.emitEvent({
      ...event,
      timing: {
        pressAtTicks: press.atTicks,
        eventAtTicks: current.atTicks,
        clockId: current.clockId,
      },
    } as ShortcutEngineEvent);
  }
}

function sameKeySet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((key) => rightSet.has(key));
}
