import type { DisplayLocale } from '@pressay/contracts';
import {
  claimPrivacyNotice,
  markPrivacyNoticeAccepted,
} from '../../data-access/privacy-notice.repository.js';
import {
  DICTIONARY_NOTICE_VERSION,
  sendPrivacyNotice,
} from '../../integrations/email/privacy-notice.js';

export async function deliverPrivacyNoticeOnce(
  user: { id: string; email: string; locale: DisplayLocale },
  store: string,
) {
  if (!(await claimPrivacyNotice(user, DICTIONARY_NOTICE_VERSION))) return false;
  await sendPrivacyNotice(user, store);
  await markPrivacyNoticeAccepted(user.id, DICTIONARY_NOTICE_VERSION);
  return true;
}
