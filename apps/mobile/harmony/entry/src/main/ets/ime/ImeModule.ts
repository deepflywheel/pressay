import { TurboModule } from '@rnoh/react-native-openharmony/ts';

/**
 * IME engine session (Android `PressayImeModule`). HarmonyOS does not have the engine core wired up yet
 * (librime is not built for OHOS), so it always degrades as "not ready": keystrokes pass the raw letters
 * through and are never silently swallowed (mobile-keyboard.md, "IME engine" section).
 * The C++ method table is in cpp/pressay/PressayPackage.h `PressayIme`.
 */
const NOT_READY = '{"ready":false}';

export class ImeModule extends TurboModule {
  static readonly NAME = 'PressayIme';

  async open(_schema: string): Promise<string> {
    return NOT_READY;
  }
  async close(): Promise<void> {}
  async type(_letter: string): Promise<string> {
    return NOT_READY;
  }
  async backspace(): Promise<string> {
    return NOT_READY;
  }
  async confirm(): Promise<string> {
    return NOT_READY;
  }
  async select(_index: number): Promise<string> {
    return NOT_READY;
  }
  async commitRaw(): Promise<string> {
    return NOT_READY;
  }
  async changePage(_backward: boolean): Promise<string> {
    return NOT_READY;
  }
  async clear(): Promise<string> {
    return NOT_READY;
  }
}
