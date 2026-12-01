import { getPool, type DbClient } from '../platform/db/database.js';

export type PriceCapability = 'llm' | 'asr';

export interface PriceRow {
  readonly id: string;
  readonly capability: PriceCapability;
  readonly model: string;
  readonly unit: 'token' | 'audio_hour';
  readonly inputUsdMicrosPerMillion: number | null;
  readonly cacheReadInputUsdMicrosPerMillion: number | null;
  readonly cacheWriteInputUsdMicrosPerMillion: number | null;
  readonly outputUsdMicrosPerMillion: number | null;
  readonly usdMicrosPerUnit: number | null;
  readonly effectiveAt: string;
}

/** Historical three-item prices can still be queried, but cannot be used for the current four-item settlement. */
export function isCompletePrice(price: PriceRow | null): price is PriceRow {
  if (!price) return false;
  return price.unit === 'token'
    ? [
        price.inputUsdMicrosPerMillion,
        price.cacheReadInputUsdMicrosPerMillion,
        price.cacheWriteInputUsdMicrosPerMillion,
        price.outputUsdMicrosPerMillion,
      ].every((value) => value !== null)
    : price.usdMicrosPerUnit !== null;
}

/** Card price table read-only: The current effective line = the latest line that was effective no later than `at`; if not found, return null, and the settlement layer will record it as unpriced. */
export const modelPriceRepository = {
  async current(
    capability: PriceCapability,
    model: string,
    at: Date = new Date(),
    db: DbClient = getPool(),
  ): Promise<PriceRow | null> {
    const result = await db.query<{
      id: string;
      capability: PriceCapability;
      model: string;
      unit: 'token' | 'audio_hour';
      input_usd_micros_per_million: string | number | null;
      cache_read_input_usd_micros_per_million: string | number | null;
      cache_write_input_usd_micros_per_million: string | number | null;
      output_usd_micros_per_million: string | number | null;
      usd_micros_per_unit: string | number | null;
      effective_at: Date;
    }>(
      `SELECT id, capability, model, unit, input_usd_micros_per_million, cache_read_input_usd_micros_per_million, cache_write_input_usd_micros_per_million,
              output_usd_micros_per_million, usd_micros_per_unit, effective_at
       FROM model_prices
       WHERE capability = $1 AND model = $2 AND effective_at <= $3
       ORDER BY effective_at DESC
       LIMIT 1`,
      [capability, model, at],
    );
    const row = result.rows[0];
    if (!row) return null;
    const num = (value: string | number | null): number | null =>
      value === null ? null : Number(value);
    return {
      id: row.id,
      capability: row.capability,
      model: row.model,
      unit: row.unit,
      inputUsdMicrosPerMillion: num(row.input_usd_micros_per_million),
      cacheReadInputUsdMicrosPerMillion: num(row.cache_read_input_usd_micros_per_million),
      cacheWriteInputUsdMicrosPerMillion: num(row.cache_write_input_usd_micros_per_million),
      outputUsdMicrosPerMillion: num(row.output_usd_micros_per_million),
      usdMicrosPerUnit: num(row.usd_micros_per_unit),
      effectiveAt: row.effective_at.toISOString(),
    };
  },

  /** The model in the catalog does not have the current effective price row; an empty array indicates that all items have been priced. */
  async unpriced(
    models: readonly { capability: PriceCapability; model: string }[],
    at: Date = new Date(),
  ): Promise<{ capability: PriceCapability; model: string }[]> {
    const missing: { capability: PriceCapability; model: string }[] = [];
    for (const entry of models) {
      if (!isCompletePrice(await this.current(entry.capability, entry.model, at)))
        missing.push(entry);
    }
    return missing;
  },
};
