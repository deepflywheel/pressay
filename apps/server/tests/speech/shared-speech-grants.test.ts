import { randomUUID } from 'node:crypto';

import { SpeechError, type SpeechClientGrant } from '@deepflywheel/speech';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { sweepSharedSpeechGrants } from '../../src/data-access/speech-grant-pool.repository.js';
import {
  mintBudgetedGrant,
  refillSharedGrant,
  takeSharedGrant,
  type GrantPoolConfig,
} from '../../src/modules/speech-runs/shared-grants.js';
import { __setPoolForTests } from '../../src/platform/db/database.js';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';

const config: GrantPoolConfig = {
  provider: 'soniox',
  capability: 'soniox-v1',
  timeoutMs: 1000,
  rpm: 4,
  minimum: 2,
  maximum: 2,
  minRemainingSeconds: 20,
  backgroundRpm: 2,
};
let database: EmbeddedPostgresDatabase;

function grant(expiresIn = 60_000): SpeechClientGrant {
  return {
    version: 1,
    provider: 'soniox',
    model: 'stt-rt-v5',
    region: 'us',
    credentialSecret: randomUUID(),
    websocketUrl: 'wss://example.test/asr',
    expiresAt: new Date(Date.now() + expiresIn).toISOString(),
    maxSessionSeconds: 600,
  };
}

describe('共享实时 ASR 凭据 PostgreSQL 仓库', () => {
  beforeAll(async () => {
    database = await startEmbeddedPostgres();
    __setPoolForTests(database.pool);
  });
  beforeEach(async () => {
    await database.pool.query('DELETE FROM speech_grant_pools');
  });
  afterAll(async () => {
    __setPoolForTests(null);
    await database?.stop();
  });

  it('[speech.pool-credential-claims-once] 多连接领用同一密封凭据只成功一次，隔离能力与短期过期', async () => {
    const first = grant();
    const mint = vi.fn(async () => grant()).mockResolvedValueOnce(first);
    await Promise.all(Array.from({ length: 12 }, () => refillSharedGrant(config, mint)));

    expect(mint.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(mint.mock.calls.length).toBeLessThanOrEqual(2);

    const { rows } = await database.pool.query('SELECT state FROM speech_grant_pools');

    expect(JSON.stringify(rows)).not.toContain(first.credentialSecret);
    expect(await takeSharedGrant({ ...config, capability: 'other-project' })).toBeNull();

    const claims = await Promise.all(Array.from({ length: 10 }, () => takeSharedGrant(config)));

    expect(claims.filter(Boolean)).toHaveLength(mint.mock.calls.length);
    expect(
      claims.filter((claim) => claim?.grant.credentialSecret === first.credentialSecret),
    ).toHaveLength(1);
    expect(new Set(claims.flatMap((claim) => (claim ? [claim.reference] : []))).size).toBe(
      mint.mock.calls.length,
    );
    expect(await takeSharedGrant(config)).toBeNull();
    await database.pool.query('DELETE FROM speech_grant_pools');
    await refillSharedGrant(config, async () => grant(10_000));

    expect(await takeSharedGrant(config)).toBeNull();
  });

  it('[speech.pool-issuance-window] 补签和冷路径共享窗口，后台让出容量，供应商限流后仍能领库存', async () => {
    const mint = vi.fn(async () => grant());
    await refillSharedGrant(config, mint);
    await refillSharedGrant(config, mint);

    await expect(mintBudgetedGrant(config, mint, true)).rejects.toMatchObject({
      code: 'rate_limited',
    });

    await mintBudgetedGrant(config, mint, false);

    await expect(
      mintBudgetedGrant(
        config,
        async () => {
          throw new SpeechError('rate_limited', 'mock 429', true);
        },
        false,
      ),
    ).rejects.toMatchObject({ code: 'rate_limited' });
    expect(await takeSharedGrant(config)).not.toBeNull();
    await expect(mintBudgetedGrant({ ...config, rpm: 5 }, mint, false)).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect(mint).toHaveBeenCalledTimes(3);
    // Move the issuance history out of the window and clear any past provider evolutions. Verify the budget recovery and concurrency count.
    await database.pool.query(`UPDATE speech_grant_pools
      SET state = jsonb_set(jsonb_set(state, '{retryAt}', '0'), '{attempts}', '[{"at":0,"background":true}]')`);
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => mintBudgetedGrant(config, mint, false)),
    );

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(4);
    expect(mint).toHaveBeenCalledTimes(7);
  });

  it('后台签发失败不阻塞正式签发，关闭轮换后仍可清除过期密文', async () => {
    const mint = vi.fn(async () => grant());

    await expect(
      refillSharedGrant(config, async () => {
        throw new Error('provider offline');
      }),
    ).rejects.toThrow('provider offline');

    await refillSharedGrant(config, mint);

    expect(mint).not.toHaveBeenCalled();

    await mintBudgetedGrant(config, mint, false);

    expect(mint).toHaveBeenCalledOnce();
    await database.pool.query(`UPDATE speech_grant_pools
      SET state = jsonb_set(state, '{inventory}', '[{"sealed":"expired","expiresAt":0}]')`);
    await sweepSharedSpeechGrants();
    const { rows } = await database.pool.query(
      "SELECT state->'inventory' AS inventory FROM speech_grant_pools",
    );

    expect(rows[0]?.inventory).toEqual([]);
  });

  it('Soniox 与百炼的库存及供应商退避独立', async () => {
    const bailian: GrantPoolConfig = { ...config, provider: 'bailian', capability: 'bailian-cn' };
    const bailianGrant: SpeechClientGrant = {
      ...grant(),
      provider: 'bailian',
      region: 'cn',
      model: 'qwen-audio-3.0-asr-flash-streaming',
    };
    await refillSharedGrant(bailian, async () => bailianGrant);

    await expect(
      refillSharedGrant(config, async () => {
        throw new SpeechError('rate_limited', 'mock 429', true);
      }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
    expect(await takeSharedGrant(config)).toBeNull();
    expect(await takeSharedGrant(bailian)).toMatchObject({ grant: bailianGrant });
    await expect(mintBudgetedGrant(bailian, async () => bailianGrant, false)).resolves.toEqual(
      bailianGrant,
    );
  });
});
