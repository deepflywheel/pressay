import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
import { startEmbeddedPostgres } from '../helpers/embedded-postgres.js';

it('四类 token 迁移区分旧百炼与 Bedrock 输入，保留成本快照和历史牌价，重复启动不重复扣减', async () => {
  const database = await startEmbeddedPostgres({ migrate: false });
  const { pool } = database;
  try {
    await pool.query(
      'CREATE TABLE schema_migrations (id text PRIMARY KEY, checksum text NOT NULL)',
    );
    const boundary = POSTGRES_MIGRATIONS.findIndex(
      (item) => item.id === '0047_llm_token_categories',
    );

    expect(boundary).toBeGreaterThan(0);
    for (const migration of POSTGRES_MIGRATIONS.slice(0, boundary)) {
      for (const statement of migration.statements) await pool.query(statement);
      await pool.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
        migration.id,
        createHash('sha256').update(JSON.stringify(migration.statements)).digest('hex'),
      ]);
    }
    const userId = randomUUID();
    await pool.query(
      "INSERT INTO users (id,email,created_at) VALUES ($1,'token-migration@pressay.ai',now())",
      [userId],
    );
    for (const [model, input, cached] of [
      ['qwen3.7-max', 4242, 3456],
      ['us.openai.gpt-6-sol', 2, 3803],
    ] as const) {
      await pool.query(
        `INSERT INTO cost_records
        (id,user_id,request_id,feature,capability,model,input_tokens,cached_input_tokens,output_tokens,usd_micros,occurred_at)
        VALUES ($1,$2,$3,'command','llm',$3,$4,$5,5,1234,now())`,
        [randomUUID(), userId, model, input, cached],
      );
    }
    const historicalPrices = (await pool.query('SELECT * FROM model_prices ORDER BY id')).rows;
    await runPostgresMigrations(pool);
    await runPostgresMigrations(pool);

    expect(
      (
        await pool.query(`SELECT model,input_tokens,cache_read_input_tokens,cache_write_input_tokens,usd_micros
      FROM cost_records ORDER BY model`)
      ).rows,
    ).toEqual([
      {
        model: 'qwen3.7-max',
        input_tokens: 786,
        cache_read_input_tokens: 3456,
        cache_write_input_tokens: null,
        usd_micros: '1234',
      },
      {
        model: 'us.openai.gpt-6-sol',
        input_tokens: 2,
        cache_read_input_tokens: 3803,
        cache_write_input_tokens: null,
        usd_micros: '1234',
      },
    ]);
    expect((await pool.query('SELECT estimated_call_count FROM cost_records')).rows).toEqual([
      { estimated_call_count: 0 },
      { estimated_call_count: 0 },
    ]);
    for (const old of historicalPrices) {
      const { cached_input_usd_micros_per_million, ...unchanged } = old;
      expect(
        (await pool.query('SELECT * FROM model_prices WHERE id=$1', [old.id])).rows[0],
      ).toEqual({
        ...unchanged,
        cache_read_input_usd_micros_per_million: cached_input_usd_micros_per_million,
        cache_write_input_usd_micros_per_million: null,
      });
    }

    expect(
      (
        await pool.query(`SELECT input_usd_micros_per_million AS input,
      cache_read_input_usd_micros_per_million AS read, cache_write_input_usd_micros_per_million AS write,
      output_usd_micros_per_million AS output FROM model_prices WHERE model='qwen3.8-flash' ORDER BY effective_at`)
      ).rows,
    ).toEqual([
      { input: '113000', read: '22600', write: '113000', output: '382000' },
      { input: '150000', read: '16000', write: '150000', output: '470000' },
    ]);
    const current = (
      await pool.query(`SELECT model,input_usd_micros_per_million AS input,
      cache_read_input_usd_micros_per_million AS read,cache_write_input_usd_micros_per_million AS write,
      output_usd_micros_per_million AS output FROM model_prices WHERE effective_at='2026-09-30T00:00:00Z' ORDER BY model`)
    ).rows;

    expect(current).toEqual([
      { model: 'qwen3.5-flash', input: '100000', read: '20000', write: '0', output: '400000' },
      { model: 'qwen3.7-max', input: '2500000', read: '500000', write: '0', output: '7500000' },
      {
        model: 'us.openai.gpt-5.6-luna',
        input: '220000',
        read: '22000',
        write: '275000',
        output: '1320000',
      },
      {
        model: 'us.openai.gpt-5.6-sol',
        input: '4400000',
        read: '440000',
        write: '5500000',
        output: '22000000',
      },
      {
        model: 'us.openai.gpt-6-luna',
        input: '110000',
        read: '11000',
        write: '137500',
        output: '550000',
      },
      {
        model: 'us.openai.gpt-6-sol',
        input: '2200000',
        read: '220000',
        write: '2750000',
        output: '11000000',
      },
    ]);
  } finally {
    await database.stop();
  }
}, 60_000);
