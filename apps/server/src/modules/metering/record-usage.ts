import type { UsageFeature, UsageRecordFeature } from '@pressay/contracts';

import {
  isCompletePrice,
  modelPriceRepository,
  type PriceCapability,
} from '../../data-access/model-price.repository.js';
import { costRecordRepository } from '../../data-access/cost-record.repository.js';
import { usageRecordRepository } from '../../data-access/usage-record.repository.js';
import { getPool, withTransaction, type DbClient } from '../../platform/db/database.js';
import { logServerEvent } from '../../platform/logger.js';

import { audioCost, tokenCost, type CostSnapshot, type TokenUsage } from './cost-formula.js';

export interface LlmUsageByModel extends TokenUsage {
  readonly model: string;
  readonly estimatedCallCount?: number;
}

export interface AsrUsage {
  readonly model: string;
  /** The server's timing from ASR channel ready to stop is not a provider billing receipt. */
  readonly asrDurationMs: number;
  /** When the file interface does not report the actual duration, it will be estimated based on the declared real recording duration. The number of recovery attempts for users is independent. */
  readonly estimated?: boolean;
}

export interface UsageRecordingInput {
  readonly userId: string;
  /** Same namespace as usage_records.request_id: `speech:<runId>` / `command:<requestId>` / `dictionary:<requestId>`. */
  readonly requestId: string;
  /** Cost measurement scope: Which function initiates a single operation. */
  readonly feature: UsageFeature;
  /** Call AI once per time; even if the provider does not report the usage amount, it should still be included (with tokens being 0). Record the usage and report it as usage_missing. */
  readonly llm: readonly LlmUsageByModel[];
  readonly asr?: AsrUsage | undefined;
}

/**
 * Cost record of a single operation: check the current price for each model, convert to snapshot, and only add to the inventory.
 * Record as written when price is missing (USD cost 0) and report price_missing; record as written when usage is missing (tokens 0) and report usage_missing.
 * Both are measurement gaps; neither can operate silently, nor can they allow delivery failures.
 */
export async function recordCostRecords(
  input: UsageRecordingInput,
  db: DbClient = getPool(),
): Promise<void> {
  const occurredAt = new Date();
  const totals = new LlmUsageAccumulator();
  for (const item of input.llm) totals.add(item.model, item, item.estimatedCallCount ?? 0);
  const rows: Array<{
    capability: PriceCapability;
    model: string;
    usage: TokenUsage;
    asrDurationMs: number;
    estimatedCallCount: number;
  }> = totals.toList().map((item) => ({
    capability: 'llm' as const,
    model: item.model,
    usage: item,
    asrDurationMs: 0,
    estimatedCallCount: item.estimatedCallCount ?? 0,
  }));
  if (input.asr) {
    rows.push({
      capability: 'asr',
      model: input.asr.model,
      usage: {},
      asrDurationMs: input.asr.asrDurationMs,
      estimatedCallCount: input.asr.estimated ? 1 : 0,
    });
  }

  for (const row of rows) {
    const reported =
      row.capability === 'llm'
        ? (row.usage.inputTokens ?? 0) +
            (row.usage.cacheReadInputTokens ?? 0) +
            (row.usage.cacheWriteInputTokens ?? 0) +
            (row.usage.outputTokens ?? 0) >
          0
        : row.asrDurationMs > 0;
    if (!reported) {
      logServerEvent('error', {
        eventName: 'metering.usage_missing',
        operationId: input.requestId,
        attrs: { capability: row.capability, model: row.model },
      });
    }
    const currentPrice = await modelPriceRepository.current(
      row.capability,
      row.model,
      occurredAt,
      db,
    );
    const price = isCompletePrice(currentPrice) ? currentPrice : null;
    let cost: CostSnapshot = { usdMicros: 0 };
    if (price && row.capability === 'llm' && price.unit === 'token') {
      cost = tokenCost(row.usage, {
        inputUsdMicrosPerMillion: price.inputUsdMicrosPerMillion ?? 0,
        cacheReadInputUsdMicrosPerMillion: price.cacheReadInputUsdMicrosPerMillion ?? 0,
        cacheWriteInputUsdMicrosPerMillion: price.cacheWriteInputUsdMicrosPerMillion ?? 0,
        outputUsdMicrosPerMillion: price.outputUsdMicrosPerMillion ?? 0,
      });
    } else if (price && row.capability === 'asr' && price.unit === 'audio_hour') {
      cost = audioCost(row.asrDurationMs, price.usdMicrosPerUnit ?? 0);
    } else {
      logServerEvent('error', {
        eventName: 'metering.price_missing',
        operationId: input.requestId,
        attrs: { capability: row.capability, model: row.model },
      });
    }
    await costRecordRepository.record(
      {
        userId: input.userId,
        requestId: input.requestId,
        feature: input.feature,
        capability: row.capability,
        model: row.model,
        inputTokens: row.usage.inputTokens ?? 0,
        cacheReadInputTokens: row.usage.cacheReadInputTokens ?? 0,
        cacheWriteInputTokens: row.usage.cacheWriteInputTokens ?? 0,
        outputTokens: row.usage.outputTokens ?? 0,
        asrDurationMs: row.asrDurationMs,
        priceId: price?.id ?? null,
        usdMicros: cost.usdMicros,
        occurredAt,
        estimatedCallCount: row.estimatedCallCount,
      },
      db,
    );
  }
}

/** AI call that does not enter the quota pool (determined by the dictionary) or failed ASR: only the cost record is recorded. */
export async function recordCosts(input: UsageRecordingInput): Promise<void> {
  await recordCostRecords(input);
}

export interface RecordOperationUsageInput extends Omit<UsageRecordingInput, 'feature'> {
  readonly feature: UsageRecordFeature;
  readonly rawWordCount: number;
  readonly wordCount: number;
  readonly realtimePeriodStart?: string | undefined;
  readonly realtimeRunId?: string | undefined;
  readonly asrDurationMs: number;
  readonly detectedLanguage: string | null;
}

export type RecordOperationUsageResult = { readonly recorded: true } | { readonly recorded: false };

/** User usage and provider costs are written in the same transaction; overall retries for the same operation are skipped. */
export async function recordOperationUsage(
  input: RecordOperationUsageInput,
  complete?: (client: DbClient) => Promise<void>,
): Promise<RecordOperationUsageResult> {
  // Store only counters and provider identifiers. A completed command must always be recoverable.
  const counters = {
    userId: input.userId,
    requestId: input.requestId,
    feature: input.feature,
    rawWordCount: input.rawWordCount,
    wordCount: input.wordCount,
    realtimePeriodStart: input.realtimePeriodStart,
    realtimeRunId: input.realtimeRunId,
    asrDurationMs: input.asrDurationMs,
    detectedLanguage: input.detectedLanguage,
    llm: input.llm.map((row) => ({
      model: row.model,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cacheReadInputTokens: row.cacheReadInputTokens,
      cacheWriteInputTokens: row.cacheWriteInputTokens,
      ...(row.estimatedCallCount === undefined
        ? {}
        : { estimatedCallCount: row.estimatedCallCount }),
    })),
    asr: input.asr && {
      model: input.asr.model,
      asrDurationMs: input.asr.asrDurationMs,
      ...(input.asr.estimated === undefined ? {} : { estimated: input.asr.estimated }),
    },
  } satisfies RecordOperationUsageInput;
  const pending = await withTransaction(async (client) => {
    const saved = await client.query<{ usage_json: RecordOperationUsageInput }>(
      `INSERT INTO pending_usage_settlements(user_id,request_id,usage_json,retry_at)
       VALUES ($1,$2,$3,now()+interval '1 minute')
       ON CONFLICT (user_id,request_id) DO UPDATE SET retry_at=EXCLUDED.retry_at
       RETURNING usage_json`,
      [input.userId, input.requestId, JSON.stringify(counters)],
    );
    if (complete) await complete(client);
    return saved.rows[0]!.usage_json;
  });
  try {
    return await settle(pending);
  } catch (error) {
    if (!complete) throw error;
    logServerEvent('error', {
      eventName: 'writing.rewrite.metering_failed',
      operationId: input.requestId,
      error,
    });
    return { recorded: false };
  }
}

export async function retryPendingUsage(): Promise<void> {
  const rows = await getPool().query<{ usage_json: RecordOperationUsageInput }>(`
    WITH due AS (
      SELECT user_id,request_id FROM pending_usage_settlements WHERE retry_at<=now()
      ORDER BY retry_at LIMIT 50 FOR UPDATE SKIP LOCKED
    )
    UPDATE pending_usage_settlements p SET retry_at=now()+interval '1 minute' FROM due
    WHERE p.user_id=due.user_id AND p.request_id=due.request_id RETURNING p.usage_json`);
  for (const row of rows.rows) {
    try {
      await settle(row.usage_json);
    } catch (error) {
      logServerEvent('error', {
        eventName: 'metering.retry_failed',
        operationId: row.usage_json.requestId,
        error,
      });
    }
  }
}

async function settle(input: RecordOperationUsageInput): Promise<RecordOperationUsageResult> {
  return withTransaction(async (client) => {
    const inserted = await usageRecordRepository.record(
      {
        userId: input.userId,
        feature: input.feature,
        rawWordCount: input.rawWordCount,
        wordCount: input.wordCount,
        realtimePeriodStart: input.realtimePeriodStart,
        realtimeRunId: input.realtimeRunId,
        asrDurationMs: input.asrDurationMs,
        detectedLanguage: input.detectedLanguage,
        requestId: input.requestId,
      },
      client,
    );
    if (inserted) await recordCostRecords(input, client);
    await client.query('DELETE FROM pending_usage_settlements WHERE user_id=$1 AND request_id=$2', [
      input.userId,
      input.requestId,
    ]);
    return inserted ? { recorded: true } : { recorded: false };
  });
}

/** Summarize actual usage and explicit racing estimates by model; zero usage calls are also retained, and the number of estimates is persisted with cost records. */
export class LlmUsageAccumulator {
  private readonly byModel = new Map<
    string,
    {
      inputTokens: number;
      cacheReadInputTokens: number;
      cacheWriteInputTokens: number;
      outputTokens: number;
      estimatedCallCount: number;
    }
  >();

  add(
    model: string | null | undefined,
    usage: TokenUsage,
    estimated: boolean | number = false,
  ): void {
    if (!model) return;
    const entry = this.byModel.get(model) ?? {
      inputTokens: 0,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 0,
      estimatedCallCount: 0,
    };
    entry.inputTokens += usage.inputTokens ?? 0;
    entry.cacheReadInputTokens += usage.cacheReadInputTokens ?? 0;
    entry.cacheWriteInputTokens += usage.cacheWriteInputTokens ?? 0;
    entry.outputTokens += usage.outputTokens ?? 0;
    entry.estimatedCallCount += Number(estimated);
    this.byModel.set(model, entry);
  }

  toList(): LlmUsageByModel[] {
    return [...this.byModel.entries()].map(([model, usage]) => ({ model, ...usage }));
  }
}
