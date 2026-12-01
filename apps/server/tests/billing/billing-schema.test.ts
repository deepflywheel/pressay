import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contractBillingTableNames } from '../../src/platform/db/billing-transaction-migrations.js';
import { PENDING_CONTRACTIONS } from '../../src/platform/db/contractions.js';
import { checkMigrationSafety } from '../../src/platform/db/migration-safety.js';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';

let database: EmbeddedPostgresDatabase;
let pool: Pool;
const now = '2026-11-01T00:00:00.000Z';
const end = '2026-12-01T00:00:00.000Z';

beforeAll(async () => {
  database = await startEmbeddedPostgres();
  pool = database.pool;
});
afterAll(async () => {
  await database?.stop();
});

async function insert(
  table: string,
  values: Record<string, unknown>,
  db: Pool = pool,
): Promise<string> {
  const id = randomUUID();
  const fields = { id, ...values };
  await db.query(
    `INSERT INTO ${table} (${Object.keys(fields).join(', ')}) VALUES (${Object.keys(fields)
      .map((_, i) => `$${i + 1}`)
      .join(', ')})`,
    Object.values(fields),
  );
  return id;
}

async function account(userId: string | null = null, db: Pool = pool): Promise<string> {
  return insert(
    'billing_accounts',
    {
      user_id: userId,
      detached_at: userId === null ? now : null,
      realm: 'global',
      provider: 'stripe',
      environment: 'sandbox',
      provider_account_id: 'acct_test',
      created_at: now,
      updated_at: now,
    },
    db,
  );
}

async function order(accountId: string, status = 'pending', db: Pool = pool): Promise<string> {
  return insert(
    'billing_orders',
    {
      billing_account_id: accountId,
      provider: 'stripe',
      environment: 'sandbox',
      provider_account_id: 'acct_test',
      request_id: randomUUID(),
      request_digest: 'digest',
      kind: 'initial',
      product_id: 'pressay_pro',
      offer_id: 'pro-month',
      plan: 'pro',
      interval: 'month',
      amount_minor: 1500,
      currency: 'USD',
      purchase_mode: 'subscription',
      provider_product_id: 'prod_test',
      provider_price_id: 'price_test',
      seller_entity: 'deepflywheel_hk',
      tax_category: 'ai_service_with_downloadable_component',
      tax_registration: 'unknown',
      terms_version: 'v1',
      refund_policy_version: 'v1',
      acceptance_locale: 'en-US',
      accepted_at: now,
      status,
      created_at: now,
      updated_at: now,
    },
    db,
  );
}

async function subscription(
  accountId: string,
  orderId: string,
  status = 'active',
): Promise<string> {
  return insert('billing_subscriptions', {
    billing_account_id: accountId,
    provider: 'stripe',
    environment: 'sandbox',
    provider_account_id: 'acct_test',
    initial_order_id: orderId,
    provider_subscription_id: `sub_${randomUUID()}`,
    provider_item_id: `si_${randomUUID()}`,
    offer_id: 'pro-month',
    provider_price_id: 'price_test',
    status,
    period_starts_at: now,
    period_ends_at: end,
    observed_at: now,
    created_at: now,
    updated_at: now,
  });
}

async function checkout(orderId: string, status = 'open'): Promise<string> {
  return insert('billing_checkout_attempts', {
    environment: 'sandbox',
    provider_account_id: 'acct_test',
    order_id: orderId,
    status,
    provider_idempotency_key: randomUUID(),
    expires_at: end,
    created_at: now,
    updated_at: now,
  });
}

describe('Billing 真实 PostgreSQL 约束', () => {
  it('billing-db-pending-guard: 并发首购最多保留一个 pending initial，历史订单可并存', async () => {
    const id = await account();
    const attempts = await Promise.allSettled([order(id), order(id)]);
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1);

    await order(id, 'expired');
    expect(
      (await pool.query('SELECT id FROM billing_orders WHERE billing_account_id = $1', [id]))
        .rowCount,
    ).toBe(2);
  });

  it('[billing.checkout-open-unique] billing-db-checkout-guard: 同订单最多一个 open，失效历史保留', async () => {
    const orderId = await order(await account());
    const attempts = await Promise.allSettled([checkout(orderId), checkout(orderId)]);
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);

    await checkout(orderId, 'expired');
    const first = await pool.query<{ id: string }>(
      'SELECT id FROM billing_checkout_attempts WHERE order_id = $1 AND status = $2',
      [orderId, 'open'],
    );
    await pool.query("UPDATE billing_checkout_attempts SET status = 'expired' WHERE id = $1", [
      first.rows[0]!.id,
    ]);
    await checkout(orderId);
    expect(
      (await pool.query('SELECT id FROM billing_checkout_attempts WHERE order_id = $1', [orderId]))
        .rowCount,
    ).toBe(3);
  });

  it.each(['incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused'])(
    '[billing.db-blocking-guard] 现有订阅为 %s 时拒绝第二份订阅，取消后允许创建',
    async (status) => {
      const accountId = await account();
      const firstOrder = await order(accountId, 'paid');
      const firstSubscription = await subscription(accountId, firstOrder, status);
      const secondOrder = await order(accountId, 'paid');

      await expect(subscription(accountId, secondOrder, 'active')).rejects.toMatchObject({
        code: '23505',
      });

      await pool.query("UPDATE billing_subscriptions SET status = 'cancelled' WHERE id = $1", [
        firstSubscription,
      ]);

      await expect(subscription(accountId, secondOrder, 'active')).resolves.toEqual(
        expect.any(String),
      );
    },
  );

  it('billing-db-command-guard: 同订阅处理命令互斥，闭合循环引用且禁止悬空引用', async () => {
    const accountId = await account();
    const orderId = await order(accountId, 'paid');
    const subscriptionId = await subscription(accountId, orderId);
    await pool.query('UPDATE billing_orders SET subscription_id = $1 WHERE id = $2', [
      subscriptionId,
      orderId,
    ]);
    const command = () =>
      insert('billing_commands', {
        billing_account_id: accountId,
        subscription_id: subscriptionId,
        request_id: randomUUID(),
        request_digest: 'digest',
        action: 'cancel_at_period_end',
        expected_revision: 0,
        state: 'processing',
        provider_idempotency_key: randomUUID(),
        created_at: now,
        updated_at: now,
      });

    const first = await command();
    await expect(command()).rejects.toMatchObject({ code: '23505' });

    await pool.query('UPDATE billing_subscriptions SET processing_command_id = $1 WHERE id = $2', [
      first,
      subscriptionId,
    ]);
    await expect(
      pool.query('DELETE FROM billing_commands WHERE id = $1', [first]),
    ).rejects.toMatchObject({ code: '23001' });
    await expect(
      pool.query('UPDATE billing_subscriptions SET scheduled_command_id = $1 WHERE id = $2', [
        randomUUID(),
        subscriptionId,
      ]),
    ).rejects.toMatchObject({ code: '23503' });

    await pool.query("UPDATE billing_commands SET state = 'confirmed' WHERE id = $1", [first]);
    await command();
  });

  it('[billing.metrics-detached] billing-db-detachment: 删除身份必须同时解除关联，财务和匿名累计不随用户删除', async () => {
    const userId = await insert('users', { email: `${randomUUID()}@example.com`, created_at: now });
    const accountId = await account(userId);
    await pool.query('UPDATE billing_accounts SET monthly_pro_counted = true WHERE id = $1', [
      accountId,
    ]);
    await pool.query(
      "INSERT INTO billing_metrics (environment, monthly_pro_users_total, updated_at) VALUES ('sandbox', 1, $1) ON CONFLICT (environment) DO UPDATE SET monthly_pro_users_total = 1",
      [now],
    );
    await expect(pool.query('DELETE FROM users WHERE id = $1', [userId])).rejects.toMatchObject({
      code: '23514',
    });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'UPDATE billing_accounts SET user_id = NULL, detached_at = $1 WHERE id = $2',
        [now, accountId],
      );
      await client.query('DELETE FROM users WHERE id = $1', [userId]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    expect(
      (
        await pool.query(
          'SELECT user_id, monthly_pro_counted FROM billing_accounts WHERE id = $1',
          [accountId],
        )
      ).rows,
    ).toEqual([{ user_id: null, monthly_pro_counted: true }]);
    expect(
      (
        await pool.query(
          "SELECT monthly_pro_users_total FROM billing_metrics WHERE environment = 'sandbox'",
        )
      ).rows,
    ).toEqual([{ monthly_pro_users_total: '1' }]);
    await expect(
      pool.query(
        "UPDATE billing_metrics SET monthly_pro_users_total = -1 WHERE environment = 'sandbox'",
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

it('billing-db-additive-migration: 从最新 main 升级保留原账户数据，重跑不重复建表', async () => {
  const old = await startEmbeddedPostgres({ migrate: false });
  try {
    await runPostgresMigrations(
      old.pool,
      POSTGRES_MIGRATIONS.filter((migration) => migration.id < '0074_pressay_billing'),
    );
    const id = randomUUID();

    await old.pool.query('INSERT INTO users (id, email, created_at) VALUES ($1, $2, $3)', [
      id,
      `${id}@example.com`,
      now,
    ]);
    expect(await runPostgresMigrations(old.pool)).toEqual(
      POSTGRES_MIGRATIONS.filter((migration) => migration.id >= '0074_pressay_billing').map(
        (migration) => migration.id,
      ),
    );
    expect(await runPostgresMigrations(old.pool)).toEqual([]);
    expect((await old.pool.query('SELECT id FROM users WHERE id = $1', [id])).rows).toEqual([
      { id },
    ]);
  } finally {
    await old.stop();
  }
});

it('[billing.store-stripe-writer-upgrade] 商店迁移回填旧授权键，旧 Stripe writer 不传新字段仍可履约', async () => {
  const old = await startEmbeddedPostgres({ migrate: false });
  try {
    await runPostgresMigrations(
      old.pool,
      POSTGRES_MIGRATIONS.filter((migration) => migration.id < '0075_store_billing'),
    );
    const accountId = await account(null, old.pool);
    const legacyGrant = async (): Promise<{ grantId: string; paymentId: string }> => {
      const orderId = await order(accountId, 'paid', old.pool);
      const paymentId = await insert(
        'billing_payments',
        {
          billing_account_id: accountId,
          provider: 'stripe',
          environment: 'sandbox',
          provider_account_id: 'acct_test',
          order_id: orderId,
          provider_invoice_id: `in_${randomUUID()}`,
          provider_payment_intent_id: `pi_${randomUUID()}`,
          provider_charge_id: `ch_${randomUUID()}`,
          method: 'card',
          amount_minor: 1500,
          currency: 'USD',
          paid_at: now,
          created_at: now,
          updated_at: now,
        },
        old.pool,
      );
      const grantId = await insert(
        'billing_grants',
        {
          billing_account_id: accountId,
          order_id: orderId,
          payment_id: paymentId,
          provider: 'stripe',
          seller_entity: 'deepflywheel_hk',
          plan: 'pro',
          starts_at: now,
          ends_at: end,
          created_at: now,
        },
        old.pool,
      );
      return { grantId, paymentId };
    };
    const prior = await legacyGrant();
    const priorRow = (
      await old.pool.query('SELECT * FROM billing_grants WHERE id=$1', [prior.grantId])
    ).rows[0];

    await runPostgresMigrations(old.pool);
    expect(
      (await old.pool.query('SELECT * FROM billing_grants WHERE id=$1', [prior.grantId])).rows[0],
    ).toEqual({
      ...priorRow,
      transaction_id: prior.paymentId,
      basis: 'payment',
      source_key: `stripe:payment:${prior.paymentId}`,
      store_transaction_id: null,
    });

    const next = await legacyGrant();
    expect(
      (
        await old.pool.query('SELECT basis, source_key FROM billing_grants WHERE id=$1', [
          next.grantId,
        ])
      ).rows,
    ).toEqual([{ basis: 'payment', source_key: `stripe:payment:${next.paymentId}` }]);
    await expect(
      old.pool.query('UPDATE billing_grants SET source_key=$1 WHERE id=$2', [
        `stripe:payment:${prior.paymentId}`,
        next.grantId,
      ]),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      old.pool.query("UPDATE billing_grants SET source_key='' WHERE id=$1", [next.grantId]),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await runPostgresMigrations(old.pool)).toEqual([]);
    expect((await old.pool.query('SELECT count(*) n FROM billing_grants')).rows[0].n).toBe('2');
  } finally {
    await old.stop();
  }
});

it('交易模型回填历史续费，滚动升级与最终改名保留原交易、订单和外键', async () => {
  const old = await startEmbeddedPostgres({ migrate: false });
  const db = old.pool;
  try {
    await runPostgresMigrations(
      db,
      POSTGRES_MIGRATIONS.filter((m) => m.id < '0096'),
    );
    const accountId = await account(null, db);
    const initial = await order(accountId, 'paid', db);
    const renewal = await order(accountId, 'paid', db);
    const sub = await insert(
      'billing_subscriptions',
      {
        billing_account_id: accountId,
        provider: 'stripe',
        environment: 'sandbox',
        provider_account_id: 'acct_test',
        initial_order_id: initial,
        provider_subscription_id: 'sub_history',
        provider_item_id: 'si_history',
        offer_id: 'pro-month',
        provider_price_id: 'price_test',
        status: 'active',
        period_starts_at: now,
        period_ends_at: end,
        observed_at: now,
        created_at: now,
        updated_at: now,
      },
      db,
    );
    await db.query(
      "UPDATE billing_orders SET kind='renewal',request_id=NULL,subscription_id=$1 WHERE id=$2",
      [sub, renewal],
    );
    const transaction = await insert(
      'billing_payments',
      {
        billing_account_id: accountId,
        provider: 'stripe',
        environment: 'sandbox',
        provider_account_id: 'acct_test',
        order_id: renewal,
        provider_invoice_id: 'in_history',
        provider_payment_intent_id: 'pi_history',
        provider_charge_id: 'ch_history',
        method: 'card',
        amount_minor: 1650,
        currency: 'USD',
        paid_at: now,
        created_at: now,
        updated_at: now,
      },
      db,
    );
    const storeOrder = await insert(
      'billing_store_purchases',
      {
        billing_account_id: accountId,
        provider: 'apple',
        environment: 'sandbox',
        project_id: 'rc',
        app_id: 'ios',
        request_id: randomUUID(),
        request_digest: 'digest',
        product_id: 'pro-month',
        interval: 'month',
        terms_version: 'v1',
        refund_policy_version: 'v1',
        acceptance_locale: 'en-US',
        accepted_at: now,
        state: 'prepared',
        expires_at: end,
        created_at: now,
        updated_at: now,
      },
      db,
    );
    const readTransaction = () =>
      db.query(
        'SELECT id,order_id,subscription_id,offer_id,quoted_amount_minor,amount_minor,terms_version FROM billing_transactions WHERE id=$1',
        [transaction],
      );
    await runPostgresMigrations(db);
    const snapshot = (await readTransaction()).rows;

    expect(snapshot).toEqual([
      {
        id: transaction,
        order_id: renewal,
        subscription_id: sub,
        offer_id: 'pro-month',
        quoted_amount_minor: '1500',
        amount_minor: '1650',
        terms_version: 'v1',
      },
    ]);

    await db.query("UPDATE billing_store_orders SET state='pending' WHERE id=$1", [storeOrder]);
    expect(
      (await db.query('SELECT state FROM billing_store_purchases WHERE id=$1', [storeOrder])).rows,
    ).toEqual([{ state: 'pending' }]);

    const candidate = [
      ...POSTGRES_MIGRATIONS,
      {
        id: '9999_billing_names_test',
        contract: 'billing-transaction-table-names',
        statements: contractBillingTableNames,
      },
    ];

    expect(checkMigrationSafety(candidate, PENDING_CONTRACTIONS, { version: '1.4.0' })).toEqual([]);

    await runPostgresMigrations(db, candidate);
    expect(await runPostgresMigrations(db, candidate)).toEqual([]);
    expect((await readTransaction()).rows).toEqual(snapshot);
    expect(
      (await db.query('SELECT state FROM billing_store_orders WHERE id=$1', [storeOrder])).rows,
    ).toEqual([{ state: 'pending' }]);
    expect(
      (
        await db.query(
          "SELECT relkind FROM pg_class WHERE oid IN ('billing_transactions'::regclass,'billing_store_orders'::regclass)",
        )
      ).rows,
    ).toEqual([{ relkind: 'r' }, { relkind: 'r' }]);
    await expect(
      db.query('DELETE FROM billing_orders WHERE id=$1', [renewal]),
    ).rejects.toMatchObject({ code: '23001' });
  } finally {
    await old.stop();
  }
});

it('Stripe 交易外键兼容旧写入、新写入和回滚，收缩后保留四表约束', async () => {
  const database = await startEmbeddedPostgres({ migrate: false });
  const db = database.pool;
  try {
    await runPostgresMigrations(
      db,
      POSTGRES_MIGRATIONS.filter((m) => m.id < '0098'),
    );
    const accountId = await account(null, db);
    async function makeTransaction() {
      return insert(
        'billing_transactions',
        {
          order_id: await order(accountId, 'paid', db),
          billing_account_id: accountId,
          provider: 'stripe',
          environment: 'sandbox',
          provider_account_id: 'acct_test',
          provider_invoice_id: randomUUID(),
          provider_payment_intent_id: randomUUID(),
          provider_charge_id: randomUUID(),
          method: 'card',
          amount_minor: 1500,
          currency: 'USD',
          paid_at: now,
          created_at: now,
          updated_at: now,
        },
        db,
      );
    }
    const historical = await makeTransaction();
    const oldWriter = await makeTransaction();
    const newWriter = await makeTransaction();
    const afterCutover = await makeTransaction();
    const observation = {
      environment: 'sandbox',
      provider_account_id: 'acct_test',
      amount_minor: 1500,
      observation_key: 'observation',
      observed_at: now,
      created_at: now,
      updated_at: now,
    };
    const fields = {
      billing_grants: () => ({
        billing_account_id: accountId,
        provider: 'stripe',
        seller_entity: 'deepflywheel_hk',
        plan: 'pro',
        starts_at: now,
        ends_at: end,
        created_at: now,
      }),
      billing_refunds: () => ({
        ...observation,
        provider_refund_id: randomUUID(),
        status: 'pending',
        reason: 'unclassified',
        provider_created_at: now,
      }),
      billing_disputes: () => ({
        ...observation,
        provider_dispute_id: randomUUID(),
        status: 'open',
      }),
      billing_tax_entries: () => ({
        kind: 'sale',
        source_key: randomUUID(),
        currency: 'USD',
        gross_minor: 1500,
        seller_entity: 'deepflywheel_hk',
        tax_registration: 'unknown',
        occurred_at: now,
        created_at: now,
      }),
    };
    const historicalRows = new Map<string, string>();
    for (const [table, values] of Object.entries(fields)) {
      historicalRows.set(table, await insert(table, { ...values(), payment_id: historical }, db));
    }
    await runPostgresMigrations(db);
    for (const [table, values] of Object.entries(fields)) {
      const legacy = await insert(table, { ...values(), payment_id: oldWriter }, db);
      const current = await insert(table, { ...values(), transaction_id: newWriter }, db);
      for (const [row, transaction] of [
        [historicalRows.get(table), historical],
        [legacy, oldWriter],
        [current, newWriter],
      ]) {
        expect(
          (await db.query(`SELECT payment_id,transaction_id FROM ${table} WHERE id=$1`, [row]))
            .rows,
        ).toEqual([{ payment_id: transaction, transaction_id: transaction }]);
      }
      await expect(
        insert(table, { ...values(), payment_id: historical, transaction_id: afterCutover }, db),
      ).rejects.toMatchObject({ code: '23514' });
    }
    const raced = await makeTransaction();
    for (const table of ['billing_grants', 'billing_tax_entries'] as const) {
      const results = await Promise.allSettled(
        ['payment_id', 'transaction_id'].map((column) =>
          insert(table, { ...fields[table](), source_key: randomUUID(), [column]: raced }, db),
        ),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')?.reason).toMatchObject({
        code: '23505',
      });
      expect(
        (await db.query(`SELECT payment_id FROM ${table} WHERE transaction_id=$1`, [raced])).rows,
      ).toEqual([{ payment_id: raced }]);
    }
    const refundId = historicalRows.get('billing_refunds');

    await db.query('UPDATE billing_refunds SET transaction_id=$1 WHERE id=$2', [
      newWriter,
      refundId,
    ]);
    expect(
      (await db.query('SELECT payment_id FROM billing_refunds WHERE id=$1', [refundId])).rows,
    ).toEqual([{ payment_id: newWriter }]);

    await db.query('UPDATE billing_refunds SET payment_id=$1 WHERE id=$2', [historical, refundId]);
    expect(
      (await db.query('SELECT transaction_id FROM billing_refunds WHERE id=$1', [refundId])).rows,
    ).toEqual([{ transaction_id: historical }]);

    await runPostgresMigrations(db, [
      ...POSTGRES_MIGRATIONS,
      {
        id: '9999_test_transaction_ids',
        contract: 'billing-transaction-table-names',
        statements: contractBillingTableNames,
      },
    ]);
    for (const [table, values] of Object.entries(fields)) {
      expect(
        (
          await db.query(`SELECT transaction_id FROM ${table} WHERE id=$1`, [
            historicalRows.get(table),
          ])
        ).rows,
      ).toEqual([{ transaction_id: historical }]);
      await expect(db.query(`SELECT payment_id FROM ${table}`)).rejects.toMatchObject({
        code: '42703',
      });
      await expect(
        insert(table, { ...values(), transaction_id: randomUUID() }, db),
      ).rejects.toMatchObject({ code: '23503' });
      const id = await insert(table, { ...values(), transaction_id: afterCutover }, db);
      if (table === 'billing_grants') {
        expect(
          (await db.query('SELECT source_key FROM billing_grants WHERE id=$1', [id])).rows,
        ).toEqual([{ source_key: 'stripe:payment:' + afterCutover }]);
        await expect(
          insert(
            table,
            { ...values(), source_key: randomUUID(), transaction_id: afterCutover },
            db,
          ),
        ).rejects.toMatchObject({ code: '23505', constraint: 'billing_grants_transaction_id_key' });
      } else {
        await expect(
          insert(table, { ...values(), transaction_id: null }, db),
        ).rejects.toMatchObject({ code: '23502' });
      }
      if (table === 'billing_tax_entries') {
        await expect(
          insert(table, { ...values(), transaction_id: afterCutover }, db),
        ).rejects.toMatchObject({
          code: '23505',
          constraint: 'billing_tax_entries_transaction_sale_idx',
        });
      }
    }
  } finally {
    await database.stop();
  }
});
