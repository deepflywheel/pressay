import { TurboModule } from '@rnoh/react-native-openharmony/ts';
import type { TurboModuleContext } from '@rnoh/react-native-openharmony/ts';
import { keyboardBridge } from './KeyboardBridge';

/**
 * Action surface for the keyboard surface (Android `PressayKeyboardHostModule`): forwards calls unchanged to
 * the IME controller. The C++ method table is in cpp/pressay/PressayPackage.h `PressayKeyboardHost`; keep the
 * two in sync.
 */
export class KeyboardHostModule extends TurboModule {
  static readonly NAME = 'PressayKeyboardHost';

  constructor(ctx: TurboModuleContext) {
    super(ctx);
    keyboardBridge.attachEmitter((name, payload) =>
      this.ctx.rnInstance.emitDeviceEvent(name, payload),
    );
  }

  __onDestroy__(): void {
    keyboardBridge.attachEmitter(null);
  }

  ready(): void {
    keyboardBridge.actions?.surfaceReady();
  }
  insertText(text: string): void {
    keyboardBridge.actions?.insertText(text);
  }
  setComposition(text: string): void {
    keyboardBridge.actions?.setComposition(text);
  }
  deleteBackward(): void {
    keyboardBridge.actions?.deleteBackward();
  }
  performReturn(): void {
    keyboardBridge.actions?.performReturn();
  }
  selectKeyboard(id: string): void {
    keyboardBridge.actions?.selectKeyboard(id);
  }
  /** Like Android, HarmonyOS switches through the system entry point and the keyboard draws no globe key; the
   * method is kept only so the same JS works. */
  advanceInputMode(): void {}
  openTranslationSettings(): void {
    keyboardBridge.actions?.openTranslationSettings();
  }
  openKeyboardSettings(): void {
    keyboardBridge.actions?.openKeyboardSettings();
  }
  voicePressIn(timestampMs: number): void {
    keyboardBridge.actions?.voicePressIn(timestampMs);
  }
  voicePressOut(timestampMs: number, cancelled: boolean): void {
    keyboardBridge.actions?.voicePressOut(timestampMs, cancelled);
  }
  voiceTranslate(timestampMs: number, language: string): void {
    keyboardBridge.actions?.voiceTranslate(timestampMs, language);
  }
  commandPressIn(timestampMs: number): void {
    keyboardBridge.actions?.commandPressIn(timestampMs);
  }
  commandPressOut(timestampMs: number, cancelled: boolean): void {
    keyboardBridge.actions?.commandPressOut(timestampMs, cancelled);
  }
  commandRange(timestampMs: number, scope: string): void {
    keyboardBridge.actions?.commandRange(timestampMs, scope);
  }
  abortRun(): void {
    keyboardBridge.actions?.abortRun();
  }
  undoDictation(): void {
    keyboardBridge.actions?.undoDictation();
  }
  redoDictation(): void {
    keyboardBridge.actions?.redoDictation();
  }
  dismissVersionNotice(id: number): void {
    keyboardBridge.actions?.dismissVersionNotice(id);
  }
  noticeVisibility(id: number, visible: boolean): void {
    keyboardBridge.actions?.noticeVisibility(id, visible);
  }
  noticeAction(id: number): void {
    keyboardBridge.actions?.noticeAction(id);
  }
  haptic(): void {
    keyboardBridge.actions?.haptic();
  }
  setGlobeFrame(_x: number, _y: number, _width: number, _height: number): void {}
  markSwitchTutorialSeen(): void {
    keyboardBridge.actions?.markSwitchTutorialSeen();
  }
  log(message: string): void {
    keyboardBridge.actions?.log(message);
  }
  addListener(_eventName: string): void {}
  removeListeners(_count: number): void {}
}
