import { createHash, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { __setPoolForTests, withTransaction } from '../../src/platform/db/database.js';

import { PENDING_CONTRACTIONS } from '../../src/platform/db/contractions.js';
import { checkMigrationSafety } from '../../src/platform/db/migration-safety.js';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
import {
  accountView,
  claimTasks,
  createCommand,
  finishTask,
  hasBillingDeletionIntent,
  recordBillingDeletionIntent,
  saveSubscription,
} from '../../src/modules/billing/repository.js';
import { prepareBillingAccountDeletionByAccount } from '../../src/modules/billing/service.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import { createAuthService } from '../../src/modules/auth/service.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { issueDeliveredChallengeToken } from '../helpers/issue-otp.js';
import { processBillingTask } from '../../src/modules/billing/worker.js';
import { startEmbeddedPostgres } from '../helpers/embedded-postgres.js';
import {
  billingTestConfig,
  configureBillingFixture,
  fakeProvider,
  prepareMonthlyStripePayment,
} from './fixture.js';

const candidate = POSTGRES_MIGRATIONS;
const contraction = candidate.find((m) => m.contract === 'retired-billing-commands')!;

it('[billing.deletion-rolling-compatibility] 两版共用同一条清理任务，旧摘要随命令表退役后按账户恢复', async () => {
  const db = await startEmbeddedPostgres({ migrate: false });
  const { pool } = db;
  __setPoolForTests(pool);
  configureBillingFixture();
  const prefix = `sandbox:${billingTestConfig.accountId}:`;
  async function owner() {
    const user = randomUUID();
    const account = randomUUID();
    await pool.query('INSERT INTO users(id,email,created_at) VALUES ($1,$2,now())', [
      user,
      user + '@example.com',
    ]);
    await pool.query('INSERT INTO user_preferences(user_id, updated_at) VALUES ($1, now())', [
      user,
    ]);
    await pool.query(
      `INSERT INTO billing_accounts(id,user_id,realm,provider,environment,provider_account_id,
      created_at,updated_at) VALUES ($1,$2,'global','stripe','sandbox',$3,now(),now())`,
      [account, user, billingTestConfig.accountId],
    );
    return { user, account };
  }
  async function oldWriter(account: string, confirmed = false) {
    const id = randomUUID();
    const digest = 'a'.repeat(64);
    await withTransaction(async (tx) => {
      await tx.query('UPDATE billing_accounts SET deleting=true WHERE id=$1', [account]);
      await tx.query(
        `INSERT INTO billing_commands (id,billing_account_id,request_id,request_digest,action,
        accepted_at,verification_challenge_digest,state,provider_idempotency_key,created_at,updated_at)
        VALUES ($1,$2,$3,'old-intent','delete_account',now(),$4,$5,$6,now(),now())`,
        [
          id,
          account,
          randomUUID(),
          digest,
          confirmed ? 'confirmed' : 'processing',
          `pressay:sandbox:${account}:delete`,
        ],
      );
      await tx.query(
        `INSERT INTO billing_tasks(id,kind,target_id,business_key,state,attempts,next_attempt_at,created_at,updated_at)
        VALUES ($1,'command',$2,$3,$4,2,now(),now(),now())`,
        [randomUUID(), id, prefix + 'command:' + id, confirmed ? 'complete' : 'pending'],
      );
    });
    return id;
  }
  const readAccount = async (id: string) =>
    (await pool.query('SELECT * FROM billing_accounts WHERE id=$1', [id])).rows[0];
  const digestColumns = async () =>
    (
      await pool.query(`SELECT table_name,column_name FROM information_schema.columns
       WHERE table_schema='public' AND column_name IN ('verification_challenge_digest','deletion_verification_challenge_digest')`)
    ).rows;
  const claim = async () =>
    await claimTasks(20, randomUUID(), new Date(Date.now() + 1000), new Date(Date.now() + 60_000));
  try {
    await runPostgresMigrations(
      pool,
      POSTGRES_MIGRATIONS.filter((m) => m.id < '0093_billing_account_deletion'),
    );
    const pending = await owner();
    const done = await owner();
    const pendingId = await oldWriter(pending.account);
    const doneId = await oldWriter(done.account, true);
    const doneCommand = (await pool.query('SELECT * FROM billing_commands WHERE id=$1', [doneId]))
      .rows[0];
    const oldTask = (
      await pool.query('SELECT * FROM billing_tasks WHERE target_id=$1', [pendingId])
    ).rows[0];

    await runPostgresMigrations(
      pool,
      candidate.filter((m) => m.id < contraction.id),
    );
    expect(await digestColumns()).toEqual([
      { table_name: 'billing_commands', column_name: 'verification_challenge_digest' },
    ]);
    expect(await readAccount(done.account)).toMatchObject({
      deletion_accepted_at: doneCommand.accepted_at,
      deletion_cleanup_confirmed_at: doneCommand.updated_at,
    });
    expect(await hasBillingDeletionIntent(pending.user)).toBe(true);
    expect((await readAccount(pending.account)).deletion_cleanup_confirmed_at).toBeNull();

    // The old service can still be processed after the extension migration. The new version can be obtained in the same row, with the old primary key and retry budget retained.
    const duringRollout = await owner();
    await oldWriter(duringRollout.account);
    const claims = await claim();
    expect(claims.map((t) => t.target_id).sort()).toEqual(
      [pending.account, duringRollout.account].sort(),
    );
    expect(claims.find((t) => t.id === oldTask.id)).toMatchObject({
      kind: 'delete_account',
      target_id: pending.account,
      attempts: 3,
    });

    // At schema 0111 the worker only confirmed provider cleanup. The current
    // worker also deletes the user and writes receipts introduced in 0119.
    expect(
      (await pool.query("SELECT to_regclass('account_deletion_receipts') AS receipts")).rows[0]
        .receipts,
    ).toBeNull();
    for (const task of claims) {
      expect(task.kind).toBe('delete_account');
      expect(await prepareBillingAccountDeletionByAccount(task.target_id!, task)).toBe(true);
      await finishTask(task, false);
      expect(await readAccount(task.target_id!)).toMatchObject({
        user_id: task.target_id === pending.account ? pending.user : duringRollout.user,
        deletion_cleanup_confirmed_at: expect.any(Date),
      });
    }

    expect(
      (await pool.query('SELECT state FROM billing_commands WHERE id=$1', [pendingId])).rows[0]
        .state,
    ).toBe('confirmed');

    // Rollback: The old service can verify the newly persisted credentials and complete the task.
    const fromNew = await owner();
    const verifiedToken = 'first-verified-challenge';
    await withTransaction((tx) => recordBillingDeletionIntent(fromNew.user, verifiedToken, tx));
    const first = await readAccount(fromNew.account);
    await withTransaction((tx) =>
      recordBillingDeletionIntent(fromNew.user, 'retried-challenge', tx),
    );
    const compatible = (
      await pool.query(
        `SELECT t.id AS task,c.* FROM billing_tasks t JOIN billing_commands c
      ON t.target_id=c.id WHERE t.kind='command' AND c.billing_account_id=$1`,
        [fromNew.account],
      )
    ).rows;

    expect(compatible).toHaveLength(1);
    expect(compatible[0]).toMatchObject({
      accepted_at: first.deletion_accepted_at,
      verification_challenge_digest: createHash('sha256').update(verifiedToken).digest('hex'),
    });

    await pool.query("UPDATE billing_commands SET state='confirmed',updated_at=now() WHERE id=$1", [
      compatible[0].id,
    ]);
    expect((await readAccount(fromNew.account)).deletion_cleanup_confirmed_at).toBeInstanceOf(Date);

    // Phase 2: Keep the pending tasks and leases, only change the type of physical tasks and objectives; re-implement the actual collection and cleanup on the deleted tables.
    const remaining = await owner();
    const session = await sessionRepository.create(remaining.user, 3600);
    await oldWriter(remaining.account);
    const leased = (await claim()).find((t) => t.target_id === remaining.account)!;

    expect(checkMigrationSafety(candidate, PENDING_CONTRACTIONS, { version: '1.4.0' })).toEqual([]);
    expect(await runPostgresMigrations(pool, candidate)).toEqual(
      candidate.filter((m) => m.id >= contraction.id).map((m) => m.id),
    );
    expect(await digestColumns()).toEqual([]);
    expect(
      (await pool.query("SELECT to_regclass('billing_commands') AS table_name")).rows[0].table_name,
    ).toBeNull();
    expect(
      (
        await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name='billing_subscriptions'
      AND column_name IN ('scheduled_command_id','processing_command_id')`)
      ).rows,
    ).toEqual([]);
    expect(
      (await pool.query('SELECT * FROM billing_tasks WHERE id=$1', [leased.id])).rows[0],
    ).toMatchObject({
      kind: 'delete_account',
      target_id: remaining.account,
      state: 'running',
      lease_token: leased.lease_token,
      attempts: leased.attempts,
    });
    expect(await sessionRepository.deletedWithAccount(session.token)).toBe(false);
    expect(await processBillingTask(leased)).toBe(true);
    expect(await readAccount(remaining.account)).toMatchObject({
      user_id: null,
      deletion_cleanup_confirmed_at: expect.any(Date),
    });
    expect((await pool.query('SELECT id FROM users WHERE id=$1', [remaining.user])).rowCount).toBe(
      0,
    );
    expect(await sessionRepository.deletedWithAccount(session.token)).toBe(true);

    await finishTask(leased, false);
    const fresh = await owner();
    await withTransaction((tx) =>
      recordBillingDeletionIntent(fresh.user, 'verified-after-contraction', tx),
    );
    const [task] = await claim();
    expect(task).toMatchObject({ kind: 'delete_account', target_id: fresh.account });
    expect(await processBillingTask(task!)).toBe(true);

    const confirmed = (await readAccount(fresh.account)).deletion_cleanup_confirmed_at;

    expect(confirmed).toBeInstanceOf(Date);
    expect(await processBillingTask(task!)).toBe(true);
    expect((await readAccount(fresh.account)).deletion_cleanup_confirmed_at).toEqual(confirmed);

    await finishTask(task!, false);
    expect(await runPostgresMigrations(pool, candidate)).toEqual([]);
    // The reduced version still supports regular subscriptions, protected Price checks, and a complete email cancellation interface.
    const paid = await prepareMonthlyStripePayment();
    configureBillingFixture(fakeProvider({ remote: paid.remote, payment: paid.payment }));

    expect((await accountView(paid.user, 'free')).subscription).toMatchObject({
      state: 'active',
      scheduledChange: null,
      processingChangeId: null,
    });
    await expect(saveSubscription({ ...paid.remote, priceId: 'unknown' })).rejects.toMatchObject({
      code: 'upstream_unavailable',
    });

    const user = (await userRepository.findById(paid.user))!;

    const challenge = await issueDeliveredChallengeToken(user.email);
    expect(
      await createAuthService().confirmAccountDeletion({
        account: user,
        challengeToken: challenge.challengeToken,
        emailOtpCode: challenge.code,
      }),
    ).toEqual({ ok: true, body: null });
    expect(await readAccount(paid.account.id)).toMatchObject({
      user_id: null,
      deletion_accepted_at: expect.any(Date),
      deletion_cleanup_confirmed_at: expect.any(Date),
    });
  } finally {
    __setPoolForTests(null);
    vi.unstubAllEnvs();
    await db.stop();
  }
});

it('收缩前发现旧订阅命令时回滚，保留其任务和数据', async () => {
  const db = await startEmbeddedPostgres({ migrate: 'preContraction' });
  __setPoolForTests(db.pool);
  configureBillingFixture();
  try {
    const purchase = await prepareMonthlyStripePayment();
    const command = await createCommand(purchase.user, {
      requestId: randomUUID(),
      subscriptionId: purchase.subscription.id,
      expectedRevision: 0,
      action: 'cancel_at_period_end',
    });
    await expect(runPostgresMigrations(db.pool, candidate)).rejects.toThrow(
      '旧命令或任务尚未完整迁移',
    );
    expect(
      (await db.pool.query('SELECT state FROM billing_commands WHERE id=$1', [command.id])).rows,
    ).toEqual([{ state: 'processing' }]);
    expect(
      (await db.pool.query('SELECT kind,state FROM billing_tasks WHERE target_id=$1', [command.id]))
        .rows,
    ).toEqual([{ kind: 'command', state: 'pending' }]);
  } finally {
    __setPoolForTests(null);
    vi.unstubAllEnvs();
    await db.stop();
  }
});
