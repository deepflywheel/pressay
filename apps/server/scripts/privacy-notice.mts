import { parseArgs } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import { PRIVACY_VERSION } from '@pressay/contracts';
import { z } from 'zod';
import { getServerEnv } from '../src/config/env.js';
import { closeDatabase } from '../src/platform/db/database.js';
import { privacyNoticeRecipients } from '../src/data-access/privacy-notice.repository.js';
import { DICTIONARY_NOTICE_VERSION } from '../src/integrations/email/privacy-notice.js';

import { deliverPrivacyNoticeOnce } from '../src/modules/auth/privacy-notice.js';

// Operator-only. One page per invocation; preview is the default and has no mail side effects.
const { values } = parseArgs({
  options: { before: { type: 'string' }, after: { type: 'string' }, deliver: { type: 'string' } },
});
const before = new Date(z.string().datetime().parse(values.before));
const after = z.string().uuid().optional().parse(values.after) ?? null;
const env = getServerEnv();
const store = env.mailIdempotencyDatabaseUrl;
const sending = values.deliver !== undefined;
if (
  before.getTime() > Date.now() ||
  PRIVACY_VERSION !== DICTIONARY_NOTICE_VERSION ||
  (sending && (values.deliver !== DICTIONARY_NOTICE_VERSION || !env.isProduction || !store))
) {
  throw new Error('Check the publication time, policy revision and production mail configuration.');
}
let accepted = 0;
let cursor = after;
try {
  const page = await privacyNoticeRecipients(before, after, [...env.reviewAccounts.keys()]);
  for (const user of page) {
    if (sending && store && (await deliverPrivacyNoticeOnce(user, store))) {
      accepted++;
      await pause(1000);
    }
    cursor = user.id;
  }
  console.log(
    JSON.stringify({
      preview: !sending,
      count: page.length,
      accepted,
      after: cursor,
      finished: page.length < 100,
    }),
  );
} catch {
  console.error(
    JSON.stringify({
      accepted,
      after: cursor,
      error: 'Stopped. Reconcile the next delivery before resuming.',
    }),
  );
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
