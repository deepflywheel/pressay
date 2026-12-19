import { betaProRepository } from '../../src/data-access/beta-pro.repository.js';
import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { countWords } from '@pressay/word-count';

process.env['NODE_ENV'] = 'development';
// The free quota pool has been reduced to 20 characters, making it easier to push the account to the gate.
process.env['PRESSAY_FREE_WEEKLY_WORD_LIMIT'] = '20';

import { modelPriceRepository } from '../../src/data-access/model-price.repository.js';
import {
  currentUsagePeriod,
  usageRecordRepository,
} from '../../src/data-access/usage-record.repository.js';
import type { UserAccount } from '../../src/data-access/user.repository.js';
import { userRepository } from '../../src/data-access/user.repository.js';
import { audioCost, tokenCost } from '../../src/modules/metering/cost-formula.js';
import {
  LlmUsageAccumulator,
  recordCosts,
  recordOperationUsage,
  retryPendingUsage,
} from '../../src/modules/metering/record-usage.js';
import { hasQuotaRemaining } from '../../src/modules/speech-runs/quota.js';
import { getPool } from '../../src/platform/db/database.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';
import * as logger from '../../src/platform/logger.js';

let member: UserAccount;

useIsolatedDatabase(async () => {
  member = await userRepository.findOrCreateByEmail('member@pressay.ai');
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function countRows(table: string, where: string, params: unknown[]): Promise<number> {
  const result = await getPool().query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM ${table} WHERE ${where}`,
    params,
  );
  return Number(result.rows[0]?.count ?? 0);
}

describe('供应商美元成本', () => {
  it('2000 输入×$0.40/M + 1000 输出×$1.20/M = $0.002', () => {
    const cost = tokenCost(
      { inputTokens: 2_000, outputTokens: 1_000 },
      {
        inputUsdMicrosPerMillion: 400_000,
        cacheReadInputUsdMicrosPerMillion: 40_000,
        cacheWriteInputUsdMicrosPerMillion: 0,
        outputUsdMicrosPerMillion: 1_200_000,
      },
    );

    expect(cost).toEqual({ usdMicros: 2_000 });
  });

  it('四类 token 独立计费，缓存读取超过普通输入也不扣减', () => {
    const price = {
      inputUsdMicrosPerMillion: 2_500_000,
      cacheReadInputUsdMicrosPerMillion: 250_000,
      cacheWriteInputUsdMicrosPerMillion: 0,
      outputUsdMicrosPerMillion: 7_500_000,
    };
    // Normal input is 0, cache reads one million tokens.
    expect(
      tokenCost(
        { inputTokens: 0, cacheReadInputTokens: 1_000_000, cacheWriteInputTokens: 0 },
        price,
      ),
    ).toEqual({ usdMicros: 250_000 });
    // Cache reading and normal input do not overlap.
    expect(
      tokenCost({ inputTokens: 10, cacheReadInputTokens: 100, cacheWriteInputTokens: 0 }, price)
        .usdMicros,
    ).toBe(50);
  });

  it('[cost-record.four-token-cost] Bedrock 实测缓存写入和读取分别按四项牌价计费', () => {
    const price = {
      inputUsdMicrosPerMillion: 2_200_000,
      cacheReadInputUsdMicrosPerMillion: 220_000,
      cacheWriteInputUsdMicrosPerMillion: 2_750_000,
      outputUsdMicrosPerMillion: 11_000_000,
    };

    expect(
      tokenCost(
        { inputTokens: 2, cacheReadInputTokens: 0, cacheWriteInputTokens: 3803, outputTokens: 5 },
        price,
      ),
    ).toEqual({ usdMicros: 10518 });
    expect(
      tokenCost(
        { inputTokens: 2, cacheReadInputTokens: 3803, cacheWriteInputTokens: 0, outputTokens: 5 },
        price,
      ),
    ).toEqual({ usdMicros: 897 });
    expect(
      tokenCost(
        { inputTokens: 2, cacheReadInputTokens: 100, cacheWriteInputTokens: 200, outputTokens: 5 },
        price,
      ),
    ).toEqual({ usdMicros: 632 });
  });

  it('单次请求向上取整一次：1 个 token 向上取整到 micro-USD，0 用量是 0', () => {
    const price = {
      inputUsdMicrosPerMillion: 100_000,
      cacheReadInputUsdMicrosPerMillion: 10_000,
      cacheWriteInputUsdMicrosPerMillion: 0,
      outputUsdMicrosPerMillion: 400_000,
    };

    expect(tokenCost({ inputTokens: 1 }, price)).toEqual({ usdMicros: 1 });
    expect(tokenCost({}, price)).toEqual({ usdMicros: 0 });
  });

  it('音频按小时单价折算：1 小时 $0.12，1 秒向上取整到 micro-USD', () => {
    expect(audioCost(3_600_000, 120_000)).toEqual({ usdMicros: 120_000 });
    expect(audioCost(1_000, 120_000)).toEqual({ usdMicros: 34 });
    expect(audioCost(0, 120_000)).toEqual({ usdMicros: 0 });
  });

  it('累加器按模型汇总逐次用量，无模型的用量丢弃', () => {
    const acc = new LlmUsageAccumulator();
    acc.add('qwen3.5-flash', { inputTokens: 10, cacheWriteInputTokens: 7, outputTokens: 5 });
    acc.add('qwen3.5-flash', {
      inputTokens: 20,
      cacheReadInputTokens: 5,
      cacheWriteInputTokens: 11,
      outputTokens: 5,
    });
    acc.add('qwen3.7-max', { inputTokens: 1 });
    acc.add('qwen3.7-max', { outputTokens: 2 });
    acc.add(undefined, { inputTokens: 999 });

    expect(acc.toList()).toEqual([
      {
        model: 'qwen3.5-flash',
        inputTokens: 30,
        cacheReadInputTokens: 5,
        cacheWriteInputTokens: 18,
        outputTokens: 10,
        estimatedCallCount: 0,
      },
      {
        model: 'qwen3.7-max',
        inputTokens: 1,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 2,
        estimatedCallCount: 0,
      },
    ]);
  });
});

describe('牌价表', () => {
  it('[model-price.latest-effective-wins] 当前生效行是生效时刻不晚于结算时刻的最新一行，没有即未定价', async () => {
    const { modelPriceRepository } =
      await import('../../src/data-access/model-price.repository.js');
    await getPool().query(
      `INSERT INTO model_prices (id, capability, model, unit, usd_micros_per_unit, source_url, effective_at, created_at)
       VALUES ('1d1c3c2a-0002-4a00-8000-000000000001', 'asr', 'probe-model', 'audio_hour', 100, 'https://example.test', '2026-01-01T00:00:00Z', now()),
              ('1d1c3c2a-0002-4a00-8000-000000000002', 'asr', 'probe-model', 'audio_hour', 200, 'https://example.test', '2026-06-01T00:00:00Z', now()),
              ('1d1c3c2a-0002-4a00-8000-000000000003', 'asr', 'probe-model', 'audio_hour', 300, 'https://example.test', '2099-01-01T00:00:00Z', now())`,
    );
    const at = new Date('2026-08-01T00:00:00Z');

    expect((await modelPriceRepository.current('asr', 'probe-model', at))?.usdMicrosPerUnit).toBe(
      200,
    );
    expect(
      await modelPriceRepository.current('asr', 'probe-model', new Date('2025-01-01T00:00:00Z')),
    ).toBeNull();
    expect(await modelPriceRepository.current('llm', 'probe-model', at)).toBeNull();
  });

  it('Bedrock GPT-5.6 两级模型使用 Geo CRIS 短上下文公开牌价', async () => {
    const at = new Date('2026-09-01T00:00:01Z');

    await expect(
      modelPriceRepository.current('llm', 'us.openai.gpt-5.6-sol', at),
    ).resolves.toMatchObject({
      inputUsdMicrosPerMillion: 4_400_000,
      cacheReadInputUsdMicrosPerMillion: 440_000,
      cacheWriteInputUsdMicrosPerMillion: null,
      outputUsdMicrosPerMillion: 22_000_000,
    });
    await expect(
      modelPriceRepository.current('llm', 'us.openai.gpt-5.6-luna', at),
    ).resolves.toMatchObject({
      inputUsdMicrosPerMillion: 220_000,
      cacheReadInputUsdMicrosPerMillion: 22_000,
      cacheWriteInputUsdMicrosPerMillion: null,
      outputUsdMicrosPerMillion: 1_320_000,
    });
  });

  it('Grok 4.7 竞速模型登记 US Geo CRIS 牌价且没有定价缺口', async () => {
    const at = new Date('2026-10-14T03:20:29Z');

    await expect(modelPriceRepository.current('llm', 'us.xai.grok-4.7', at)).resolves.toMatchObject(
      {
        inputUsdMicrosPerMillion: 2_200_000,
        cacheReadInputUsdMicrosPerMillion: 550_000,
        cacheWriteInputUsdMicrosPerMillion: 2_200_000,
        outputUsdMicrosPerMillion: 6_600_000,
      },
    );
    await expect(
      modelPriceRepository.current('llm', 'us.xai.grok-4.7', new Date('2026-10-14T00:00:01Z')),
    ).resolves.toMatchObject({
      cacheWriteInputUsdMicrosPerMillion: 0,
    });
    await expect(
      modelPriceRepository.unpriced(
        [
          { capability: 'llm', model: 'us.openai.gpt-6-sol' },
          { capability: 'llm', model: 'us.xai.grok-4.7' },
        ],
        at,
      ),
    ).resolves.toEqual([]);
  });

  it('历史 GPT-6.1 Sol 与 Grok 4.7 牌价仍可查询', async () => {
    const at = new Date('2026-10-14T03:20:29Z');

    await expect(
      modelPriceRepository.current('llm', 'us.openai.gpt-6.1-sol', at),
    ).resolves.toMatchObject({
      inputUsdMicrosPerMillion: 2_200_000,
      cacheReadInputUsdMicrosPerMillion: 110_000,
      cacheWriteInputUsdMicrosPerMillion: 2_750_000,
      outputUsdMicrosPerMillion: 11_000_000,
    });
    await expect(
      modelPriceRepository.unpriced(
        [
          { capability: 'llm', model: 'us.openai.gpt-6.1-sol' },
          { capability: 'llm', model: 'us.xai.grok-4.7' },
        ],
        at,
      ),
    ).resolves.toEqual([]);
  });

  it('GPT-6.1 Terra / none 与 Sonnet 5.5 竞速模型均可计价', async () => {
    const at = new Date('2026-10-30T00:00:01Z');

    await expect(
      modelPriceRepository.current('llm', 'us.openai.gpt-6.1-terra', at),
    ).resolves.toMatchObject({
      inputUsdMicrosPerMillion: 1_100_000,
      cacheReadInputUsdMicrosPerMillion: 55_000,
      cacheWriteInputUsdMicrosPerMillion: 1_375_000,
      outputUsdMicrosPerMillion: 5_500_000,
    });
    await expect(
      modelPriceRepository.current('llm', 'us.anthropic.claude-sonnet-5-5', at),
    ).resolves.toMatchObject({
      inputUsdMicrosPerMillion: 2_200_000,
      cacheReadInputUsdMicrosPerMillion: 110_000,
      cacheWriteInputUsdMicrosPerMillion: 2_750_000,
      outputUsdMicrosPerMillion: 11_000_000,
    });
    await expect(
      modelPriceRepository.unpriced(
        [
          { capability: 'llm', model: 'us.openai.gpt-6.1-terra' },
          { capability: 'llm', model: 'us.anthropic.claude-sonnet-5-5' },
        ],
        at,
      ),
    ).resolves.toEqual([]);
  });

  it('Bedrock GPT-6 两级模型登记 Geo CRIS 牌价且没有目录定价缺口', async () => {
    const at = new Date('2026-09-26T00:00:01Z');

    await expect(
      modelPriceRepository.current('llm', 'us.openai.gpt-6-sol', at),
    ).resolves.toMatchObject({
      inputUsdMicrosPerMillion: 2_200_000,
      cacheReadInputUsdMicrosPerMillion: 220_000,
      cacheWriteInputUsdMicrosPerMillion: null,
      outputUsdMicrosPerMillion: 11_000_000,
    });
    await expect(
      modelPriceRepository.current('llm', 'us.openai.gpt-6-luna', at),
    ).resolves.toMatchObject({
      inputUsdMicrosPerMillion: 110_000,
      cacheReadInputUsdMicrosPerMillion: 11_000,
      cacheWriteInputUsdMicrosPerMillion: null,
      outputUsdMicrosPerMillion: 550_000,
    });
    await expect(
      modelPriceRepository.unpriced(
        [
          { capability: 'llm', model: 'us.openai.gpt-6-sol' },
          { capability: 'llm', model: 'us.openai.gpt-6-luna' },
        ],
        new Date('2026-09-30T00:00:01Z'),
      ),
    ).resolves.toEqual([]);
  });
});

describe('成本记录', () => {
  it('缓存写入落库且纯缓存调用不误报用量缺失', async () => {
    const logged = vi.spyOn(logger, 'logServerEvent').mockImplementation(() => undefined);
    await recordCosts({
      userId: member.id,
      requestId: 'command:cache-write',
      feature: 'command',
      llm: [
        {
          model: 'us.openai.gpt-6-sol',
          inputTokens: 0,
          cacheReadInputTokens: 100,
          cacheWriteInputTokens: 200,
          outputTokens: 0,
        },
      ],
    });
    const row = (
      await getPool().query(`SELECT input_tokens, cache_read_input_tokens,
      cache_write_input_tokens, output_tokens, usd_micros FROM cost_records WHERE request_id = 'command:cache-write'`)
    ).rows[0];

    expect(row).toEqual({
      input_tokens: 0,
      cache_read_input_tokens: 100,
      cache_write_input_tokens: 200,
      output_tokens: 0,
      usd_micros: '572',
    });

    await recordCosts({
      userId: member.id,
      requestId: 'command:only-cache-write',
      feature: 'command',
      llm: [{ model: 'us.openai.gpt-6-sol', cacheWriteInputTokens: 3803 }],
    });

    expect(logged).not.toHaveBeenCalled();
  });

  it('失败语音只落 ASR 成本记录，不产生用户用量记录', async () => {
    const user = await userRepository.findOrCreateByEmail('failed-asr@pressay.ai');
    await recordCosts({
      userId: user.id,
      requestId: 'speech:failed-command',
      feature: 'command',
      llm: [],
      asr: { model: 'stt-rt-v5', asrDurationMs: 3_000 },
    });
    await recordCosts({
      userId: user.id,
      requestId: 'speech:failed-command',
      feature: 'command',
      llm: [],
      asr: { model: 'stt-rt-v5', asrDurationMs: 9_000 },
    });

    expect(await countRows('usage_records', 'user_id = $1', [user.id])).toBe(0);

    const rows = await getPool().query<{
      feature: string;
      capability: string;
      asr_duration_ms: number;
    }>(
      `SELECT feature, capability, asr_duration_ms
       FROM cost_records WHERE user_id = $1`,
      [user.id],
    );

    expect(rows.rows).toEqual([
      {
        feature: 'command',
        capability: 'asr',
        asr_duration_ms: 3_000,
      },
    ]);
  });

  it('[usage-record.command-speech-independent] 指令语音独立写用量记录', async () => {
    const user = await userRepository.findOrCreateByEmail('command-speech@pressay.ai');
    await recordOperationUsage({
      userId: user.id,
      requestId: 'speech:command-stage',
      feature: 'command',
      rawWordCount: 6,
      wordCount: 6,
      asrDurationMs: 4_200,
      detectedLanguage: 'zh-CN',
      llm: [
        {
          model: 'qwen3.7-max',
          inputTokens: 120,
          cacheReadInputTokens: 20,
          cacheWriteInputTokens: 0,
          outputTokens: 30,
        },
      ],
      asr: { model: 'stt-rt-v5', asrDurationMs: 4_200 },
    });

    const settlement = await getPool().query<{
      request_id: string;
      feature: string;
      raw_word_count: number;
      word_count: number;
      asr_duration_ms: number;
    }>(
      `SELECT request_id, feature, raw_word_count, word_count, asr_duration_ms
       FROM usage_records WHERE user_id = $1`,
      [user.id],
    );

    expect(settlement.rows).toEqual([
      {
        request_id: 'speech:command-stage',
        feature: 'command',
        raw_word_count: 6,
        word_count: 6,
        asr_duration_ms: 4_200,
      },
    ]);
  });

  it('[cost-record.command-speech-call-boundary] 指令语音只写本 run 的成本记录', async () => {
    const user = await userRepository.findOrCreateByEmail('command-speech-events@pressay.ai');
    await recordOperationUsage({
      userId: user.id,
      requestId: 'speech:command-events',
      feature: 'command',
      rawWordCount: 6,
      wordCount: 6,
      asrDurationMs: 4_200,
      detectedLanguage: 'zh-CN',
      llm: [
        {
          model: 'qwen3.7-max',
          inputTokens: 120,
          cacheReadInputTokens: 20,
          cacheWriteInputTokens: 0,
          outputTokens: 30,
        },
      ],
      asr: { model: 'stt-rt-v5', asrDurationMs: 4_200 },
    });
    const events = await getPool().query<{
      request_id: string;
      feature: string;
      capability: string;
      input_tokens: number;
      output_tokens: number;
      asr_duration_ms: number;
    }>(
      `SELECT request_id, feature, capability, input_tokens, output_tokens, asr_duration_ms
       FROM cost_records WHERE user_id = $1 ORDER BY capability`,
      [user.id],
    );

    expect(events.rows).toEqual([
      {
        request_id: 'speech:command-events',
        feature: 'command',
        capability: 'asr',
        input_tokens: 0,
        output_tokens: 0,
        asr_duration_ms: 4_200,
      },
      {
        request_id: 'speech:command-events',
        feature: 'command',
        capability: 'llm',
        input_tokens: 120,
        output_tokens: 30,
        asr_duration_ms: 0,
      },
    ]);
    expect(
      await countRows('cost_records', "user_id = $1 AND request_id LIKE 'command:%'", [user.id]),
    ).toBe(0);
  });

  it('[cost-record.records-once] 同一操作、同一模型只落一行；重试与重放不得产生第二行', async () => {
    const input = {
      userId: member.id,
      requestId: 'speech:run-settle-once',
      feature: 'dictate' as const,
      llm: [
        {
          model: 'qwen3.5-flash',
          inputTokens: 1_000,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 500,
        },
      ],
      asr: { model: 'stt-rt-v5', asrDurationMs: 60_000 },
    };
    await recordCosts(input);
    await recordCosts({ ...input, llm: [{ ...input.llm[0]!, inputTokens: 999_999 }] });

    expect(
      await countRows('cost_records', 'user_id = $1 AND request_id = $2', [
        member.id,
        input.requestId,
      ]),
    ).toBe(2);

    const llmRow = await getPool().query<{
      input_tokens: number;
      usd_micros: string | number;
      model_price_id: string | null;
    }>(
      "SELECT input_tokens, usd_micros, model_price_id FROM cost_records WHERE request_id = $1 AND capability = 'llm'",
      [input.requestId],
    );
    // 1000 × $0.1/M + 500 × $0.4/M = $0.0003 → 300 micro-USD; The second iteration’s 999,999 does not cover the first row.
    expect(llmRow.rows[0]).toMatchObject({ input_tokens: 1_000 });
    expect(Number(llmRow.rows[0]?.usd_micros)).toBe(300);
    expect(llmRow.rows[0]?.model_price_id).not.toBeNull();

    const asrRow = await getPool().query<{ asr_duration_ms: number; usd_micros: string }>(
      "SELECT asr_duration_ms, usd_micros FROM cost_records WHERE request_id = $1 AND capability = 'asr'",
      [input.requestId],
    );
    // 60 seconds × $0.12/hour = $0.002.
    expect(asrRow.rows[0]).toMatchObject({ asr_duration_ms: 60_000 });
    expect(Number(asrRow.rows[0]?.usd_micros)).toBe(2_000);
  });

  it('[cost-record.unpriced-still-recorded] 牌价缺失时记录照写，model_price_id 为 null、美元成本为 0', async () => {
    const logged = vi.spyOn(logger, 'logServerEvent').mockImplementation(() => undefined);
    await recordCosts({
      userId: member.id,
      requestId: 'command:unpriced-model',
      feature: 'command',
      llm: [
        {
          model: 'model-without-price',
          inputTokens: 100,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 100,
        },
      ],
    });
    const row = await getPool().query<{ model_price_id: string | null; usd_micros: string }>(
      'SELECT model_price_id, usd_micros FROM cost_records WHERE request_id = $1',
      ['command:unpriced-model'],
    );

    expect(row.rows[0]).toEqual({ model_price_id: null, usd_micros: '0' });
    expect(logged).toHaveBeenCalledWith('error', {
      eventName: 'metering.price_missing',
      operationId: 'command:unpriced-model',
      attrs: { capability: 'llm', model: 'model-without-price' },
    });
  });

  it('当前牌价缺少写入单价时视为未定价，不静默按零单价结算', async () => {
    await getPool().query(
      "UPDATE model_prices SET cache_write_input_usd_micros_per_million=NULL WHERE model='us.openai.gpt-6-sol'",
    );
    const logged = vi.spyOn(logger, 'logServerEvent').mockImplementation(() => undefined);
    await recordCosts({
      userId: member.id,
      requestId: 'command:incomplete-price',
      feature: 'command',
      llm: [{ model: 'us.openai.gpt-6-sol', cacheWriteInputTokens: 3803 }],
    });

    expect(
      (
        await getPool().query(
          "SELECT model_price_id,usd_micros FROM cost_records WHERE request_id='command:incomplete-price'",
        )
      ).rows,
    ).toEqual([{ model_price_id: null, usd_micros: '0' }]);
    expect(logged).toHaveBeenCalledWith(
      'error',
      expect.objectContaining({ eventName: 'metering.price_missing' }),
    );
    expect(
      await modelPriceRepository.unpriced([{ capability: 'llm', model: 'us.openai.gpt-6-sol' }]),
    ).toEqual([{ capability: 'llm', model: 'us.openai.gpt-6-sol' }]);
  });

  it('[cost-record.missing-usage-still-recorded] 供应商未报回用量时记录照写，token 为 0，并产生错误诊断事件', async () => {
    const logged = vi.spyOn(logger, 'logServerEvent').mockImplementation(() => undefined);
    await recordCosts({
      userId: member.id,
      requestId: 'command:missing',
      feature: 'command',
      llm: [{ model: 'qwen3.7-max' }],
    });
    const rows = await getPool().query<{ input_tokens: number; usd_micros: string }>(
      'SELECT input_tokens, usd_micros FROM cost_records WHERE request_id = $1',
      ['command:missing'],
    );

    expect(rows.rows).toEqual([{ input_tokens: 0, usd_micros: '0' }]);
    expect(logged).toHaveBeenCalledWith('error', {
      eventName: 'metering.usage_missing',
      operationId: 'command:missing',
      attrs: { capability: 'llm', model: 'qwen3.7-max' },
    });
  });

  it('[usage-record.dictionary-not-metered] 词典判定只落成本记录，不产生用量记录、也不占额度池', async () => {
    const learner = await userRepository.findOrCreateByEmail('dictionary-learner@pressay.ai');
    await recordCosts({
      userId: learner.id,
      requestId: 'dictionary:candidates-1',
      feature: 'dictionary',
      llm: [
        {
          model: 'qwen3.5-flash',
          inputTokens: 1_000,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 200,
        },
      ],
    });

    expect(
      await countRows('cost_records', "user_id = $1 AND feature = 'dictionary'", [learner.id]),
    ).toBe(1);
    // The dictionary does not belong to the UsageRecord value range; attempting to write directly to the database without going through the type validation will also fail.
    expect(await countRows('usage_records', 'user_id = $1', [learner.id])).toBe(0);
    await expect(
      getPool().query(
        `INSERT INTO usage_records
         (id, user_id, feature, raw_word_count, word_count, asr_duration_ms, created_at, request_id)
       VALUES ($1, $2, 'dictionary', 0, 0, 0, now(), 'dictionary:forbidden')`,
        [randomUUID(), learner.id],
      ),
    ).rejects.toThrow();
    expect(await hasQuotaRemaining(learner)).toBe(true);
  });
});

describe('旧版额度兼容', () => {
  it('历史 User.plan=pro 不能绕过实收及公测授权', async () => {
    const user = await userRepository.findOrCreateByEmail('legacy-pro@pressay.ai');
    await getPool().query("UPDATE users SET plan = 'pro' WHERE id = $1", [user.id]);
    const policy = await usageRecordRepository.quotaPolicy(user.id, 'pro');

    expect(policy.source).toBe('free');
    expect(policy.limit).toBe(20);
  });

  it('字数用尽后拒绝新请求', async () => {
    const gated = await userRepository.findOrCreateByEmail('gated@pressay.ai');

    expect(await hasQuotaRemaining(gated)).toBe(true);

    await usageRecordRepository.record({
      userId: gated.id,
      feature: 'dictate',
      rawWordCount: 20,
      wordCount: 20,
      asrDurationMs: 1_000,
      detectedLanguage: 'zh',
      requestId: 'speech:fill',
    });

    expect(await hasQuotaRemaining(gated)).toBe(false);
  });

  it('有效公测 Pro 不限量策略不受 Free 字数上限影响', async () => {
    const user = await userRepository.findOrCreateByEmail('pro-quota@pressay.ai');
    await betaProRepository.claim(user.id);
    const pro = await userRepository.findById(user.id);

    expect(pro?.plan).toBe('free'); // Original compatibility columns are not a source of rights.
    await usageRecordRepository.record({
      userId: user.id,
      feature: 'dictate',
      rawWordCount: 50_000,
      wordCount: 50_000,
      asrDurationMs: 1_000,
      detectedLanguage: 'zh',
      requestId: 'speech:pro-fill',
    });

    expect(await hasQuotaRemaining(pro!)).toBe(true);
    expect((await usageRecordRepository.quota(user.id, 'pro')).wordsLimitPerPeriod).toBeNull();
  });

  it('指令同模型并发完成并取消两路时合并各类用量和估算次数，重放不增加成本', async () => {
    const user = await userRepository.findOrCreateByEmail('race@pressay.ai');
    const item = {
      model: 'qwen3.7-max',
      inputTokens: 5,
      cacheReadInputTokens: 3,
      cacheWriteInputTokens: 4,
      outputTokens: 2,
    };
    const input = {
      userId: user.id,
      requestId: 'command:race',
      rawWordCount: 0,
      wordCount: 2,
      asrDurationMs: 0,
      detectedLanguage: null,
      feature: 'command' as const,
      llm: [item, { ...item, estimatedCallCount: 1 }, { ...item, estimatedCallCount: 1 }],
    };
    await recordOperationUsage(input);
    await recordOperationUsage(input);
    expect(
      (await getPool().query('SELECT * FROM cost_records WHERE user_id = $1', [user.id])).rows,
    ).toMatchObject([
      {
        input_tokens: 15,
        cache_read_input_tokens: 9,
        cache_write_input_tokens: 12,
        output_tokens: 6,
        estimated_call_count: 2,
      },
    ]);
  });

  it('已开始的操作正常结算，额度耗尽后重试不重复计字', async () => {
    const user = await userRepository.findOrCreateByEmail('late@pressay.ai');
    const input = {
      userId: user.id,
      requestId: 'command:first',
      rawWordCount: 0,
      wordCount: 25,
      asrDurationMs: 0,
      detectedLanguage: null,
      feature: 'command' as const,
      llm: [{ model: 'qwen3.7-max', inputTokens: 100_000, outputTokens: 10_000 }],
    };

    expect(await hasQuotaRemaining(user)).toBe(true);
    expect(await recordOperationUsage(input)).toEqual({ recorded: true });
    expect(await hasQuotaRemaining(user)).toBe(false);
    expect(await recordOperationUsage(input)).toEqual({ recorded: false });
    expect((await usageRecordRepository.quota(user.id, user.plan)).wordsUsedThisPeriod).toBe(25);
    expect(await countRows('cost_records', 'request_id = $1', [input.requestId])).toBe(1);
  });

  it('[events.client-only] 结算与额度闸门都不写服务端产品事件', async () => {
    const eventful = await userRepository.findOrCreateByEmail('eventful@pressay.ai');
    const names = async (): Promise<string[]> => {
      const rows = await getPool().query<{ name: string }>(
        'SELECT name FROM client_events WHERE user_id = $1 AND platform IS NULL ORDER BY created_at, name',
        [eventful.id],
      );
      return rows.rows.map((row) => row.name);
    };
    // Upper limit: 20 characters. Less than 10 characters account for 80%. If it exceeds 16 characters, it will be considered as exceeding the threshold.
    await recordOperationUsage({
      userId: eventful.id,
      requestId: 'speech:ev-1',
      rawWordCount: 10,
      wordCount: 10,
      asrDurationMs: 3_000,
      detectedLanguage: 'zh',
      feature: 'dictate',
      llm: [],
    });

    expect(await names()).toEqual([]);

    await recordOperationUsage({
      userId: eventful.id,
      requestId: 'command:ev-2',
      rawWordCount: 0,
      wordCount: 8,
      asrDurationMs: 0,
      detectedLanguage: null,
      feature: 'command',
      llm: [],
    });

    expect(await names()).toEqual([]);
    // The gate refuses even after exhaustion, but no longer copies API errors as product events.
    await usageRecordRepository.record({
      userId: eventful.id,
      feature: 'dictate',
      rawWordCount: 5,
      wordCount: 5,
      asrDurationMs: 1_000,
      detectedLanguage: 'zh',
      requestId: 'speech:ev-fill',
    });

    expect(await hasQuotaRemaining(eventful)).toBe(false);
    expect(await names()).toEqual([]);
  });

  it('[usage-record.cost-record-atomic] 成本记录写入失败时用量记录一并回滚', async () => {
    const atomic = await userRepository.findOrCreateByEmail('atomic@pressay.ai');
    await usageRecordRepository.record({
      userId: atomic.id,
      feature: 'dictate',
      rawWordCount: 20,
      wordCount: 20,
      asrDurationMs: 1_000,
      detectedLanguage: 'zh',
      requestId: 'speech:atomic-fill',
    });
    const recordUsage = vi.spyOn(usageRecordRepository, 'record');
    await getPool().query('ALTER TABLE cost_records RENAME TO cost_records_hidden');
    try {
      await expect(
        recordOperationUsage({
          userId: atomic.id,
          requestId: 'speech:atomic',
          rawWordCount: 3,
          wordCount: 3,
          asrDurationMs: 5_000,
          detectedLanguage: 'zh',
          feature: 'dictate',
          llm: [
            {
              model: 'qwen3.7-max',
              inputTokens: 1_000,
              cacheReadInputTokens: 0,
              cacheWriteInputTokens: 0,
              outputTokens: 100,
            },
          ],
        }),
      ).rejects.toMatchObject({
        code: '42P01',
        message: /relation "cost_records" does not exist/u,
      });
      expect(recordUsage).toHaveBeenCalledTimes(1);
      await expect(recordUsage.mock.results[0]?.value).resolves.toBe(true);
    } finally {
      await getPool().query('ALTER TABLE cost_records_hidden RENAME TO cost_records');
    }

    expect(await countRows('usage_records', 'request_id = $1', ['speech:atomic'])).toBe(0);
    expect(await countRows('cost_records', 'request_id = $1', ['speech:atomic'])).toBe(0);
    expect(await countRows('pending_usage_settlements', 'user_id=$1', [atomic.id])).toBe(1);
    await getPool().query('UPDATE pending_usage_settlements SET retry_at=now()');
    await Promise.all([retryPendingUsage(), retryPendingUsage()]);
    expect(await countRows('pending_usage_settlements', 'user_id=$1', [atomic.id])).toBe(0);
    expect(await countRows('cost_records', 'user_id=$1', [atomic.id])).toBe(1);
  });

  it.each([true, false])(
    '语音补账保留估算标记 %s，未报告的计数归零，重试只写一次',
    async (estimated) => {
      const requestId = 'speech:' + randomUUID();
      const input = {
        userId: member.id,
        requestId,
        rawWordCount: 3,
        wordCount: 2,
        asrDurationMs: 3_000,
        detectedLanguage: 'zh',
        feature: 'dictate' as const,
        asr: { model: 'stt-rt-v5', asrDurationMs: 3_000, estimated },
        llm: [
          { model: 'qwen3.7-max', inputTokens: 9 },
          { model: 'qwen3.7-max', outputTokens: 4 },
        ],
      };
      vi.spyOn(usageRecordRepository, 'record').mockRejectedValueOnce(new Error('busy'));
      await expect(recordOperationUsage(input)).rejects.toThrow('busy');
      await getPool().query(
        'UPDATE pending_usage_settlements SET retry_at=now() WHERE request_id=$1',
        [requestId],
      );
      await retryPendingUsage();
      await expect(recordOperationUsage(input)).resolves.toEqual({ recorded: false });
      const result = await getPool().query(
        `SELECT capability, input_tokens, cache_read_input_tokens, cache_write_input_tokens,
       output_tokens, estimated_call_count FROM cost_records WHERE request_id=$1 ORDER BY capability`,
        [requestId],
      );
      expect(result.rows).toEqual([
        {
          capability: 'asr',
          input_tokens: 0,
          cache_read_input_tokens: 0,
          cache_write_input_tokens: 0,
          output_tokens: 0,
          estimated_call_count: Number(estimated),
        },
        {
          capability: 'llm',
          input_tokens: 9,
          cache_read_input_tokens: 0,
          cache_write_input_tokens: 0,
          output_tokens: 4,
          estimated_call_count: 0,
        },
      ]);
      expect(await countRows('pending_usage_settlements', 'request_id=$1', [requestId])).toBe(0);
      expect(await countRows('usage_records', 'request_id=$1', [requestId])).toBe(1);
    },
  );

  it('[usage-record.pending-recovery] 指令完成和待计量同事务，完成失败回滚，成本恢复后只补记一次', async () => {
    const user = await userRepository.findOrCreateByEmail('command-recovery@pressay.ai');
    const input = {
      userId: user.id,
      requestId: 'command:retry',
      feature: 'command' as const,
      rawWordCount: 0,
      wordCount: 1,
      detectedLanguage: null,
      asrDurationMs: 0,
      text: 'never-save-this',
      llm: [{ model: 'qwen3.7-max', inputTokens: 1, prompt: 'never-save-this' }],
    };
    const complete = vi.fn(async () => {});
    await expect(
      recordOperationUsage(input, async () => {
        throw new Error('lost lease');
      }),
    ).rejects.toThrow('lost lease');
    expect(await countRows('pending_usage_settlements', 'user_id=$1', [user.id])).toBe(0);
    const failure = vi
      .spyOn(usageRecordRepository, 'record')
      .mockRejectedValueOnce(new Error('busy'))
      .mockRejectedValueOnce(new Error('busy'));
    await expect(recordOperationUsage(input, complete)).resolves.toEqual({ recorded: false });
    expect(complete).toHaveBeenCalledOnce();
    const pending = await getPool().query(
      'SELECT usage_json FROM pending_usage_settlements WHERE user_id=$1',
      [user.id],
    );
    expect(JSON.stringify(pending.rows)).not.toContain('never-save-this');
    for (const expected of [1, 0]) {
      await getPool().query('UPDATE pending_usage_settlements SET retry_at=now()');
      await retryPendingUsage();
      expect(await countRows('pending_usage_settlements', 'user_id=$1', [user.id])).toBe(expected);
    }
    failure.mockRestore();
    expect(await countRows('usage_records', 'user_id=$1', [user.id])).toBe(1);
  });

  it('[readyz.unpriced-model-degrades] 目录模型缺牌价行时 /readyz 返回 503 降级，补回后恢复就绪', async () => {
    const { createApp } = await import('../../src/app.js');
    const app = await createApp();
    try {
      const ready = await app.inject({ method: 'GET', url: '/readyz' });

      expect(ready.statusCode).toBe(200);
      await getPool().query("UPDATE model_prices SET model = 'parked' WHERE model = 'stt-rt-v6'");
      const logged = vi.spyOn(logger, 'logServerEvent').mockImplementation(() => undefined);
      try {
        const degraded = await app.inject({ method: 'GET', url: '/readyz' });
        expect(degraded.statusCode).toBe(503);
        expect(degraded.json()).toMatchObject({ status: 'degraded' });
        // Directory-level gap self-event: No reuse of incremental measurement, property remains flat scalar.
        expect(logged).toHaveBeenCalledWith('error', {
          eventName: 'metering.catalog.unpriced',
          attrs: { capability: 'asr', model: 'stt-rt-v6' },
        });
      } finally {
        logged.mockRestore();
        await getPool().query("UPDATE model_prices SET model = 'stt-rt-v6' WHERE model = 'parked'");
      }

      const response = await app.inject({ method: 'GET', url: '/readyz' });

      expect(response.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('Terra、Sonnet 与百炼第三路均进入计费目录且服务就绪', async () => {
    vi.stubEnv('DF_LLM_PROVIDER', 'bedrock');
    vi.stubEnv('DF_LLM_MODEL', 'us.openai.gpt-6.1-terra');
    vi.stubEnv('DF_LLM_REGION', 'us-west-2');
    vi.stubEnv('DF_LLM_REASONING_EFFORT', 'none');
    vi.stubEnv('DF_LLM_FULL_RACE_MODEL', 'us.anthropic.claude-sonnet-5-5');
    vi.stubEnv('DF_LLM_FULL_RACE_REASONING_EFFORT', 'none');
    vi.stubEnv('DF_LLM_FULL_RACE_BAILIAN_MODEL', 'qwen3.8-flash');
    vi.stubEnv(
      'DF_LLM_FULL_RACE_BAILIAN_BASE_URL',
      'https://ws-8l2l258lf5qrkzwt.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
    );
    vi.stubEnv('DF_LLM_API_KEY', 'test-third-key');
    const { createApp, billableModels } = await import('../../src/app.js');
    const app = await createApp();
    try {
      expect(billableModels()).toEqual(
        expect.arrayContaining([
          { capability: 'llm', model: 'us.openai.gpt-6.1-terra' },
          { capability: 'llm', model: 'us.anthropic.claude-sonnet-5-5' },
          { capability: 'llm', model: 'qwen3.8-flash' },
        ]),
      );
      expect(await modelPriceRepository.unpriced(billableModels())).toEqual([]);
      const response = await app.inject({ method: 'GET', url: '/readyz' });

      expect(response.statusCode).toBe(200);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it('同模型竞速目录只登记一次，沿用 GPT 完整牌价', async () => {
    vi.stubEnv('DF_LLM_PROVIDER', 'bedrock');
    vi.stubEnv('DF_LLM_MODEL', 'us.openai.gpt-6-sol');
    vi.stubEnv('DF_LLM_REGION', 'us-west-2');
    vi.stubEnv('DF_LLM_FULL_RACE_MODEL', 'us.openai.gpt-6-sol');
    vi.stubEnv('DF_LLM_FULL_RACE_REASONING_EFFORT', 'none');
    try {
      const { billableModels } = await import('../../src/app.js');

      expect(billableModels().filter((row) => row.model === 'us.openai.gpt-6-sol')).toEqual([
        { capability: 'llm', model: 'us.openai.gpt-6-sol' },
      ]);
      expect(await modelPriceRepository.unpriced(billableModels())).toEqual([]);

      const price = await modelPriceRepository.current('llm', 'us.openai.gpt-6-sol');

      expect(price).toMatchObject({
        inputUsdMicrosPerMillion: 2200000,
        outputUsdMicrosPerMillion: 11000000,
        cacheReadInputUsdMicrosPerMillion: 220000,
        cacheWriteInputUsdMicrosPerMillion: 2750000,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('[model-price.directory-priced] 目录内每个 ASR 模型与改写模型都有生效牌价行', async () => {
    const { billableModels } = await import('../../src/app.js');
    const models = billableModels();

    expect(models.map((m) => m.model)).toEqual(
      expect.arrayContaining(['stt-rt-v6', 'qwen-audio-3.0-asr-flash-streaming']),
    );
    expect(await modelPriceRepository.unpriced(models)).toEqual([]);
    for (const model of ['stt-rt-v5', 'stt-rt-v6']) {
      expect(await modelPriceRepository.current('asr', model)).toMatchObject({
        unit: 'audio_hour',
        usdMicrosPerUnit: 120_000,
      });
    }
  });

  it('[me.stats-words-all-features] /v1/me 的累计字数跨口述与指令汇总', async () => {
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    const session = await sessionRepository.create(member.id, 3600);
    const app = await createApp();
    try {
      for (const requestId of ['command:stats-1', 'command:stats-2']) {
        await usageRecordRepository.record({
          userId: member.id,
          feature: 'command',
          rawWordCount: 0,
          wordCount: 200,
          asrDurationMs: 0,
          detectedLanguage: null,
          requestId,
        });
      }
      await usageRecordRepository.record({
        userId: member.id,
        feature: 'dictate',
        rawWordCount: 210,
        wordCount: 150,
        asrDurationMs: 60_000,
        detectedLanguage: 'en',
        requestId: 'speech:stats-words',
      });
      const other = await userRepository.findOrCreateByEmail('stats-other@pressay.ai');
      await usageRecordRepository.record({
        userId: other.id,
        feature: 'dictate',
        rawWordCount: 900,
        wordCount: 900,
        asrDurationMs: 60_000,
        detectedLanguage: 'en',
        requestId: 'speech:stats-other-account',
      });
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: `Bearer ${session.token}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().stats.totalWords).toBe(550);
      expect(response.json().quota.wordsUsedThisPeriod).toBe(550);
    } finally {
      await app.close();
    }
  });

  it('[me.stats-dictation-only] /v1/me 的次数、速度与时长只计口述，速度按原始转录除以 ASR 时长', async () => {
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    const session = await sessionRepository.create(member.id, 3600);
    const app = await createApp();
    const readStats = async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: `Bearer ${session.token}` },
      });
      expect(response.statusCode).toBe(200);
      return response.json().stats;
    };
    try {
      await usageRecordRepository.record({
        userId: member.id,
        feature: 'command',
        rawWordCount: 0,
        wordCount: 300,
        asrDurationMs: 0,
        detectedLanguage: null,
        requestId: 'command:stats-only',
      });

      expect(await readStats()).toEqual({
        totalRuns: 0,
        totalWords: 300,
        secondsSaved: 318,
        averageWordsPerMinute: 0,
        totalDurationMs: 0,
      });
      await usageRecordRepository.record({
        userId: member.id,
        feature: 'dictate',
        rawWordCount: 210,
        wordCount: 150,
        asrDurationMs: 60_000,
        detectedLanguage: 'en',
        requestId: 'speech:stats-dictation-1',
      });
      await usageRecordRepository.record({
        userId: member.id,
        feature: 'dictate',
        rawWordCount: 90,
        wordCount: 80,
        asrDurationMs: 30_000,
        detectedLanguage: 'en',
        requestId: 'speech:stats-dictation-2',
      });

      expect(await readStats()).toEqual({
        totalRuns: 2,
        totalWords: 530,
        secondsSaved: 562,
        averageWordsPerMinute: 200,
        totalDurationMs: 90_000,
      });
    } finally {
      await app.close();
    }
  });

  it('[me.stats-units] /v1/me 按同一 word-count 规则直接合计中文字符与英文词', async () => {
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    const session = await sessionRepository.create(member.id, 3600);
    const app = await createApp();
    const chinese = '今天把周报口述完了';
    const english = 'ship the weekly report today';
    try {
      expect(countWords(chinese)).toBe(9);
      expect(countWords(english)).toBe(5);
      for (const [text, detectedLanguage, requestId] of [
        [chinese, 'zh', 'speech:units-zh'],
        [english, 'en', 'speech:units-en'],
      ] as const) {
        const units = countWords(text);
        await usageRecordRepository.record({
          userId: member.id,
          feature: 'dictate',
          rawWordCount: units,
          wordCount: units,
          asrDurationMs: 30_000,
          detectedLanguage,
          requestId,
        });
      }
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: `Bearer ${session.token}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().stats).toEqual({
        totalRuns: 2,
        totalWords: 14,
        secondsSaved: 15,
        averageWordsPerMinute: 14,
        totalDurationMs: 60_000,
      });
    } finally {
      await app.close();
    }
  });

  it('[usage-record.units-split] 累计字数读取交付量，平均口述速度读取原始转录量', async () => {
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    const session = await sessionRepository.create(member.id, 3600);
    const app = await createApp();
    try {
      await usageRecordRepository.record({
        userId: member.id,
        feature: 'dictate',
        rawWordCount: 210,
        wordCount: 300,
        asrDurationMs: 60_000,
        detectedLanguage: 'en',
        requestId: 'speech:units-split',
      });
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: `Bearer ${session.token}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().quota.wordsUsedThisPeriod).toBe(300);
      expect(response.json().stats).toEqual({
        totalRuns: 1,
        totalWords: 300,
        secondsSaved: 318,
        averageWordsPerMinute: 210,
        totalDurationMs: 60_000,
      });
    } finally {
      await app.close();
    }
  });

  it('记录入口把交付字数、原始转录字数与 ASR 时长原样落进用量记录', async () => {
    const base = {
      userId: member.id,
      detectedLanguage: 'en',
      llm: [
        {
          model: 'qwen3.5-flash',
          inputTokens: 1_000,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 500,
        },
      ],
    };

    expect(
      await recordOperationUsage({
        ...base,
        feature: 'dictate',
        requestId: 'speech:units',
        rawWordCount: 210,
        wordCount: 150,
        asrDurationMs: 60_000,
      }),
    ).toMatchObject({ recorded: true });
    expect(
      await recordOperationUsage({
        ...base,
        feature: 'command',
        requestId: 'command:units',
        rawWordCount: 0,
        wordCount: 300,
        asrDurationMs: 0,
      }),
    ).toMatchObject({ recorded: true });

    const rows = await getPool().query<{
      request_id: string;
      raw_word_count: number;
      word_count: number;
      asr_duration_ms: number;
    }>(
      `SELECT request_id, raw_word_count, word_count, asr_duration_ms
       FROM usage_records WHERE user_id = $1 ORDER BY request_id`,
      [member.id],
    );

    expect(
      rows.rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            key === 'request_id' ? value : Number(value),
          ]),
        ),
      ),
    ).toEqual([
      { request_id: 'command:units', raw_word_count: 0, word_count: 300, asr_duration_ms: 0 },
      { request_id: 'speech:units', raw_word_count: 210, word_count: 150, asr_duration_ms: 60_000 },
    ]);
  });

  it('[me.stats-time-saved] /v1/me 按 45 WPM 打字与 220 WPM 口述的固定速度对估算节省秒数，四舍五入', async () => {
    const { sessionRepository } = await import('../../src/data-access/session.repository.js');
    const { createApp } = await import('../../src/app.js');
    const session = await sessionRepository.create(member.id, 3600);
    const app = await createApp();
    const readStats = async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { 'X-DF-Client': 'pressay-ios/1.2.1', authorization: `Bearer ${session.token}` },
      });
      expect(response.statusCode).toBe(200);
      return response.json().stats;
    };
    try {
      expect(await readStats()).toEqual({
        totalRuns: 0,
        totalWords: 0,
        secondsSaved: 0,
        averageWordsPerMinute: 0,
        totalDurationMs: 0,
      });

      await usageRecordRepository.record({
        userId: member.id,
        feature: 'dictate',
        rawWordCount: 45,
        wordCount: 45,
        asrDurationMs: 30_100,
        detectedLanguage: 'en',
        requestId: 'speech:stats-fast',
      });
      // Typing 45 words at 45 WPM takes 60 seconds, while oral delivery at 220 WPM takes 12.27 seconds. This saves 47.73 seconds, rounded to 48 seconds; the actual oral delivery time is not included in the calculation.
      expect(await readStats()).toEqual({
        totalRuns: 1,
        totalWords: 45,
        secondsSaved: 48,
        averageWordsPerMinute: 89.7,
        totalDurationMs: 30_100,
      });

      await usageRecordRepository.record({
        userId: member.id,
        feature: 'dictate',
        rawWordCount: 45,
        wordCount: 45,
        asrDurationMs: 120_000,
        detectedLanguage: 'en',
        requestId: 'speech:stats-slow',
      });

      expect(await readStats()).toEqual({
        totalRuns: 2,
        totalWords: 90,
        secondsSaved: 95,
        averageWordsPerMinute: 36,
        totalDurationMs: 150_100,
      });
    } finally {
      await app.close();
    }
  });
});

it('[usage-record.realtime-period] 跨周结算回到开录周，接续不重复扣费，备用与文本不占实时额度', async () => {
  const user = await userRepository.findOrCreateByEmail('realtime-period@pressay.ai');
  const periodStart = '2026-11-16T00:00:00.000Z';
  const now = new Date('2026-11-22T23:59:59.000Z');
  const next = new Date('2026-11-23T00:00:01.000Z');
  const realtimeRunId = randomUUID();
  const base = {
    userId: user.id,
    rawWordCount: 10,
    asrDurationMs: 1000,
    detectedLanguage: null,
    llm: [],
  };
  const record = (
    requestId: string,
    wordCount: number,
    feature: 'dictate' | 'command',
    root?: string,
  ) =>
    recordOperationUsage({
      ...base,
      requestId,
      wordCount,
      feature,
      ...(root ? { realtimeRunId: root, realtimePeriodStart: periodStart } : {}),
    });
  await record('speech:dictation', 4_900, 'dictate', randomUUID());
  await record('speech:translation', 250, 'dictate', randomUUID());
  await record('speech:instruction', 50, 'command', realtimeRunId);
  await record('speech:resume', 50, 'command', realtimeRunId);
  await record('speech:backup', 800, 'dictate');
  await record('command:text', 900, 'command');

  expect(await usageRecordRepository.quotaForVoice(user.id, 'free', now)).toMatchObject({
    wordsUsedThisPeriod: 5_200,
    wordsLimitPerPeriod: 5_000,
    noticeLevel: 'exhausted',
    periodEndsAt: '2026-11-23T00:00:00.000Z',
  });
  expect(await usageRecordRepository.quotaForVoice(user.id, 'free', next)).toMatchObject({
    wordsUsedThisPeriod: 0,
    noticeLevel: 'none',
  });
  expect(await usageRecordRepository.quotaForVoice(user.id, 'pro', now)).toMatchObject({
    wordsLimitPerPeriod: null,
    noticeLevel: 'none',
  });
  expect((await usageRecordRepository.stats(user.id)).totalWords).toBe(6_950);
});

it('四端会话读取同一份实时用量，旧协议和未启用备用的环境保持兼容', async () => {
  const { sessionRepository } = await import('../../src/data-access/session.repository.js');
  const { speechFileService } = await import('../../src/modules/speech-files/service.js');
  const { createApp } = await import('../../src/app.js');
  const capability = speechFileService.capabilities();
  const readCapability = vi
    .spyOn(speechFileService, 'capabilities')
    .mockReturnValue({ ...capability, enabled: true, provider: 'elevenlabs' });
  const session = await sessionRepository.create(member.id, 3600);
  await usageRecordRepository.record({
    userId: member.id,
    feature: 'dictate',
    rawWordCount: 5_200,
    wordCount: 5_200,
    asrDurationMs: 1000,
    detectedLanguage: 'zh',
    requestId: 'speech:shared-device-usage',
    realtimeRunId: randomUUID(),
    realtimePeriodStart: currentUsagePeriod().start.toISOString(),
  });
  const app = await createApp();
  try {
    const read = async (platform: string, backup = true) => {
      const response = await app.inject({
        url: '/api/v1/me',
        headers: {
          authorization: `Bearer ${session.token}`,
          'X-DF-Client': `pressay-${platform}/1.3.1`,
          ...(backup ? { 'X-DF-Client-Capabilities': 'quota-backup' } : {}),
        },
      });
      expect(response.statusCode).toBe(200);
      return response.json();
    };
    for (const platform of ['macos', 'windows', 'ios', 'android']) {
      expect((await read(platform)).quota).toMatchObject({
        wordsUsedThisPeriod: 5_200,
        wordsLimitPerPeriod: 5_000,
        noticeLevel: 'exhausted',
      });
    }
    const missingIdentity = await app.inject({
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${session.token}` },
    });
    // Not reported by the client, released according to the old client (some requests for the released version are not started with a header), but no backup quota for the dependent identity can be obtained.
    expect(missingIdentity.statusCode).toBe(200);
    expect(missingIdentity.json().quota.wordsLimitPerPeriod).not.toBe(5_000);
    expect((await read('ios', false)).quota.wordsLimitPerPeriod).not.toBe(5_000);
    readCapability.mockReturnValue({ ...capability, enabled: false, provider: null });

    expect((await read('ios')).quota.wordsLimitPerPeriod).not.toBe(5_000);
  } finally {
    await app.close();
  }
});
