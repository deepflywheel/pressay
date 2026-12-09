/**
 * Common events between the input method process and the main app (they run in separate processes on HarmonyOS).
 * Published with `bundleName` set to our own bundle and subscribed with `publisherBundleName`, so they never leave
 * Pressay.
 */

/** The keyboard wrote a run into one of Pressay's own fields; `data` is the run mode (dictation / translation /
 * command). The onboarding practice pages advance on it (Android `PressayKeyboardRunInserted`). */
export const KEYBOARD_RUN_INSERTED_EVENT = 'com.deepflywheel.pressay.event.KEYBOARD_RUN_INSERTED';

/** The keyboard appended a row to its history log; no data. The main app rereads it while in front (Android
 * `PressayKeyboardHistoryChanged`): without it, rows written while Pressay stays in front, such as the onboarding
 * practice, only show up after a trip to the background. */
export const KEYBOARD_HISTORY_CHANGED_EVENT =
  'com.deepflywheel.pressay.event.KEYBOARD_HISTORY_CHANGED';
