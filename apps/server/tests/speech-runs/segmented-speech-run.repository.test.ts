import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';
import { segmentedSpeechRunRepository } from '../../src/data-access/segmented-speech-run.repository.js';

const state = vi.hoisted(() => ({ pool: undefined as Pool | undefined }));
vi.mock('../../src/platform/db/database.js', () => ({ getPool: () => state.pool }));

let database: EmbeddedPostgresDatabase;
let owner: string;
beforeAll(async () => {
  database = await startEmbeddedPostgres();
  state.pool = database.pool;
  owner = randomUUID();
  await state.pool.query('INSERT INTO users (id, email, created_at) VALUES ($1, $2, NOW())', [
    owner,
    'segmented@example.test',
  ]);
});
afterAll(async () => database?.stop());

it('[segmented-speech-run.first-stop-and-tail] 换票保留最初停止和末段起点', async () => {
  const run = randomUUID();
  const stop = Date.now();

  await expect(segmentedSpeechRunRepository.stop(owner, run, stop)).resolves.toBe(stop);
  await expect(segmentedSpeechRunRepository.stop(owner, run, stop + 500)).resolves.toBe(stop);

  const firstTail = await segmentedSpeechRunRepository.startTail(owner, run);

  await expect(segmentedSpeechRunRepository.startTail(owner, run)).resolves.toBe(firstTail);
});

it('清除超过一天的非正文状态', async () => {
  const run = randomUUID();
  await segmentedSpeechRunRepository.stop(owner, run, Date.now() - 2 * 86_400_000);
  await segmentedSpeechRunRepository.clearExpired();
  // Old lines have been cleared: The next stop is at this point in time, not the first stop two days ago.
  const restarted = Date.now();

  await expect(segmentedSpeechRunRepository.stop(owner, run, restarted)).resolves.toBe(restarted);
});
