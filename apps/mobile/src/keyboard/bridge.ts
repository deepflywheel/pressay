import { NativeEventEmitter, NativeModules, type EmitterSubscription } from 'react-native';
import {
  parseImeSnapshot,
  parseKeyboardModel,
  type ImeSnapshot,
  type KeyboardModel,
  type RewriteScope,
} from './model';

/**
 * Native unique action surface.
 *
 * Native only handles interactions with the system: writing host commands, switching system input methods, recording gestures, persisting selected items, and providing haptic feedback.
 * Key semantic, character routing, and all rendering are done in RN; each method here must not involve interface judgment and return to the native code.
 */
export interface KeyboardHost {
  /** Surface mounted: The native system will automatically release a complete model. */
  ready(): void;
  /** Upper screen; replaces the entire text when there is a string (marked text) in the host. */
  insertText(text: string): void;
  /**
   * Group string inline written into the host (candidates, same as Typeless): Write as marker text if it is not empty.
   * An empty string means writing an empty character first and then ending the mark; the native implementation just does this without determining when to write it.
   */
  setComposition(text: string): void;
  deleteBackward(): void;
  /** Return in non-grouped character state: Executes according to the original subject meaning, and first settles the observation window. */
  performReturn(): void;
  selectKeyboard(id: string): void;
  /** Earth Key: Switch to the next system input method (iOS). */
  advanceInputMode(): void;
  /** Add entry when there is no typing surface in the list: Open the keyboard page of the host app. */
  openKeyboardSettings(): void;
  openTranslationSettings(): void;
  /** The capsule is pressed and released; the timestamp is determined by the startup monotonic clock provided by the touch event itself (in milliseconds). The values `T_press` and `T_stop` represent the states of the capsule at different moments. */
  voicePressIn(timestampMs: number): void;
  voicePressOut(timestampMs: number, cancelled: boolean): void;
  /** The translation target selection is released in a certain language: The candidate is confirmed as the translation method "run", and `T_confirm` takes the timestamp. */
  voiceTranslate(timestampMs: number, language: string): void;
  /** "Help me write" - Press and release the key: The semantics are the same as for the capsule, and the mode freezes to the command. */
  commandPressIn(timestampMs: number): void;
  commandPressOut(timestampMs: number, cancelled: boolean): void;
  /**
   * The rewrite range picker is released on a range: native reads that range of the host field as the frozen
   * material and confirms the command run; `T_confirm` takes the timestamp. Releasing anywhere else is a plain
   * `commandPressOut`, which native treats as cancelling the held candidate.
   */
  commandRange(timestampMs: number, scope: RewriteScope): void;
  /** Top bar ×: Explicit termination of the ongoing run. */
  abortRun(): void;
  /**
   * Undo / redo key on the voice face: take back the text the latest dictation wrote, or write it again.
   * Native checks the text before the cursor first and drops the state (writing nothing) when the host changed.
   */
  undoDictation(): void;
  redoDictation(): void;
  /** Actions on the read hint; `id` is discarded directly if it does not match the hint ID in the model. */
  dismissVersionNotice?(id: number): void;
  noticeVisibility(id: number, visible: boolean): void;
  noticeAction(id: number): void;
  /** One request per key or candidate tap. Native code checks the device setting and access. */
  haptic(): void;
  /**
   * The list of system input methods for the Earth key can only be received by native controls (iOS `handleInputModeList`): RN draws the Earth key.
   * Report its position in the root view of the keyboard to the native code. The native code will place a transparent control at the same position; if the width is set to 0, it will be removed.
   * When the control is pressed, `PressayKeyboardGlobe` occurs natively, and RN first submits the group buffer.
   */
  setGlobeFrame(x: number, y: number, width: number, height: number): void;
  /** Switched teaching points to "Known": The native record indicates that this has been seen locally, and hence the model will no longer carry teaching markers. */
  markSwitchTutorialSeen(): void;
  /** The failure of the surface itself (rendering anomalies, global errors) is the only observable channel: it is inherently included in the development phase of diagnostics. */
  log(message: string): void;
}

/** Engine Session: Both end shells forward the same C++ core, returning its JSON snapshot. */
interface ImeModule {
  open(schema: string): Promise<string>;
  close(): Promise<void>;
  type(letter: string): Promise<string>;
  backspace(): Promise<string>;
  confirm(): Promise<string>;
  select(index: number): Promise<string>;
  commitRaw(): Promise<string>;
  changePage(backward: boolean): Promise<string>;
  clear(): Promise<string>;
}

export interface Ime {
  open(schema: string): Promise<ImeSnapshot>;
  close(): Promise<void>;
  type(letter: string): Promise<ImeSnapshot>;
  backspace(): Promise<ImeSnapshot>;
  confirm(): Promise<ImeSnapshot>;
  select(index: number): Promise<ImeSnapshot>;
  commitRaw(): Promise<ImeSnapshot>;
  changePage(backward: boolean): Promise<ImeSnapshot>;
  clear(): Promise<ImeSnapshot>;
}

export const MODEL_EVENT = 'PressayKeyboardModel';
export const LEVEL_EVENT = 'PressayKeyboardLevel';
export const GLOBE_EVENT = 'PressayKeyboardGlobe';

interface NativeHost extends KeyboardHost {
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

function requireModule<T>(name: string): T {
  const module = (NativeModules as Record<string, unknown>)[name];
  if (!module) throw new Error(`keyboard native module missing: ${name}`);
  return module as T;
}

export function nativeKeyboardHost(): KeyboardHost {
  return requireModule<NativeHost>('PressayKeyboardHost');
}

export function nativeIme(): Ime {
  const module = requireModule<ImeModule>('PressayIme');
  return {
    open: (schema) => module.open(schema).then(parseImeSnapshot),
    close: () => module.close(),
    type: (letter) => module.type(letter).then(parseImeSnapshot),
    backspace: () => module.backspace().then(parseImeSnapshot),
    confirm: () => module.confirm().then(parseImeSnapshot),
    select: (index) => module.select(index).then(parseImeSnapshot),
    commitRaw: () => module.commitRaw().then(parseImeSnapshot),
    changePage: (backward) => module.changePage(backward).then(parseImeSnapshot),
    clear: () => module.clear().then(parseImeSnapshot),
  };
}

/** Subscribe to the natively published models, volume, and Earth key presses; unsubscribe by returning. */
export function subscribeKeyboard(
  onModel: (model: KeyboardModel) => void,
  onLevel: (level: number) => void,
  onGlobe: () => void,
): () => void {
  const emitter = new NativeEventEmitter(requireModule<NativeHost>('PressayKeyboardHost'));
  const subscriptions: EmitterSubscription[] = [
    emitter.addListener(MODEL_EVENT, (event: { json?: string }) =>
      onModel(parseKeyboardModel(event?.json ?? '{}')),
    ),
    emitter.addListener(LEVEL_EVENT, (event: { level?: number }) => {
      if (typeof event?.level === 'number') onLevel(event.level);
    }),
    emitter.addListener(GLOBE_EVENT, () => onGlobe()),
  ];
  return () => subscriptions.forEach((subscription) => subscription.remove());
}
