import { getServerEnv } from '../src/config/env.js';
import { closeDatabase } from '../src/platform/db/database.js';
import { configureBilling, executeBillingOperation } from '../src/modules/billing/index.js';
// Input JSON is read from stdin; operator session tokens only come from the environment, never argv or logs.
const token = process.env['PRESSAY_BILLING_OPERATOR_TOKEN'];
if (!token) throw new Error('Missing authenticated operator session');
try {
  configureBilling(getServerEnv().billing);
  const result = await executeBillingOperation(JSON.parse(await readInput()), token);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch {
  process.stderr.write(
    'Billing operation rejected or failed. Inspect the audited operation and retry the same business object.\n',
  );
  process.exitCode = 1;
} finally {
  await closeDatabase();
}

async function readInput(): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += value.length;
    if (bytes > 65536) throw new Error('Input too large');
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
