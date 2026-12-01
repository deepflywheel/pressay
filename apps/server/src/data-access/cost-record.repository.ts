import { randomUUID } from 'node:crypto';

import type { UsageFeature } from '@pressay/contracts';

import { getPool, type DbClient } from '../platform/db/database.js';

import type { PriceCapability } from './model-price.repository.js';

export interface CostRecordInput {
  readonly userId: string;
  readonly requestId: string;
  readonly feature: UsageFeature;
  readonly capability: PriceCapability;
  readonly model: string;
  readonly inputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheWriteInputTokens: number;
  readonly outputTokens: number;
  readonly asrDurationMs: number;
  readonly priceId: string | null;
  readonly usdMicros: number;
  readonly occurredAt: Date;
  readonly estimatedCallCount?: number;
}

/** Cost records can only be appended: the same operation, the same model, at most one line. Retries and replays are idempotent based on (user, request, capability, model). */
export const costRecordRepository = {
  async record(input: CostRecordInput, db: DbClient = getPool()): Promise<void> {
    await db.query(
      `INSERT INTO cost_records
         (id, user_id, request_id, feature, capability, model, input_tokens, cache_read_input_tokens, cache_write_input_tokens,
          output_tokens, asr_duration_ms, model_price_id, usd_micros, occurred_at, estimated_call_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT (user_id, request_id, capability, model) DO NOTHING`,
      [
        randomUUID(),
        input.userId,
        input.requestId,
        input.feature,
        input.capability,
        input.model,
        input.inputTokens,
        input.cacheReadInputTokens,
        input.cacheWriteInputTokens,
        input.outputTokens,
        input.asrDurationMs,
        input.priceId,
        input.usdMicros,
        input.occurredAt,
        input.estimatedCallCount ?? 0,
      ],
    );
  },
};
