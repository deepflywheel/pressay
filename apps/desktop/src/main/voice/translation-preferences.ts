import { accountStore } from '../account/account-store.js';
import { authStore } from '../account/auth-store.js';

/** The recording entry only waits for local atomic writes; choose independent saving to prevent blocking the recording with network resending. */
export function saveTranslationPreferences(language: string, initialize = false): void {
  if (!authStore.isSignedIn || !accountStore.get()) throw new Error('账户缓存不可用');
  const previous = accountStore.preferences().translationLanguages;
  if (!previous.includes(language) && !(initialize && previous.length === 0))
    throw new Error('翻译目标已移除');
  accountStore.applyLocalPatch({
    ...(initialize && previous.length === 0 ? { translationLanguages: [language] } : {}),
    lastTranslationLanguage: language,
  });
  void authStore.flushPendingPreferences();
}
