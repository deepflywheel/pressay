import semver from 'semver';
import type { AdminTimingQuery } from '@pressay/contracts';
import type {
  AdminUser,
  GetAdminAuditLogsResponse,
  GetAdminOverviewResponse,
  GetAdminTimingSampleResponse,
  GetAdminSpeechPolicyResponse,
  GetAdminSpeechProvidersResponse,
  GetAdminUsersResponse,
  PutAdminSpeechPolicyBody,
  PutAdminSpeechPolicyResponse,
} from '@pressay/contracts';

import { adminRepository, type AdminUserUsageRow } from '../../data-access/admin.repository.js';
import { betaProRepository } from '../../data-access/beta-pro.repository.js';
import { readBillingMetrics } from '../billing/index.js';
import { speechPolicyRepository } from '../../data-access/speech-policy.repository.js';
import { hasSpeechProviderCredential } from '../../integrations/asr/client-grant.js';
import {
  findSupportedSpeechProvider,
  SUPPORTED_SPEECH_PROVIDERS,
  toAdminItem,
} from '../speech/provider-directory.js';
import { productRepository } from '../../data-access/product.repository.js';
import {
  currentUsagePeriod,
  FREE_REALTIME_WEEKLY_WORDS,
  usageRecordRepository,
} from '../../data-access/usage-record.repository.js';
import {
  failure,
  internalFailure,
  type ServiceResult,
} from '../../platform/http/service-result.js';

async function toAdminUser(row: AdminUserUsageRow, now = new Date()): Promise<AdminUser> {
  const policy = await usageRecordRepository.quotaPolicy(row.id, row.plan, now);
  const limit = policy.source === 'pro' ? null : FREE_REALTIME_WEEKLY_WORDS;
  return {
    id: row.id,
    email: row.email,
    createdAt: row.createdAt,
    lastActiveAt: row.lastActiveAt,
    runsThisPeriod: row.runsThisPeriod,
    wordsUsedThisPeriod: row.realtimeWordsThisPeriod,
    totalRuns: row.totalRuns,
    totalWords: row.totalWords,
    wordsLimitPerPeriod: limit,
    wordsRemainingThisPeriod:
      limit === null ? null : Math.max(0, limit - row.realtimeWordsThisPeriod),
    entitlementSource: policy.source,
  };
}

async function allUsers(
  now = new Date(),
): Promise<{ users: AdminUser[]; wordsThisPeriod: number }> {
  const period = currentUsagePeriod(now);
  const rows = await adminRepository.listUserUsage(period.start.toISOString());
  return {
    users: await Promise.all(rows.map((row) => toAdminUser(row, now))),
    wordsThisPeriod: rows.reduce((total, row) => total + row.wordsThisPeriod, 0),
  };
}

export const adminService = {
  async overview(
    now = new Date(),
    timingQuery?: AdminTimingQuery,
  ): Promise<GetAdminOverviewResponse> {
    const filtered = timingQuery !== undefined;
    const days = timingQuery?.timingDays ?? 1;
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const since = filtered
      ? new Date(today - (days - 1) * 86_400_000)
      : currentUsagePeriod(now).start;
    const until = filtered ? new Date(today + 86_400_000) : now;
    if (!Number.isFinite(since.getTime()) || !Number.isFinite(until.getTime()))
      throw new Error('Invalid timing range');
    const period = currentUsagePeriod(now);
    const [
      { users, wordsThisPeriod },
      product,
      betaProGrantCount,
      timing,
      dictationObservation,
      billingMetrics,
    ] = await Promise.all([
      allUsers(now),
      productRepository.overviewCounts(new Date(now.getTime() - 7 * 24 * 3600 * 1000)),
      betaProRepository.countClaims(),
      productRepository.timingOverview(
        since,
        until,
        timingQuery?.timingVersion,
        timingQuery?.timingPlatform,
        timingQuery?.timingUserId,
        timingQuery?.timingSort,
        timingQuery?.timingSortDirection,
        timingQuery?.timingOutcome,
        timingQuery?.timingMode,
      ),
      productRepository.dictationObservation(period.start, now),
      readBillingMetrics(),
    ]);
    const versions = (timing.versions ?? []).sort((a, b) => {
      const aSemantic = semver.valid(a);
      const bSemantic = semver.valid(b);
      if (aSemantic && bSemantic) return semver.rcompare(aSemantic, bSemantic);
      if (aSemantic) return -1;
      if (bSemantic) return 1;
      return b.localeCompare(a, 'en', { numeric: true });
    });
    const version = timingQuery?.timingVersion ?? versions[0] ?? 'unrecorded';
    const selectedTiming =
      filtered && !timingQuery?.timingVersion
        ? await productRepository.timingOverview(
            since,
            until,
            version,
            timingQuery?.timingPlatform,
            timingQuery?.timingUserId,
            timingQuery?.timingSort,
            timingQuery?.timingSortDirection,
            timingQuery?.timingOutcome,
            timingQuery?.timingMode,
          )
        : timing;
    const timingMetrics = { ...selectedTiming };
    delete timingMetrics.versions;
    delete timingMetrics.userIds;
    const activeCutoff = now.getTime() - 7 * 24 * 3600 * 1000;
    return {
      totalUsers: users.length,
      activeUsersLast7Days: users.filter(
        (user) => user.lastActiveAt && Date.parse(user.lastActiveAt) >= activeCutoff,
      ).length,
      runsThisPeriod: users.reduce((total, user) => total + user.runsThisPeriod, 0),
      wordsThisPeriod,
      quotaExhaustedUsers: users.filter(
        (user) =>
          user.wordsLimitPerPeriod !== null && user.wordsUsedThisPeriod >= user.wordsLimitPerPeriod,
      ).length,
      ...product,
      ...timingMetrics,
      ...(filtered
        ? {
            timingFilters: {
              versions,
              version,
              userIds: timing.userIds ?? [],
              userId: timingQuery?.timingUserId ?? 'all',
              since: since.toISOString(),
              until: until.toISOString(),
            },
          }
        : {}),
      dictationObservation,
      betaProGrantCount,
      ...billingMetrics,
      periodEndsAt: period.end.toISOString(),
    };
  },

  async timingSample(eventId: string): Promise<ServiceResult<GetAdminTimingSampleResponse>> {
    const sample = await productRepository.timingSample(eventId);
    return sample ? { ok: true, body: { sample } } : failure('not_found', '耗时样本不存在');
  },

  async users(now = new Date()): Promise<GetAdminUsersResponse> {
    return { users: (await allUsers(now)).users };
  },

  async auditLogs(): Promise<GetAdminAuditLogsResponse> {
    return { logs: await adminRepository.listAuditLogs() };
  },

  async speechProviders(): Promise<ServiceResult<GetAdminSpeechProvidersResponse>> {
    try {
      const [policy, selectedCounts] = await Promise.all([
        speechPolicyRepository.get(),
        adminRepository.countPreferredSpeechProviders(),
      ]);
      return {
        ok: true,
        body: {
          revision: policy.revision,
          providers: SUPPORTED_SPEECH_PROVIDERS.map((provider) =>
            toAdminItem(
              provider,
              policy.enabledProviderIds.includes(provider.id),
              selectedCounts[provider.id] ?? 0,
            ),
          ),
        },
      };
    } catch {
      return failure('upstream_unavailable', '供应商策略暂时不可读');
    }
  },

  async speechPolicy(): Promise<ServiceResult<GetAdminSpeechPolicyResponse>> {
    try {
      return { ok: true, body: await speechPolicyRepository.get() };
    } catch {
      return failure('upstream_unavailable', '供应商策略暂时不可读');
    }
  },

  /** Validation is only for the validity of the target collection: Clients with known members, complete Realm credentials, and no capabilities declared still retain Auto candidates. */
  async replaceSpeechPolicy(
    actor: { id: string; email: string },
    input: PutAdminSpeechPolicyBody,
  ): Promise<ServiceResult<PutAdminSpeechPolicyResponse>> {
    for (const providerId of input.enabledProviderIds) {
      if (!findSupportedSpeechProvider(providerId)) {
        return failure('invalid_request', `服务端代码不支持供应商 ${providerId}`);
      }
      if (!hasSpeechProviderCredential(providerId)) {
        return failure(
          'invalid_request',
          `供应商 ${providerId} 在当前部署缺少 Realm 凭据，不能启用`,
        );
      }
    }

    const nextEnabled = new Set(input.enabledProviderIds);
    // The enabled set must retain the Auto candidate; each issuance is then intersected with the complete client support set.
    const starvesBaseline = !SUPPORTED_SPEECH_PROVIDERS.some(
      (candidate) => candidate.autoEligible && nextEnabled.has(candidate.id),
    );
    if (starvesBaseline) {
      return failure('invalid_request', '该集合会失去全部 Auto 候选，已拒绝');
    }

    try {
      const result = await speechPolicyRepository.replacePolicy({
        enabledProviderIds: input.enabledProviderIds,
        expectedRevision: input.expectedRevision,
        actorUserId: actor.id,
        actorEmail: actor.email,
        reason: input.reason.trim(),
      });
      if (result.outcome === 'conflict') {
        return failure('conflict', `策略已被并发修改（当前 revision ${result.currentRevision}）`);
      }
      return { ok: true, body: result.policy };
    } catch {
      return internalFailure('策略替换失败');
    }
  },
};
