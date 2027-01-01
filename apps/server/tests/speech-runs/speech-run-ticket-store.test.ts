import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import {
  createPostgresSpeechRunTicketLedger,
  SpeechTicketAlreadyContinued,
  type SpeechRunTicketLedger,
} from '../../src/data-access/speech-run-ticket.repository.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { createMemorySpeechRunTicketLedger } from '../helpers/memory-stores.js';

/**
 * Bill Exchange Record Contract: Real PostgreSQL and Routing Test cases
 * The in-process proxies run the same set of scenarios together. `advance` manipulates the proxy's clock, and adjusts the expiration time in PostgreSQL backward.
 */

let database: EmbeddedPostgresDatabase;

beforeAll(async () => {
  database = await startEmbeddedPostgres();
});

afterAll(async () => {
  await database.stop();
});

interface Harness {
  readonly ledger: SpeechRunTicketLedger;
  readonly now: () => number;
  advance(ms: number): Promise<void>;
}

async function createUser(): Promise<string> {
  const id = randomUUID();
  await database.pool.query('INSERT INTO users (id,email,created_at) VALUES ($1,$2,now())', [
    id,
    `${id}@pressay.ai`,
  ]);
  return id;
}

const backends = [
  {
    backend: 'PostgreSQL',
    create: (): Harness => ({
      ledger: createPostgresSpeechRunTicketLedger(() => database.pool),
      now: () => Date.now(),
      async advance(ms) {
        await database.pool.query(
          `UPDATE speech_run_tickets SET expires_at = expires_at - $1::int * interval '1 millisecond'`,
          [ms],
        );
      },
    }),
  },
  {
    backend: '进程内替身',
    create: (): Harness => {
      let now = 5_000_000;
      return {
        ledger: createMemorySpeechRunTicketLedger(() => now),
        now: () => now,
        async advance(ms) {
          now += ms;
        },
      };
    },
  },
];

async function prepareTicketLedger(create: () => Harness) {
  const harness = create();
  await harness.ledger.reset();
  const userId = await createUser();
  const record = (ticket: string, credentialSingleUse: boolean) =>
    harness.ledger.record({
      ticket,
      userId,
      expiresAt: harness.now() + 600_000,
      credentialSingleUse,
    });
  return { harness, userId, record };
}

it.each(backends)('$backend 兑换即作废：同一票据只兑换成功一次', async ({ create }) => {
  const { harness, record } = await prepareTicketLedger(create);
  await record('ticket-a', true);

  expect(await harness.ledger.isRedeemable('ticket-a')).toBe(true);
  expect(await harness.ledger.redeem('ticket-a')).toBe(true);
  expect(await harness.ledger.redeem('ticket-a')).toBe(false);
  expect(await harness.ledger.isRedeemable('ticket-a')).toBe(false);
  expect(await harness.ledger.redeem('never-issued')).toBe(false);
});

it.each(backends)(
  '[speech-run-ticket.live-credentials-shared] $backend 单次凭据兑换即释放名额，可复用凭据持有到过期',
  async ({ create }) => {
    const { harness, record, userId } = await prepareTicketLedger(create);
    await record('single', true);
    await record('reusable', false);

    expect(await harness.ledger.countLive(userId)).toBe(2);
    await harness.ledger.redeem('single');
    await harness.ledger.redeem('reusable');

    expect(await harness.ledger.countLive(userId)).toBe(1);

    await harness.advance(600_001);

    expect(await harness.ledger.countLive(userId)).toBe(0);
  },
);

it.each(backends)(
  '[speech-run-ticket.superseded-counted-separately] $backend 同槽替换只动未兑换、未过期、未被替换的行；被替换的另行计数且仍可兑换',
  async ({ create }) => {
    const { harness, record, userId } = await prepareTicketLedger(create);
    const slot = (ticket: string, warmSlot: string, credentialSingleUse = true) =>
      harness.ledger.record({
        ticket,
        userId,
        expiresAt: harness.now() + 600_000,
        credentialSingleUse,
        warmSlot,
      });
    await slot('app-old', 'slot-app');
    await slot('app-redeemed', 'slot-app');
    await slot('ime', 'slot-ime');
    await record('cold', true);
    await harness.ledger.redeem('app-redeemed');

    expect(await harness.ledger.countReplaceable(userId, 'slot-app')).toBe(1);
    expect(await harness.ledger.supersede(userId, 'slot-app')).toBe(1);
    // Replace the line without any actions; other slots, cold issuance, and already redeemed lines remain unaffected.
    expect(await harness.ledger.supersede(userId, 'slot-app')).toBe(0);
    expect(await harness.ledger.countReplaceable(userId, 'slot-app')).toBe(0);
    expect(await harness.ledger.countLive(userId)).toBe(2);
    expect(await harness.ledger.countSuperseded(userId)).toBe(1);
    // The replacement does not affect the redemption; a single credential redemption is no longer a cost.
    expect(await harness.ledger.redeem('app-old')).toBe(true);
    expect(await harness.ledger.countSuperseded(userId)).toBe(0);

    await slot('app-new', 'slot-app', false);

    expect(await harness.ledger.supersede(userId, 'slot-app')).toBe(1);
    expect(await harness.ledger.countSuperseded(userId)).toBe(1);

    await harness.advance(600_001);

    expect(await harness.ledger.countSuperseded(userId)).toBe(0);
    expect(await harness.ledger.supersede(userId, 'slot-ime')).toBe(0);
  },
);

it.each(backends)(
  '[speech-run-ticket.continued-once] $backend 一张票据只能被接续一次，签发前可先查是否已接续',
  async ({ create }) => {
    const { harness, record, userId } = await prepareTicketLedger(create);
    const continued = (ticket: string) =>
      harness.ledger.record({
        ticket,
        userId,
        expiresAt: harness.now() + 600_000,
        credentialSingleUse: true,
        continuationFrom: 'root',
      });
    await record('root', true);

    expect(await harness.ledger.isContinued('root')).toBe(false);

    await continued('next');

    expect(await harness.ledger.isContinued('root')).toBe(true);
    expect(await harness.ledger.isContinued('next')).toBe(false);
    await expect(continued('fork')).rejects.toBeInstanceOf(SpeechTicketAlreadyContinued);
  },
);

it.each(backends)('$backend 过期票据不可兑换，清扫后删除', async ({ create }) => {
  const { harness, record, userId } = await prepareTicketLedger(create);
  await record('stale', false);
  await harness.advance(600_001);

  expect(await harness.ledger.isRedeemable('stale')).toBe(false);
  expect(await harness.ledger.redeem('stale')).toBe(false);

  await harness.ledger.sweep();

  expect(await harness.ledger.countLive(userId)).toBe(0);
});

describe('票据兑换记录：PostgreSQL 跨实例语义', () => {
  beforeEach(async () => {
    await database.pool.query('DELETE FROM speech_run_tickets');
  });

  it('[speech-run-ticket.redeem-once] 两个实例并发兑换同一票据只有一次成功，票据不以明文落库', async () => {
    const userId = await createUser();
    const instances = [
      createPostgresSpeechRunTicketLedger(() => database.pool),
      createPostgresSpeechRunTicketLedger(() => database.pool),
    ];
    await instances[0]!.record({
      ticket: 'v1.ticket-secret',
      userId,
      expiresAt: Date.now() + 600_000,
      credentialSingleUse: true,
    });
    const rows = await database.pool.query<{ ticket_hash: string }>(
      'SELECT ticket_hash FROM speech_run_tickets',
    );

    expect(rows.rows[0]!.ticket_hash).not.toContain('ticket-secret');

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) => instances[index % 2]!.redeem('v1.ticket-secret')),
    );

    expect(results.filter(Boolean)).toHaveLength(1);

    const after = await database.pool.query<{ redeemed_at: Date | null }>(
      'SELECT redeemed_at FROM speech_run_tickets',
    );

    expect(after.rows[0]!.redeemed_at).not.toBeNull();
  });
});

it('[speech-run-ticket.reserve-shared] serializes concurrent claims on two instances, separates files and fences stale issuers', async () => {
  const userId = await createUser();
  const first = createPostgresSpeechRunTicketLedger(() => database.pool);
  const second = createPostgresSpeechRunTicketLedger(() => database.pool);
  const request = { userId, file: false, scope: 'session-a' };
  const [a, b] = await Promise.all([first.reserve(request), second.reserve(request)]);
  expect([a.kind, b.kind].sort()).toEqual(['reserved', 'wait']);
  const lease = a.kind === 'reserved' ? a : b;
  if (lease.kind !== 'reserved') throw Error('Missing lease');
  const expiresAt = Date.now() + 120000;
  const credential = { id: 'grant-a', scope: request.scope, sealed: 'opaque', expiresAt };
  await first.record({
    reservation: lease.reservation,
    userId,
    ticket: 'primary',
    credentialSingleUse: false,
    grantId: credential.id,
    credential,
    expiresAt,
  });
  expect(await second.preparedUntil(userId, request.scope)).toBe(expiresAt);
  const claims = await Promise.all(Array.from({ length: 10 }, () => second.reserve(request)));
  expect(claims.filter((c) => c.kind === 'limited')).toHaveLength(3);
  for (const claim of claims)
    if (claim.kind === 'reserved') expect(claim.credential).toEqual(credential);
  expect(await first.countLive(userId)).toBe(1);
  const file = await first.reserve({ userId, file: true });
  if (file.kind !== 'reserved') throw Error('File capacity incorrectly blocked');
  await first.release(file.reservation);
  await expect(
    second.record({
      reservation: file.reservation,
      file: true,
      userId,
      ticket: 'late',
      credentialSingleUse: true,
      expiresAt,
    }),
  ).rejects.toThrow('expired');
  expect(await first.isRedeemable('late')).toBe(false);
});

it('[speech-run-ticket.handshake-budget] shares burst and active limits across instances without burning rejected tickets', async () => {
  const userId = await createUser();
  const first = createPostgresSpeechRunTicketLedger(() => database.pool);
  const second = createPostgresSpeechRunTicketLedger(() => database.pool);
  const budget = { userId, root: 'r', instanceAvailable: () => true };
  for (let i = 0; i < 13; i++)
    await first.record({
      ticket: 'active-' + i,
      userId,
      credentialSingleUse: true,
      expiresAt: Date.now() + 60000,
    });
  for (let i = 0; i < 4; i++)
    expect(await first.redeem('active-' + i, { ...budget, root: String(i) })).toBe(true);
  await expect(second.redeem('active-4', budget)).rejects.toMatchObject({ resource: 'active' });
  await first.close('active-1');
  for (let i = 4; i < 12; i++) expect(await second.redeem('active-' + i, budget)).toBe(true);
  await expect(first.redeem('active-12', budget)).rejects.toMatchObject({ resource: 'account' });
  expect(await second.isRedeemable('active-12')).toBe(true);
  await database.pool.query(
    "UPDATE speech_run_tickets SET budget_until=budget_until-interval '1 second' WHERE user_id=$1",
    [userId],
  );
  expect(await first.redeem('active-12', budget)).toBe(true);
});
