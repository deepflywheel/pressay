import type { DisplayLocale } from '@pressay/contracts';
import { mobilePolicy } from '../services/api-client';
import { mobileRuntime } from '../native/mobile-runtime';
import { showAlert } from './AlertDialog';
import { translate } from './i18n-core';
import { showToast } from './Toast';

export function showUpdateCheckFailure(locale: DisplayLocale, retry: () => Promise<void>): void {
  showAlert(
    translate(locale, 'mobile.update.check_failed'),
    translate(locale, 'mobile.update.check_network'),
    [
      { text: translate(locale, 'mobile.update.retry'), onPress: () => void retry() },
      { text: translate(locale, '取消'), style: 'cancel' },
    ],
  );
}

export async function checkForMobileUpdate(locale: DisplayLocale): Promise<void> {
  const retry = () => checkForMobileUpdate(locale);
  try {
    const policy = await mobilePolicy.check('manual');
    if (!policy) showUpdateCheckFailure(locale, retry);
    else if (policy.status === 'supported') showToast('mobile.update.latest');
    else await mobileRuntime.openUrl(policy.downloadUrl);
  } catch {
    showUpdateCheckFailure(locale, retry);
  }
}
