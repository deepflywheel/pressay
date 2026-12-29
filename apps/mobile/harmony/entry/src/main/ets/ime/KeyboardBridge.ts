/**
 * Wiring between the IME controller and the keyboard RN surface (same role as Android
 * `PressayKeyboardActions` / `PressayKeyboardSurface`). Both ends run on the IME process's UI thread: the
 * controller registers the action implementation, and the RN-side PressayKeyboardHost module registers the
 * event outlet.
 */

/** Every action the RN keyboard surface can ask native code to perform (src/keyboard/bridge.ts
 * `KeyboardHost`); must not carry UI decisions. */
export interface KeyboardActions {
  surfaceReady(): void;
  insertText(text: string): void;
  setComposition(text: string): void;
  deleteBackward(): void;
  performReturn(): void;
  selectKeyboard(id: string): void;
  markSwitchTutorialSeen(): void;
  openKeyboardSettings(): void;
  openTranslationSettings(): void;
  voicePressIn(timestampMs: number): void;
  voicePressOut(timestampMs: number, cancelled: boolean): void;
  voiceTranslate(timestampMs: number, language: string): void;
  commandPressIn(timestampMs: number): void;
  commandPressOut(timestampMs: number, cancelled: boolean): void;
  commandRange(timestampMs: number, scope: string): void;
  abortRun(): void;
  /** Undo / redo key on the voice face: the latest dictation's text only (DictationUndo). */
  undoDictation(): void;
  redoDictation(): void;
  dismissVersionNotice(id: number): void;
  noticeVisibility(id: number, visible: boolean): void;
  noticeAction(id: number): void;
  haptic(): void;
  log(message: string): void;
}

/** Same values as the event names in src/keyboard/bridge.ts. */
export const MODEL_EVENT = 'PressayKeyboardModel';
export const LEVEL_EVENT = 'PressayKeyboardLevel';

type Emit = (name: string, payload: object) => void;

class Bridge {
  actions: KeyboardActions | null = null;
  private emitter: Emit | null = null;

  attachEmitter(emit: Emit | null): void {
    this.emitter = emit;
  }

  emit(name: string, payload: object): void {
    this.emitter?.(name, payload);
  }
}

export const keyboardBridge = new Bridge();
