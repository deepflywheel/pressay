import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { getServerEnv } from '../src/config/env.js';
import { getPool, closeDatabase } from '../src/platform/db/database.js';
import { readPaidEntitlement } from '../src/data-access/paid-entitlement.repository.js';

/** Read-only collection before and after real-machine operation using the same test account; no sessions are created, no verification or modification of accounts is performed. */
async function run(): Promise<void> {
  const args = process.argv.slice(2);
  assert.equal(args.length, 4, '使用 --email <测试邮箱> --output <证据文件>');
  assert.equal(args[0], '--email');
  assert.equal(args[2], '--output');
  const email = args[1]!;
  assert(email.includes('@'));
  const output = resolve(args[3]!);
  const evidenceRoot = resolve(import.meta.dirname, '../../../artifacts/billing-tests');
  assert(output.startsWith(evidenceRoot + sep), '证据只能进入产品 billing-tests 产物目录');
  const env = getServerEnv();
  assert.notEqual(env.NODE_ENV, 'production');
  assert.equal(env.billing.realm, 'global');
  assert.equal(env.billing.environment, 'sandbox', '仅观察已绑定 Sandbox 的开发数据库');
  const client = await getPool().connect();
  try {
    await client.query('BEGIN READ ONLY');
    const users = await client.query<{ id: string }>('SELECT id FROM users WHERE email=$1', [
      email,
    ]);
    assert.equal(users.rowCount, 1, '测试账户必须已通过正常登录创建');
    const userId = users.rows[0]!.id;
    const accounts = await client.query<{ id: string; environment: string }>(
      'SELECT id,environment FROM billing_accounts WHERE user_id=$1',
      [userId],
    );
    assert(accounts.rows.every((row) => row.environment === 'sandbox'));
    const ids = accounts.rows.map((row) => row.id);
    const subscriptions = await client.query(
      `SELECT provider,status,auto_renews,period_starts_at,period_ends_at,access_expires_at
       FROM billing_store_subscriptions WHERE billing_account_id=ANY($1::uuid[]) ORDER BY provider,created_at`,
      [ids],
    );
    const stripeSubscriptions = await client.query(
      `SELECT status,cancel_at_period_end,period_starts_at,period_ends_at
       FROM billing_subscriptions WHERE billing_account_id=ANY($1::uuid[]) ORDER BY created_at`,
      [ids],
    );
    const transactions = await client.query(
      `SELECT provider,provider_transaction_id,interval,starts_at,ends_at
       FROM billing_store_transactions WHERE billing_account_id=ANY($1::uuid[]) ORDER BY created_at`,
      [ids],
    );
    const grants = await client.query(
      'SELECT id,provider,basis,starts_at,ends_at FROM billing_grants WHERE billing_account_id=ANY($1::uuid[]) ORDER BY created_at',
      [ids],
    );
    const tasks = await client.query(
      'SELECT kind,state,last_error FROM billing_tasks WHERE target_id=ANY($1::uuid[]) ORDER BY created_at',
      [ids],
    );
    await client.query('COMMIT');
    const snapshot = {
      result: 'observed',
      capturedAt: new Date().toISOString(),
      userId,
      environment: 'sandbox',
      entitlement: await readPaidEntitlement(userId),
      subscriptions: subscriptions.rows,
      stripeSubscriptions: stripeSubscriptions.rows,
      transactions: transactions.rows,
      grants: grants.rows,
      tasks: tasks.rows,
    };
    await writeFile(output, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600 });
    process.stdout.write(
      `${JSON.stringify({
        result: 'observed',
        output,
        userId,
        entitlement: snapshot.entitlement,
        transactions: transactions.rowCount,
        grants: grants.rowCount,
      })}\n`,
    );
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await closeDatabase();
  }
}

run().catch(() => {
  process.stderr.write('真机测试账户只读采集失败；未修改账户、交易或权益。\n');
  process.exitCode = 1;
});
