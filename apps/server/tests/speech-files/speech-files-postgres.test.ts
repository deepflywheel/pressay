const completion = (requestId: string, status: 'succeeded' | 'failed' | 'abandoned') => ({
  requestId,
  status,
  ...(status === 'abandoned' ? {} : { mode: 'dictation' as const, durationMs: 1000 }),
});
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import { createSpeechFileService } from '../../src/modules/speech-files/service.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import {
  speechFileRepository,
  type FileReservation,
} from '../../src/data-access/speech-file.repository.js';
process.env['NODE_ENV'] = 'test';
let db: EmbeddedPostgresDatabase;
beforeAll(async () => {
  db = await startEmbeddedPostgres();
  __setPoolForTests(db.pool);
}, 60_000);
afterAll(async () => {
  __setPoolForTests(null);
  await db?.stop();
}, 60_000);
async function reservation(email: string): Promise<FileReservation> {
  return {
    userId: (await userRepository.findOrCreateByEmail(email)).id,
    body: { requestId: 'one' },
    provider: 'elevenlabs',
    model: 'scribe_v2',
    now: new Date(),
  };
}
describe('文件恢复 PostgreSQL 真实并发', () => {
  it('[pressay-rf-2026-10-26] 无字节数的长时长任务可授权、完成并按原元数据幂等找回', async () => {
    const input = await reservation('file-duration-policy@pressay.ai');
    const durationMs = 86_400_000;
    const service = createSpeechFileService({
      enabled: () => true,
      now: () => input.now,
      allowed: async () => true,
      priced: async () => true,
      terms: async () => [],
      issue: async () => ({
        version: 1,
        provider: 'elevenlabs',
        model: 'scribe_v2',
        region: 'us',
        credentialSecret: 'temporary',
        expiresAt: new Date(input.now.getTime() + 900_000).toISOString(),
      }),
    });
    const granted = await service.grant(input.userId, input.body);

    expect(granted).toMatchObject({ ok: true, body: { task: { status: 'running' } } });
    expect(
      await speechFileRepository.findByRequestId(input.userId, input.body.requestId),
    ).toMatchObject({ duration_ms: null });
    expect(
      await service.complete(input.userId, {
        requestId: input.body.requestId,
        status: 'succeeded',
        mode: 'dictation',
        durationMs,
      }),
    ).toMatchObject({ ok: true, body: { status: 'succeeded', durationMs } });
    expect(await service.grant(input.userId, input.body)).toMatchObject({
      ok: true,
      body: { grant: null },
    });
    expect(
      await service.complete(input.userId, {
        requestId: input.body.requestId,
        status: 'succeeded',
        mode: 'dictation',
        durationMs: durationMs + 1,
      }),
    ).toMatchObject({ ok: false, body: { code: 'conflict' } });
    const row = (
      await db.pool.query('SELECT * FROM speech_file_tasks WHERE user_id=$1', [input.userId])
    ).rows[0];

    expect(row.duration_ms).toBe(durationMs);
    expect(row).not.toHaveProperty('byte_length');
    expect(row).not.toHaveProperty('sha256');
  });
  it('[speech.files-single-grant] [pressay-rf-2026-10-24] 两接口真实并发只创建一次和签发一次，完成重报不重复结算', async () => {
    const input = await reservation('two-api-concurrent@pressay.ai');
    let issued = 0,
      costs = 0;
    const service = createSpeechFileService({
      enabled: () => true,
      now: () => input.now,
      allowed: async () => true,
      priced: async () => true,
      terms: async () => [],
      issue: async () => {
        issued++;
        return {
          version: 1,
          provider: 'elevenlabs',
          model: 'scribe_v2',
          region: 'us',
          credentialSecret: 'temporary',
          expiresAt: new Date(input.now.getTime() + 900_000).toISOString(),
        };
      },
      costs: async () => {
        costs++;
      },
    });
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => service.grant(input.userId, input.body)),
    );

    expect(responses.every((response) => response.ok)).toBe(true);
    expect(responses.filter((response) => response.ok && response.body.grant)).toHaveLength(1);
    expect(issued).toBe(1);
    expect(
      (
        await db.pool.query(
          'SELECT COUNT(*)::int AS count FROM speech_file_tasks WHERE user_id=$1',
          [input.userId],
        )
      ).rows[0].count,
    ).toBe(1);

    const completed = await Promise.all(
      Array.from({ length: 6 }, () =>
        service.complete(input.userId, completion(input.body.requestId, 'succeeded')),
      ),
    );

    expect(completed.every((response) => response.ok && response.body.status === 'succeeded')).toBe(
      true,
    );
    const granted = responses.find((response) => response.ok && response.body.grant);
    if (!granted?.ok) throw new Error('missing grant');
    await service.work(granted.body.task.id);
    await service.work(granted.body.task.id);

    expect(costs).toBe(1);
    expect(await service.grant(input.userId, { ...input.body, requestId: 'next' })).toMatchObject({
      ok: true,
    });
  });
  it('[speech-file-task.independent-reservations] [pressay-rf-2026-10-25-6] 同账户十二条不同录音真实并发均可授权，旧任务不阻塞新任务', async () => {
    const input = await reservation('file-independent@pressay.ai');
    const historical = await speechFileRepository.reserve({
      ...input,
      body: { ...input.body, requestId: 'historical' },
    });
    if (!('row' in historical)) throw new Error('reserve failed');
    await db.pool.query(
      "UPDATE speech_file_tasks SET provider='bailian',status='running' WHERE id=$1",
      [historical.row.id],
    );
    let issued = 0;
    const service = createSpeechFileService({
      enabled: () => true,
      now: () => input.now,
      allowed: async () => true,
      priced: async () => true,
      terms: async () => [],
      issue: async () => {
        issued++;
        return {
          version: 1,
          provider: 'elevenlabs',
          model: 'scribe_v2',
          region: 'us',
          credentialSecret: 'temporary',
          expiresAt: new Date(input.now.getTime() + 900_000).toISOString(),
        };
      },
    });
    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        service.grant(input.userId, { ...input.body, requestId: `concurrent-${index}` }),
      ),
    );

    expect(
      responses.every(
        (response) => response.ok && response.body.task.status === 'running' && response.body.grant,
      ),
    ).toBe(true);
    expect(issued).toBe(12);
    expect(
      (await db.pool.query('SELECT id FROM speech_file_tasks WHERE user_id=$1', [input.userId]))
        .rows,
    ).toHaveLength(13);

    await service.complete(input.userId, completion('concurrent-0', 'abandoned'));

    expect(
      await service.grant(input.userId, { ...input.body, requestId: 'after-abandon' }),
    ).toMatchObject({ ok: true });
  });
  it('ElevenLabs并发领取只颁发一次，终态不可被相反报告覆盖', async () => {
    const input = await reservation('file-direct-concurrent@pressay.ai');
    input.provider = 'elevenlabs';
    input.model = 'scribe_v2';
    const reserved = await speechFileRepository.reserve(input);
    if (!('row' in reserved)) throw new Error('reserve');
    const id = reserved.row.id;
    const claims = await Promise.all([
      speechFileRepository.claimDirectGrant(id, input.userId, input.now),
      speechFileRepository.claimDirectGrant(id, input.userId, input.now),
    ]);

    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.find(Boolean)!.deadline_at.getTime() - input.now.getTime()).toBe(1_400_000);
    await speechFileRepository.reportCompletion(
      id,
      input.userId,
      completion(input.body.requestId, 'succeeded'),
      input.now,
    );
    await speechFileRepository.reportCompletion(
      id,
      input.userId,
      completion(input.body.requestId, 'failed'),
      input.now,
    );

    expect((await speechFileRepository.get(id, input.userId))?.status).toBe('succeeded');
  });
  it('[speech.files-durable-worker] [pressay-rf-2026-10-23-6] 收尾短租约接管后旧执行器不能写回或释放新租约', async () => {
    const input = await reservation('file-cleanup-handoff@pressay.ai');
    const result = await speechFileRepository.reserve(input);
    if (!('row' in result)) throw new Error('reserve');
    const id = result.row.id;
    const initial = await speechFileRepository.acquire(id, input.now);
    if (!initial) throw new Error('lease');

    expect(initial.lease_until!.getTime() - input.now.getTime()).toBe(60_000);
    await speechFileRepository.update(initial, { status: 'succeeded' }, input.now);
    await speechFileRepository.release(initial, input.now);
    await db.pool.query("UPDATE speech_file_tasks SET status='acknowledged' WHERE id=$1", [id]);
    const first = await speechFileRepository.acquire(id, input.now);
    if (!first) throw new Error('cleanup lease');

    expect(first.lease_until!.getTime() - input.now.getTime()).toBe(60_000);
    const afterCrash = new Date(input.now.getTime() + 61_000);
    const contenders = await Promise.all([
      speechFileRepository.acquire(id, afterCrash),
      speechFileRepository.acquire(id, afterCrash),
    ]);

    expect(contenders.filter(Boolean)).toHaveLength(1);
    const second = contenders.find(Boolean)!;

    expect(await speechFileRepository.update(first, { settled: true }, afterCrash)).toBeNull();

    await speechFileRepository.release(first, afterCrash);

    expect(await speechFileRepository.get(id, input.userId)).toMatchObject({
      lease_token: second.lease_token,
      settled: false,
    });
  });
  it('[speech-file-task.idempotent] 并行准备相同身份只建一行并返回同一task', async () => {
    const input = await reservation('file-concurrent-same@pressay.ai');
    const replies = await Promise.all([
      speechFileRepository.reserve(input),
      speechFileRepository.reserve(input),
    ]);

    expect(replies.every((reply) => 'row' in reply)).toBe(true);
    expect(new Set(replies.map((reply) => ('row' in reply ? reply.row.id : 'error'))).size).toBe(1);
  });

  it('不同worker原子争抢同一个任务只有一个lease成功', async () => {
    const input = await reservation('file-concurrent-lease@pressay.ai');
    const result = await speechFileRepository.reserve(input);
    if (!('row' in result)) throw new Error('reserve');
    const leases = await Promise.all([
      speechFileRepository.acquire(result.row.id, input.now),
      speechFileRepository.acquire(result.row.id, input.now),
    ]);

    expect(leases.filter(Boolean)).toHaveLength(1);
  });
});
