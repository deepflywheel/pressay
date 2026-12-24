import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { adminService } from '../../src/modules/admin/service.js';
import { productRepository } from '../../src/data-access/product.repository.js';
import { userRepository, type UserAccount } from '../../src/data-access/user.repository.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';

let database: EmbeddedPostgresDatabase;
let pool: Pool;
let user: UserAccount;
beforeAll(async () => {
  database = await startEmbeddedPostgres();
  pool = database.pool;
  __setPoolForTests(pool);
}, 60_000);
afterAll(async () => {
  __setPoolForTests(null);
  await database?.stop();
});
beforeEach(async () => {
  await pool.query('TRUNCATE users CASCADE');
  user = await userRepository.findOrCreateByEmail('timing@pressay.ai');
});

it('取消与无声独立计数并遵循全部筛选，仅有这两类样本的版本与用户仍可选择', async () => {
  const other = await userRepository.findOrCreateByEmail('cancelled-only@pressay.ai');
  const add = async (
    name: string,
    options: {
      userId?: string;
      version?: string;
      platform?: string;
      mode?: string;
      startedAt?: string | null;
    } = {},
  ) =>
    productRepository.recordEvent(options.userId ?? user.id, {
      eventId: randomUUID(),
      name,
      mode: options.mode ?? 'dictation',
      platform: options.platform ?? 'macos',
      clientVersion: options.version ?? '2.0.0',
      startKeyPressedAt:
        options.startedAt === undefined ? '2026-10-23T00:00:00Z' : options.startedAt,
    } as Parameters<typeof productRepository.recordEvent>[1]);
  await add('run_cancelled');
  await add('run_empty');
  await add('run_empty');
  await add('run_cancelled', { userId: other.id, version: '3.0.0' });
  await add('run_empty', { platform: 'windows' });
  await add('run_cancelled', { mode: 'command' });
  await add('run_empty', { startedAt: null });
  await add('run_cancelled', { startedAt: '2026-10-22T23:59:59Z' });
  await add('run_empty', { startedAt: '2026-10-24T00:00:00Z' });
  const query = {
    timingDays: 1,
    timingVersion: '2.0.0',
    timingPlatform: 'macos',
    timingUserId: user.id,
  } as const;
  const read = (extra = {}) =>
    adminService.overview(new Date('2026-10-23T12:00:00Z'), { ...query, ...extra });

  expect(await read()).toMatchObject({
    dictationCancelledSampleCount: 1,
    dictationEmptySampleCount: 2,
    stopKeyToDeliveryMs: { sampleCount: 0, p99Ms: null },
    stopKeyToFailedMs: { sampleCount: 0 },
    timingFilters: { versions: ['3.0.0', '2.0.0'], userIds: [user.id, other.id].sort() },
  });

  const all = await read();

  expect(all.deliverySamples).toHaveLength(3);
  for (const [timingOutcome, count] of [
    ['cancelled', 1],
    ['empty', 2],
  ] as const) {
    const filtered = await read({ timingOutcome });
    expect(filtered.deliverySamples).toHaveLength(count);
    expect(filtered.deliverySamples.every((sample) => sample.outcome === timingOutcome)).toBe(true);
    expect(filtered.stopKeyToDeliveryMs).toMatchObject({ sampleCount: 0, p99Ms: null });
    expect(filtered.stopKeyToFailedMs.sampleCount).toBe(0);
    expect(filtered.dictationCancelledSampleCount).toBe(timingOutcome === 'cancelled' ? count : 0);
    expect(filtered.dictationEmptySampleCount).toBe(timingOutcome === 'empty' ? count : 0);
    for (const sample of filtered.deliverySamples) {
      expect(await productRepository.timingSample(sample.clientEventId)).toMatchObject({
        clientEventId: sample.clientEventId,
        outcome: timingOutcome,
        stopKeyToDeliveryMs: null,
        calls: null,
      });
    }
  }

  expect(await read({ timingPlatform: 'all' })).toMatchObject({
    dictationCancelledSampleCount: 1,
    dictationEmptySampleCount: 3,
  });
  expect(await read({ timingVersion: '3.0.0', timingUserId: other.id })).toMatchObject({
    dictationCancelledSampleCount: 1,
    dictationEmptySampleCount: 0,
  });
  for (const timingOutcome of ['delivered', 'failed']) {
    expect(await read({ timingOutcome })).toMatchObject({
      dictationCancelledSampleCount: 0,
      dictationEmptySampleCount: 0,
    });
  }
});

it.each([
  ['run_cancelled', 'cancelled'],
  ['run_empty', 'empty'],
  ['run_failed', 'failed'],
] as const)(
  '%s 的 ASR 尾批延迟从事件保存到筛选列表与详情，缺失值保持空',
  async (name, timingOutcome) => {
    for (const stopKeyToAsrFinishedMs of [240, null]) {
      const eventId = randomUUID();
      await productRepository.recordEvent(user.id, {
        ...(name === 'run_failed' ? { name, reason: 'network_unavailable' as const } : { name }),
        eventId,
        mode: 'dictation',
        platform: 'macos',
        clientVersion: '2.0.0',
        startKeyPressedAt: '2026-10-23T00:00:00Z',
        stopKeyToDeliveryMs: 800,
        stopKeyToAsrFinishedMs,
      });
      const overview = await adminService.overview(new Date('2026-10-23T12:00:00Z'), {
        timingDays: 1,
        timingOutcome,
      });
      expect(
        overview.deliverySamples.find((sample) => sample.clientEventId === eventId),
      ).toMatchObject({
        outcome: timingOutcome,
      });
      expect(await productRepository.timingSample(eventId)).toMatchObject({
        outcome: timingOutcome,
        stopKeyToAsrFinishedMs,
      });
      expect(overview.stopKeyToDeliveryMs).toMatchObject({ sampleCount: 0, p99Ms: null });
    }
  },
);

it('交付 P99 取实际交付样本排名，区别于 P95 与 Max，排除空计时及其他终态', async () => {
  await pool.query(
    `INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,start_key_pressed_at,created_at)
    SELECT gen_random_uuid(),$1,'run_editable_inserted','dictation',n,'2026-10-23T00:00:00Z',now() FROM generate_series(1,100) n`,
    [user.id],
  );
  for (const name of ['run_cancelled', 'run_empty', 'run_failed', 'run_editable_inserted']) {
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,start_key_pressed_at,created_at)
      VALUES ($1,$2,$3,'dictation',$4,'2026-10-23T00:00:00Z',now())`,
      [randomUUID(), user.id, name, name === 'run_editable_inserted' ? null : 99999],
    );
  }
  const result = await productRepository.timingOverview(
    new Date('2026-10-23'),
    new Date('2026-10-24'),
  );

  expect(result.stopKeyToDeliveryMs).toMatchObject({
    sampleCount: 101,
    p50Ms: 50,
    p95Ms: 95,
    p99Ms: 99,
    maxMs: 100,
  });
  expect(result.deliverySamples).toHaveLength(104);
});

it('[admin.stop-to-delivery] 所有用户按本周有效 run 聚合，排除取消、空结果、缺失与范围外样本', async () => {
  const now = new Date('2026-09-28T12:00:00Z');
  for (const key of ['stopKeyToDeliveryMs', 'stopKeyToFailedMs'] as const) {
    expect((await adminService.overview(now))[key]).toEqual({
      sampleCount: 0,
      avgMs: null,
      maxMs: null,
      minMs: null,
      ...(key === 'stopKeyToDeliveryMs'
        ? { p50Ms: null, p80Ms: null, p90Ms: null, p95Ms: null, p99Ms: null }
        : {}),
    });
  }
  const other = await userRepository.findOrCreateByEmail('other-timing@pressay.ai');
  for (const [userId, name, ms, at] of [
    [user.id, 'run_editable_inserted', 100, '2026-09-28T00:00:00Z'],
    [user.id, 'run_editable_clipboard', 200, '2026-09-28T01:00:00Z'],
    [other.id, 'run_editable_history', 300, '2026-09-28T02:00:00Z'],
    [other.id, 'run_non_editable_clipboard', 400, '2026-09-28T02:00:00Z'],
    [other.id, 'run_non_editable_history', 500, '2026-09-28T02:00:00Z'],
    [other.id, 'run_editable_failed', 600, '2026-09-28T02:00:00Z'],
    [other.id, 'run_non_editable_failed', 0, '2026-09-28T02:00:00Z'],
    [other.id, 'run_failed', 900, '2026-09-28T02:00:00Z'],
    [user.id, 'run_cancelled', 10000, '2026-09-28T01:00:00Z'],
    [user.id, 'run_empty', 10000, '2026-09-28T01:00:00Z'],
    [user.id, 'run_failed', null, '2026-09-28T01:00:00Z'],
    [user.id, 'run_failed', 10000, '2026-09-27T23:59:59Z'],
    [user.id, 'run_failed', 10000, '2026-09-28T12:00:00Z'],
  ])
    await pool.query(
      'INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,created_at,start_key_pressed_at) VALUES ($1,$2,$3,$4,$5,$6,$6)',
      [randomUUID(), userId, name, 'dictation', ms, at],
    );
  for (const name of [
    'run_editable_inserted',
    'run_editable_clipboard',
    'run_editable_history',
    'run_non_editable_clipboard',
    'run_non_editable_history',
    'run_failed',
    'run_editable_failed',
    'run_non_editable_failed',
  ]) {
    await pool.query(
      'INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,created_at,start_key_pressed_at) VALUES ($1,$2,$3,$4,$5,$6,$6)',
      [randomUUID(), user.id, name, 'command', 99999, '2026-09-28T02:00:00Z'],
    );
  }

  expect((await adminService.overview(now)).stopKeyToDeliveryMs).toEqual({
    sampleCount: 5,
    avgMs: 300,
    minMs: 100,
    maxMs: 500,
    p50Ms: 300,
    p80Ms: 400,
    p90Ms: 500,
    p95Ms: 500,
    p99Ms: 500,
  });
  expect((await adminService.overview(now)).stopKeyToFailedMs).toEqual({
    sampleCount: 4,
    avgMs: 500,
    minMs: 0,
    maxMs: 900,
  });
});

it('耗时与概览口述指标共用 UTC 周起点和查询截止时刻', async () => {
  const now = new Date('2026-10-04T16:00:00Z');
  for (const name of ['run_editable_inserted', 'run_failed']) {
    for (const at of [
      '2026-09-27T23:59:59.999Z',
      '2026-09-28T00:00:00Z',
      '2026-10-04T15:59:59.999Z',
      '2026-10-04T16:00:00Z',
      '2026-10-05T00:00:00Z',
    ]) {
      await pool.query(
        'INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,created_at,start_key_pressed_at) VALUES ($1,$2,$3,$4,$5,$6,$6)',
        [randomUUID(), user.id, name, 'dictation', 100, at],
      );
    }
  }
  const result = await adminService.overview(now);

  expect(result.dictationObservation.total).toBe(4);
  expect(result.stopKeyToDeliveryMs.sampleCount).toBe(2);
  expect(result.stopKeyToFailedMs.sampleCount).toBe(2);
  expect(result.periodEndsAt).toBe('2026-10-05T00:00:00.000Z');
});

it('[admin.dictation-observation] 口述统计覆盖所有终态且仅按本周口述计数，缺失观察不冒充未修改', async () => {
  const now = new Date('2026-09-30T12:00:00Z');

  expect((await adminService.overview(now)).dictationObservation).toEqual({
    total: 0,
    unmodified: 0,
    modified: 0,
  });
  for (const [name, mode, observation, at] of [
    ['run_editable_inserted', 'dictation', 'unmodified', '2026-09-28T00:00:00Z'],
    ['run_editable_inserted', 'dictation', 'modified', '2026-09-29T00:00:00Z'],
    ...[
      'run_editable_inserted',
      'run_editable_clipboard',
      'run_editable_history',
      'run_non_editable_clipboard',
      'run_non_editable_history',
      'run_editable_failed',
      'run_non_editable_failed',
      'run_failed',
      'run_cancelled',
      'run_empty',
    ].map((name) => [name, 'dictation', null, '2026-09-29T00:00:00Z']),
    ['run_editable_inserted', 'command', null, '2026-09-29T00:00:00Z'],
    ['run_editable_inserted', null, null, '2026-09-29T00:00:00Z'],
    ['run_editable_inserted', 'dictation', 'modified', '2026-09-27T23:59:59Z'],
    ['run_editable_inserted', 'dictation', 'modified', now.toISOString()],
  ])
    await pool.query(
      'INSERT INTO client_events (id,user_id,name,mode,dictation_observation,created_at,start_key_pressed_at) VALUES ($1,$2,$3,$4,$5,$6,$6)',
      [randomUUID(), user.id, name, mode, observation, at],
    );

  expect((await adminService.overview(now)).dictationObservation).toEqual({
    total: 12,
    unmodified: 1,
    modified: 1,
  });
});

it('[admin.delivery-percentiles] 分位数按向上取整排名选实际口述交付样本，排除失败和指令，保留零与空值', async () => {
  const now = new Date('2026-09-30T12:00:00Z');
  const read = async () => (await adminService.overview(now)).stopKeyToDeliveryMs;

  expect(await read()).toMatchObject({
    p50Ms: null,
    p80Ms: null,
    p90Ms: null,
    p95Ms: null,
    p99Ms: null,
  });
  const insert = async (
    ms: number | null,
    name = 'run_editable_inserted',
    mode = 'dictation',
    at = '2026-09-29T00:00:00Z',
  ) => {
    await pool.query(
      'INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,created_at,start_key_pressed_at) VALUES ($1,$2,$3,$4,$5,$6,$6)',
      [randomUUID(), user.id, name, mode, ms, at],
    );
  };
  await insert(0);

  expect(await read()).toMatchObject({ p80Ms: 0, p90Ms: 0, p95Ms: 0 });
  await pool.query('DELETE FROM client_events');
  for (const [count, expected] of [
    [1, [100, 100, 100]],
    [3, [300, 300, 300]],
    [20, [1600, 1800, 1900]],
    [21, [1700, 1900, 2000]],
    [100, [8000, 9000, 9500]],
  ] as const) {
    await pool.query('DELETE FROM client_events');
    // Write in reverse order to ensure the result is determined by time consumption; the maximum value is an obviously outlier.
    for (let n = count; n >= 1; n--) await insert(n === count && count > 3 ? 99999 : n * 100);
    await insert(999999, 'run_failed');
    await insert(999999, 'run_editable_inserted', 'command');
    await insert(999999, 'run_editable_inserted', 'dictation', now.toISOString());
    await insert(999999, 'run_editable_inserted', 'dictation', '2026-09-27T23:59:59Z');
    await insert(null);
    const result = await read();
    expect(result.sampleCount).toBe(count + 1);
    expect([result.p80Ms, result.p90Ms, result.p95Ms]).toEqual(expected);
  }
  await pool.query('DELETE FROM client_events');
  for (let n = 0; n < 20; n++) await insert(n < 19 ? 100 : 99999);

  expect(await read()).toMatchObject({ p80Ms: 100, p90Ms: 100, p95Ms: 100 });
});

it('[admin.llm-failed-delivery] 按交付样本去重统计调用失败，保留缺失分母并排除其他终态、时间及跨账户关联', async () => {
  const now = new Date('2026-09-30T12:00:00Z');

  expect(await adminService.overview(now)).toMatchObject({
    llmFailedDeliverySampleCount: 0,
    llmTimeoutDeliverySampleCount: 0,
  });
  const other = await userRepository.findOrCreateByEmail('other-llm-timing@pressay.ai');
  const call = {
    phase: 'tail',
    revision: 0,
    tier: 'full',
    attempt: 1,
    model: 'test-model',
    startMs: 0,
    endMs: 15000,
    inputTokens: null,
    outputTokens: null,
    cacheReadInputTokens: null,
    cacheWriteInputTokens: null,
    outcome: 'failed',
  };
  const add = async (
    calls: object[] | null,
    options: {
      name?: string;
      mode?: string;
      at?: string;
      ms?: number | null;
      owner?: string;
      linked?: boolean;
    } = {},
  ) => {
    const runId = randomUUID();
    if (calls !== null)
      await pool.query(
        `INSERT INTO speech_run_timings
      (run_id,user_id,mode,stop_received_to_final_send_ms,tail_ms,settlement_ms,calls,created_at)
      VALUES ($1,$2,'dictation',15000,15000,0,$3,$4)`,
        [runId, options.owner ?? user.id, JSON.stringify(calls), now],
      );
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,server_run_id,created_at,start_key_pressed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
      [
        randomUUID(),
        user.id,
        options.name ?? 'run_editable_inserted',
        options.mode ?? 'dictation',
        options.ms === undefined ? 15010 : options.ms,
        options.linked === false ? null : runId,
        options.at ?? '2026-09-29T00:00:00Z',
      ],
    );
  };
  // Fallback, multiple failures, success after failure: Each delivery sample is counted only once.
  await add([call]);
  await add([call, { ...call, attempt: 2 }], { name: 'run_editable_clipboard' });
  await add([call, { ...call, attempt: 2, outcome: 'completed' }], {
    name: 'run_non_editable_history',
  });
  await add([{ ...call, outcome: 'completed', rejection: 'invalid_shape' }]);
  await add([
    { ...call, outcome: 'completed' },
    { ...call, outcome: 'cancelled' },
  ]);
  await add([
    { ...call, outcome: 'timeout' },
    { ...call, outcome: 'completed' },
  ]);
  await add([
    { ...call, outcome: 'failed' },
    { ...call, outcome: 'timeout' },
  ]);
  await add([]);
  await add(null);
  await add([call], { owner: other.id });
  await add([call], { linked: false });
  // Ensure that the longest sample has no server-side records, proving that the molecule comes from all delivered samples.
  await add(null, { ms: 20000 });
  for (const name of [
    'run_failed',
    'run_editable_failed',
    'run_non_editable_failed',
    'run_cancelled',
    'run_empty',
  ]) {
    await add([call], { name });
  }
  await add([call], { mode: 'command' });
  await add([call], { ms: null });
  await add([call], { at: '2026-09-27T23:59:59.999Z' });
  await add([call], { at: now.toISOString() });
  const result = await adminService.overview(now);

  expect(result.llmFailedDeliverySampleCount).toBe(5);
  expect(result.llmTimeoutDeliverySampleCount).toBe(2);
  expect(result.stopKeyToDeliveryMs.sampleCount).toBe(13);
  expect(result.stopKeyToFailedMs.sampleCount).toBe(3);
  expect(result.deliverySamples).toHaveLength(18);
});

it('[admin.llm-delivery-max] 两组最大值按调用失败分组，空组为 null、零值保留且缺失记录不算失败', async () => {
  const now = new Date('2026-09-30T12:00:00Z');
  const read = () => adminService.overview(now);

  expect(await read()).toMatchObject({
    llmFailedDeliveryMaxMs: null,
    deliveryWithoutLlmFailureMaxMs: null,
    deliverySamples: [],
  });
  const add = async (
    ms: number,
    outcome: string | null,
    id = randomUUID(),
    at = '2026-09-29T00:00:00Z',
  ) => {
    const runId = randomUUID();
    if (outcome)
      await pool.query(
        `INSERT INTO speech_run_timings
      (run_id,user_id,mode,stop_received_to_final_send_ms,tail_ms,settlement_ms,calls,created_at)
      VALUES ($1,$2,'dictation',$3,$3,0,$4,$5)`,
        [
          runId,
          user.id,
          ms,
          JSON.stringify([
            {
              phase: 'tail',
              revision: 0,
              tier: 'full',
              attempt: 1,
              model: 'test-model',
              startMs: 0,
              endMs: ms,
              inputTokens: null,
              outputTokens: null,
              cacheReadInputTokens: null,
              cacheWriteInputTokens: null,
              outcome,
            },
          ]),
          now,
        ],
      );
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,server_run_id,created_at,start_key_pressed_at) VALUES ($1,$2,'run_editable_inserted','dictation',$3,$4,$5,$5)`,
      [id, user.id, ms, runId, at],
    );
    return id;
  };
  const failed = await add(15000, 'failed');

  expect(await read()).toMatchObject({
    llmFailedDeliveryMaxMs: 15000,
    deliveryWithoutLlmFailureMaxMs: null,
    deliverySamples: [{ clientEventId: failed, stopKeyToDeliveryMs: 15000 }],
  });

  const zero = await add(0, 'completed');

  expect(await read()).toMatchObject({
    deliveryWithoutLlmFailureMaxMs: 0,
    deliverySamples: [
      { clientEventId: failed, stopKeyToDeliveryMs: 15000 },
      { clientEventId: zero, stopKeyToDeliveryMs: 0 },
    ],
  });

  const completed = await add(2000, 'completed');

  expect(await read()).toMatchObject({
    llmFailedDeliveryMaxMs: 15000,
    deliveryWithoutLlmFailureMaxMs: 2000,
    deliverySamples: [failed, completed, zero].map((clientEventId, index) => ({
      clientEventId,
      stopKeyToDeliveryMs: [15000, 2000, 0][index],
    })),
  });
  // First select the newer event based on time consumption, then select the one with a smaller dictionary order ID; for missing records, it is not possible to choose a shorter sample.
  const newer = '00000000-0000-4000-8000-000000000009';
  const selected = '00000000-0000-4000-8000-000000000008';
  await add(2000, 'completed', newer, '2026-09-29T01:00:00Z');
  await add(2000, null, selected, '2026-09-29T01:00:00Z');

  expect(await read()).toMatchObject({
    deliveryWithoutLlmFailureMaxMs: 2000,
    deliverySamples: [failed, selected, newer, completed, zero].map((clientEventId, index) => ({
      clientEventId,
      stopKeyToDeliveryMs: [15000, 2000, 2000, 2000, 0][index],
    })),
  });

  await pool.query('DELETE FROM client_events WHERE id=$1', [failed]);

  expect(await read()).toMatchObject({
    llmFailedDeliverySampleCount: 0,
    llmFailedDeliveryMaxMs: null,
    deliverySamples: [selected, newer, completed, zero].map((clientEventId, index) => ({
      clientEventId,
      stopKeyToDeliveryMs: [2000, 2000, 2000, 0][index],
    })),
  });

  await add(3000, 'cancelled');

  expect(await read()).toMatchObject({
    llmFailedDeliverySampleCount: 0,
    llmFailedDeliveryMaxMs: null,
    deliveryWithoutLlmFailureMaxMs: 3000,
  });

  await add(4000, 'timeout');

  expect(await read()).toMatchObject({
    llmFailedDeliverySampleCount: 0,
    llmTimeoutDeliverySampleCount: 1,
    llmFailedDeliveryMaxMs: null,
    deliveryWithoutLlmFailureMaxMs: 4000,
  });
});

it('[admin.delivery-extra-counts] 附加计数按本周口述交付样本与已记录的分段统计', async () => {
  const now = new Date('2026-09-30T12:00:00Z');
  const other = await userRepository.findOrCreateByEmail('other-extra-timing@pressay.ai');
  const read = () => adminService.overview(now);

  expect(await read()).toMatchObject({
    clientLocalOver600MsSampleCount: 0,
    llmRetryDeliverySampleCount: 0,
  });
  const call = {
    phase: 'tail',
    revision: 0,
    tier: 'full',
    attempt: 1,
    model: 'test',
    startMs: 0,
    endMs: 1,
    inputTokens: null,
    outputTokens: null,
    cacheReadInputTokens: null,
    cacheWriteInputTokens: null,
    outcome: 'completed',
  };
  const add = async (
    localMs: number | null,
    calls: object[] | null,
    options: {
      name?: string;
      mode?: string;
      at?: string;
      owner?: string;
      linked?: boolean;
      missingDelivery?: boolean;
    } = {},
  ) => {
    const runId = randomUUID();
    if (calls !== null)
      await pool.query(
        `INSERT INTO speech_run_timings
      (run_id,user_id,mode,stop_received_to_final_send_ms,tail_ms,settlement_ms,calls,created_at)
      VALUES ($1,$2,'dictation',100,100,0,$3,$4)`,
        [runId, options.owner ?? user.id, JSON.stringify(calls), now],
      );
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,stop_sent_to_final_received_ms,server_run_id,created_at,start_key_pressed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
      [
        randomUUID(),
        user.id,
        options.name ?? 'run_editable_inserted',
        options.mode ?? 'dictation',
        options.missingDelivery ? null : 1000,
        localMs === null ? null : 1000 - localMs,
        options.linked === false ? null : runId,
        options.at ?? '2026-09-28T00:00:00Z',
      ],
    );
  };
  await add(600, [call]);
  await add(601, [call, call]);
  await add(900, [call, { ...call, attempt: 2, outcome: 'completed' }], {
    name: 'run_non_editable_history',
  });
  await add(599, []);
  await add(-1, null);
  await add(null, [call, { ...call, attempt: 2 }]);
  await add(601, [call, { ...call, attempt: 2 }], { owner: other.id });
  await add(600, [call, { ...call, attempt: 2 }], { linked: false });

  expect(await read()).toMatchObject({
    clientLocalOver600MsSampleCount: 3,
    llmRetryDeliverySampleCount: 2,
  });
  for (const options of [
    { name: 'run_failed' },
    { name: 'run_cancelled' },
    { name: 'run_empty' },
    { mode: 'command' },
    { missingDelivery: true },
    { at: '2026-09-27T23:59:59.999Z' },
    { at: now.toISOString() },
  ])
    await add(900, [call, { ...call, attempt: 2 }], options);

  expect(await read()).toMatchObject({
    clientLocalOver600MsSampleCount: 3,
    llmRetryDeliverySampleCount: 3,
  });
});

it('网络传输耗时严格超过400毫秒且服务端记录同账户关联才计入', async () => {
  const now = new Date('2026-09-30T12:00:00Z');
  const other = await userRepository.findOrCreateByEmail('other-network-timing@pressay.ai');
  const add = async (
    clientMs: number | null,
    serverMs: number | null,
    options: {
      name?: string;
      owner?: string;
      linked?: boolean;
    } = {},
  ) => {
    const runId = randomUUID();
    await pool.query(
      `INSERT INTO speech_run_timings
      (run_id,user_id,mode,stop_received_to_final_send_ms,tail_ms,settlement_ms,calls,created_at)
      VALUES ($1,$2,'dictation',$3,0,0,'[]'::jsonb,$4)`,
      [runId, options.owner ?? user.id, serverMs, now],
    );
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,stop_sent_to_final_received_ms,server_run_id,created_at,start_key_pressed_at) VALUES ($1,$2,$3,'dictation',1000,$4,$5,$6,$6)`,
      [
        randomUUID(),
        user.id,
        options.name ?? 'run_editable_inserted',
        clientMs,
        options.linked === false ? null : runId,
        '2026-09-29T00:00:00Z',
      ],
    );
  };
  await add(500, 100); // Exactly 400ms
  await add(501, 100); // 401ms
  await add(90, 100); // negative value
  await add(null, 100);
  await add(501, null);
  await add(501, 100, { owner: other.id });
  await add(501, 100, { linked: false });
  await add(501, 100, { name: 'run_failed' });

  expect(await adminService.overview(now)).toMatchObject({
    networkTransferOver400MsSampleCount: 1,
    stopKeyToDeliveryMs: { sampleCount: 7 },
  });
});

it('ASR 收尾前和最终接收后分段仅按已记录的正常交付样本严格超阈值计数', async () => {
  const now = new Date('2026-10-10T09:00:00Z');
  const add = async (
    asrMs: number | null,
    deliveryMs: number | null,
    options: {
      name?: string;
      mode?: string;
      at?: string;
      version?: string;
      platform?: string;
      totalMs?: number | null;
    } = {},
  ) => {
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,stop_key_to_delivery_ms,
       stop_key_to_asr_finished_ms,final_received_to_delivery_ms,created_at,start_key_pressed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`,
      [
        randomUUID(),
        user.id,
        options.name ?? 'run_editable_inserted',
        options.mode ?? 'dictation',
        options.version ?? '1.10.0',
        options.platform ?? 'macos',
        options.totalMs === undefined ? 1000 : options.totalMs,
        asrMs,
        deliveryMs,
        options.at ?? '2026-10-10T08:00:00Z',
      ],
    );
  };
  const read = () =>
    adminService.overview(now, { timingDays: 1, timingVersion: '1.10.0', timingPlatform: 'macos' });

  expect(await read()).toMatchObject({
    stopKeyToAsrFinishedOver600MsSampleCount: 0,
    finalReceivedToDeliveryOver100MsSampleCount: 0,
  });
  await add(600, 100);
  await add(601, 101);
  await add(null, null);
  await add(601, null);
  await add(null, 101);
  await add(999, 999, { name: 'run_failed' });
  await add(999, 999, { mode: 'command' });
  await add(999, 999, { totalMs: null });
  await add(999, 999, { version: '1.9.0' });
  await add(999, 999, { platform: 'windows' });
  await add(999, 999, { at: '2026-10-09T23:59:59Z' });

  expect(await read()).toMatchObject({
    stopKeyToAsrFinishedOver600MsSampleCount: 2,
    finalReceivedToDeliveryOver100MsSampleCount: 2,
    stopKeyToDeliveryMs: { sampleCount: 6 },
  });
});

it('旧客户端跨进程时钟偏移的异常分段在详情和阈值计数中保持未知', async () => {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,stop_key_to_delivery_ms,
     stop_key_to_asr_finished_ms,asr_finished_to_stop_sent_ms,
     final_received_to_delivery_ms,created_at,start_key_pressed_at) VALUES ($1,$2,'run_editable_inserted','dictation','1.0.3','macos',15351,0,100,4029266,$3,$3)`,
    [id, user.id, '2026-10-10T08:00:00Z'],
  );

  expect(await productRepository.timingSample(id)).toMatchObject({
    stopKeyToDeliveryMs: 15351,
    stopKeyToAsrFinishedMs: null,
    asrFinishedToStopSentMs: null,
    finalReceivedToDeliveryMs: null,
  });
  expect(
    await adminService.overview(new Date('2026-10-10T09:00:00Z'), { timingDays: 1 }),
  ).toMatchObject({
    stopKeyToDeliveryMs: { sampleCount: 1 },
    stopKeyToAsrFinishedOver600MsSampleCount: 0,
    finalReceivedToDeliveryOver100MsSampleCount: 0,
  });
});

it('[admin.timing-filters] UTC 日期、版本排序、平台及失败样本共用筛选，概览保留本周', async () => {
  const now = new Date('2026-10-10T09:00:00Z');
  const add = async (
    version: string | null,
    platform: string,
    at: string,
    ms: number,
    name = 'run_editable_inserted',
  ) => {
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,created_at,stop_key_to_delivery_ms,start_key_pressed_at) VALUES ($1,$2,$3,'dictation',$4,$5,$6,$7,$6)`,
      [randomUUID(), user.id, name, version, platform, at, ms],
    );
  };
  await add('1.9.0', 'macos', '2026-10-10T00:00:00Z', 999);
  await add('1.10.0', 'macos', '2026-10-10T00:00:00Z', 100);
  await add('1.10.0', 'windows', '2026-10-10T23:59:59Z', 200);
  await add('1.10.0', 'macos', '2026-10-09T23:59:59Z', 300);
  await add('1.10.0', 'macos', '2026-10-11T00:00:00Z', 9999);
  await add('1.10.0', 'macos', '2026-10-10T08:00:00Z', 400, 'run_failed');
  await add(null, 'ios', '2026-10-10T09:00:00Z', 50);
  const daily = await adminService.overview(now, { timingDays: 1 });

  expect(daily.timingFilters).toEqual({
    versions: ['1.10.0', '1.9.0'],
    version: '1.10.0',
    userIds: [user.id],
    userId: 'all',
    since: '2026-10-10T00:00:00.000Z',
    until: '2026-10-11T00:00:00.000Z',
  });
  expect(daily.stopKeyToDeliveryMs).toMatchObject({ sampleCount: 2, avgMs: 150, p95Ms: 200 });
  expect(daily.stopKeyToFailedMs.sampleCount).toBe(1);
  expect(daily.deliverySamples).toHaveLength(3);

  const mac = await adminService.overview(now, { timingDays: 2, timingPlatform: 'macos' });

  expect(mac.stopKeyToDeliveryMs).toMatchObject({ sampleCount: 2, avgMs: 200, p95Ms: 300 });
  expect(mac.deliverySamples).toHaveLength(3);
  for (const [timingDays, since] of [
    [30, '2026-09-11T00:00:00.000Z'],
    [365, '2025-10-11T00:00:00.000Z'],
  ] as const) {
    const extended = await adminService.overview(now, { timingDays });
    expect(extended.timingFilters).toMatchObject({ since, until: '2026-10-11T00:00:00.000Z' });
    expect(extended.stopKeyToDeliveryMs.sampleCount).toBe(3);
    expect(extended.deliverySamples).toHaveLength(4);
  }

  expect(
    (await adminService.overview(now, { timingDays: 1, timingVersion: 'unrecorded' }))
      .stopKeyToDeliveryMs.sampleCount,
  ).toBe(1);
  expect(
    (
      await adminService.overview(now, {
        timingDays: 1,
        timingVersion: '1.9.0',
        timingPlatform: 'android',
      })
    ).deliverySamples,
  ).toEqual([]);
  expect(daily.dictationObservation).toEqual(
    (await adminService.overview(now)).dictationObservation,
  );
});

it('User ID 目录稳定，指定账户同时限定指标和详情样本', async () => {
  const now = new Date('2026-10-10T09:00:00Z');
  const other = await userRepository.findOrCreateByEmail('second-timing@pressay.ai');
  const add = async (
    userId: string,
    name: string,
    at: string,
    ms: number | null,
    mode = 'dictation',
  ) => {
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,created_at,stop_key_to_delivery_ms,start_key_pressed_at) VALUES ($1,$2,$3,$4,'1.2.0','macos',$5,$6,$5)`,
      [randomUUID(), userId, name, mode, at, ms],
    );
  };
  await add(user.id, 'run_editable_inserted', '2026-10-10T08:00:00Z', 100);
  await add(other.id, 'run_editable_inserted', '2026-10-10T08:00:00Z', 500);
  await add(other.id, 'run_failed', '2026-10-10T08:00:00Z', 700);
  await add(other.id, 'run_editable_inserted', '2026-10-09T08:00:00Z', 900);
  await add(other.id, 'run_cancelled', '2026-10-10T08:00:00Z', 1000);
  await add(other.id, 'run_editable_inserted', '2026-10-10T08:00:00Z', null);
  await add(other.id, 'run_editable_inserted', '2026-10-10T08:00:00Z', 999, 'command');
  const all = await adminService.overview(now, { timingDays: 1 });

  expect(all.timingFilters).toMatchObject({ userIds: [user.id, other.id].sort(), userId: 'all' });
  expect(all.stopKeyToDeliveryMs.sampleCount).toBe(3);

  const selected = await adminService.overview(now, { timingDays: 1, timingUserId: other.id });

  expect(selected.timingFilters).toMatchObject({
    userIds: [user.id, other.id].sort(),
    userId: other.id,
  });
  expect(selected.stopKeyToDeliveryMs).toMatchObject({ sampleCount: 2, avgMs: 500 });
  expect(selected.stopKeyToFailedMs.sampleCount).toBe(1);
  expect(selected.deliverySamples).toHaveLength(4);
  expect(
    (
      await adminService.overview(now, {
        timingDays: 1,
        timingUserId: other.id,
        timingPlatform: 'windows',
      })
    ).deliverySamples,
  ).toEqual([]);
});

it('[admin.timing-sort] 全量样本按展示值排序，缺失排末尾，同值稳定且不改变统计', async () => {
  const { ADMIN_TIMING_SORT_SCHEMA, ADMIN_TIMING_QUERY_SCHEMA } =
    await import('@pressay/contracts');
  const other = await userRepository.findOrCreateByEmail('sort-other@pressay.ai');
  const eventIds: string[] = [];
  for (let index = 0; index < 23; index++) {
    const eventId = randomUUID();
    const runId = randomUUID();
    eventIds.push(eventId);
    const value = (index % 5) * 100;
    await pool.query(
      `INSERT INTO speech_run_timings
      (run_id,user_id,mode,stop_received_to_final_send_ms,tail_ms,settlement_ms,tail_full_input_chars,tail_full_output_chars,calls,created_at)
      VALUES ($1,$2,'dictation',$3,$4,$5,$6,$7,'[]','2026-10-22T01:00:00Z')`,
      [
        runId,
        index === 2 ? other.id : user.id,
        600 - value,
        value,
        400 - value,
        value * 2,
        800 - value,
      ],
    );
    if (index % 3 !== 0)
      await pool.query('UPDATE speech_run_timings SET started_at=$1 WHERE run_id=$2', [
        new Date(Date.UTC(2026, 9, 22, 0, index)),
        runId,
      ]);
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,platform,stop_key_to_delivery_ms,stop_key_to_asr_finished_ms,
       final_received_to_delivery_ms,stop_sent_to_final_received_ms,server_run_id,created_at,start_key_pressed_at) VALUES ($1,$2,'run_editable_inserted','dictation',$3,$4,$5,$6,$7,$8,'2026-10-22T02:00:00Z','2026-10-22T02:00:00Z')`,
      [
        eventId,
        user.id,
        ['macos', 'windows', 'ios', 'android', 'harmony', 'web', null][index % 7],
        2000 + index,
        index === 0 ? 99999 : value,
        index === 1 ? null : 400 - value,
        index === 3 ? null : 500,
        runId,
      ],
    );
    await pool.query('UPDATE client_events SET start_key_pressed_at=$1 WHERE id=$2', [
      new Date(Date.UTC(2026, 9, 22, 0, 30 - index)),
      eventId,
    ]);
  }
  for (const [index, id] of eventIds.entries())
    await pool.query('UPDATE client_events SET audio_duration_ms=$1 WHERE id=$2', [
      index % 4 === 0 ? null : (index % 5) * 100,
      id,
    ]);
  const now = new Date('2026-10-22T12:00:00Z');
  const baseline = await adminService.overview(now, { timingDays: 1, timingVersion: 'unrecorded' });
  const details = await Promise.all(
    baseline.deliverySamples.map((sample) => productRepository.timingSample(sample.clientEventId)),
  );
  const names = {
    macos: 'macOS',
    windows: 'Windows',
    ios: 'iOS',
    android: 'Android',
    harmony: 'HarmonyOS',
    web: 'Web',
  };
  for (const sort of ADMIN_TIMING_SORT_SCHEMA.options) {
    const value = (sample: NonNullable<(typeof details)[number]>): number | string | null => {
      if (sort === 'startedAt') {
        const startedAt = baseline.deliverySamples.find(
          (item) => item.clientEventId === sample.clientEventId,
        )?.startedAt;
        return startedAt ? Date.parse(startedAt) : null;
      }
      if (sort === 'fileAsrEnabled')
        return sample.fileAsrEnabled == null ? null : Number(sample.fileAsrEnabled);
      if (sort === 'platform') return sample.platform === null ? null : names[sample.platform];
      if (sort === 'networkTransferMs')
        return sample.stopSentToFinalReceivedMs === null ||
          sample.stopReceivedToFinalSendMs === null
          ? null
          : sample.stopSentToFinalReceivedMs - sample.stopReceivedToFinalSendMs;
      return sample[sort] ?? null;
    };
    // Native stable sort keeps the existing duration/time/ID tie order.
    const expected = [...details]
      .sort((left, right) => {
        const a = value(left!);
        const b = value(right!);
        if (a === null) return b === null ? 0 : 1;
        if (b === null) return -1;
        return typeof a === 'number' && typeof b === 'number' ? b - a : a < b ? -1 : a > b ? 1 : 0;
      })
      .map((sample) => sample!.clientEventId);
    const result = await adminService.overview(now, {
      timingDays: 1,
      timingVersion: 'unrecorded',
      timingSort: sort,
    });
    expect(
      result.deliverySamples.map((sample) => sample.clientEventId),
      sort,
    ).toEqual(expected);
    expect(result.stopKeyToDeliveryMs).toEqual(baseline.stopKeyToDeliveryMs);
    expect(result.deliverySamples).toHaveLength(eventIds.length);
    for (const direction of ['asc', 'desc'] as const) {
      const ordered = [...details]
        .sort((left, right) => {
          const a = value(left!);
          const b = value(right!);
          if (a === null) return b === null ? 0 : 1;
          if (b === null) return -1;
          const comparison =
            typeof a === 'number' && typeof b === 'number' ? a - b : a < b ? -1 : a > b ? 1 : 0;
          return direction === 'asc' ? comparison : -comparison;
        })
        .map((sample) => sample!.clientEventId);
      const directed = await adminService.overview(now, {
        timingDays: 1,
        timingVersion: 'unrecorded',
        timingSort: sort,
        timingSortDirection: direction,
      });
      expect(
        directed.deliverySamples.map((sample) => sample.clientEventId),
        `${sort} ${direction}`,
      ).toEqual(ordered);
      expect(directed.stopKeyToDeliveryMs).toEqual(baseline.stopKeyToDeliveryMs);
    }
  }

  expect(ADMIN_TIMING_QUERY_SCHEMA.safeParse({ timingSort: 'not-a-column' }).success).toBe(false);
  expect(ADMIN_TIMING_QUERY_SCHEMA.safeParse({ timingSortDirection: 'invalid' }).success).toBe(
    false,
  );
});

it('[admin.timing-started-at] 客户端开始时间统一 UTC，补报不改变日期，旧记录不回退服务端时间', async () => {
  const eventId = randomUUID();
  await productRepository.recordEvent(user.id, {
    eventId,
    name: 'run_failed',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.2.0',
    reason: 'network_unavailable',
    startKeyPressedAt: '2026-10-22T00:03:04.567+08:00',
  });
  const oldId = randomUUID();
  const runId = randomUUID();
  await pool.query(
    `INSERT INTO speech_run_timings(run_id,user_id,mode,tail_ms,settlement_ms,calls,started_at,created_at)
    VALUES ($1,$2,'dictation',0,0,'[]','2026-10-21T16:03:04.567Z',now())`,
    [runId, user.id],
  );
  await pool.query(
    `INSERT INTO client_events(id,user_id,name,mode,server_run_id,created_at)
    VALUES ($1,$2,'run_failed','dictation',$3,'2026-10-21T16:03:04.567Z')`,
    [oldId, user.id, runId],
  );
  const read = (day: string, next: string) =>
    productRepository.timingOverview(new Date(day), new Date(next));
  const result = await read('2026-10-21', '2026-10-22');

  expect(result.deliverySamples).toEqual([
    {
      clientEventId: eventId,
      outcome: 'failed',
      reason: 'network_unavailable',
      stopKeyToDeliveryMs: null,
      startedAt: '2026-10-21T16:03:04.567Z',
    },
  ]);
  expect((await read('2026-10-22', '2026-10-23')).deliverySamples).toEqual([]);

  await productRepository.recordEvent(user.id, {
    eventId,
    name: 'run_failed',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.2.0',
    reason: 'network_unavailable',
    startKeyPressedAt: '2026-10-22T00:00:00Z',
  });

  expect((await read('2026-10-21', '2026-10-22')).deliverySamples).toEqual(result.deliverySamples);
  expect(
    (await pool.query('SELECT start_key_pressed_at FROM client_events WHERE id=$1', [oldId]))
      .rows[0].start_key_pressed_at,
  ).toBeNull();
});

it('未按结束键的失败参与计数与筛选，空耗时不伪造为零', async () => {
  await pool.query(
    `INSERT INTO client_events (id,user_id,name,mode,platform,client_version,created_at,start_key_pressed_at) VALUES ($1,$2,'run_failed','dictation','macos','failure-only','2026-09-29T00:00:00Z','2026-09-29T00:00:00Z')`,
    [randomUUID(), user.id],
  );
  const result = await productRepository.timingOverview(
    new Date('2026-09-28'),
    new Date('2026-09-30'),
    'failure-only',
    'macos',
    user.id,
  );

  expect(result.stopKeyToFailedMs).toEqual({
    sampleCount: 1,
    avgMs: null,
    minMs: null,
    maxMs: null,
  });
  expect(result.stopKeyToDeliveryMs.sampleCount).toBe(0);
  expect(result.versions).toContain('failure-only');
  expect(result.userIds).toContain(user.id);
});

it('自动停止交付、无内容和取消均保留详情，只有交付计时参与分位数', async () => {
  for (const name of [
    'run_editable_inserted',
    'run_non_editable_history',
    'run_cancelled',
    'run_empty',
  ]) {
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,created_at,start_key_pressed_at) VALUES ($1,$2,$3,'dictation','2026-09-29T00:00:00Z','2026-09-29T00:00:00Z')`,
      [randomUUID(), user.id, name],
    );
  }
  const result = await productRepository.timingOverview(
    new Date('2026-09-28'),
    new Date('2026-09-30'),
  );

  expect(result.stopKeyToDeliveryMs).toEqual({
    sampleCount: 2,
    avgMs: null,
    minMs: null,
    maxMs: null,
    p50Ms: null,
    p80Ms: null,
    p90Ms: null,
    p95Ms: null,
    p99Ms: null,
  });
  expect(result.stopKeyToFailedMs.sampleCount).toBe(0);
  expect(result.deliverySamples).toHaveLength(4);
  for (const sample of result.deliverySamples) {
    expect(await productRepository.timingSample(sample.clientEventId)).toMatchObject({
      outcome: sample.outcome,
      stopKeyToDeliveryMs: null,
    });
  }
});

it('全部失败类型与无计时交付均可查询详情，清单长度等于总样本数', async () => {
  const ids: string[] = [];
  for (const [name, reason, ms] of [
    ['run_failed', 'gesture_rejected', null],
    ['run_failed', 'input_blocked', null],
    ['run_failed', 'network_unavailable', null],
    ['run_editable_failed', 'insertion_failed', 120],
    ['run_non_editable_failed', 'history_write_failed', 0],
  ] as const) {
    const id = randomUUID();
    ids.push(id);
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,reason,stop_key_to_delivery_ms,created_at,start_key_pressed_at) VALUES ($1,$2,$3,'dictation',$4,$5,'2026-09-29T00:00:00Z','2026-09-29T00:00:00Z')`,
      [id, user.id, name, reason, ms],
    );
    expect(await productRepository.timingSample(id)).toMatchObject({
      clientEventId: id,
      outcome: 'failed',
      reason,
      stopKeyToDeliveryMs: ms,
      calls: null,
    });
  }
  const result = await productRepository.timingOverview(
    new Date('2026-09-28'),
    new Date('2026-09-30'),
  );

  expect(result.deliverySamples).toHaveLength(
    result.stopKeyToDeliveryMs.sampleCount + result.stopKeyToFailedMs.sampleCount,
  );
  expect(result.deliverySamples.map((sample) => sample.clientEventId).sort()).toEqual(ids.sort());
});

it('结果筛选约束概览与详情，P50 使用有计时交付的离散中位数', async () => {
  for (const [name, ms] of [
    ['run_editable_inserted', 100],
    ['run_editable_inserted', 300],
    ['run_editable_inserted', 900],
    ['run_editable_inserted', 10000],
    ['run_editable_inserted', null],
    ['run_failed', null],
    ['run_editable_failed', 200],
  ] as const) {
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,created_at,start_key_pressed_at) VALUES ($1,$2,$3,'dictation',$4,'2026-09-29T00:00:00Z','2026-09-29T00:00:00Z')`,
      [randomUUID(), user.id, name, ms],
    );
  }
  const read = (timingOutcome: 'all' | 'delivered' | 'failed') =>
    adminService.overview(new Date('2026-09-29T12:00:00Z'), { timingDays: 1, timingOutcome });
  const all = await read('all');

  expect(all.stopKeyToDeliveryMs.p50Ms).toBe(300);
  expect(all.deliverySamples).toHaveLength(7);

  const delivered = await read('delivered');

  expect(delivered.stopKeyToDeliveryMs.sampleCount).toBe(5);
  expect(delivered.stopKeyToFailedMs.sampleCount).toBe(0);
  expect(delivered.deliverySamples).toHaveLength(5);

  const failed = await read('failed');

  expect(failed.stopKeyToDeliveryMs).toMatchObject({ sampleCount: 0, p50Ms: null });
  expect(failed.stopKeyToFailedMs.sampleCount).toBe(2);
  expect(failed.deliverySamples).toHaveLength(2);
  expect(failed.deliverySamples.every((sample) => sample.outcome === 'failed')).toBe(true);
});

it('[admin.stop-sent-percentiles] 四类终态共用有效 Stop 发送前分位数，异常、缺失与范围外样本排除', async () => {
  const read = (outcome: 'all' | 'delivered' | 'failed' | 'cancelled' | 'empty' = 'all') =>
    productRepository.timingOverview(
      new Date('2026-10-23'),
      new Date('2026-10-24'),
      '2.0.0',
      'macos',
      user.id,
      'startedAt',
      'desc',
      outcome,
    );

  expect((await read()).stopKeyToStopSentMs).toEqual({
    sampleCount: 0,
    p50Ms: null,
    p95Ms: null,
    p99Ms: null,
    maxMs: null,
  });
  await pool.query(
    `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,start_key_pressed_at,created_at,
      stop_key_to_delivery_ms,stop_key_to_stop_sent_ms)
    SELECT gen_random_uuid(),$1,(ARRAY['run_editable_inserted','run_failed','run_cancelled','run_empty'])[n % 4 + 1],
      'dictation','2.0.0','macos','2026-10-23T00:00:00Z',now(),1000,n FROM generate_series(0,99) n`,
    [user.id],
  );
  await pool.query(
    'UPDATE client_events SET file_asr_enabled = true, stop_key_to_asr_finished_ms = 0 WHERE user_id = $1',
    [user.id],
  );
  const baseline = { sampleCount: 100, p50Ms: 49, p95Ms: 94, p99Ms: 98, maxMs: 99 };

  expect((await read()).stopKeyToStopSentMs).toEqual(baseline);
  for (const [index, outcome] of (
    ['delivered', 'failed', 'cancelled', 'empty'] as const
  ).entries()) {
    expect((await read(outcome)).stopKeyToStopSentMs).toEqual({
      sampleCount: 25,
      p50Ms: 48 + index,
      p95Ms: 92 + index,
      p99Ms: 96 + index,
      maxMs: 96 + index,
    });
  }
  for (const [mode, version, platform, started, total, stopSent, final, asr] of [
    ['command', '2.0.0', 'macos', '2026-10-23', 1000, 900, null, null],
    ['dictation', '1.0.0', 'macos', '2026-10-23', 1000, 900, null, null],
    ['dictation', '2.0.0', 'windows', '2026-10-23', 1000, 900, null, null],
    ['dictation', '2.0.0', 'macos', '2026-10-24', 1000, 900, null, null],
    ['dictation', '2.0.0', 'macos', '2026-10-23', 1000, null, null, null],
    ['dictation', '2.0.0', 'macos', '2026-10-23', 1000, 1001, null, null],
    ['dictation', '2.0.0', 'macos', '2026-10-23', 1000, 900, 1001, null],
    ['dictation', '2.0.0', 'macos', '2026-10-23', 1000, 900, null, 1001],
  ])
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,start_key_pressed_at,created_at,
      stop_key_to_delivery_ms,stop_key_to_stop_sent_ms,final_received_to_delivery_ms,stop_key_to_asr_finished_ms)
    VALUES (gen_random_uuid(),$1,'run_failed',$2,$3,$4,$5,now(),$6,$7,$8,$9)`,
      [user.id, mode, version, platform, started, total, stopSent, final, asr],
    );
  const other = await userRepository.findOrCreateByEmail('other-stop-sent@pressay.ai');
  await pool.query(
    `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,start_key_pressed_at,created_at,
      stop_key_to_delivery_ms,stop_key_to_stop_sent_ms)
    VALUES (gen_random_uuid(),$1,'run_failed','dictation','2.0.0','macos','2026-10-23',now(),1000,900)`,
    [other.id],
  );

  expect((await read()).stopKeyToStopSentMs).toEqual(baseline);
  for (const direction of ['asc', 'desc'] as const) {
    const sorted = await productRepository.timingOverview(
      new Date('2026-10-23'),
      new Date('2026-10-24'),
      '2.0.0',
      'macos',
      user.id,
      'stopKeyToStopSentMs',
      direction,
    );
    const details = await Promise.all(
      sorted.deliverySamples.map((sample) => productRepository.timingSample(sample.clientEventId)),
    );
    expect(details.slice(0, 100).map((detail) => detail?.stopKeyToStopSentMs)).toEqual(
      Array.from({ length: 100 }, (_, index) => (direction === 'asc' ? index : 99 - index)),
    );
    expect(details.slice(100).every((detail) => detail?.stopKeyToStopSentMs === null)).toBe(true);
  }
  await pool.query(
    'UPDATE client_events SET stop_key_to_stop_sent_ms = 0, stop_key_to_asr_finished_ms = 0, final_received_to_delivery_ms = NULL WHERE user_id = $1',
    [user.id],
  );

  expect((await read()).stopKeyToStopSentMs).toEqual({
    sampleCount: 104,
    p50Ms: 0,
    p95Ms: 0,
    p99Ms: 0,
    maxMs: 0,
  });
});

it('[admin.asr-percentiles] 四类终态共用有效 ASR 分位数，异常、缺失与范围外样本排除', async () => {
  const read = (outcome: 'all' | 'delivered' | 'failed' | 'cancelled' | 'empty' = 'all') =>
    productRepository.timingOverview(
      new Date('2026-10-23'),
      new Date('2026-10-24'),
      '2.0.0',
      'macos',
      user.id,
      'startedAt',
      'desc',
      outcome,
    );

  expect((await read()).stopKeyToAsrFinishedMs).toEqual({
    sampleCount: 0,
    p50Ms: null,
    p95Ms: null,
    p99Ms: null,
    maxMs: null,
  });
  await pool.query(
    `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,start_key_pressed_at,created_at,
      stop_key_to_delivery_ms,stop_key_to_asr_finished_ms)
    SELECT gen_random_uuid(),$1,(ARRAY['run_editable_inserted','run_failed','run_cancelled','run_empty'])[n % 4 + 1],
      'dictation','2.0.0','macos','2026-10-23T00:00:00Z',now(),1000,n FROM generate_series(0,99) n`,
    [user.id],
  );
  const baseline = { sampleCount: 100, p50Ms: 49, p95Ms: 94, p99Ms: 98, maxMs: 99 };

  expect((await read()).stopKeyToAsrFinishedMs).toEqual(baseline);
  for (const [index, outcome] of (
    ['delivered', 'failed', 'cancelled', 'empty'] as const
  ).entries()) {
    expect((await read(outcome)).stopKeyToAsrFinishedMs).toEqual({
      sampleCount: 25,
      p50Ms: 48 + index,
      p95Ms: 92 + index,
      p99Ms: 96 + index,
      maxMs: 96 + index,
    });
  }
  for (const [mode, version, platform, started, total, asr, final, stop] of [
    ['command', '2.0.0', 'macos', '2026-10-23', 1000, 900, null, null],
    ['dictation', '1.0.0', 'macos', '2026-10-23', 1000, 900, null, null],
    ['dictation', '2.0.0', 'windows', '2026-10-23', 1000, 900, null, null],
    ['dictation', '2.0.0', 'macos', '2026-10-24', 1000, 900, null, null],
    ['dictation', '2.0.0', 'macos', '2026-10-23', 1000, null, null, null],
    ['dictation', '2.0.0', 'macos', '2026-10-23', 1000, 1001, null, null],
    ['dictation', '2.0.0', 'macos', '2026-10-23', 1000, 900, 1001, null],
    ['dictation', '2.0.0', 'macos', '2026-10-23', 1000, 900, null, 1001],
  ])
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,start_key_pressed_at,created_at,
      stop_key_to_delivery_ms,stop_key_to_asr_finished_ms,final_received_to_delivery_ms,stop_key_to_stop_sent_ms)
    VALUES (gen_random_uuid(),$1,'run_failed',$2,$3,$4,$5,now(),$6,$7,$8,$9)`,
      [user.id, mode, version, platform, started, total, asr, final, stop],
    );
  const other = await userRepository.findOrCreateByEmail('other-asr@pressay.ai');
  await pool.query(
    `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,start_key_pressed_at,created_at,
      stop_key_to_delivery_ms,stop_key_to_asr_finished_ms)
    VALUES (gen_random_uuid(),$1,'run_failed','dictation','2.0.0','macos','2026-10-23',now(),1000,900)`,
    [other.id],
  );

  expect((await read()).stopKeyToAsrFinishedMs).toEqual(baseline);
});

it('[admin.terminal-percentiles] 全部样本终态耗时包含交付、失败、取消、无声，独立于交付计数', async () => {
  const read = (outcome: 'all' | 'delivered' | 'failed' | 'cancelled' | 'empty' = 'all') =>
    productRepository.timingOverview(
      new Date('2026-10-23'),
      new Date('2026-10-24'),
      '2.0.0',
      'macos',
      user.id,
      'startedAt',
      'desc',
      outcome,
    );

  expect((await read()).stopKeyToTerminalMs).toEqual({
    sampleCount: 0,
    p50Ms: null,
    p95Ms: null,
    p99Ms: null,
    maxMs: null,
  });
  await pool.query(
    `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,start_key_pressed_at,created_at,stop_key_to_delivery_ms)
    SELECT gen_random_uuid(),$1,(ARRAY['run_editable_inserted','run_failed','run_cancelled','run_empty'])[n % 4 + 1],
      'dictation','2.0.0','macos','2026-10-23',now(),n FROM generate_series(0,99) n`,
    [user.id],
  );
  const baseline = { sampleCount: 100, p50Ms: 49, p95Ms: 94, p99Ms: 98, maxMs: 99 };

  expect((await read()).stopKeyToTerminalMs).toEqual(baseline);
  expect((await read()).stopKeyToDeliveryMs).toMatchObject({
    sampleCount: 25,
    p50Ms: 48,
    p95Ms: 92,
    maxMs: 96,
  });
  for (const [index, outcome] of (
    ['delivered', 'failed', 'cancelled', 'empty'] as const
  ).entries()) {
    expect((await read(outcome)).stopKeyToTerminalMs).toEqual({
      sampleCount: 25,
      p50Ms: 48 + index,
      p95Ms: 92 + index,
      p99Ms: 96 + index,
      maxMs: 96 + index,
    });
  }
  const other = await userRepository.findOrCreateByEmail('other-terminal@pressay.ai');
  for (const [owner, mode, version, platform, at, ms] of [
    [user.id, 'dictation', '2.0.0', 'macos', '2026-10-23', null],
    [user.id, 'command', '2.0.0', 'macos', '2026-10-23', 99999],
    [user.id, 'dictation', '1.0.0', 'macos', '2026-10-23', 99999],
    [user.id, 'dictation', '2.0.0', 'windows', '2026-10-23', 99999],
    [user.id, 'dictation', '2.0.0', 'macos', '2026-10-24', 99999],
    [other.id, 'dictation', '2.0.0', 'macos', '2026-10-23', 99999],
  ])
    await pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,client_version,platform,start_key_pressed_at,created_at,stop_key_to_delivery_ms)
    VALUES (gen_random_uuid(),$1,'run_failed',$2,$3,$4,$5,now(),$6)`,
      [owner, mode, version, platform, at, ms],
    );

  expect((await read()).stopKeyToTerminalMs).toEqual(baseline);

  await pool.query('UPDATE client_events SET stop_key_to_delivery_ms = 0 WHERE user_id = $1', [
    user.id,
  ]);

  expect((await read()).stopKeyToTerminalMs).toEqual({
    sampleCount: 101,
    p50Ms: 0,
    p95Ms: 0,
    p99Ms: 0,
    maxMs: 0,
  });
});

it('[admin.file-asr-count] 启用标记持久化、全量排序、筛选计数与未知值一致', async () => {
  const ids: string[] = [];
  for (const [index, name] of (
    ['run_editable_inserted', 'run_failed', 'run_cancelled', 'run_empty'] as const
  ).entries()) {
    for (const flag of [true, false, undefined]) {
      const eventId = randomUUID();
      ids.push(eventId);
      const event = {
        eventId,
        platform: 'macos' as const,
        mode: 'dictation' as const,
        clientVersion: '2.0.0',
        startKeyPressedAt: '2026-10-23T00:00:00Z',
        fileAsrEnabled: flag,
        stopKeyToDeliveryMs: 100 + index,
      };
      await productRepository.recordEvent(
        user.id,
        name === 'run_failed'
          ? { ...event, name, reason: 'network_unavailable' }
          : { ...event, name },
      );
      expect(await productRepository.timingSample(eventId)).toMatchObject({
        fileAsrEnabled: flag ?? null,
      });
      // The retransmission of the same event should not be counted repeatedly; the observation of supplementary reports should not clear the existing markers.
      await productRepository.recordEvent(
        user.id,
        name === 'run_failed'
          ? { ...event, name, reason: 'network_unavailable' }
          : { ...event, name },
      );
    }
  }
  const read = (
    outcome: 'all' | 'delivered' | 'failed' | 'cancelled' | 'empty',
    direction: 'asc' | 'desc',
  ) =>
    productRepository.timingOverview(
      new Date('2026-10-23'),
      new Date('2026-10-24'),
      '2.0.0',
      'macos',
      user.id,
      'fileAsrEnabled',
      direction,
      outcome,
    );
  for (const direction of ['asc', 'desc'] as const) {
    const all = await read('all', direction);
    expect(all.fileAsrEnabledSampleCount).toBe(4);
    expect(all.deliverySamples).toHaveLength(12);
    const flags = await Promise.all(
      all.deliverySamples.map(
        async (s) => (await productRepository.timingSample(s.clientEventId))?.fileAsrEnabled,
      ),
    );
    expect(flags).toEqual([
      ...Array(4).fill(direction === 'desc'),
      ...Array(4).fill(direction !== 'desc'),
      ...Array(4).fill(null),
    ]);
    for (const outcome of ['delivered', 'failed', 'cancelled', 'empty'] as const) {
      const result = await read(outcome, direction);
      expect(result.fileAsrEnabledSampleCount).toBe(1);
      expect(result.deliverySamples).toHaveLength(3);
    }
  }

  expect(
    (await productRepository.timingOverview(new Date('2026-10-24'), new Date('2026-10-25')))
      .fileAsrEnabledSampleCount,
  ).toBe(0);
  expect(
    (
      await productRepository.timingOverview(
        new Date('2026-10-23'),
        new Date('2026-10-24'),
        '2.0.0',
        'windows',
      )
    ).fileAsrEnabledSampleCount,
  ).toBe(0);
});

it('观察补报先到时可补齐 fallback 标记，后续缺失或重复报告不覆盖已知值', async () => {
  const event = {
    eventId: randomUUID(),
    name: 'run_editable_inserted' as const,
    mode: 'dictation' as const,
    platform: 'macos' as const,
    clientVersion: '2.0.0',
    startKeyPressedAt: '2026-10-23T00:00:00Z',
  };
  await productRepository.recordEvent(user.id, { ...event, dictationObservation: 'unmodified' });
  await productRepository.recordEvent(user.id, { ...event, fileAsrEnabled: true });
  await productRepository.recordEvent(user.id, { ...event, fileAsrEnabled: false });
  await productRepository.recordEvent(user.id, event);

  expect(await productRepository.timingSample(event.eventId)).toMatchObject({
    fileAsrEnabled: true,
  });
  expect(
    (await productRepository.timingOverview(new Date('2026-10-23'), new Date('2026-10-24')))
      .fileAsrEnabledSampleCount,
  ).toBe(1);
});

it('音频文件时长独立于处理耗时，终态补报只补空值且按账户隔离', async () => {
  const id = randomUUID();
  const event = {
    eventId: id,
    name: 'run_editable_inserted' as const,
    mode: 'dictation' as const,
    platform: 'macos' as const,
    clientVersion: '1.1.1',
    stopKeyToDeliveryMs: 12,
  };
  await productRepository.recordEvent(user.id, event);

  expect((await productRepository.timingSample(id))?.audioDurationMs).toBeNull();
  const other = await userRepository.findOrCreateByEmail('duration-other@pressay.ai');
  await productRepository.recordEvent(other.id, { ...event, audioDurationMs: 999 });

  expect((await productRepository.timingSample(id))?.audioDurationMs).toBeNull();
  await productRepository.recordEvent(user.id, { ...event, audioDurationMs: 12345 });
  await productRepository.recordEvent(user.id, { ...event, audioDurationMs: 999 });

  expect(await productRepository.timingSample(id)).toMatchObject({
    audioDurationMs: 12345,
    stopKeyToDeliveryMs: 12,
  });
});

it('编码失败原因经持久化和 Admin 索引详情保留，重复终态不增加样本', async () => {
  const eventId = randomUUID();
  const event = {
    eventId,
    name: 'run_failed' as const,
    mode: 'dictation' as const,
    platform: 'macos' as const,
    clientVersion: '2.0.0',
    reason: 'audio_encoding_failed' as const,
    startKeyPressedAt: '2026-10-23T01:00:00Z',
  };
  await productRepository.recordEvent(user.id, event);
  await productRepository.recordEvent(user.id, event);
  const overview = await adminService.overview(new Date('2026-10-23T12:00:00Z'), {
    timingDays: 1,
    timingVersion: '2.0.0',
    timingPlatform: 'macos',
    timingUserId: user.id,
    timingOutcome: 'failed',
  });

  expect(overview.stopKeyToFailedMs.sampleCount).toBe(1);
  expect(overview.deliverySamples).toEqual([
    expect.objectContaining({
      clientEventId: eventId,
      outcome: 'failed',
      reason: 'audio_encoding_failed',
      stopKeyToDeliveryMs: null,
    }),
  ]);
  expect(await productRepository.timingSample(eventId)).toMatchObject({
    outcome: 'failed',
    reason: 'audio_encoding_failed',
    calls: null,
  });
});

it('三模式筛选隔离旧口径，翻译不进入零编辑率；指令不冒充完整分段', async () => {
  const ids: Record<string, string> = {};
  for (const productMode of [undefined, 'dictation', 'translation', 'command'] as const) {
    const id = randomUUID();
    ids[productMode ?? 'legacy'] = id;
    const run = randomUUID();
    await pool.query(
      `INSERT INTO speech_run_timings (run_id,user_id,mode,tail_ms,settlement_ms,calls,created_at)
      VALUES ($1,$2,$3,10,2,'[{"outcome":"failed","phase":"tail","revision":0,"tier":"full","attempt":1,"model":"test","startMs":0,"endMs":10,"inputTokens":null,"outputTokens":null,"cacheReadInputTokens":null,"cacheWriteInputTokens":null}]',now())`,
      [run, user.id, productMode === 'command' ? 'command' : 'dictation'],
    );
    const event = {
      eventId: id,
      name: 'run_editable_inserted' as const,
      mode: productMode === 'command' ? ('command' as const) : ('dictation' as const),
      productMode,
      ...(productMode === 'command' ? { deliveryIntent: 'insert' as const } : {}),
      platform: 'macos' as const,
      clientVersion: productMode ?? 'legacy',
      startKeyPressedAt: '2026-10-23T01:00:00Z',
      stopKeyToDeliveryMs: 1000,
      stopSentToFinalReceivedMs: 500,
      finalReceivedToDeliveryMs: 200,
      serverRunId: run,
    };
    await productRepository.recordEvent(user.id, event);
    await productRepository.recordEvent(user.id, event);
    // Even if an attempt is made to confirm the translation by oral testimony, it cannot be changed to oral narration.
    await productRepository.recordEvent(user.id, {
      ...event,
      productMode: productMode === 'translation' ? 'dictation' : productMode,
      dictationObservation: 'unmodified',
    });
  }
  const counts = await productRepository.dictationObservation(
    new Date('2000-01-01'),
    new Date('2100-01-01'),
  );

  expect(counts).toEqual({ total: 2, unmodified: 2, modified: 0 });
  for (const timingMode of ['dictation', 'translation', 'command'] as const) {
    const data = await adminService.overview(new Date('2026-10-23T12:00:00Z'), {
      timingMode,
      timingDays: 1,
    });
    expect(data.timingFilters?.versions.sort()).toEqual(
      timingMode === 'dictation' ? ['dictation', 'legacy'] : [timingMode],
    );
    const all = await productRepository.timingOverview(
      new Date('2026-10-23'),
      new Date('2026-10-24'),
      undefined,
      'macos',
      user.id,
      'startedAt',
      'asc',
      'all',
      timingMode,
    );
    expect(all.stopKeyToDeliveryMs.sampleCount).toBe(timingMode === 'dictation' ? 2 : 1);
    expect(all.deliverySamples.map((s) => s.clientEventId).sort()).toEqual(
      (timingMode === 'dictation' ? [ids.legacy!, ids.dictation!] : [ids[timingMode]!]).sort(),
    );
    expect(all.finalReceivedToDeliveryOver100MsSampleCount).toBe(
      timingMode === 'dictation' ? 2 : timingMode === 'translation' ? 1 : 0,
    );
    const sample = await productRepository.timingSample(ids[timingMode]!);
    expect(sample?.productMode).toBe(timingMode);
    if (timingMode === 'command') {
      expect(sample).toMatchObject({
        deliveryIntent: 'insert',
        stopKeyToDeliveryMs: 1000,
        stopSentToFinalReceivedMs: null,
        finalReceivedToDeliveryMs: null,
        calls: null,
        tailMs: null,
      });
      expect(all.llmFailedDeliverySampleCount).toBe(0);
    }
  }
});

it('三模式迟到补报保留身份与首次值，跨模式或跨账户不得补写', async () => {
  const event = {
    eventId: randomUUID(),
    name: 'run_editable_inserted' as const,
    mode: 'dictation' as const,
    productMode: 'translation' as const,
    platform: 'macos' as const,
    clientVersion: '1.3.0',
    startKeyPressedAt: '2026-10-23T00:00:00Z',
  };
  await productRepository.recordEvent(user.id, event);
  await productRepository.recordEvent(user.id, {
    ...event,
    productMode: 'dictation',
    stopKeyToDeliveryMs: 999,
  });
  const other = await userRepository.findOrCreateByEmail('mode-other@pressay.ai');
  await productRepository.recordEvent(other.id, { ...event, stopKeyToDeliveryMs: 999 });

  expect((await productRepository.timingSample(event.eventId))?.stopKeyToDeliveryMs).toBeNull();
  await productRepository.recordEvent(user.id, { ...event, stopKeyToDeliveryMs: 123 });
  await productRepository.recordEvent(user.id, { ...event, stopKeyToDeliveryMs: 999 });

  expect(await productRepository.timingSample(event.eventId)).toMatchObject({
    productMode: 'translation',
    stopKeyToDeliveryMs: 123,
  });
});

it.each(['dictation', 'translation', 'command'] as const)(
  '%s 的四类终态和模式筛选共用聚合与样本清单',
  async (productMode) => {
    for (const name of [
      'run_editable_inserted',
      'run_failed',
      'run_cancelled',
      'run_empty',
    ] as const) {
      const event = {
        eventId: randomUUID(),
        mode: productMode === 'command' ? ('command' as const) : ('dictation' as const),
        productMode,
        platform: 'windows' as const,
        clientVersion: '1.3.0',
        startKeyPressedAt: '2026-10-23T02:00:00Z',
        stopKeyToDeliveryMs: 100,
      };
      await productRepository.recordEvent(
        user.id,
        name === 'run_failed'
          ? { ...event, name, reason: 'network_unavailable' }
          : { ...event, name },
      );
    }
    for (const timingOutcome of ['all', 'delivered', 'failed', 'cancelled', 'empty'] as const) {
      const data = await adminService.overview(new Date('2026-10-23T12:00:00Z'), {
        timingMode: productMode,
        timingDays: 1,
        timingVersion: '1.3.0',
        timingPlatform: 'windows',
        timingUserId: user.id,
        timingOutcome,
      });
      expect(data.deliverySamples).toHaveLength(timingOutcome === 'all' ? 4 : 1);
      expect(data.stopKeyToTerminalMs?.sampleCount).toBe(data.deliverySamples.length);
      for (const sample of data.deliverySamples) {
        expect(await productRepository.timingSample(sample.clientEventId)).toMatchObject({
          productMode,
          outcome: sample.outcome,
          stopKeyToDeliveryMs: 100,
        });
      }
    }
  },
);

it('失败 ASR 尝试诊断保留到 Admin 详情，零值、历史空值与幂等均不丢失', async () => {
  const eventId = randomUUID();
  const input = {
    eventId,
    name: 'run_failed' as const,
    mode: 'dictation' as const,
    platform: 'macos' as const,
    clientVersion: '1.3.2',
    reason: 'service_unavailable' as const,
    stopKeyToDeliveryMs: 21241,
    realtimeAsrResult: 'error' as const,
    realtimeAsrFailureStep: 'stream' as const,
    asrFinishWaitMs: 0,
    asrFinishResult: 'closed' as const,
    fileAsrWaitMs: 20041,
    fileAsrFailureStep: 'request' as const,
    fileAsrResult: 'timeout' as const,
  };
  await productRepository.recordEvent(user.id, input);
  await productRepository.recordEvent(user.id, { ...input, fileAsrWaitMs: 1 });

  expect(await productRepository.timingSample(eventId)).toMatchObject({
    realtimeAsrResult: 'error',
    realtimeAsrFailureStep: 'stream',
    outcome: 'failed',
    asrFinishWaitMs: 0,
    asrFinishResult: 'closed',
    fileAsrWaitMs: 20041,
    fileAsrFailureStep: 'request',
    fileAsrResult: 'timeout',
    stopKeyToAsrFinishedMs: null,
    calls: null,
  });
  const oldId = randomUUID();
  await productRepository.recordEvent(user.id, {
    eventId: oldId,
    name: 'run_failed',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.3.1',
    reason: 'service_unavailable',
  });

  expect(await productRepository.timingSample(oldId)).toMatchObject({
    realtimeAsrResult: null,
    realtimeAsrFailureStep: null,
    asrFinishWaitMs: null,
    asrFinishResult: null,
    fileAsrWaitMs: null,
    fileAsrFailureStep: null,
    fileAsrResult: null,
  });
});

it('实时诊断通过观察补报补齐，并将结果与失败步骤作为同一快照保留', async () => {
  const eventId = randomUUID();
  const input = {
    eventId,
    name: 'run_editable_inserted' as const,
    mode: 'dictation' as const,
    platform: 'macos' as const,
    clientVersion: '1.3.2',
  };
  await productRepository.recordEvent(user.id, input);
  await productRepository.recordEvent(user.id, {
    ...input,
    dictationObservation: 'unmodified',
    realtimeAsrResult: 'succeeded',
    realtimeAsrFailureStep: null,
  });
  await productRepository.recordEvent(user.id, {
    ...input,
    realtimeAsrResult: 'error',
    realtimeAsrFailureStep: 'connect',
  });

  expect(await productRepository.timingSample(eventId)).toMatchObject({
    realtimeAsrResult: 'succeeded',
    realtimeAsrFailureStep: null,
  });
});

it('样本邮箱按事件所属账户关联，不混入其他账户邮箱', async () => {
  const other = await userRepository.findOrCreateByEmail('other-sample@pressay.ai');
  for (const owner of [user, other]) {
    const eventId = randomUUID();
    await productRepository.recordEvent(owner.id, {
      eventId,
      name: 'run_failed',
      mode: 'dictation',
      reason: 'unknown',
      platform: 'macos',
      clientVersion: '1.3.1',
    });
    expect(await productRepository.timingSample(eventId)).toMatchObject({
      userId: owner.id,
      email: owner.email,
    });
  }
});
