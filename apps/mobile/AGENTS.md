# Pressay Mobile

Applies to the React Native host app, the iOS Keyboard Extension, and the Android IME.

## Responsibilities

- The host app owns sign-in, onboarding, history, dictionary, settings, and background voice orchestration.
- The keyboard collects context, triggers recording, and delivers text.
- Route native calls from React Native screens through `src/native/mobile-runtime.ts` and avoid direct access to untyped `NativeModules`.

## Platform differences

- The iOS keyboard receives audio through the authorized host app's background audio session.
- The Android IME records through a foreground microphone service.
