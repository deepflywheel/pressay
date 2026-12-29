import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import {
  SPEECH_FILE_MAX_BYTES,
  SPEECH_FILE_MAX_DURATION_MS,
  CLIENT_EVENT_NAME_SCHEMA,
} from '@pressay/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

process.env['NODE_ENV'] = 'development';
process.env['PRESSAY_FREE_WEEKLY_WORD_LIMIT'] = '50000';

import type { Pool } from 'pg';

import { productRepository } from '../../src/data-access/product.repository.js';
import { sessionRepository } from '../../src/data-access/session.repository.js';
import type { UserAccount } from '../../src/data-access/user.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { speechFileService } from '../../src/modules/speech-files/service.js';
import { registerMeRoutes } from '../../src/modules/me/route.js';
import { registerProductRoutes } from '../../src/modules/product/route.js';
import {
  countRealtimeAsrFailure,
  countRunFailure,
  resetRunFailureAlarmForTesting,
  runFailureStage,
} from '../../src/modules/product/run-failure-alarm.js';
import {
  countSpeechConnectFailure,
  resetSpeechConnectAlarmForTesting,
} from '../../src/modules/product/speech-connect-alarm.js';
import { captureAlarmMetrics } from '../helpers/alarm-metrics.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

let pool: Pool;
let user: UserAccount;
let token: string;
const apps = new Set<ReturnType<typeof Fastify>>();
const metrics = captureAlarmMetrics();

function app() {
  const instance = Fastify();
  apps.add(instance);
  instance.addHook('onClose', async () => {
    apps.delete(instance);
  });
  registerProductRoutes(instance);
  registerMeRoutes(instance);
  return instance;
}

afterEach(async () => {
  await Promise.all([...apps].map((instance) => instance.close()));
  apps.clear();
});

useIsolatedDatabase(async (database) => {
  pool = database.pool;
  user = await userRepository.findOrCreateByEmail('product@pressay.ai');
  token = (await sessionRepository.create(user.id, 3_600)).token;
});

describe('0.4 产品与商业闭环', () => {
  it('文件能力随 me 返回，四端可启用，未知客户端关闭', async () => {
    const capabilities = vi.spyOn(speechFileService, 'capabilities').mockReturnValue({
      enabled: true,
      provider: 'elevenlabs',
      maxBytes: SPEECH_FILE_MAX_BYTES,
      maxDurationMs: SPEECH_FILE_MAX_DURATION_MS,
    });
    const instance = app();
    try {
      for (const [client, enabled] of [
        ['pressay-macos/1.1.1', true],
        ['pressay-windows/1.1.1', true],
        ['pressay-ios/1.1.1', true],
        ['pressay-android/1.1.1', true],
        ['', false],
      ] as const) {
        const response = await instance.inject({
          method: 'GET',
          url: '/v1/me',
          headers: {
            authorization: `Bearer ${token}`,
            ...(client ? { 'x-df-client': client } : {}),
          },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json().speechFileCapabilities).toEqual({
          enabled,
          provider: enabled ? 'elevenlabs' : null,
          maxBytes: SPEECH_FILE_MAX_BYTES,
          maxDurationMs: SPEECH_FILE_MAX_DURATION_MS,
        });
      }
    } finally {
      capabilities.mockRestore();
      await instance.close();
    }
  });
  it('GET me 的 entitlement 只承载额度来源；价格与结账开放状态归官网', async () => {
    const instance = app();
    const response = await instance.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      entitlement: { source: 'free' },
      quota: { wordsLimitPerPeriod: 50_000 },
    });
    await instance.close();
  });

  it('首选语音供应商是账户事实并经 PATCH /v1/me/preferences 跨请求持久化', async () => {
    const instance = app();
    const updated = await instance.inject({
      method: 'PATCH',
      url: '/v1/me/preferences',
      headers: { authorization: `Bearer ${token}` },
      payload: { speechProvider: 'bailian' },
    });

    expect(updated.statusCode).toBe(200);
    // The response represents the preferences themselves, which are identical to the preferences field in GET /v1/me.
    expect(updated.json().speechProvider).toBe('bailian');

    const loaded = await instance.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(loaded.json().preferences.speechProvider).toBe('bailian');
    await instance.close();
  });

  it('历史保留期是闭合取值名，"forever" 原样往返，不被折成天数', async () => {
    const instance = app();
    const updated = await instance.inject({
      method: 'PATCH',
      url: '/v1/me/preferences',
      headers: { authorization: `Bearer ${token}` },
      payload: { historyRetention: 'forever' },
    });

    expect(updated.statusCode).toBe(200);
    expect(updated.json().historyRetention).toBe('forever');

    // The value name remains the same across requests and across columns: none of the days can be referred to as "permanent".
    // Therefore, neither side can downgrade the 'permanent' silence to a certain number of days and then actually delete the history.
    const loaded = await instance.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(loaded.json().preferences.historyRetention).toBe('forever');
    await instance.close();
  });

  it('说话语言值域闭合：目录外的语言被拒绝，而不是保存「成功」后静默丢弃', async () => {
    const instance = app();
    const accepted = await instance.inject({
      method: 'PATCH',
      url: '/v1/me/preferences',
      headers: { authorization: `Bearer ${token}` },
      payload: { spokenLanguages: ['zh', 'en'] },
    });

    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().spokenLanguages).toEqual(['zh', 'en']);

    // "ko" is a valid BCP-47 tag but not included in the accepted ASR catalog. It will pass the wire validation when the open range is available.
    // Once again, it is quietly discarded after local normalization. Users see the save success, but that language never takes effect; the closed enumeration is changed to 400.
    const rejected = await instance.inject({
      method: 'PATCH',
      url: '/v1/me/preferences',
      headers: { authorization: `Bearer ${token}` },
      payload: { spokenLanguages: ['zh', 'ko'] },
    });

    expect(rejected.statusCode).toBe(400);

    const loaded = await instance.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(loaded.json().preferences.spokenLanguages).toEqual(['zh', 'en']);
    await instance.close();
  });

  /**
   * Whether the guidance is completed, categorized by platform: one row for each of the four platforms, in the same format as Typeless.
   * The platform retrieves the requested `X-DF-Client`; old clients such as Desktop 1.0.1 still read and write the same field, with semantics specific to their own platform.
   */
  async function onboardingSeenBy(
    instance: ReturnType<typeof app>,
    client: string | null,
  ): Promise<boolean> {
    const response = await instance.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { authorization: `Bearer ${token}`, ...(client ? { 'x-df-client': client } : {}) },
    });
    expect(response.statusCode).toBe(200);
    return response.json().preferences.onboardingCompleted as boolean;
  }

  async function markOnboarding(
    instance: ReturnType<typeof app>,
    client: string | null,
    value: boolean,
  ): Promise<boolean> {
    const response = await instance.inject({
      method: 'PATCH',
      url: '/v1/me/preferences',
      headers: { authorization: `Bearer ${token}`, ...(client ? { 'x-df-client': client } : {}) },
      payload: { onboardingCompleted: value },
    });
    expect(response.statusCode).toBe(200);
    return response.json().onboardingCompleted as boolean;
  }

  async function storedOnboarding(): Promise<Record<string, boolean>> {
    const result = await pool.query(
      `SELECT onboarding_completed, onboarding_completed_macos, onboarding_completed_windows,
      onboarding_completed_ios, onboarding_completed_android FROM user_preferences WHERE user_id = $1`,
      [user.id],
    );
    return result.rows[0] as Record<string, boolean>;
  }

  it('[preferences.onboarding-per-platform] 一个平台走完引导，其余三个平台仍要各自走一遍', async () => {
    const instance = app();

    expect(await markOnboarding(instance, 'pressay-ios/1.0.0', true)).toBe(true);
    expect(await onboardingSeenBy(instance, 'pressay-ios/1.0.0')).toBe(true);
    expect(await onboardingSeenBy(instance, 'pressay-android/1.0.0')).toBe(false);
    expect(await onboardingSeenBy(instance, 'pressay-macos/1.0.1')).toBe(false);
    expect(await onboardingSeenBy(instance, 'pressay-windows/1.0.1')).toBe(false);

    // Desktop 1.0.1 still sends the same field, only to the section on its own platform.
    expect(await markOnboarding(instance, 'pressay-macos/1.0.1', true)).toBe(true);
    expect(await markOnboarding(instance, 'pressay-ios/1.0.0', false)).toBe(false);
    expect(await onboardingSeenBy(instance, 'pressay-macos/1.0.1')).toBe(true);
    expect(await onboardingSeenBy(instance, 'pressay-ios/1.0.0')).toBe(false);
    await instance.close();
  });

  it('[preferences.onboarding-unidentified-account-level] 独立于版本准入的偏好处理器在无平台时使用账户级兼容值', async () => {
    const instance = app();

    expect(await onboardingSeenBy(instance, null)).toBe(false);

    await markOnboarding(instance, 'pressay-android/1.0.0', true);

    expect(await onboardingSeenBy(instance, null)).toBe(true);
    // If the shape is invalid, the head will be treated as unreported.
    expect(await onboardingSeenBy(instance, 'not-a-client')).toBe(true);

    expect(await markOnboarding(instance, null, false)).toBe(false);
    expect(await onboardingSeenBy(instance, null)).toBe(false);
    expect(await onboardingSeenBy(instance, 'pressay-android/1.0.0')).toBe(true);
    await instance.close();
  });

  it('[user-preferences.onboarding-legacy-tracks-platforms] 写任一平台那一格时兼容列同时写成四格之或', async () => {
    const instance = app();
    await markOnboarding(instance, 'pressay-windows/1.0.1', true);

    expect(await storedOnboarding()).toEqual({
      onboarding_completed: true,
      onboarding_completed_macos: false,
      onboarding_completed_windows: true,
      onboarding_completed_ios: false,
      onboarding_completed_android: false,
    });
    await markOnboarding(instance, 'pressay-ios/1.0.0', true);
    await markOnboarding(instance, 'pressay-windows/1.0.1', false);

    expect((await storedOnboarding()).onboarding_completed).toBe(true);

    await markOnboarding(instance, 'pressay-ios/1.0.0', false);

    expect((await storedOnboarding()).onboarding_completed).toBe(false);
    await instance.close();
  });

  it('已删除的 Pro 通知登记入口返回 404', async () => {
    const instance = app();
    const response = await instance.inject({
      method: 'POST',
      url: '/v1/commerce/pro-interests',
      payload: { email: 'hello@example.com', locale: 'zh-CN', platform: 'web', consent: true },
    });

    expect(response.statusCode).toBe(404);
    await instance.close();
  });

  it.each([
    ['pressay-harmony/1.8.0', 'harmony'],
    ['pressay-android-direct/1.8.0', 'android'],
  ])('%s 上报键盘终态时按版本组区分平台并保留首次按键时间', async (client, platform) => {
    const instance = app();
    const response = await instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${token}`, 'x-df-client': client },
      payload: {
        eventId: '5b2e7f00-0000-4000-8000-000000000007',
        name: 'run_editable_inserted',
        mode: 'dictation',
        platform: 'android',
        clientVersion: '1.8.0',
        startKeyPressedAt: '2026-12-24T12:00:00+08:00',
      },
    });
    expect(response.statusCode).toBe(204);
    const result = await pool.query('SELECT platform, start_key_pressed_at FROM client_events');
    expect(result.rows).toEqual([
      { platform, start_key_pressed_at: new Date('2026-12-24T04:00:00Z') },
    ]);
    await instance.close();
  });

  it('[events.rejects-body-content] 产品事件必须登录，且契约拒绝正文或任意上下文', async () => {
    const instance = app();
    const unauthorized = await instance.inject({
      method: 'POST',
      url: '/v1/events',
      payload: { name: 'onboarding_started', platform: 'macos', clientVersion: '0.4.0' },
    });

    expect(unauthorized.statusCode).toBe(401);

    const rejected = await instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: 'run_editable_inserted',
        mode: 'dictation',
        platform: 'macos',
        clientVersion: '0.4.0',
        text: '不得收集正文',
      },
    });

    expect(rejected.statusCode).toBe(400);

    const accepted = await instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        eventId: '5b2e7f00-0000-4000-8000-000000000003',
        name: 'run_editable_inserted',
        mode: 'dictation',
        platform: 'macos',
        clientVersion: '0.4.0',
      },
    });

    expect(accepted.statusCode).toBe(204);

    const result = await pool.query<{
      name: string;
      mode: string;
      platform: string;
      client_version: string;
      reason: string | null;
    }>('SELECT name, mode, platform, client_version, reason FROM client_events');
    // The result is carried by name, and no derived copy of the client event is stored; the landing point is only written directly, and the entity does not have this column.
    expect(result.rows).toEqual([
      {
        name: 'run_editable_inserted',
        mode: 'dictation',
        platform: 'macos',
        client_version: '0.4.0',
        reason: null,
      },
    ]);
    await instance.close();
  });

  it('[events.rejects-duration] 所有事件拒绝 durationMs 且不落库', async () => {
    const instance = app();
    for (const name of CLIENT_EVENT_NAME_SCHEMA.options) {
      const response = await instance.inject({
        method: 'POST',
        url: '/v1/events',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          eventId: '8d3a2b51-4d0e-4d3e-9b0a-000000000002',
          name,
          platform: 'macos',
          clientVersion: '0.9.0',
          durationMs: 100,
          ...(name.startsWith('run_') ? { mode: 'dictation' } : {}),
          ...(name.endsWith('_failed') ? { reason: 'unknown' } : {}),
        },
      });
      expect(response.statusCode, name).toBe(400);
    }

    expect(
      (await pool.query('SELECT COUNT(*)::int AS count FROM client_events')).rows[0]?.count,
    ).toBe(0);
    await instance.close();
  });

  it('非客户端事件名不可经 /v1/events 上报：携带即 400 且不落库', async () => {
    const instance = app();
    const response = await instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        eventId: '8d3a2b51-4d0e-4d3e-9b0a-000000000001',
        name: 'dictation_started',
        platform: 'macos',
        clientVersion: '0.8.0',
      },
    });

    expect(response.statusCode).toBe(400);

    const rows = await pool.query(
      "SELECT COUNT(*)::int AS count FROM client_events WHERE name = 'dictation_started' AND platform IS NOT NULL",
    );

    expect(rows.rows[0]?.count).toBe(0);
  });

  it('Admin 聚合只读取直写成功计数', async () => {
    await productRepository.recordEvent(user.id, {
      eventId: '5b2e7f00-0000-4000-8000-000000000003',
      name: 'run_editable_inserted',
      mode: 'dictation',
      platform: 'macos',
      clientVersion: '0.4.0',
    });
    // Guide event does not enter overview: Aggregation read-only direct write success category.
    await productRepository.recordEvent(user.id, {
      eventId: '5b2e7f00-0000-4000-8000-000000000002',
      name: 'onboarding_started',
      platform: 'windows',
      clientVersion: '0.4.0',
    });
    const counts = await productRepository.overviewCounts(new Date(Date.now() - 60_000));

    expect(counts).toEqual({
      directDeliverySuccesses: 1,
    });
  });

  it('[events.run-terminal] 终态携带模式、同一 run 只落一行，旧事件名被拒绝', async () => {
    const instance = app();
    const runId = '6b2e7f00-0000-4000-8000-000000000001';
    const post = (body: Record<string, unknown>) =>
      instance.inject({
        method: 'POST',
        url: '/v1/events',
        headers: { authorization: `Bearer ${token}` },
        payload: body,
      });
    const common = { eventId: runId, platform: 'macos', clientVersion: '0.9.0' };

    expect((await post({ ...common, name: 'run_empty' })).statusCode).toBe(400);
    expect((await post({ ...common, name: 'run_empty', mode: 'command' })).statusCode).toBe(204);
    expect((await post({ ...common, name: 'run_failed', mode: 'command' })).statusCode).toBe(400);
    expect(
      (await post({ ...common, name: 'run_empty', mode: 'command', durationMs: 1 })).statusCode,
    ).toBe(400);
    for (const [index, name] of [
      'direct_delivery_succeeded',
      'direct_delivery_recovered',
      'direct_delivery_failed',
      'run_inserted',
      'run_recovered',
      'run_delivery_failed',
      'run_failed_preserved',
      'run_cancelled_preserved',
      'run_practice_completed',
    ].entries()) {
      expect(
        (
          await post({
            ...common,
            eventId: `6b2e7f00-0000-4000-8000-00000000000${index + 2}`,
            name,
            mode: 'dictation',
          })
        ).statusCode,
      ).toBe(400);
    }

    expect(
      (
        await post({
          ...common,
          eventId: '6b2e7f00-0000-4000-8000-000000000009',
          name: 'run_non_editable_clipboard',
          mode: 'dictation',
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await post({
          ...common,
          eventId: '6b2e7f00-0000-4000-8000-000000000010',
          name: 'run_non_editable_history',
          mode: 'command',
        })
      ).statusCode,
    ).toBe(204);

    const rows = await pool.query<{ name: string; mode: string | null }>(
      'SELECT name, mode FROM client_events ORDER BY id',
    );

    expect(rows.rows).toEqual([
      { name: 'run_empty', mode: 'command' },
      { name: 'run_non_editable_clipboard', mode: 'dictation' },
      { name: 'run_non_editable_history', mode: 'command' },
    ]);
    await instance.close();
  });

  it('[events.failed-reason] 失败终态必须带固定原因码，其他事件不能带原因', async () => {
    const instance = app();
    const post = (eventId: string, name: string, reason?: string) =>
      instance.inject({
        method: 'POST',
        url: '/v1/events',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          eventId,
          name,
          mode: 'dictation',
          platform: 'macos',
          clientVersion: '0.9.0',
          ...(reason === undefined ? {} : { reason }),
        },
      });
    const id = '6b2e7f00-0000-4000-8000-000000000020';

    expect((await post(id, 'run_failed')).statusCode).toBe(400);
    expect((await post(id, 'run_failed', 'arbitrary error text')).statusCode).toBe(400);
    expect((await post(id, 'run_failed', 'network_unavailable')).statusCode).toBe(204);
    expect(
      (await post('6b2e7f00-0000-4000-8000-000000000021', 'run_editable_failed')).statusCode,
    ).toBe(400);
    expect(
      (
        await post(
          '6b2e7f00-0000-4000-8000-000000000021',
          'run_editable_failed',
          'history_write_failed',
        )
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await post(
          '6b2e7f00-0000-4000-8000-000000000022',
          'run_non_editable_failed',
          'clipboard_write_failed',
        )
      ).statusCode,
    ).toBe(204);
    expect(
      (await post('6b2e7f00-0000-4000-8000-000000000023', 'run_empty', 'network_unavailable'))
        .statusCode,
    ).toBe(400);

    const rows = await pool.query<{ name: string; reason: string | null }>(
      'SELECT name, reason FROM client_events ORDER BY id',
    );

    expect(rows.rows).toEqual([
      { name: 'run_failed', reason: 'network_unavailable' },
      { name: 'run_editable_failed', reason: 'history_write_failed' },
      { name: 'run_non_editable_failed', reason: 'clipboard_write_failed' },
    ]);
    await instance.close();
  });

  it('[events.speech-connect-failed] 实时连接失败带供应商与原因、不带 mode，落一行且不保存供应商，按账户去重计入告警', async () => {
    resetSpeechConnectAlarmForTesting();
    const instance = app();
    const post = (eventId: string, extra: Record<string, unknown>) =>
      instance.inject({
        method: 'POST',
        url: '/v1/events',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          eventId,
          name: 'speech_connect_failed',
          platform: 'macos',
          clientVersion: '1.4.0',
          ...extra,
        },
      });

    expect(
      (await post('7b2e7f00-0000-4000-8000-000000000001', { reason: 'timeout' })).statusCode,
    ).toBe(400);
    expect(
      (await post('7b2e7f00-0000-4000-8000-000000000001', { speechProvider: 'soniox' })).statusCode,
    ).toBe(400);
    expect(
      (
        await post('7b2e7f00-0000-4000-8000-000000000001', {
          speechProvider: 'soniox',
          reason: 'timeout',
          mode: 'dictation',
        })
      ).statusCode,
    ).toBe(400);
    expect(metrics.counts()).toEqual([]);

    expect(
      (
        await post('7b2e7f00-0000-4000-8000-000000000002', {
          speechProvider: 'soniox',
          reason: 'timeout',
        })
      ).statusCode,
    ).toBe(204);
    // The retry count for the same eventId is not repeated; a failure within the same account window is only counted as one occurrence.
    expect(
      (
        await post('7b2e7f00-0000-4000-8000-000000000002', {
          speechProvider: 'soniox',
          reason: 'timeout',
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await post('7b2e7f00-0000-4000-8000-000000000003', {
          speechProvider: 'soniox',
          reason: 'service_unavailable',
        })
      ).statusCode,
    ).toBe(204);
    expect(metrics.counts()).toEqual([['SpeechConnectFailed', { Provider: 'soniox' }]]);

    const rows = await pool.query<{ name: string; reason: string | null; mode: string | null }>(
      `SELECT name, reason, mode FROM client_events WHERE name = 'speech_connect_failed' ORDER BY id`,
    );

    expect(rows.rows).toEqual([
      { name: 'speech_connect_failed', reason: 'timeout', mode: null },
      { name: 'speech_connect_failed', reason: 'service_unavailable', mode: null },
    ]);
    await instance.close();
  });

  it('实时连接失败告警计数：设备离线不计，不同账户各计一次，未知供应商归 other', () => {
    resetSpeechConnectAlarmForTesting();
    countSpeechConnectFailure('a', 'soniox', 'network_unavailable', 0);
    countSpeechConnectFailure('a', 'soniox', 'timeout', 0);
    countSpeechConnectFailure('b', 'future-provider', 'service_unavailable', 0);
    countSpeechConnectFailure('a', 'soniox', 'timeout', 5 * 60_000 - 1);
    countSpeechConnectFailure('a', 'soniox', 'timeout', 5 * 60_000);

    expect(metrics.counts()).toEqual([
      ['SpeechConnectFailed', { Provider: 'soniox' }],
      ['SpeechConnectFailed', { Provider: 'other' }],
      ['SpeechConnectFailed', { Provider: 'soniox' }],
    ]);
  });

  it('实时连接失败告警去重表满 1 万账户：先只清出窗口外的账户，仍满才整表清空', () => {
    const fill = (prefix: string, count: number, at: number) => {
      for (let i = 0; i < count; i += 1)
        countSpeechConnectFailure(`${prefix}-${i}`, 'soniox', 'timeout', at);
    };
    resetSpeechConnectAlarmForTesting();
    fill('old', 5_000, 0);
    fill('fresh', 5_000, 4 * 60_000);
    countSpeechConnectFailure('new', 'soniox', 'timeout', 5 * 60_000);
    countSpeechConnectFailure('fresh-0', 'soniox', 'timeout', 5 * 60_000);
    // The old-* outside the window has been cleared, while the fresh-0 inside the window is still in the deduplication window, without duplicate counting.
    expect(metrics.counts()).toHaveLength(10_001);

    resetSpeechConnectAlarmForTesting();
    fill('all', 10_000, 0);
    countSpeechConnectFailure('next', 'soniox', 'timeout', 60_000);
    countSpeechConnectFailure('all-0', 'soniox', 'timeout', 60_000);
    // When it is impossible to clear the entire table within the window, the entire table is cleared: all-0. If the attempt within the window fails again, the count will be reset.
    expect(metrics.counts()).toHaveLength(10_001 + 10_002);
  });

  it('口述最终失败告警计数：只计服务侧原因，同一账户 10 分钟一次，按失败所在阶段分维度', () => {
    resetRunFailureAlarmForTesting();
    countRunFailure('a', { reason: 'microphone_unavailable' }, 0);
    countRunFailure('a', { reason: 'network_unavailable', fileAsrResult: 'unavailable' }, 0);
    countRunFailure('a', { reason: 'quota_exhausted' }, 0);
    countRunFailure(
      'a',
      { reason: 'service_unavailable', asrFinishResult: 'error', fileAsrResult: 'rejected' },
      0,
    );
    countRunFailure(
      'a',
      { reason: 'service_unavailable', asrFinishResult: 'error' },
      10 * 60_000 - 1,
    );
    countRunFailure(
      'b',
      { reason: 'timeout', asrFinishResult: 'closed', fileAsrResult: 'succeeded' },
      0,
    );
    countRunFailure(
      'c',
      { reason: 'refinement_failed', asrFinishResult: 'finalized', fileAsrResult: null },
      0,
    );
    countRunFailure('a', { reason: 'unknown' }, 10 * 60_000);

    expect(metrics.counts()).toEqual([
      ['RunFailed', { Stage: 'file_asr' }],
      ['RunFailed', { Stage: 'realtime_asr' }],
      ['RunFailed', { Stage: 'other' }],
      ['RunFailed', { Stage: 'other' }],
    ]);
    expect(runFailureStage({ reason: 'timeout', fileAsrResult: 'timeout' })).toBe('file_asr');
    expect(
      runFailureStage({ reason: 'timeout', fileAsrResult: 'empty', asrFinishResult: 'timeout' }),
    ).toBe('realtime_asr');
    expect(
      runFailureStage({
        reason: 'timeout',
        fileAsrResult: 'cancelled',
        asrFinishResult: 'cancelled',
      }),
    ).toBe('other');
  });

  it('实时识别失败按次计入告警：进入文件恢复或实时收尾异常即计，按终态分已交付、最终失败与其他', () => {
    countRealtimeAsrFailure({
      name: 'run_editable_inserted',
      asrFinishResult: 'finalized',
      fileAsrEnabled: false,
    });
    countRealtimeAsrFailure({ name: 'run_editable_inserted', asrFinishResult: null });
    countRealtimeAsrFailure({ name: 'app_active' });
    countRealtimeAsrFailure({ name: 'run_cancelled', asrFinishResult: 'cancelled' });
    countRealtimeAsrFailure({
      name: 'run_editable_inserted',
      fileAsrEnabled: true,
      asrFinishResult: 'error',
    });
    countRealtimeAsrFailure({ name: 'run_non_editable_clipboard', asrFinishResult: 'timeout' });
    countRealtimeAsrFailure({ name: 'run_editable_inserted', fileAsrEnabled: true });
    countRealtimeAsrFailure({ name: 'run_failed', asrFinishResult: 'closed' });
    countRealtimeAsrFailure({ name: 'run_empty', fileAsrEnabled: true });
    countRealtimeAsrFailure({ name: 'run_editable_failed', asrFinishResult: 'error' });

    expect(metrics.counts()).toEqual([
      ['RealtimeAsrFailed', { Outcome: 'recovered' }],
      ['RealtimeAsrFailed', { Outcome: 'recovered' }],
      ['RealtimeAsrFailed', { Outcome: 'recovered' }],
      ['RealtimeAsrFailed', { Outcome: 'failed' }],
      ['RealtimeAsrFailed', { Outcome: 'other' }],
      ['RealtimeAsrFailed', { Outcome: 'other' }],
    ]);
  });

  it('counts a real timeout but not either healthy race winner', () => {
    const signal = {
      name: 'run_editable_inserted',
      fileAsrEnabled: true,
      speechTrace: [
        { kind: 'file_prepare', startMs: 1000, durationMs: 1, stage: 'done', trigger: 'race' },
      ],
    } as const;
    countRealtimeAsrFailure({
      ...signal,
      realtimeAsrResult: 'succeeded',
      fileAsrResult: 'cancelled',
    });
    countRealtimeAsrFailure({
      ...signal,
      realtimeAsrResult: 'superseded',
      fileAsrResult: 'succeeded',
    });
    expect(metrics.counts()).toEqual([]);
    countRealtimeAsrFailure({
      ...signal,
      realtimeAsrResult: 'timeout',
      fileAsrResult: 'succeeded',
      asrFinishResult: 'timeout',
    });
    expect(metrics.counts()).toEqual([['RealtimeAsrFailed', { Outcome: 'recovered' }]]);
  });

  it('stores delivered quota fallback without a realtime alarm and keeps ambiguous grant rejections visible', async () => {
    const instance = app();
    const event = {
      name: 'run_editable_inserted',
      mode: 'dictation',
      platform: 'macos',
      clientVersion: '1.8.1',
      realtimeAsrResult: 'rejected',
      realtimeAsrFailureStep: 'grant',
      fileAsrEnabled: true,
      fileAsrResult: 'succeeded',
    };
    const post = (extra: object) =>
      instance.inject({
        method: 'POST',
        url: '/v1/events',
        headers: { authorization: `Bearer ${token}` },
        payload: { ...event, eventId: randomUUID(), ...extra },
      });
    const attempt = { kind: 'file_prepare', startMs: 0, durationMs: 1, stage: 'done' };
    expect((await post({ speechTrace: [{ ...attempt, trigger: 'quota' }] })).statusCode).toBe(204);
    expect(metrics.counts()).toEqual([]);
    expect((await pool.query('SELECT speech_trace FROM client_events')).rows).toEqual([
      { speech_trace: [{ ...attempt, trigger: 'quota' }] },
    ]);

    expect((await post({})).statusCode).toBe(204);
    expect((await post({ speechTrace: [{ ...attempt, trigger: 'grant' }] })).statusCode).toBe(204);
    expect(metrics.counts()).toEqual([
      ['RealtimeAsrFailed', { Outcome: 'recovered' }],
      ['RealtimeAsrFailed', { Outcome: 'recovered' }],
    ]);
  });

  it('keeps failed runs and explicit realtime errors visible even with a quota trace', () => {
    const signal = {
      realtimeAsrResult: 'rejected',
      realtimeAsrFailureStep: 'grant',
      fileAsrEnabled: true,
      fileAsrResult: 'succeeded',
      speechTrace: [
        { kind: 'file_prepare', trigger: 'quota', startMs: 0, durationMs: 1, stage: 'done' },
      ],
    } as const;
    countRealtimeAsrFailure({ ...signal, name: 'run_failed', fileAsrResult: 'timeout' });
    countRealtimeAsrFailure({ ...signal, name: 'run_editable_inserted', asrFinishResult: 'error' });
    expect(metrics.counts()).toEqual([
      ['RealtimeAsrFailed', { Outcome: 'failed' }],
      ['RealtimeAsrFailed', { Outcome: 'recovered' }],
    ]);
  });

  it('run_failed 事件入库时计入口述最终失败告警，同一 eventId 重试不重复计', async () => {
    resetRunFailureAlarmForTesting();
    const instance = app();
    const eventId = '7b2e7f00-0000-4000-8000-0000000000f1';
    const send = () =>
      instance.inject({
        method: 'POST',
        url: '/v1/events',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          eventId,
          name: 'run_failed',
          mode: 'dictation',
          platform: 'macos',
          clientVersion: '1.4.0',
          reason: 'service_unavailable',
          asrFinishResult: 'error',
          fileAsrResult: 'rejected',
          fileAsrFailureStep: 'request',
        },
      });

    expect((await send()).statusCode).toBe(204);
    expect((await send()).statusCode).toBe(204);
    expect(metrics.counts()).toEqual([
      ['RunFailed', { Stage: 'file_asr' }],
      ['RealtimeAsrFailed', { Outcome: 'failed' }],
    ]);
    await instance.close();
  });
});

describe('激活与留存事件', () => {
  it('[events.activation-retention] 首次使用跨事件 ID 并发去重，活跃保留每次触发并按 ID 幂等', async () => {
    const instance = app();
    const send = (name: string, eventId: string) =>
      instance.inject({
        method: 'POST',
        url: '/v1/events',
        headers: { authorization: `Bearer ${token}` },
        payload: { name, eventId, platform: 'macos', clientVersion: '0.9.0' },
      });
    const results = await Promise.all([
      send('first_run', 'a1111111-1111-4111-8111-111111111111'),
      send('first_run', 'a2222222-2222-4222-8222-222222222222'),
      send('app_active', 'a3333333-3333-4333-8333-333333333333'),
      send('app_active', 'a4444444-4444-4444-8444-444444444444'),
      send('app_active', 'a3333333-3333-4333-8333-333333333333'),
    ]);

    expect(results.map((result) => result.statusCode)).toEqual([204, 204, 204, 204, 204]);

    const rows = await pool.query('SELECT name, mode FROM client_events ORDER BY name');

    expect(rows.rows).toEqual([
      { name: 'app_active', mode: null },
      { name: 'app_active', mode: null },
      { name: 'first_run', mode: null },
    ]);
    const other = await userRepository.findOrCreateByEmail('other-active@pressay.ai');
    await productRepository.recordEvent(other.id, {
      name: 'first_run',
      eventId: 'a5555555-5555-4555-8555-555555555555',
      platform: 'windows',
      clientVersion: '0.9.0',
    });

    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM client_events WHERE name = 'first_run'",
        )
      ).rows[0].count,
    ).toBe(2);
  });
});

it('[events.stop-to-delivery] 上报写入耗时、旧客户端为 null，拒绝非法值并保持幂等', async () => {
  const instance = app();
  const event = {
    eventId: randomUUID(),
    name: 'run_editable_inserted',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.0.0',
  };
  const post = (body: object) =>
    instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${token}` },
      payload: body,
    });

  expect((await post({ ...event, stopKeyToDeliveryMs: 120 })).statusCode).toBe(204);
  expect((await post({ ...event, stopKeyToDeliveryMs: 999 })).statusCode).toBe(204);
  expect((await post({ ...event, eventId: randomUUID() })).statusCode).toBe(204);
  expect(
    (await post({ ...event, eventId: randomUUID(), stopKeyToDeliveryMs: null })).statusCode,
  ).toBe(204);
  for (const stopKeyToDeliveryMs of [-1, 1.5, 2147483648, '12']) {
    expect((await post({ ...event, eventId: randomUUID(), stopKeyToDeliveryMs })).statusCode).toBe(
      400,
    );
  }

  expect(
    (
      await post({
        ...event,
        eventId: randomUUID(),
        name: 'app_active',
        mode: undefined,
        stopKeyToDeliveryMs: 1,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await pool.query(
        'SELECT stop_key_to_delivery_ms FROM client_events ORDER BY stop_key_to_delivery_ms NULLS LAST',
      )
    ).rows,
  ).toEqual([
    { stop_key_to_delivery_ms: 120 },
    { stop_key_to_delivery_ms: null },
    { stop_key_to_delivery_ms: null },
  ]);
});

it('[events.stop-to-final] 完整回复耗时与服务端身份落库，旧客户端留空，拒绝非法值', async () => {
  const instance = app();
  const serverRunId = randomUUID();
  const event = {
    eventId: randomUUID(),
    name: 'run_editable_inserted',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.0.0',
  };
  const post = (body: object) =>
    instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${token}` },
      payload: body,
    });

  expect((await post({ ...event, stopSentToFinalReceivedMs: 120, serverRunId })).statusCode).toBe(
    204,
  );
  expect((await post({ ...event, stopSentToFinalReceivedMs: 999, serverRunId })).statusCode).toBe(
    204,
  );
  expect((await post({ ...event, eventId: randomUUID() })).statusCode).toBe(204);
  for (const stopSentToFinalReceivedMs of [-1, 1.5, 2147483648, '12']) {
    expect(
      (await post({ ...event, eventId: randomUUID(), stopSentToFinalReceivedMs })).statusCode,
    ).toBe(400);
  }

  expect((await post({ ...event, eventId: randomUUID(), serverRunId: 'invalid' })).statusCode).toBe(
    400,
  );
  expect(
    (
      await post({
        ...event,
        eventId: randomUUID(),
        name: 'app_active',
        mode: undefined,
        stopSentToFinalReceivedMs: 1,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await pool.query(
        'SELECT stop_sent_to_final_received_ms, server_run_id FROM client_events ORDER BY stop_sent_to_final_received_ms NULLS LAST',
      )
    ).rows,
  ).toEqual([
    { stop_sent_to_final_received_ms: 120, server_run_id: serverRunId },
    { stop_sent_to_final_received_ms: null, server_run_id: null },
  ]);
});

it('未发布的模糊计时字段名不作为兼容输入接受', async () => {
  const instance = app();
  for (const key of ['stopToDeliveryMs', 'stopToFinalMs']) {
    expect(
      (
        await instance.inject({
          method: 'POST',
          url: '/v1/events',
          headers: { authorization: `Bearer ${token}` },
          payload: {
            eventId: randomUUID(),
            name: 'run_editable_inserted',
            mode: 'dictation',
            platform: 'macos',
            clientVersion: '1.0.0',
            [key]: 100,
          },
        })
      ).statusCode,
    ).toBe(400);
  }

  expect((await pool.query('SELECT * FROM client_events')).rows).toEqual([]);
});

it('[events.dictation-observation] 口述观察确认幂等补报，保留终态与耗时，指令和跨账户不能污染统计', async () => {
  const instance = app();
  const eventId = randomUUID();
  const base = {
    eventId,
    name: 'run_editable_inserted',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.0.1',
  };
  const post = (body: object, accessToken = token) =>
    instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: body,
    });

  expect((await post({ ...base, dictationObservation: 'unmodified' })).statusCode).toBe(204);
  const created = (
    await pool.query('SELECT created_at FROM client_events WHERE id = $1', [eventId])
  ).rows[0].created_at;

  expect((await post({ ...base, stopKeyToDeliveryMs: 300 })).statusCode).toBe(204);
  expect((await post({ ...base, dictationObservation: 'modified' })).statusCode).toBe(204);
  const other = await userRepository.findOrCreateByEmail('other-observer@pressay.ai');
  const otherToken = (await sessionRepository.create(other.id, 3600)).token;
  await post({ ...base, stopKeyToDeliveryMs: 900 }, otherToken);
  const unconfirmedId = randomUUID();
  await post({ ...base, eventId: unconfirmedId });
  await post({ ...base, eventId: unconfirmedId, dictationObservation: 'modified' }, otherToken);

  expect(
    (
      await pool.query('SELECT dictation_observation FROM client_events WHERE id = $1', [
        unconfirmedId,
      ])
    ).rows[0].dictation_observation,
  ).toBeNull();
  const failedId = randomUUID();
  await post({ ...base, eventId: failedId, name: 'run_failed', reason: 'unknown' });
  await post({ ...base, eventId: failedId, dictationObservation: 'modified' });

  expect(
    (
      await pool.query('SELECT name, dictation_observation FROM client_events WHERE id = $1', [
        failedId,
      ])
    ).rows[0],
  ).toEqual({ name: 'run_failed', dictation_observation: null });
  expect(
    (
      await pool.query(
        'SELECT user_id, created_at, dictation_observation, stop_key_to_delivery_ms FROM client_events WHERE id = $1',
        [eventId],
      )
    ).rows,
  ).toEqual([
    {
      user_id: user.id,
      created_at: created,
      dictation_observation: 'unmodified',
      stop_key_to_delivery_ms: 300,
    },
  ]);
  for (const overrides of [
    { mode: 'command' },
    { name: 'run_editable_clipboard' },
    { dictationObservation: 'unknown' },
  ]) {
    expect(
      (
        await post({
          ...base,
          eventId: randomUUID(),
          dictationObservation: 'modified',
          ...overrides,
        })
      ).statusCode,
    ).toBe(400);
  }
});

it('独立两段耗时校验、幂等补齐和旧客户端留空', async () => {
  const instance = app();
  const event = {
    eventId: randomUUID(),
    name: 'run_editable_inserted',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.0.1',
  };
  const post = (body: object, accessToken = token) =>
    instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: body,
    });
  await post({ ...event, dictationObservation: 'unmodified' });

  expect(
    (await post({ ...event, stopKeyToStopSentMs: 2000, finalReceivedToDeliveryMs: 558 }))
      .statusCode,
  ).toBe(204);
  await post({ ...event, stopKeyToStopSentMs: 99, finalReceivedToDeliveryMs: 99 });
  const other = await userRepository.findOrCreateByEmail('other-split-timing@pressay.ai');
  await post(
    { ...event, stopKeyToStopSentMs: 1, finalReceivedToDeliveryMs: 1 },
    (await sessionRepository.create(other.id, 3600)).token,
  );
  const read = (id: string) =>
    pool.query(
      'SELECT stop_key_to_stop_sent_ms, final_received_to_delivery_ms FROM client_events WHERE id=$1',
      [id],
    );

  expect((await read(event.eventId)).rows).toEqual([
    { stop_key_to_stop_sent_ms: 2000, final_received_to_delivery_ms: 558 },
  ]);
  const oldId = randomUUID();
  await post({ ...event, eventId: oldId });

  expect((await read(oldId)).rows).toEqual([
    { stop_key_to_stop_sent_ms: null, final_received_to_delivery_ms: null },
  ]);
  const zeroId = randomUUID();
  await post({ ...event, eventId: zeroId, stopKeyToStopSentMs: 0, finalReceivedToDeliveryMs: 0 });

  expect((await read(zeroId)).rows).toEqual([
    { stop_key_to_stop_sent_ms: 0, final_received_to_delivery_ms: 0 },
  ]);
  for (const key of ['stopKeyToStopSentMs', 'finalReceivedToDeliveryMs']) {
    for (const value of [-1, 1.5, 2147483648, '12']) {
      expect((await post({ ...event, eventId: randomUUID(), [key]: value })).statusCode).toBe(400);
    }
    expect(
      (
        await post({
          ...event,
          eventId: randomUUID(),
          name: 'app_active',
          mode: undefined,
          [key]: 1,
        })
      ).statusCode,
    ).toBe(400);
  }

  expect(await productRepository.timingSample(event.eventId)).toMatchObject({
    outcome: 'delivered',
    stopKeyToDeliveryMs: null,
  });

  await post({ ...event, stopKeyToDeliveryMs: 3657 });

  expect(await productRepository.timingSample(event.eventId)).toMatchObject({
    stopKeyToStopSentMs: 2000,
    finalReceivedToDeliveryMs: 558,
  });
});

it('ASR 前后分段校验、幂等补齐及历史空值不反推', async () => {
  const instance = app();
  const base = {
    eventId: randomUUID(),
    name: 'run_editable_inserted',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.0.1',
  };
  const post = (body: object, accessToken = token) =>
    instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: body,
    });

  expect(
    (await post({ ...base, stopKeyToDeliveryMs: 3657, stopKeyToStopSentMs: 2100 })).statusCode,
  ).toBe(204);
  expect(await productRepository.timingSample(base.eventId)).toMatchObject({
    stopKeyToAsrFinishedMs: null,
    asrFinishedToStopSentMs: null,
  });
  expect(
    (await post({ ...base, stopKeyToAsrFinishedMs: 2000, asrFinishedToStopSentMs: 100 }))
      .statusCode,
  ).toBe(204);
  await post({ ...base, stopKeyToAsrFinishedMs: 9, asrFinishedToStopSentMs: 9 });
  const other = await userRepository.findOrCreateByEmail('other-asr-timing@pressay.ai');
  await post(
    { ...base, stopKeyToAsrFinishedMs: 1, asrFinishedToStopSentMs: 1 },
    (await sessionRepository.create(other.id, 3600)).token,
  );

  expect(await productRepository.timingSample(base.eventId)).toMatchObject({
    stopKeyToAsrFinishedMs: 2000,
    asrFinishedToStopSentMs: 100,
  });
  const zeroId = randomUUID();
  await post({
    ...base,
    eventId: zeroId,
    stopKeyToDeliveryMs: 0,
    stopKeyToAsrFinishedMs: 0,
    asrFinishedToStopSentMs: 0,
  });

  expect(await productRepository.timingSample(zeroId)).toMatchObject({
    stopKeyToAsrFinishedMs: 0,
    asrFinishedToStopSentMs: 0,
  });
  for (const key of ['stopKeyToAsrFinishedMs', 'asrFinishedToStopSentMs']) {
    for (const value of [-1, 1.5, 2147483648, '12'])
      expect((await post({ ...base, eventId: randomUUID(), [key]: value })).statusCode).toBe(400);
    expect(
      (
        await post({
          ...base,
          eventId: randomUUID(),
          name: 'app_active',
          mode: undefined,
          [key]: 1,
        })
      ).statusCode,
    ).toBe(400);
  }
});

it.each(['gesture_rejected', 'input_blocked'])(
  '候选阻断原因 %s 可可靠补报且重复只计一次',
  async (reason) => {
    const instance = app();
    const eventId = randomUUID();
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await instance.inject({
        method: 'POST',
        url: '/v1/events',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          eventId,
          name: 'run_failed',
          mode: 'dictation',
          platform: 'macos',
          clientVersion: '1.1.0',
          reason,
        },
      });
      expect(response.statusCode).toBe(204);
    }

    expect(
      (
        await pool.query('SELECT reason, stop_key_to_delivery_ms FROM client_events WHERE id=$1', [
          eventId,
        ])
      ).rows,
    ).toEqual([{ reason, stop_key_to_delivery_ms: null }]);
    await instance.close();
  },
);

it('开始快捷键时间接收带时区格式、落库归一 UTC，拒绝无时区并保留首次值', async () => {
  const instance = app();
  const event = {
    eventId: randomUUID(),
    name: 'run_editable_inserted',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.1.0',
  };
  const post = (payload: object) =>
    instance.inject({
      method: 'POST',
      url: '/v1/events',
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  try {
    for (const startKeyPressedAt of ['2026-10-22T00:03:04', 'bad', null]) {
      expect((await post({ ...event, startKeyPressedAt })).statusCode).toBe(400);
    }

    expect(
      (
        await post({
          ...event,
          startKeyPressedAt: '2026-10-22T00:03:04.567+08:00',
          dictationObservation: 'unmodified',
        })
      ).statusCode,
    ).toBe(204);
    expect((await post({ ...event, startKeyPressedAt: '2026-10-23T00:00:00Z' })).statusCode).toBe(
      204,
    );
    const row = (
      await pool.query('SELECT start_key_pressed_at FROM client_events WHERE id=$1', [
        event.eventId,
      ])
    ).rows[0];

    expect(row.start_key_pressed_at.toISOString()).toBe('2026-10-21T16:03:04.567Z');
  } finally {
    await instance.close();
  }
});

it('persists dictation punctuation across clients and rejects unknown styles', async () => {
  const headers = { authorization: `Bearer ${token}` };
  const desktop = app();
  const mobile = app();
  const patch = (payload: object) =>
    desktop.inject({ method: 'PATCH', url: '/v1/me/preferences', headers, payload });
  const read = async () =>
    (await mobile.inject({ method: 'GET', url: '/v1/me', headers })).json().preferences
      .punctuationStyle;
  expect(await read()).toBe('smart');
  for (const punctuationStyle of ['full', 'omitFinalPeriod', 'smart']) {
    expect((await patch({ punctuationStyle })).json().punctuationStyle).toBe(punctuationStyle);
    await patch({ spokenLanguages: [] });
    expect(await read()).toBe(punctuationStyle);
  }
  expect((await patch({ punctuationStyle: 'unknown' })).statusCode).toBe(400);
});

it('常用翻译目标与最近选择经既有偏好接口跨端读取，旧客户端更新无关字段不清空它们', async () => {
  const desktop = app();
  const mobile = app();
  const headers = { authorization: `Bearer ${token}` };
  const patch = await desktop.inject({
    method: 'PATCH',
    url: '/v1/me/preferences',
    headers,
    payload: { translationLanguages: ['ja', 'en-US', 'zh-CN'] },
  });

  expect(patch.statusCode).toBe(200);
  expect(patch.json()).toMatchObject({ translationLanguages: ['ja', 'en-US', 'zh-CN'] });

  const selected = await desktop.inject({
    method: 'PATCH',
    url: '/v1/me/preferences',
    headers,
    payload: { lastTranslationLanguage: 'en-US' },
  });

  expect(selected.statusCode).toBe(200);
  expect(selected.json()).toMatchObject({
    translationLanguages: ['ja', 'en-US', 'zh-CN'],
    lastTranslationLanguage: 'en-US',
  });

  const rejected = await mobile.inject({
    method: 'PATCH',
    url: '/v1/me/preferences',
    headers,
    payload: { lastTranslationLanguage: 'de', historyRetention: 'none' },
  });

  expect(rejected.statusCode).toBe(409);

  const read = await mobile.inject({ method: 'GET', url: '/v1/me', headers });

  expect(read.json().preferences).toMatchObject({
    translationLanguages: ['ja', 'en-US', 'zh-CN'],
    lastTranslationLanguage: 'en-US',
  });
  await mobile.inject({
    method: 'PATCH',
    url: '/v1/me/preferences',
    headers,
    payload: { historyRetention: '7d' },
  });
  const again = await desktop.inject({ method: 'GET', url: '/v1/me', headers });

  expect(again.json().preferences).toMatchObject({
    translationLanguages: ['ja', 'en-US', 'zh-CN'],
    lastTranslationLanguage: 'en-US',
    historyRetention: '7d',
  });
  for (const payload of [
    { translationLanguages: ['auto'] },
    { translationLanguages: ['ja', 'de', 'zh-CN', 'en-US'] },
    { translationLanguage: 'auto' },
    { translationLanguage: 'ja' },
  ]) {
    expect(
      (await desktop.inject({ method: 'PATCH', url: '/v1/me/preferences', headers, payload }))
        .statusCode,
    ).toBe(400);
  }
  const other = await userRepository.findOrCreateByEmail('other-translation@example.com');

  expect(other.preferences.translationLanguages).toEqual([]);
  expect(patch.json()).not.toHaveProperty('translationLanguage');
});
