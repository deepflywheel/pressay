import { describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';
process.env['AUTH_ADMIN_EMAIL_ALLOWLIST'] = 'owner@pressay.ai';
process.env['DF_SPEECH_SONIOX_API_KEY'] = 'soniox-test-key';
process.env['DF_SPEECH_BAILIAN_API_KEY'] = 'bailian-asr-scoped-test-key';

import { speechPolicyRepository } from '../../src/data-access/speech-policy.repository.js';
import type { UserAccount } from '../../src/data-access/user.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { adminService } from '../../src/modules/admin/service.js';
import { resolveSpeechProviderCandidates } from '../../src/modules/speech/resolve.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { getPool } from '../../src/platform/db/database.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

let owner: UserAccount;

// The second half of this file contains a collection of replacement strategies, and it will also directly delete the current line; without isolation,
// The "candidate solution" read in the first half is the strategy left in the second half, and the conclusion depends on the order of writing.
useIsolatedDatabase(async () => {
  owner = await userRepository.findOrCreateByEmail('owner@pressay.ai');
});

describe('供应商策略：baseline 与默认', () => {
  it('迁移后启用两家、0002 已递增 revision；新账户偏好默认 auto', async () => {
    const policy = await speechPolicyRepository.get();

    expect(policy.revision).toBe(1);
    expect([...policy.enabledProviderIds].sort()).toEqual(['bailian', 'soniox']);
    expect(owner.preferences.speechProvider).toBe('auto');
  });
});

describe('供应商策略：候选解析', () => {
  it.each([
    ['auto', 'soniox'],
    ['soniox', 'soniox'],
    ['bailian', 'bailian'],
  ])('older clients keep the disclosed routing for %s', async (preference, provider) => {
    await expect(
      resolveSpeechProviderCandidates({ preferredProvider: preference, legacyRouting: true }),
    ).resolves.toEqual([provider]);
  });

  it('Auto 按部署优先顺序', async () => {
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'auto',
      }),
    ).resolves.toEqual(['soniox', 'bailian']);
  });

  it('明确首选百炼时保留 Soniox 备用', async () => {
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'bailian',
      }),
    ).resolves.toEqual(['bailian', 'soniox']);
  });

  it('明确首选 Soniox 时保留百炼备用', async () => {
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'soniox',
      }),
    ).resolves.toEqual(['soniox', 'bailian']);
  });

  it('偏好指向已移除供应商（存量账户遗留 assemblyai）时按 Auto 运行，不改写偏好', async () => {
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'assemblyai',
      }),
    ).resolves.toEqual(['soniox', 'bailian']);
  });

  it('客户端声明只能缩小候选；未知 id 不能扩大权限', async () => {
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'auto',
        supportedProviderIds: ['soniox'],
      }),
    ).resolves.toEqual(['soniox']);
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'auto',
        supportedProviderIds: ['future-provider'],
      }),
    ).resolves.toEqual([]);
    // The existing client still declares the removed assemblyai: unknown members are ignored, with no errors or reauthorization.
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'auto',
        supportedProviderIds: ['soniox', 'assemblyai'],
      }),
    ).resolves.toEqual(['soniox']);
  });

  it('客户端完整支持百炼即可路由；支持集中排除百炼时按 Auto 运行', async () => {
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'bailian',
        supportedProviderIds: ['soniox', 'bailian'],
      }),
    ).resolves.toEqual(['bailian', 'soniox']);
    // A client without the ability to perform Hundred Refinement Handshake directly excludes Hundred Refinement from the supported list.
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'bailian',
        supportedProviderIds: ['soniox'],
      }),
    ).resolves.toEqual(['soniox']);
  });

  it('[speech.candidates-require-deployment-credential] 缺凭据的供应商不进入候选，偏好指向它时落回 Auto', async () => {
    // The migration seed enables Bailian unconditionally, while this deployment does not have the Bailian ASR Key: the allowlist states it is "enabled".
    // env says "Unable to sign". Previously, candidate resolution only looked at the allowlist, thus routing users to a 503 status.
    const restore = process.env['DF_SPEECH_BAILIAN_API_KEY'];
    delete process.env['DF_SPEECH_BAILIAN_API_KEY'];
    resetServerEnvForTests();
    try {
      await expect(
        resolveSpeechProviderCandidates({
          preferredProvider: 'bailian',
          supportedProviderIds: ['soniox', 'bailian'],
        }),
      ).resolves.toEqual(['soniox']);
      // When there are no credentials for Soniox, the candidate is left empty instead of retaining a member who cannot be signed in.
      const sonioxKey = process.env['DF_SPEECH_SONIOX_API_KEY'];
      delete process.env['DF_SPEECH_SONIOX_API_KEY'];
      resetServerEnvForTests();
      try {
        await expect(
          resolveSpeechProviderCandidates({
            preferredProvider: 'auto',
          }),
        ).resolves.toEqual([]);
      } finally {
        if (sonioxKey !== undefined) process.env['DF_SPEECH_SONIOX_API_KEY'] = sonioxKey;
      }
    } finally {
      if (restore !== undefined) process.env['DF_SPEECH_BAILIAN_API_KEY'] = restore;
      resetServerEnvForTests();
    }
  });

  it('[speech.initial-fallback-excludes-failed] 首选失败时只签发另一家或返回空集合', async () => {
    for (const [first, alternate] of [
      ['soniox', 'bailian'],
      ['bailian', 'soniox'],
    ] as const) {
      await expect(
        resolveSpeechProviderCandidates({
          preferredProvider: first,
          fallbackFromProviderId: first,
        }),
      ).resolves.toEqual([alternate]);
      await expect(
        resolveSpeechProviderCandidates({
          preferredProvider: first,
          fallbackFromProviderId: first,
          supportedProviderIds: [first],
        }),
      ).resolves.toEqual([]);
    }
  });

  it('avoid 只是冷却提示：避开后一个候选都不剩时宁可继续用刚失败的供应商', async () => {
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'auto',
        avoidProviderId: 'soniox',
        supportedProviderIds: ['soniox'],
      }),
    ).resolves.toEqual(['soniox']);
    // avoid not being in the candidate list (e.g., when the existing cooling of the removed provider is no longer available) without affecting the result.
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'auto',
        avoidProviderId: 'assemblyai',
      }),
    ).resolves.toEqual(['soniox', 'bailian']);
  });
});

describe('供应商策略：Admin 整体替换', () => {
  it('[admin.speech-policy-revision-conflict] revision 冲突返回 409 conflict，不做静默覆盖', async () => {
    const current = await speechPolicyRepository.get();
    const conflict = await adminService.replaceSpeechPolicy(owner, {
      enabledProviderIds: current.enabledProviderIds,
      reason: '并发冲突演练',
      expectedRevision: 999,
    });

    expect(conflict.ok).toBe(false);
    if (conflict.ok) return;

    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('conflict');
  });

  it('[admin.speech-policy-rejects-invalid-set] 未支持的成员与饿死 Auto 候选的集合都被整体拒绝', async () => {
    const current = await speechPolicyRepository.get();
    const unknown = await adminService.replaceSpeechPolicy(owner, {
      enabledProviderIds: [...current.enabledProviderIds, 'nonexistent'],
      reason: '不存在的供应商',
      expectedRevision: current.revision,
    });

    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.status).toBe(400);

    // Bailian is not a candidate for Auto: Leaving it alone will cause both runtimes to lose their Auto candidacy.
    const starve = await adminService.replaceSpeechPolicy(owner, {
      enabledProviderIds: [],
      reason: '尝试停光 Auto 候选',
      expectedRevision: current.revision,
    });

    expect(starve.ok).toBe(false);
    if (!starve.ok) expect(starve.status).toBe(400);

    // When all collection-level verifications are rejected, the strategy remains unchanged, and the revision does not proceed.
    expect((await speechPolicyRepository.get()).revision).toBe(current.revision);
  });

  it('[admin.speech-policy-removal-resets-preference] 移出集合同事务回退账户偏好为 Auto、写审计并让旧目录失效', async () => {
    const member = await userRepository.findOrCreateByEmail('member@pressay.ai');
    await userRepository.update(member.id, { speechProvider: 'bailian' }, null);
    const before = await speechPolicyRepository.get();

    const replaced = await adminService.replaceSpeechPolicy(owner, {
      enabledProviderIds: before.enabledProviderIds.filter((id) => id !== 'bailian'),
      reason: '停用百炼演练',
      expectedRevision: before.revision,
    });

    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;

    expect(replaced.body.enabledProviderIds).not.toContain('bailian');
    expect(replaced.body.revision).toBe(before.revision + 1);

    const memberAfter = await userRepository.findById(member.id);

    expect(memberAfter?.preferences.speechProvider).toBe('auto');

    const audit = (await adminService.auditLogs()).logs[0];

    expect(audit).toMatchObject({
      actorEmail: owner.email,
      targetEmail: null,
      action: 'speech_policy_updated',
      reason: '停用百炼演练',
    });
    expect(audit?.before).toMatchObject({ revision: before.revision });
    expect(audit?.after).toMatchObject({ revision: before.revision + 1 });

    // The client still claims to support Bailian, but it cannot bypass the whitelist: the issuance process requires re-reading the valid strategy.
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'bailian',
        supportedProviderIds: ['soniox', 'assemblyai', 'bailian'],
      }),
    ).resolves.toEqual(['soniox']);
  });

  it('[admin.speech-policy-validates-target-set-only] 校验只看目标集合：当前集合已饿死 Auto 也能被合法集合替换', async () => {
    // Change the current line to only include Bai Lian (no Auto candidates with unrequired abilities), simulating a collection of historically damaged items.
    const current = await speechPolicyRepository.get();
    await getPool().query(
      `UPDATE speech_provider_policies SET enabled_provider_ids = '["bailian"]'::jsonb WHERE id = 'current'`,
    );

    const repaired = await adminService.replaceSpeechPolicy(owner, {
      enabledProviderIds: ['soniox'],
      reason: '修复饿死的集合',
      expectedRevision: current.revision,
    });

    expect(repaired.ok).toBe(true);
    if (!repaired.ok) return;

    expect(repaired.body.enabledProviderIds).toEqual(['soniox']);
    expect(repaired.body.revision).toBe(current.revision + 1);

    // The target collection causes clients without declared capabilities to lose Auto candidates and still be rejected, with no progress in revisions.
    const starve = await adminService.replaceSpeechPolicy(owner, {
      enabledProviderIds: [],
      reason: '再次尝试停光 Auto 候选',
      expectedRevision: repaired.body.revision,
    });

    expect(starve.ok).toBe(false);
    if (!starve.ok) expect(starve.status).toBe(400);

    expect((await speechPolicyRepository.get()).revision).toBe(repaired.body.revision);
  });

  it('策略行缺失时 fail closed：读取与解析都抛错', async () => {
    await getPool().query(`DELETE FROM speech_provider_policies WHERE id = 'current'`);

    await expect(speechPolicyRepository.get()).rejects.toThrow();
    await expect(
      resolveSpeechProviderCandidates({
        preferredProvider: 'auto',
      }),
    ).rejects.toThrow();
  });
});
