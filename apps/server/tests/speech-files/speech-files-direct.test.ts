const completion = (requestId: string, status: 'succeeded' | 'failed' | 'abandoned') => ({
  requestId,
  status,
  ...(status === 'abandoned' ? {} : { mode: 'dictation' as const, durationMs: 1000 }),
});
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { speechFileRepository } from '../../src/data-access/speech-file.repository.js';
import { createSpeechFileService } from '../../src/modules/speech-files/service.js';
import { getPool } from '../../src/platform/db/database.js';
import { resetServerEnvForTests } from '../../src/config/env.js';
import { captureAlarmMetrics } from '../helpers/alarm-metrics.js';
import { resetSpeechFileFailureAlarmForTesting } from '../../src/modules/speech-files/file-failure-alarm.js';

let owner: string, other: string, now: Date;
useIsolatedDatabase(async () => {
  owner = (await userRepository.findOrCreateByEmail('direct@pressay.ai')).id;
  other = (await userRepository.findOrCreateByEmail('other@pressay.ai')).id;
});
const costs = vi.fn();
const issue = vi.fn(async () => ({
  version: 1 as const,
  provider: 'elevenlabs' as const,
  model: 'scribe_v2' as const,
  region: 'us' as const,
  credentialSecret: 'temporary',
  expiresAt: new Date(now.getTime() + 60_000).toISOString(),
}));
const body = { requestId: 'one' };
const metrics = captureAlarmMetrics();
function service(extra: Parameters<typeof createSpeechFileService>[0] = {}) {
  return createSpeechFileService({
    enabled: () => true,
    now: () => now,
    allowed: async () => true,
    priced: async () => true,
    issue,
    terms: async () => ['Pressay'],
    costs,
    ...extra,
  });
}
beforeEach(() => {
  now = new Date();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});
async function granted(s = service(), request = body) {
  const r = await s.grant(owner, request);
  if (!r.ok || !r.body.grant) throw new Error('grant failed');
  expect(r.body.task).toEqual({
    id: r.body.task.id,
    requestId: request.requestId,
    status: 'running',
  });
  return { s, id: r.body.task.id, requestId: request.requestId };
}
describe('ElevenLabs 文件授权与持久任务', () => {
  it('[speech-file-task.account-deletion] 销户撤销访问但保留未知授权的结算记录', async () => {
    const { s, id } = await granted();
    await userRepository.deleteAccount(owner);

    expect(await s.status(owner, id)).toMatchObject({ ok: false, body: { code: 'not_found' } });
    expect(await s.canRefine(owner, id)).toBe(false);

    await s.work(id);

    expect(
      (
        await getPool().query('SELECT user_id,status,settled FROM speech_file_tasks WHERE id=$1', [
          id,
        ])
      ).rows[0],
    ).toMatchObject({ user_id: null, status: 'abandoned', settled: false });
    now = new Date(now.getTime() + 1_401_000);
    await s.tick();

    expect(
      (await getPool().query('SELECT id FROM speech_file_tasks WHERE id=$1', [id])).rows,
    ).toHaveLength(0);
    expect(costs).not.toHaveBeenCalled();
  });
  it('已签发的历史百炼元数据仍结算，但新 API 不返回或签发旧供应商', async () => {
    const { s, id } = await granted();
    await getPool().query(
      "UPDATE speech_file_tasks SET provider='bailian',model='qwen-audio-3.0-asr-flash' WHERE id=$1",
      [id],
    );

    expect(await s.grant(owner, body)).toMatchObject({ ok: false, body: { code: 'not_found' } });
    expect(await s.complete(owner, completion(body.requestId, 'succeeded'))).toMatchObject({
      ok: false,
      body: { code: 'not_found' },
    });
    now = new Date(now.getTime() + 1_401_000);
    await s.tick();

    expect(costs).not.toHaveBeenCalled();
  });
  it('[speech-file-task.retention] 未结算记录不按年龄删除，已结算记录满七天回收', async () => {
    const { s, id } = await granted();
    now = new Date(now.getTime() + 8 * 86_400_000);
    await speechFileRepository.purge(now);

    expect(await speechFileRepository.get(id, owner)).not.toBeNull();
    await s.work(id);
    await speechFileRepository.purge(now);

    expect(await speechFileRepository.get(id, owner)).toBeNull();
  });
  it.each(['succeeded', 'failed'] as const)(
    '[speech.files-independent-tasks] [pressay-rf-2026-10-23-7] 明确 %s 后后台记账失败不阻塞下一条',
    async (outcome) => {
      const { s, id } = await granted();
      costs.mockRejectedValueOnce(new Error('ledger unavailable'));

      await expect(s.complete(owner, completion(body.requestId, outcome))).rejects.toThrow(
        'ledger unavailable',
      );
      expect(await speechFileRepository.get(id, owner)).toMatchObject({
        status: outcome,
        cost_recorded: false,
      });
      expect(await s.grant(owner, { ...body, requestId: 'next' })).toMatchObject({ ok: true });
      costs.mockResolvedValue(undefined);
    },
  );
  it('[speech.files-abandon-settlement] [pressay-rf-2026-10-25-6] 放弃未知请求继续结算，不阻塞其他录音', async () => {
    const { s, id } = await granted();
    await s.complete(owner, completion(body.requestId, 'abandoned'));
    await granted(s, { ...body, requestId: 'next' });
    await s.work(id);

    expect(costs).not.toHaveBeenCalled();
    expect(await speechFileRepository.get(id, owner)).toMatchObject({
      status: 'abandoned',
      settled: false,
    });
    expect(await s.complete(owner, completion('next', 'succeeded'))).toMatchObject({ ok: true });
    expect(await s.complete(owner, completion('next', 'abandoned'))).toMatchObject({ ok: true });
    now = new Date(now.getTime() + 1_401_000);
    await s.work(id);

    expect(costs).toHaveBeenCalledOnce();
    expect(await s.grant(owner, { ...body, requestId: 'third' })).toMatchObject({ ok: true });
  });
  it('文件恢复独立于实时 Auto/Soniox/百炼偏好，每次新恢复任务独立授权', async () => {
    const s = service();
    for (const provider of ['auto', 'soniox', 'bailian']) {
      await getPool().query(
        'UPDATE user_preferences SET preferred_speech_provider=$2 WHERE user_id=$1',
        [owner, provider],
      );
      const request = { ...body, requestId: `independent-${provider}` };
      await granted(s, request);
      await s.complete(owner, completion(request.requestId, 'succeeded'));
    }

    expect(issue).toHaveBeenCalledTimes(3);
  });
  it('[cost-record.file-complete-only] 授权不记账，Complete 按真实录音时长幂等记录费用', async () => {
    const s = createSpeechFileService({
      enabled: () => true,
      now: () => now,
      allowed: async () => true,
      issue,
      terms: async () => [],
    });
    const { id } = await granted(s);

    expect(
      (
        await getPool().query('SELECT id FROM cost_records WHERE request_id=$1', [
          `speech-file:${id}`,
        ])
      ).rows,
    ).toHaveLength(0);
    await s.complete(owner, completion(body.requestId, 'succeeded'));
    await s.work(id);
    await s.work(id);
    const result = await getPool().query(
      'SELECT asr_duration_ms,usd_micros,estimated_call_count FROM cost_records WHERE request_id=$1',
      [`speech-file:${id}`],
    );

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      asr_duration_ms: 1000,
      usd_micros: '70',
      estimated_call_count: 1,
    });
  });
  it('[cost-record.file-asr-estimate] 文件 ASR 按 Complete 的录音时长估算并标记一次调用', async () => {
    const s = createSpeechFileService({
      enabled: () => true,
      now: () => now,
      allowed: async () => true,
      issue,
      terms: async () => [],
    });
    const { id } = await granted(s);
    await s.complete(owner, { ...completion(body.requestId, 'succeeded'), durationMs: 2000 });
    const result = await getPool().query(
      'SELECT asr_duration_ms,usd_micros,estimated_call_count FROM cost_records WHERE request_id=$1',
      [`speech-file:${id}`],
    );

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      asr_duration_ms: 2000,
      usd_micros: '139',
      estimated_call_count: 1,
    });
  });
  it('[speech.files-complete-metering] 到期前没有报告不记账，迟到计量冻结模式和时长且不恢复整理资格', async () => {
    const s = service();
    const { id } = await granted(s);
    now = new Date(now.getTime() + 1_401_000);
    await s.work(id);

    expect(costs).not.toHaveBeenCalled();
    const report = {
      requestId: body.requestId,
      status: 'succeeded' as const,
      mode: 'command' as const,
      durationMs: 1200000,
    };

    expect(await s.complete(owner, report)).toMatchObject({
      ok: true,
      body: { status: 'failed', errorCode: 'expired', durationMs: report.durationMs },
    });
    expect(await s.canRefine(owner, id)).toBe(false);
    expect(costs).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ mode: 'command', duration_ms: report.durationMs }),
    );
    await s.complete(owner, report);
    await s.work(id);

    expect(costs).toHaveBeenCalledOnce();
    expect(await s.complete(owner, { ...report, durationMs: 1000 })).toMatchObject({
      ok: false,
      body: { code: 'conflict' },
    });
  });
  it('首次计量撤销旧无计量 worker 租约，旧执行器不得盖掉已报告费用', async () => {
    const s = service();
    const { id } = await granted(s);
    const stale = await speechFileRepository.acquire(id, now);

    expect(stale).not.toBeNull();

    await s.complete(owner, completion(body.requestId, 'succeeded'));

    expect(costs).toHaveBeenCalledOnce();
    expect(
      await speechFileRepository.update(stale!, { settled: true, cost_recorded: false }, now),
    ).toBeNull();
    expect(await speechFileRepository.get(id, owner)).toMatchObject({
      cost_recorded: true,
      settled: true,
    });
  });
  it('[speech.files-request-identity] [pressay-rf-2026-10-24] Grant 按尝试身份重试返回状态，不重复签发或创建', async () => {
    const { s, id } = await granted();

    expect(await s.grant(owner, body)).toEqual({
      ok: true,
      body: { task: { id, requestId: body.requestId, status: 'running' }, grant: null, terms: [] },
    });
    expect(
      (
        await getPool().query(
          'SELECT COUNT(*)::int AS attempts FROM speech_file_tasks WHERE user_id=$1',
          [owner],
        )
      ).rows[0].attempts,
    ).toBe(1);
    expect(issue).toHaveBeenCalledOnce();
  });
  it('[speech.files-idempotent] 重复 Grant 和 Complete 只创建、签发并记账一次', async () => {
    const { s, id } = await granted();

    expect(await s.grant(owner, body)).toMatchObject({
      ok: true,
      body: { task: { id }, grant: null },
    });
    const report = completion(body.requestId, 'succeeded');
    const first = await s.complete(owner, report);

    expect(first).toMatchObject({ ok: true, body: { id, status: 'succeeded' } });
    expect(await s.complete(owner, report)).toEqual(first);
    expect(
      (await getPool().query('SELECT id FROM speech_file_tasks WHERE user_id=$1', [owner])).rows,
    ).toHaveLength(1);
    expect(issue).toHaveBeenCalledOnce();
    expect(costs).toHaveBeenCalledOnce();
  });
  it('[speech.files-resume-prepared] 创建后读取词典失败，重试继续唯一签发且不重复创建', async () => {
    const terms = vi
      .fn()
      .mockRejectedValueOnce(new Error('dictionary unavailable'))
      .mockResolvedValue([]);
    const s = service({ terms });

    await expect(s.grant(owner, body)).rejects.toThrow('dictionary unavailable');

    const prepared = await speechFileRepository.findByRequestId(owner, body.requestId);

    expect(prepared).toMatchObject({ status: 'prepared', grant_started_at: null });
    expect(issue).not.toHaveBeenCalled();

    const { id } = await granted(s);

    expect(id).toBe(prepared!.id);
    expect(issue).toHaveBeenCalledOnce();
    expect(
      (await getPool().query('SELECT id FROM speech_file_tasks WHERE user_id=$1', [owner])).rows,
    ).toHaveLength(1);
  });
  it('[speech.files-complete-missing] Complete 缺席身份返回 404 且不创建任务', async () => {
    expect(await service().complete(owner, completion('missing', 'abandoned'))).toMatchObject({
      ok: false,
      body: { code: 'not_found' },
    });
    expect(
      (await getPool().query('SELECT id FROM speech_file_tasks WHERE user_id=$1', [owner])).rows,
    ).toHaveLength(0);
    expect(issue).not.toHaveBeenCalled();
  });
  it('[pressay-rf-2026-10-25-6] 同账户超过十次且多条结果未知仍可签发，同身份不重发', async () => {
    const s = service();
    for (let index = 0; index < 12; index++) {
      await granted(s, { ...body, requestId: `independent-${index}` });
    }

    expect(issue).toHaveBeenCalledTimes(12);
    expect(await s.grant(owner, { ...body, requestId: 'independent-0' })).toMatchObject({
      ok: true,
      body: { task: { status: 'running' }, grant: null },
    });
    expect(issue).toHaveBeenCalledTimes(12);
  });
  it('[speech.files-recovery-without-config] 授权响应丢失不重发，配置关闭或价格移除仍可找回状态与完成', async () => {
    const s = service();
    await granted(s);
    const disabled = service({ enabled: () => false, priced: async () => false });

    expect(await disabled.grant(owner, body)).toMatchObject({ ok: true, body: { grant: null } });
    expect(await disabled.complete(owner, completion(body.requestId, 'succeeded'))).toMatchObject({
      ok: true,
    });
    expect(issue).toHaveBeenCalledOnce();
  });
  it('签发异常保留未知状态，重试只返回原任务', async () => {
    issue.mockRejectedValueOnce(new Error('network'));
    const s = service();

    expect(await s.grant(owner, body)).toMatchObject({
      ok: false,
      body: { code: 'upstream_unavailable' },
    });
    expect(await s.grant(owner, body)).toMatchObject({
      ok: true,
      body: { task: { status: 'running' }, grant: null },
    });
    expect(issue).toHaveBeenCalledOnce();
    // Only count the failure of the provider's issuance once; subsequent retrievals will no longer be counted.
    expect(metrics.counts()).toEqual([['SpeechFileGrant', { Outcome: 'failed' }]]);
  });
  it('客户端回报文件转写失败计入告警：首次进入 failed 才计，重报与同账户窗口内再次失败不重复计', async () => {
    resetSpeechFileFailureAlarmForTesting();
    const { s } = await granted();

    expect(await s.complete(owner, completion(body.requestId, 'failed'))).toMatchObject({
      ok: true,
      body: { status: 'failed', errorCode: 'upstream_failed' },
    });
    expect(await s.complete(owner, completion(body.requestId, 'failed'))).toMatchObject({
      ok: true,
      body: { status: 'failed' },
    });
    expect(metrics.counts()).toEqual([['SpeechFileFailed', { Provider: 'elevenlabs' }]]);
    const second = { ...body, requestId: 'file-failed-second' };
    await granted(s, second);
    await s.complete(owner, completion(second.requestId, 'failed'));

    expect(metrics.counts()).toHaveLength(1);
    const succeeded = { ...body, requestId: 'file-failed-then-ok' };
    await granted(s, succeeded);
    await s.complete(owner, completion(succeeded.requestId, 'succeeded'));

    expect(metrics.counts()).toHaveLength(1);
  });
  it('[speech.files-owner-isolation] 账户间请求身份相同仍独立，跨账户不可完成或整理', async () => {
    const { s, id } = await granted();

    expect(await s.complete(other, completion(body.requestId, 'succeeded'))).toMatchObject({
      ok: false,
      body: { code: 'not_found' },
    });
    expect(await s.status(other, id)).toMatchObject({ ok: false, body: { code: 'not_found' } });
    expect(await s.canRefine(other, id)).toBe(false);
    expect(await s.grant(other, body)).toMatchObject({ ok: true });
  });
  it('[speech.files-abandon-terminal] Complete 可直接重报已知结果，首次终态冻结，放弃撤销整理资格', async () => {
    const { s, id } = await granted();
    await s.complete(owner, completion(body.requestId, 'succeeded'));

    expect(await s.canRefine(owner, id)).toBe(true);
    expect(await s.complete(owner, completion(body.requestId, 'succeeded'))).toMatchObject({
      ok: true,
      body: { status: 'succeeded' },
    });
    expect(await s.complete(owner, completion(body.requestId, 'failed'))).toMatchObject({
      ok: false,
      body: { code: 'conflict' },
    });

    await s.complete(owner, completion(body.requestId, 'abandoned'));

    expect(await s.canRefine(owner, id)).toBe(false);
    expect(await s.complete(owner, completion(body.requestId, 'succeeded'))).toMatchObject({
      ok: true,
      body: { status: 'abandoned' },
    });

    const absent = await s.complete(owner, completion('missing', 'abandoned'));

    expect(absent).toMatchObject({ ok: false, body: { code: 'not_found' } });
    expect(issue).toHaveBeenCalledOnce();
  });
  it('[speech.files-expire-on-retry] 到期重试直接取得失败状态，不重签发；后台幂等结算', async () => {
    const { s, id } = await granted();
    now = new Date(now.getTime() + 1_401_000);

    expect(await s.grant(owner, body)).toEqual({
      ok: true,
      body: { task: { id, requestId: body.requestId, status: 'failed' }, grant: null, terms: [] },
    });
    expect(await s.status(owner, id)).toMatchObject({
      ok: true,
      body: { status: 'failed', errorCode: 'expired' },
    });
    await s.work(id);
    await s.work(id);

    expect(costs).not.toHaveBeenCalled();
    expect(issue).toHaveBeenCalledOnce();
  });
  it('关闭配置、地域不许可或价格缺席不创建或签发', async () => {
    for (const extra of [
      { enabled: () => false },
      { allowed: async () => false },
      { priced: async () => false },
    ])
      expect(await service(extra).grant(owner, body)).toMatchObject({ ok: false });

    expect(issue).not.toHaveBeenCalled();
    expect(
      (await getPool().query('SELECT id FROM speech_file_tasks WHERE user_id=$1', [owner])).rows,
    ).toHaveLength(0);
  });
});
