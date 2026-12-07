# Pressay Mobile

Applies to the React Native host app, the iOS Keyboard Extension, the Android IME, and the HarmonyOS (RNOH) app and IME.

## Responsibilities

- The host app owns sign-in, onboarding, history, dictionary, settings, and background voice orchestration.
- The keyboard collects context, triggers recording, and delivers text.
- Route native calls from React Native screens through `src/native/mobile-runtime.ts` and avoid direct access to untyped `NativeModules`.

## Code sharing

The layer map, placement rules, and HarmonyOS parity list are in [Mobile platforms](../../docs/mobile-platforms.md). Before adding code:

- Shared across all three platforms: `src/` (RN app), `index.keyboard.js` and `src/keyboard/` (Android and HarmonyOS keyboard UI), `audio/codec` and `ime/cpp` (C/C++), and `packages/`.
- Per platform: `ios/` (Swift), `android/` (Kotlin), `harmony/entry/src/main/ets` (ArkTS). The ArkTS layer is a port of the Android Kotlin layer. A native behavior change on Android needs the ArkTS change in the same work, or an entry in the parity list.
- HarmonyOS-only JS: `harmony/js-stubs`, `harmony/js-polyfills`, and `metro.harmony.config.js`. Document every new stub's behavior change in the parity doc.
- Contract values (run phases, budgets, duration limits, error actions) come from `scripts/generate-native-sources.mjs`. Never hand-copy them into Swift, Kotlin, or ArkTS. `tests/contracts/harmony-projection.test.ts` enforces this for ArkTS.
- In shared RN code, branch on `IS_HARMONY` and `KEYBOARD_PLATFORM` from `src/native/platform.ts`. `Platform.OS` is `'harmony'` on HarmonyOS, not `'android'`.

## Platform differences

- The iOS keyboard receives audio through the authorized host app's background audio session.
- The Android IME records through a foreground microphone service.
- The HarmonyOS IME renders the shared RN keyboard UI through `RNApp`. A confirmed dictation records through the host app's `EntryAbility` under an AUDIO_RECORDING continuous task (`KeyboardCaptureHost`), and the IME reads the audio from the data group directory (`HostCaptureLink`). See [Mobile platforms](../../docs/mobile-platforms.md#harmonyos-keyboard-capture).
