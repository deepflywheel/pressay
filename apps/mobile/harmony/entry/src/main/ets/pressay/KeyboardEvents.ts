/**
 * Common events between the input method process and the main app (they run in separate processes on HarmonyOS).
 * Published with `bundleName` set to our own bundle and subscribed with `publisherBundleName`, so they never leave
 * Pressay.
 */

/** The keyboard wrote a run into one of Pressay's own fields; `data` is the run mode (dictation / translation /
 * command). The onboarding practice pages advance on it (Android `PressayKeyboardRunInserted`). */
export const KEYBOARD_RUN_INSERTED_EVENT = 'com.deepflywheel.pressay.event.KEYBOARD_RUN_INSERTED';
