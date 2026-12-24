import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { productRepository } from '../../src/data-access/product.repository.js';
import { productAnalyticsRepository } from '../../src/data-access/product-analytics.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';

let database: EmbeddedPostgresDatabase;
beforeAll(async () => {
  database = await startEmbeddedPostgres();
  __setPoolForTests(database.pool);
}, 60_000);
afterAll(async () => {
  __setPoolForTests(null);
  await database?.stop();
});
beforeEach(async () => {
  await database.pool.query('TRUNCATE users CASCADE');
  await database.pool.query('TRUNCATE product_active_months, product_retention_weeks');
  await database.pool.query(
    "UPDATE product_analytics_state SET started_at = '2025-01-01T00:00:00Z'",
  );
});
async function user(email: string, registered: string) {
  const account = await userRepository.findOrCreateByEmail(email);
  await database.pool.query('UPDATE users SET created_at = $2 WHERE id = $1', [
    account.id,
    registered,
  ]);
  return account.id;
}
async function active(id: string, ...days: string[]) {
  for (const day of days)
    await database.pool.query('INSERT INTO product_active_days VALUES ($1, $2)', [id, day]);
}
describe('产品分析真实 PostgreSQL 行为', () => {
  it('口述观察先到时补入链路诊断，重复上报不改写，失败任务也可按事件查询', async () => {
    const userId = await user('trace@example.test', '2026-09-25T00:00:00Z');
    const event = {
      eventId: randomUUID(),
      name: 'run_editable_inserted',
      mode: 'dictation',
      platform: 'macos',
      clientVersion: '1.8.0',
    } as const;
    const row = {
      kind: 'realtime',
      provider: 'soniox',
      startMs: 1,
      durationMs: 2000,
      stage: 'tls',
      error: 'timeout',
    } as const;
    await productRepository.recordEvent(userId, { ...event, dictationObservation: 'unmodified' });
    await productRepository.recordEvent(userId, { ...event, speechTrace: [row] });
    await productRepository.recordEvent(userId, {
      ...event,
      speechTrace: [{ ...row, durationMs: 9 }],
    });
    expect((await productRepository.timingSample(event.eventId))?.speechTrace).toEqual([row]);
    const failed = {
      ...event,
      eventId: randomUUID(),
      name: 'run_failed',
      reason: 'service_unavailable',
      speechTrace: [row],
    } as const;
    await productRepository.recordEvent(userId, { ...failed, speechTrace: [row] });
    expect((await productRepository.timingSample(failed.eventId))?.speechTrace).toEqual([row]);
  });
  it('[analytics.daily-idempotent] 原始事件幂等、跨设备首次使用唯一、同日活动压缩且账户隔离', async () => {
    const a = await user('a@test.ai', '2025-01-06Z');
    const b = await user('b@test.ai', '2025-01-06Z');
    const send = (id: string, name: 'app_active' | 'first_run', eventId = randomUUID()) =>
      productRepository.recordEvent(id, {
        eventId,
        name,
        platform: 'macos',
        clientVersion: '0.9.0',
      });
    const retry = randomUUID();
    await Promise.all([
      send(a, 'app_active', retry),
      send(a, 'app_active', retry),
      send(a, 'app_active'),
      send(a, 'first_run'),
      send(a, 'first_run'),
      send(b, 'first_run'),
      send(b, 'app_active'),
    ]);

    expect(
      (await database.pool.query('SELECT count(*)::int AS n FROM client_events')).rows[0].n,
    ).toBe(5);
    expect(
      (await database.pool.query('SELECT count(*)::int AS n FROM product_active_days')).rows[0].n,
    ).toBe(2);

    await database.pool.query('DELETE FROM users WHERE id = $1', [a]);

    expect((await database.pool.query('SELECT user_id FROM product_active_days')).rows).toEqual([
      { user_id: b },
    ]);
  });
  it('[analytics.history-retained] 跨日去重月活，先固化再清理，首次使用及历史汇总长期保留', async () => {
    const a = await user('a@test.ai', '2025-01-06Z');
    const b = await user('b@test.ai', '2025-01-06Z');
    await active(a, '2025-01-07Z', '2025-01-08Z', '2025-01-31Z');
    await active(b, '2025-01-31Z');
    for (const name of ['first_run', 'app_active', 'onboarding_started']) {
      await database.pool.query(
        `INSERT INTO client_events (id, user_id, name, created_at)
        VALUES ($1, $2, $3, '2025-01-07Z')`,
        [randomUUID(), a, name],
      );
    }
    await productAnalyticsRepository.maintain(new Date('2025-03-09T00:00:00Z'));

    expect(
      (
        await database.pool.query(
          "SELECT active_users FROM product_active_months WHERE month_start = '2025-01-01Z'",
        )
      ).rows,
    ).toEqual([{ active_users: 2 }]);
    expect((await database.pool.query('SELECT name FROM client_events')).rows).toEqual([
      { name: 'first_run' },
    ]);
    expect(
      (await database.pool.query('SELECT count(*)::int AS n FROM product_active_days')).rows[0].n,
    ).toBe(4);

    await productAnalyticsRepository.maintain(new Date('2026-03-09T00:00:00Z'));

    expect((await database.pool.query('SELECT * FROM product_active_days')).rows).toEqual([]);
    await database.pool.query('DELETE FROM users');
    await productAnalyticsRepository.maintain(new Date('2026-04-09T00:00:00Z'));

    expect(
      (
        await database.pool.query(
          "SELECT active_users FROM product_active_months WHERE month_start = '2025-01-01Z'",
        )
      ).rows,
    ).toEqual([{ active_users: 2 }]);
  });
  it('[analytics.cohort-mature] UTC 注册周分组，日差按各自注册日，等全周观察完 D30 才固化', async () => {
    const a = await user('a@test.ai', '2025-01-06T23:50:00Z');
    const b = await user('b@test.ai', '2025-01-12T00:01:00Z');
    await active(a, '2025-01-07Z', '2025-01-13Z', '2025-02-05Z');
    await active(b, '2025-01-13Z', '2025-02-11Z');
    await productAnalyticsRepository.maintain(new Date('2025-02-11T23:59:59Z'));

    expect((await database.pool.query('SELECT * FROM product_retention_weeks')).rows).toEqual([]);

    await productAnalyticsRepository.maintain(new Date('2025-02-12T00:00:00Z'));

    expect(
      (
        await database.pool.query(
          'SELECT registered_users, d1_users, d7_users, d30_users FROM product_retention_weeks',
        )
      ).rows,
    ).toEqual([{ registered_users: 2, d1_users: 2, d7_users: 1, d30_users: 2 }]);
  });
  it('[analytics.coverage] 不固化启用前的观察期，不把当前月当完整月', async () => {
    await database.pool.query(
      "UPDATE product_analytics_state SET started_at = '2025-01-15T12:00:00Z'",
    );
    const a = await user('a@test.ai', '2025-01-06Z');
    await active(a, '2025-01-20Z');
    await productAnalyticsRepository.maintain(new Date('2025-03-01T00:00:00Z'));

    expect(
      (await database.pool.query('SELECT active_users FROM product_active_months')).rows,
    ).toEqual([{ active_users: 0 }]);
    expect((await database.pool.query('SELECT * FROM product_retention_weeks')).rows).toEqual([]);
  });
});

it('每日压缩失败回滚原始事件；汇总失败不删除过期明细', async () => {
  const a = await user('atomic@test.ai', '2025-01-06Z');
  await database.pool.query(
    'ALTER TABLE product_active_days ADD CONSTRAINT reject_new_days CHECK (false) NOT VALID',
  );
  try {
    await expect(
      productRepository.recordEvent(a, {
        eventId: randomUUID(),
        name: 'app_active',
        platform: 'macos',
        clientVersion: '0.9.0',
      }),
    ).rejects.toThrow();
    expect((await database.pool.query('SELECT * FROM client_events')).rows).toEqual([]);
  } finally {
    await database.pool.query('ALTER TABLE product_active_days DROP CONSTRAINT reject_new_days');
  }
  await database.pool.query(
    `INSERT INTO client_events (id, user_id, name, created_at)
    VALUES ($1, $2, 'app_active', '2025-01-01Z')`,
    [randomUUID(), a],
  );
  await database.pool.query(
    'ALTER TABLE product_active_months ADD CONSTRAINT reject_months CHECK (false) NOT VALID',
  );
  try {
    await expect(productAnalyticsRepository.maintain(new Date('2025-04-01Z'))).rejects.toThrow();
    expect(
      (await database.pool.query('SELECT count(*)::int AS n FROM client_events')).rows[0].n,
    ).toBe(1);
  } finally {
    await database.pool.query('ALTER TABLE product_active_months DROP CONSTRAINT reject_months');
  }
});

it('60 天按精确时刻删除，13 个月按 UTC 日历月回收', async () => {
  const a = await user('boundary@test.ai', '2025-01-06Z');
  const now = new Date('2026-03-31T12:00:00Z');
  const boundary = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
  for (const date of [boundary, new Date(boundary.getTime() - 1)]) {
    await database.pool.query(
      `INSERT INTO client_events (id, user_id, name, created_at)
      VALUES ($1, $2, 'app_active', $3)`,
      [randomUUID(), a, date],
    );
  }
  await active(a, '2025-02-27Z', '2025-02-28Z');
  await productAnalyticsRepository.maintain(now);

  expect((await database.pool.query('SELECT created_at FROM client_events')).rows).toEqual([
    { created_at: boundary },
  ]);
  expect((await database.pool.query('SELECT active_day FROM product_active_days')).rows).toEqual([
    { active_day: new Date('2025-02-28Z') },
  ]);
});

it('[events.first-run-unique] 清理过期明细后仍保留首次使用，跨年再次触发不产生第二行', async () => {
  const a = await user('first@test.ai', '2025-01-06Z');
  await productRepository.recordEvent(a, {
    eventId: randomUUID(),
    name: 'first_run',
    platform: 'macos',
    clientVersion: '0.9.0',
  });
  await database.pool.query(
    "UPDATE client_events SET created_at = '2025-01-06Z' WHERE user_id = $1",
    [a],
  );
  await productAnalyticsRepository.maintain(new Date('2026-03-01Z'));
  await productRepository.recordEvent(a, {
    eventId: randomUUID(),
    name: 'first_run',
    platform: 'windows',
    clientVersion: '1.0.0',
  });

  expect(
    (
      await database.pool.query(
        'SELECT platform, created_at FROM client_events WHERE user_id = $1',
        [a],
      )
    ).rows,
  ).toEqual([{ platform: 'macos', created_at: new Date('2025-01-06Z') }]);
});

it('维护长时间中断后，先补算历史月活及留存再删除过期每日活跃', async () => {
  const a = await user('catchup@test.ai', '2025-01-06Z');
  await active(a, '2025-01-07Z', '2025-01-13Z', '2025-02-05Z');
  await productAnalyticsRepository.maintain(new Date('2026-05-01Z'));

  expect(
    (
      await database.pool.query(
        "SELECT active_users FROM product_active_months WHERE month_start = '2025-01-01Z'",
      )
    ).rows,
  ).toEqual([{ active_users: 1 }]);
  expect(
    (
      await database.pool.query(
        "SELECT d1_users, d7_users, d30_users FROM product_retention_weeks WHERE week_start = '2025-01-06Z'",
      )
    ).rows,
  ).toEqual([{ d1_users: 1, d7_users: 1, d30_users: 1 }]);
  expect((await database.pool.query('SELECT * FROM product_active_days')).rows).toEqual([]);
});

it('[speech.timing-retention] 停止诊断幂等、60 天边界与销户删除', async () => {
  const { recordSpeechRunTiming } =
    await import('../../src/data-access/speech-run-timing.repository.js');
  const userId = await user('timing@test.ai', '2025-01-06Z');
  const runId = randomUUID();
  const timing = {
    runId,
    userId,
    mode: 'dictation',
    stopReceivedToFinalSendMs: 100,
    tailMs: 60,
    settlementMs: 10,
    tailFullInputChars: 1234,
    tailFullOutputChars: 56,
    calls: [],
  };
  const columns = (
    await database.pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'speech_run_timings'",
    )
  ).rows.map((row) => row.column_name);

  expect(columns).not.toContain('wait_revision_ms');
  expect(columns).not.toContain('buffer_chars');
  expect(columns).not.toContain('pending_chars');
  await recordSpeechRunTiming(timing);
  await recordSpeechRunTiming({ ...timing, stopReceivedToFinalSendMs: 999 });

  expect(
    (
      await database.pool.query(
        'SELECT stop_received_to_final_send_ms, tail_full_input_chars, tail_full_output_chars FROM speech_run_timings',
      )
    ).rows,
  ).toEqual([
    {
      stop_received_to_final_send_ms: 100,
      tail_full_input_chars: 1234,
      tail_full_output_chars: 56,
    },
  ]);
  await database.pool.query("UPDATE speech_run_timings SET created_at = '2025-01-01Z'");
  await productAnalyticsRepository.maintain(new Date('2025-03-02Z'));

  expect(
    (await database.pool.query('SELECT count(*)::int AS n FROM speech_run_timings')).rows[0].n,
  ).toBe(1);

  await productAnalyticsRepository.maintain(new Date('2025-03-03Z'));

  expect((await database.pool.query('SELECT * FROM speech_run_timings')).rows).toEqual([]);
  await recordSpeechRunTiming({ ...timing, stopReceivedToFinalSendMs: null });
  await database.pool.query('DELETE FROM users WHERE id = $1', [userId]);

  expect((await database.pool.query('SELECT * FROM speech_run_timings')).rows).toEqual([]);
});

it('[admin.timing-sample-detail] 样本清单与聚合同源且按 event ID 读取任意详情，并列稳定、缺失不换样本、关联校验账户且只返回无正文字段', async () => {
  const pool = database.pool;
  const account = await userRepository.findOrCreateByEmail('longest@pressay.ai');
  const now = new Date('2026-09-28T12:00:00Z');

  expect(
    (await productRepository.timingOverview(new Date('2026-09-28T00:00:00Z'), now)).deliverySamples,
  ).toEqual([]);
  const runId = randomUUID();
  const oldest = '00000000-0000-4000-8000-000000000001';
  const selected = '00000000-0000-4000-8000-000000000002';
  const insert = (
    id: string,
    name: string,
    ms: number,
    at: string,
    mode: string | null = 'dictation',
  ) =>
    pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,stop_sent_to_final_received_ms,server_run_id,created_at,start_key_pressed_at)
     VALUES ($1,$2,$3,$4,$5,800,$6,$7,$7)`,
      [id, account.id, name, mode, ms, runId, at],
    );
  await insert(oldest, 'run_editable_inserted', 1000, '2026-09-28T01:00:00Z');
  await insert(selected, 'run_non_editable_history', 1000, '2026-09-28T02:00:00Z');
  await insert(
    '00000000-0000-4000-8000-000000000003',
    'run_editable_clipboard',
    1000,
    '2026-09-28T02:00:00Z',
  );
  for (const [name, at, mode] of [
    ['run_failed', '2026-09-28T02:00:00Z', 'dictation'],
    ['run_cancelled', '2026-09-28T02:00:00Z', 'dictation'],
    ['run_editable_inserted', '2026-09-27T23:59:59Z', 'dictation'],
    ['run_editable_inserted', '2026-09-28T12:00:00Z', 'dictation'],
    ['run_editable_inserted', '2026-09-28T02:00:00Z', null],
    ['run_editable_inserted', '2026-09-28T02:00:00Z', 'command'],
  ] as const)
    await insert(randomUUID(), name, 9999, at, mode);
  const overview = await productRepository.timingOverview(new Date('2026-09-28T00:00:00Z'), now);

  expect(overview.stopKeyToDeliveryMs.maxMs).toBe(1000);
  expect(overview.deliverySamples.filter((sample) => sample.outcome === 'delivered')).toEqual(
    [selected, '00000000-0000-4000-8000-000000000003', oldest].map((clientEventId) => ({
      clientEventId,
      stopKeyToDeliveryMs: 1000,
      outcome: 'delivered',
      reason: null,
      startedAt: clientEventId === oldest ? '2026-09-28T01:00:00.000Z' : '2026-09-28T02:00:00.000Z',
    })),
  );
  expect(overview.deliverySamples).toHaveLength(5);
  expect(
    overview.deliverySamples
      .slice(0, 2)
      .map((sample) => sample.outcome)
      .sort(),
  ).toEqual(['cancelled', 'failed']);

  const detail = await productRepository.timingSample(selected);

  expect((await productRepository.timingSample(oldest))?.clientEventId).toBe(oldest);
  expect(detail).toEqual({
    realtimeAsrResult: null,
    realtimeAsrFailureStep: null,
    asrFinishWaitMs: null,
    realtimeGrantWaitMs: null,
    realtimeGrantAttempts: null,
    speechTrace: null,
    asrFinishResult: null,
    fileAsrWaitMs: null,
    fileAsrFailureStep: null,
    fileAsrResult: null,
    email: account.email,
    clientEventId: selected,
    serverRunId: runId,
    userId: account.id,
    mode: 'dictation',
    productMode: 'dictation',
    deliveryIntent: undefined,
    platform: null,
    outcome: 'delivered',
    reason: null,
    fileAsrEnabled: null,
    audioDurationMs: null,
    stopKeyToDeliveryMs: 1000,
    stopSentToFinalReceivedMs: 800,
    stopReceivedToFinalSendMs: null,
    stopKeyToStopSentMs: null,
    finalReceivedToDeliveryMs: null,
    stopKeyToAsrFinishedMs: null,
    asrFinishedToStopSentMs: null,
    tailMs: null,
    settlementMs: null,
    tailFullInputChars: null,
    tailFullOutputChars: null,
    calls: null,
  });
  for (const platform of ['macos', 'windows', 'ios', 'android', 'web']) {
    await pool.query('UPDATE client_events SET platform = $2 WHERE id = $1', [selected, platform]);
    expect((await productRepository.timingSample(selected))?.platform).toBe(platform);
  }
  await pool.query('UPDATE client_events SET platform = NULL WHERE id = $1', [selected]);
  const other = await userRepository.findOrCreateByEmail('unrelated@pressay.ai');
  const call = {
    phase: 'tail',
    revision: 2,
    tier: 'full',
    attempt: 1,
    model: 'test-model',
    startMs: -10,
    endMs: 650,
    inputTokens: 20,
    outputTokens: 10,
    cacheReadInputTokens: null,
    cacheWriteInputTokens: null,
    outcome: 'completed',
    escalation: 'model_requested',
    diagnostics: {
      durationMs: 660,
      providerLatencyMs: 600,
      sdkAttempts: 1,
      sdkRetryDelayMs: 0,
      requestId: 'bedrock-123',
    },
  };
  await pool.query(
    `INSERT INTO speech_run_timings (run_id,user_id,mode,stop_received_to_final_send_ms,tail_ms,settlement_ms,tail_full_input_chars,tail_full_output_chars,calls,created_at)
    VALUES ($1,$2,'dictation',700,650,50,120,40,$3,'2026-09-28T02:00:00Z')`,
    [
      runId,
      other.id,
      JSON.stringify([
        {
          ...call,
          prompt: 'must not escape',
          diagnostics: { ...call.diagnostics, payload: 'must not escape' },
        },
      ]),
    ],
  );

  expect((await productRepository.timingSample(selected))?.calls).toBeNull();

  await pool.query('UPDATE speech_run_timings SET user_id=$1 WHERE run_id=$2', [account.id, runId]);

  expect(await productRepository.timingSample(selected)).toEqual({
    ...detail,
    stopReceivedToFinalSendMs: 700,
    tailMs: 650,
    settlementMs: 50,
    tailFullInputChars: 120,
    tailFullOutputChars: 40,
    calls: [call],
  });
  const { cacheReadInputTokens: _read, cacheWriteInputTokens: _write, ...legacyCall } = call;
  for (const [model, inputTokens, ordinary] of [
    ['qwen3.7-max', 4242, 786],
    ['us.openai.gpt-6-sol', 2, 2],
  ] as const) {
    await pool.query('UPDATE speech_run_timings SET calls=$1 WHERE run_id=$2', [
      JSON.stringify([{ ...legacyCall, model, inputTokens, cachedInputTokens: 3456 }]),
      runId,
    ]);
    expect((await productRepository.timingSample(selected))?.calls).toEqual([
      {
        ...legacyCall,
        model,
        inputTokens: ordinary,
        cacheReadInputTokens: 3456,
        cacheWriteInputTokens: null,
      },
    ]);
  }
  await pool.query(
    'UPDATE client_events SET stop_sent_to_final_received_ms=NULL,server_run_id=NULL WHERE id=$1',
    [selected],
  );

  expect(await productRepository.timingSample(selected)).toEqual({
    ...detail,
    stopSentToFinalReceivedMs: null,
    serverRunId: null,
  });
  expect(await productRepository.timingSample(randomUUID())).toBeNull();
  for (const [name, outcome] of [
    ['run_failed', 'failed'],
    ['run_cancelled', 'cancelled'],
    ['run_empty', 'empty'],
  ]) {
    await pool.query('UPDATE client_events SET name=$1 WHERE id=$2', [name, selected]);
    expect(await productRepository.timingSample(selected)).toMatchObject({
      clientEventId: selected,
      outcome,
    });
  }
  await pool.query(
    "UPDATE client_events SET name='run_editable_inserted',mode='command' WHERE id=$1",
    [selected],
  );

  expect(await productRepository.timingSample(selected)).toMatchObject({
    mode: 'command',
    productMode: 'command',
    calls: null,
    stopSentToFinalReceivedMs: null,
  });

  await pool.query(
    "UPDATE client_events SET mode='dictation',stop_key_to_delivery_ms=NULL WHERE id=$1",
    [selected],
  );

  expect(await productRepository.timingSample(selected)).toMatchObject({
    outcome: 'delivered',
    stopKeyToDeliveryMs: null,
  });
});

it('[admin.delivery-sample-index] 索引完整携带缓存耗时，长度与样本数一致且排序稳定', async () => {
  const account = await userRepository.findOrCreateByEmail('sample-index@pressay.ai');
  const since = new Date('2026-09-28T00:00:00Z');
  const now = new Date('2026-09-30T12:00:00Z');
  const ids = [
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000003',
  ];
  for (const [index, ms, at] of [
    [2, 100, '2026-09-29T01:00:00Z'],
    [0, 100, '2026-09-29T00:00:00Z'],
    [1, 100, '2026-09-29T01:00:00Z'],
  ] as const) {
    await database.pool.query(
      `INSERT INTO client_events (id,user_id,name,mode,stop_key_to_delivery_ms,created_at,start_key_pressed_at)
      VALUES ($1,$2,'run_editable_inserted','dictation',$3,$4,$4)`,
      [ids[index], account.id, ms, at],
    );
  }
  const overview = await productRepository.timingOverview(since, now);

  expect(overview.deliverySamples).toEqual(
    [ids[1], ids[2], ids[0]].map((clientEventId) => ({
      clientEventId,
      stopKeyToDeliveryMs: 100,
      outcome: 'delivered',
      reason: null,
      startedAt: clientEventId === ids[0] ? '2026-09-29T00:00:00.000Z' : '2026-09-29T01:00:00.000Z',
    })),
  );
  expect(overview.deliverySamples).toHaveLength(overview.stopKeyToDeliveryMs.sampleCount);
  expect(new Set(overview.deliverySamples.map((sample) => sample.clientEventId)).size).toBe(3);
  for (const item of overview.deliverySamples) {
    expect((await productRepository.timingSample(item.clientEventId))?.stopKeyToDeliveryMs).toBe(
      item.stopKeyToDeliveryMs,
    );
  }
});
