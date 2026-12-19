import { betaProRepository } from '../../src/data-access/beta-pro.repository.js';
import { productRepository } from '../../src/data-access/product.repository.js';
import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as contracts from '@pressay/contracts';
import { externalApiPath, type EndpointMeta } from '@pressay/contracts';

process.env['NODE_ENV'] = 'development';
process.env['AUTH_ADMIN_EMAIL_ALLOWLIST'] = 'owner@pressay.ai';
process.env['PRESSAY_FREE_WEEKLY_WORD_LIMIT'] = '50000';
process.env['DF_SPEECH_SONIOX_API_KEY'] = 'test-soniox-key';
process.env['DF_SPEECH_BAILIAN_API_KEY'] = 'test-bailian-asr-scoped-key';

import {
  currentUsagePeriod,
  quotaNoticeLevel,
  usageRecordRepository,
} from '../../src/data-access/usage-record.repository.js';
import type { UserAccount } from '../../src/data-access/user.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { adminService } from '../../src/modules/admin/service.js';
import { withTransaction, getPool } from '../../src/platform/db/database.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

let owner: UserAccount;
let member: UserAccount;
let devAccount: UserAccount;

useIsolatedDatabase(async () => {
  owner = await userRepository.findOrCreateByEmail('owner@pressay.ai');
  member = await userRepository.findOrCreateByEmail('member@pressay.ai');
  devAccount = await userRepository.findOrCreateByEmail('dev@df.test');
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Admin endpoints are enumerated from the contract, no manual list is required: new admin endpoints automatically trigger 401/403 assertions. */
const ADMIN_ENDPOINTS: readonly EndpointMeta[] = Object.values(contracts).flatMap((value) => {
  if (!value || typeof value !== 'object') return [];
  const meta = value as Partial<EndpointMeta>;
  if (typeof meta.key !== 'string' || typeof meta.method !== 'string') return [];
  if (typeof meta.path !== 'string' || meta.auth !== 'admin-session') return [];
  return [meta as EndpointMeta];
});

// An empty list will allow the following point assertions to pass silently: The enumeration results must cover at least 8 admin endpoints after retirement.
if (ADMIN_ENDPOINTS.length < 8) {
  throw new Error(`admin-session 端点枚举异常：只发现 ${ADMIN_ENDPOINTS.length} 个`);
}

function adminUrl(endpoint: EndpointMeta): string {
  return externalApiPath(
    endpoint.path
      .replace(':kind', 'pressay-ios')
      .replace(':userId', member.id)
      .replace(':eventId', member.id)
      .replace(':feedbackId', member.id)
      .replace(':key', 'desktopOnboardingSurvey'),
  );
}

async function adminWriteSnapshot(): Promise<readonly string[]> {
  return Promise.all(
    ['admin_audit_logs', 'speech_provider_policies'].map(async (table) =>
      String(
        (await getPool().query<{ count: string }>(`SELECT COUNT(*) AS count FROM ${table}`)).rows[0]
          ?.count,
      ),
    ),
  );
}

describe('额度提示档位', () => {
  it('[me.quota-notice-thresholds] 由服务端按不限量、80% 与 100% 边界裁定', () => {
    expect(quotaNoticeLevel(999_999, null)).toBe('none');
    expect(quotaNoticeLevel(79, 100)).toBe('none');
    expect(quotaNoticeLevel(80, 100)).toBe('low');
    expect(quotaNoticeLevel(99, 100)).toBe('low');
    expect(quotaNoticeLevel(100, 100)).toBe('exhausted');
    expect(quotaNoticeLevel(101, 100)).toBe('exhausted');
  });
});

describe('Free / Pro 额度', () => {
  it('用户与总览按批投影额度，查询次数不随用户数量增长', async () => {
    const pool = getPool();
    const queries = vi.spyOn(pool, 'query');
    const measure = async (count: number) => {
      queries.mockClear();
      const { users } = await adminService.users();
      const listQueries = queries.mock.calls.length;
      const overview = await adminService.overview();
      const overviewQueries = queries.mock.calls.length - listQueries;
      expect(users).toHaveLength(count);
      expect(overview.totalUsers).toBe(count);
      return { listQueries, overviewQueries };
    };
    const small = await measure(3);
    expect(small.listQueries).toBe(1);
    await pool.query(`INSERT INTO users (id,email,created_at)
      SELECT gen_random_uuid(), 'scale-'||n||'@df.test', now() FROM generate_series(1,500) n`);
    expect(await measure(503)).toEqual(small);
  });

  it('总览区分七天活跃、本周使用和实时扣量，Beta 开关不影响用量或领取人数', async () => {
    const now = new Date('2026-11-04T02:00:00Z');
    const start = currentUsagePeriod(now).start;
    const cutoff = new Date(now.getTime() - 7 * 86_400_000);
    await betaProRepository.claim(member.id, now);
    await getPool().query(
      `INSERT INTO usage_records
         (id,user_id,feature,word_count,created_at,request_id,realtime_period_start,realtime_run_id)
       VALUES (gen_random_uuid(),$1,'dictate',5000,$4,'speech:a',$4,gen_random_uuid()),
              (gen_random_uuid(),$2,'dictate',6000,$4,'speech:b',$4,gen_random_uuid()),
              (gen_random_uuid(),$2,'dictate',250,$4,'speech:c',NULL,NULL),
              (gen_random_uuid(),$3,'dictate',100,$5,'speech:d',NULL,NULL)`,
      [owner.id, member.id, devAccount.id, start, cutoff],
    );
    const counters = {
      totalUsers: 3,
      activeUsersLast7Days: 3,
      runsThisPeriod: 3,
      wordsThisPeriod: 11250,
      betaProGrantCount: 1,
    };
    expect(await adminService.overview(now)).toMatchObject({ ...counters, quotaExhaustedUsers: 1 });
    const before = (await adminService.users(now)).users;
    expect(before.map((user) => user.id)).toEqual([member.id, owner.id, devAccount.id]);
    expect(before[0]).toMatchObject({
      entitlementSource: 'pro',
      totalWords: 6250,
      wordsUsedThisPeriod: 6000,
    });
    expect(before[1]).toMatchObject({ entitlementSource: 'free', wordsRemainingThisPeriod: 0 });
    try {
      vi.stubEnv('PRESSAY_BETA_PRO_ENABLED', 'false');
      resetServerEnvForTests();
      expect(await adminService.overview(now)).toMatchObject({
        ...counters,
        quotaExhaustedUsers: 2,
      });
      expect((await adminService.users(now)).users[0]).toMatchObject({
        entitlementSource: 'free',
        wordsRemainingThisPeriod: 0,
      });
      expect((await adminService.overview(new Date(now.getTime() + 1))).activeUsersLast7Days).toBe(
        2,
      );
    } finally {
      vi.unstubAllEnvs();
      resetServerEnvForTests();
    }
  });

  it('Free 用户默认使用Free 周额度，套餐仍保持 free', async () => {
    const quota = await usageRecordRepository.quota(member.id, member.plan);
    const policy = await usageRecordRepository.quotaPolicy(member.id, member.plan);

    expect(member.plan).toBe('free');
    expect(quota.wordsLimitPerPeriod).toBe(50_000);
    expect(policy.source).toBe('free');
  });

  it('额度覆盖及撤销接口已退役，管理员请求返回 404 且不改变权益或操作记录', async () => {
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    const session = await withTransaction((client) =>
      sessionRepository.createAdmin(owner.id, 3600, client),
    );
    const app = await createApp();
    try {
      const before = await adminWriteSnapshot();
      for (const [method, suffix, payload] of [
        ['PUT', '', { wordsLimitPerPeriod: 90000, expiresAt: null, reason: '旧入口请求' }],
        ['POST', '/revocations', { reason: '旧入口请求' }],
      ] as const) {
        const response = await app.inject({
          method,
          url: `/api/v1/admin/users/${member.id}/quota-override${suffix}`,
          headers: { authorization: `Bearer ${session.token}` },
          payload,
        });
        expect(response.statusCode).toBe(404);
      }

      expect(await adminWriteSnapshot()).toEqual(before);
      expect(await usageRecordRepository.quotaPolicy(member.id, member.plan)).toEqual({
        source: 'free',
        limit: 50000,
      });
    } finally {
      await app.close();
    }
  });

  it('Pro 管理视图显示不限量，活跃统计仍按实际用量计算', async () => {
    await betaProRepository.claim(member.id);
    await usageRecordRepository.record({
      userId: member.id,
      feature: 'dictate',
      rawWordCount: 100_000,
      wordCount: 100_000,
      asrDurationMs: 1_000,
      detectedLanguage: 'zh',
      requestId: 'speech:admin-pro',
    });
    const users = await adminService.users();

    expect(users.users.find((user) => user.id === member.id)).toMatchObject({
      wordsLimitPerPeriod: null,
      wordsRemainingThisPeriod: null,
      entitlementSource: 'pro',
    });
    // pg-mem does not support ordered-set aggregates; only non-time-consuming fields are verified here. Time-consuming fields are verified using real PostgreSQL in admin-timing.test.ts.
    const timing = vi.spyOn(productRepository, 'timingOverview').mockResolvedValueOnce({
      stopKeyToDeliveryMs: {
        sampleCount: 0,
        avgMs: null,
        minMs: null,
        maxMs: null,
        p80Ms: null,
        p90Ms: null,
        p95Ms: null,
      },
      stopKeyToFailedMs: { sampleCount: 0, avgMs: null, minMs: null, maxMs: null },
      clientLocalOver600MsSampleCount: 0,
      llmRetryDeliverySampleCount: 0,
      llmFailedDeliverySampleCount: 0,
      llmTimeoutDeliverySampleCount: 0,
      networkTransferOver400MsSampleCount: 0,
      stopKeyToAsrFinishedOver600MsSampleCount: 0,
      finalReceivedToDeliveryOver100MsSampleCount: 0,
      llmFailedDeliveryMaxMs: null,
      deliveryWithoutLlmFailureMaxMs: null,
      deliverySamples: [],
    });
    try {
      expect(await adminService.overview()).toMatchObject({
        activeUsersLast7Days: 1,
        quotaExhaustedUsers: 0,
      });
    } finally {
      timing.mockRestore();
    }
  });

  it('[admin-audit.unknown-action-projects-null] action 不在值域内时该字段为 null，不抛错', async () => {
    // The CHECK is listed, but the read side does not assume that the action must be within the table: If the table lookup fails, safeParse will directly throw a TypeError.
    // Let the entire audit list be 500—while the invariant of this resource is precisely “not to overwhelm the entire list”.
    const { auditSnapshotForAction } = await import('../../src/data-access/admin.repository.js');

    expect(auditSnapshotForAction('a_future_action', { wordsLimitPerPeriod: 1 })).toBeNull();
    // Within the value range, but the shape does not match; similarly, only set the field to null.
    expect(auditSnapshotForAction('quota_override_set', { nope: true })).toBeNull();
  });

  it('审计快照按 action 严格解析：形状不符即投影为 null，不拖垮整份列表', async () => {
    // "Do not break the entire list" requires that there are other rows in the list; this row is created by this test case.
    // Don't leave out the previous cases incidentally—otherwise, when running this one alone, the evidence it provides will be halved.
    await getPool().query(
      `INSERT INTO admin_audit_logs
      (id, actor_email, target_email, action, after_json, reason, created_at)
      VALUES ($1, $2, $3, 'quota_override_set', $4, '形状正常的快照', now())`,
      [
        randomUUID(),
        owner.email,
        member.email,
        JSON.stringify({
          wordsLimitPerPeriod: 60000,
          expiresAt: null,
          reason: '历史覆盖',
          updatedAt: new Date().toISOString(),
        }),
      ],
    );

    const createdAt = new Date('2025-01-02T03:04:05.000Z');
    await getPool().query(
      `INSERT INTO admin_audit_logs
         (id, actor_user_id, actor_email, target_user_id, target_email, action,
          before_json, after_json, reason, created_at)
       VALUES ($1, $2, $3, $4, $5, 'quota_override_set', NULL, $6, $7, $8)`,
      [
        randomUUID(),
        owner.id,
        owner.email,
        member.id,
        member.email,
        // Missing field quota snapshot: The shape of 'action' has been specified, and if it cannot be parsed, it is a defect.
        // No longer retrieve the reason/createdAt from the row to populate a seemingly valid object.
        JSON.stringify({ wordsLimitPerPeriod: 12_345 }),
        '形状不符的快照',
        createdAt,
      ],
    );

    const logs = (await adminService.auditLogs()).logs;
    const broken = logs.find((entry) => entry.reason === '形状不符的快照');

    expect(broken?.after).toBeNull();
    // The entire list is still readable: it's one row, not one column.
    expect(logs.length).toBeGreaterThan(1);
  });
});

describe('Admin 权限', () => {
  it('开发环境的公司测试账号在正常身份验证后可访问 Admin', async () => {
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    const session = await withTransaction((client) =>
      sessionRepository.createAdmin(devAccount.id, 3600, client),
    );
    const app = await createApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: { authorization: `Bearer ${session.token}` },
    });

    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it('[admin.users-requires-session] 全部 Admin 端点未登录均返回 401 且不产生写入', async () => {
    const { createApp } = await import('../../src/app.js');
    const app = await createApp();
    try {
      const before = await adminWriteSnapshot();
      for (const endpoint of ADMIN_ENDPOINTS) {
        const response = await app.inject({ method: endpoint.method, url: adminUrl(endpoint) });
        expect(response.statusCode, endpoint.key).toBe(401);
      }

      expect(await adminWriteSnapshot()).toEqual(before);
    } finally {
      await app.close();
    }
  });

  it('[admin.users-period-vs-total-counters] 白名单管理员可以读取用户与额度', async () => {
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    await getPool().query(
      `INSERT INTO usage_records
         (id, user_id, feature, word_count, asr_duration_ms, detected_language, created_at, request_id)
       VALUES ($1, $2, 'dictate', 380, 30000, 'zh-CN', $3, 'speech:historic')`,
      [randomUUID(), member.id, new Date('2020-01-01T00:00:00.000Z')],
    );
    await usageRecordRepository.record({
      userId: member.id,
      feature: 'dictate',
      rawWordCount: 120,
      wordCount: 120,
      asrDurationMs: 10_000,
      detectedLanguage: 'zh-CN',
      requestId: 'speech:period',
      realtimePeriodStart: currentUsagePeriod().start.toISOString(),
      realtimeRunId: randomUUID(),
    });
    await usageRecordRepository.record({
      userId: member.id,
      feature: 'dictate',
      rawWordCount: 40,
      wordCount: 40,
      asrDurationMs: 4_000,
      detectedLanguage: 'zh-CN',
      requestId: 'speech:period-backup',
    });
    const session = await withTransaction((client) =>
      sessionRepository.createAdmin(owner.id, 3600, client),
    );
    const app = await createApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/users',
      headers: { authorization: `Bearer ${session.token}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().users).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          email: member.email,
          entitlementSource: 'free',
          runsThisPeriod: 2,
          wordsUsedThisPeriod: 120,
          wordsLimitPerPeriod: 5_000,
          totalRuns: 3,
          totalWords: 540,
        }),
      ]),
    );
    await app.close();
  });

  it('[admin.non-allowlisted-403] 全部 Admin 端点对非白名单会话均返回 403 且不产生写入', async () => {
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    const session = await sessionRepository.create(member.id, 3600);
    const app = await createApp();

    try {
      const before = await adminWriteSnapshot();
      for (const endpoint of ADMIN_ENDPOINTS) {
        const response = await app.inject({
          method: endpoint.method,
          url: adminUrl(endpoint),
          headers: { authorization: `Bearer ${session.token}` },
        });
        expect(response.statusCode, endpoint.key).toBe(403);
      }

      expect(await adminWriteSnapshot()).toEqual(before);
    } finally {
      await app.close();
    }
  });

  it('白名单管理员逐一通过全部 Admin 端点的授权与请求契约', async () => {
    // Authorization matrix isolation time calculation; real aggregation verified by admin-timing.test.ts.
    vi.spyOn(productRepository, 'timingOverview').mockResolvedValue({
      stopKeyToDeliveryMs: {
        sampleCount: 0,
        avgMs: null,
        minMs: null,
        maxMs: null,
        p80Ms: null,
        p90Ms: null,
        p95Ms: null,
      },
      stopKeyToFailedMs: { sampleCount: 0, avgMs: null, minMs: null, maxMs: null },
      clientLocalOver600MsSampleCount: 0,
      llmRetryDeliverySampleCount: 0,
      llmFailedDeliverySampleCount: 0,
      llmTimeoutDeliverySampleCount: 0,
      networkTransferOver400MsSampleCount: 0,
      stopKeyToAsrFinishedOver600MsSampleCount: 0,
      finalReceivedToDeliveryOver100MsSampleCount: 0,
      llmFailedDeliveryMaxMs: null,
      deliveryWithoutLlmFailureMaxMs: null,
      deliverySamples: [],
    });
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    const session = await withTransaction((client) =>
      sessionRepository.createAdmin(owner.id, 3600, client),
    );
    const app = await createApp();
    try {
      const policyResponse = await app.inject({
        method: contracts.GET_ADMIN_SPEECH_POLICY_ENDPOINT.method,
        url: adminUrl(contracts.GET_ADMIN_SPEECH_POLICY_ENDPOINT),
        headers: { authorization: `Bearer ${session.token}` },
      });

      expect(policyResponse.statusCode).toBe(200);
      const policy = policyResponse.json() as {
        enabledProviderIds: string[];
        revision: number;
      };
      const payloads: Readonly<Record<string, object>> = {
        'admin.speechPolicy.replace': {
          enabledProviderIds: policy.enabledProviderIds,
          expectedRevision: policy.revision,
          reason: '授权矩阵验证',
        },
        'admin.featureFlags.replace': { enabled: false, reason: '授权矩阵验证' },
        'admin.feedback.status.replace': { status: 'resolved' },
        'admin.feedback.delete': { reason: '授权矩阵验证' },
        'admin.preferences.update': { locale: 'zh-CN' },
        'admin.clientPolicies.replace': { minimumVersion: '0.0.0', recommendedVersion: '1.0.0' },
      };
      const expectedStatuses: Readonly<Record<string, number>> = {
        'admin.overview.get': 200,
        'admin.sessions.delete': 204,
        'admin.me.get': 200,
        'admin.preferences.update': 200,
        'admin.clientPolicies.list': 200,
        'admin.clientPolicies.replace': 200,
        'admin.enterprise.inquiries.get': 200,
        'admin.timingSample.get': 404,
        'admin.users.list': 200,
        'admin.auditLogs.list': 200,
        'admin.speechProviders.list': 200,
        'admin.speechPolicy.get': 200,
        'admin.speechPolicy.replace': 200,
        'admin.featureFlags.replace': 200,
        // No feedback was received in the fixture: It became "non-existent" after authorization and request contract; recording storage was not configured before searching.
        'admin.feedback.list': 200,
        'admin.feedback.get': 404,
        'admin.feedback.status.replace': 404,
        'admin.feedback.audioUrl.create': 503,
        'admin.feedback.delete': 404,
      };
      for (const endpoint of ADMIN_ENDPOINTS) {
        const token =
          endpoint.key === 'admin.sessions.delete'
            ? (
                await withTransaction((client) =>
                  sessionRepository.createAdmin(owner.id, 3600, client),
                )
              ).token
            : session.token;
        const response = await app.inject({
          method: endpoint.method,
          url: adminUrl(endpoint),
          headers: { authorization: `Bearer ${token}` },
          ...(payloads[endpoint.key] ? { payload: payloads[endpoint.key] } : {}),
        });
        expect(response.statusCode, `${endpoint.key}: ${response.body}`).toBe(
          expectedStatuses[endpoint.key],
        );
      }
    } finally {
      await app.close();
    }
  });
});

it('[admin.timing-sample-route] 按 event ID 查询详情，非法 ID 为 400、缺失为 404，不替换其他样本', async () => {
  const { sessionRepository } = await import('../../src/data-access/session.repository.js');
  const { createApp } = await import('../../src/app.js');
  const session = await withTransaction((client) =>
    sessionRepository.createAdmin(owner.id, 3600, client),
  );
  const app = await createApp();
  const sample = {
    clientEventId: member.id,
    userId: member.id,
    serverRunId: null,
    mode: 'dictation' as const,
    platform: 'windows' as const,
    stopKeyToDeliveryMs: 0,
    stopSentToFinalReceivedMs: null,
    stopReceivedToFinalSendMs: null,
    stopKeyToAsrFinishedMs: null,
    asrFinishedToStopSentMs: null,
    stopKeyToStopSentMs: null,
    finalReceivedToDeliveryMs: null,
    tailMs: null,
    settlementMs: null,
    tailFullInputChars: null,
    tailFullOutputChars: null,
    calls: null,
  };
  const query = vi.spyOn(productRepository, 'timingSample').mockResolvedValue(sample);
  const headers = { authorization: `Bearer ${session.token}` };
  try {
    const valid = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/timing-samples/${member.id}`,
      headers,
    });

    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toEqual({ sample });
    expect(query).toHaveBeenLastCalledWith(member.id);
    query.mockClear();
    const invalid = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/timing-samples/not-a-uuid',
      headers,
    });

    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().code).toBe('invalid_request');
    expect(query).not.toHaveBeenCalled();
    query.mockResolvedValue(null);
    const absent = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/timing-samples/${member.id}`,
      headers,
    });

    expect(absent.statusCode).toBe(404);
    expect(absent.json().code).toBe('not_found');
  } finally {
    await app.close();
  }
});
