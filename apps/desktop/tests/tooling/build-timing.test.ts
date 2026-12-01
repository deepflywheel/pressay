import { afterEach, expect, it, vi } from 'vitest';
import { timeBuildPhase, timeBuildPhaseAsync } from '../../scripts/build-timing.mjs';

afterEach(() => vi.restoreAllMocks());

it('耗时记录不改写构建结果，失败仍抛出同一个错误', () => {
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const result = { artifact: 'candidate' };

  expect(timeBuildPhase('prepare', () => result)).toBe(result);
  const error = new Error('compile failed');

  expect(() =>
    timeBuildPhase('compile', () => {
      throw error;
    }),
  ).toThrow(error);
  const records = write.mock.calls.map(([line]) =>
    JSON.parse(String(line).split('PRESSAY_BUILD_TIMING:')[1]!),
  );

  expect(records.map((record) => [record.phase, record.status])).toEqual([
    ['prepare', 'passed'],
    ['compile', 'failed'],
  ]);
  for (const record of records) expect(record.durationMs).toBeGreaterThanOrEqual(0);
});

it('异步阶段在实际完成后记录，拒绝仍传播原错误', async () => {
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  let resolve!: (value: string) => void;
  const pending = timeBuildPhaseAsync(
    'copy',
    () =>
      new Promise<string>((done) => {
        resolve = done;
      }),
  );

  expect(write).not.toHaveBeenCalled();
  resolve('sealed');

  await expect(pending).resolves.toBe('sealed');
  const error = new Error('copy failed');

  await expect(
    timeBuildPhaseAsync('copy', async () => {
      throw error;
    }),
  ).rejects.toBe(error);
  expect(
    write.mock.calls.map(
      ([line]) => JSON.parse(String(line).split('PRESSAY_BUILD_TIMING:')[1]!).status,
    ),
  ).toEqual(['passed', 'failed']);
});
