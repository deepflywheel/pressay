import { describe, expect, it } from 'vitest';

import { SerialCommandQueue } from './durable-command';

describe('durable cross-process command', () => {
  it('A 失败回滚完整结束后 B 才读取投影，不能抹掉 B', async () => {
    const queue = new SerialCommandQueue();
    const state: string[] = [];
    const disk: string[][] = [];
    const first = queue.run(async () => {
      const before = [...state];
      state.push('A');
      await Promise.resolve();
      state.splice(0, state.length, ...before);
      return 'persist-failed';
    });
    const second = queue.run(async () => {
      state.push('B');
      disk.push([...state]);
      return 'completed';
    });

    expect(await first).toBe('persist-failed');
    expect(await second).toBe('completed');
    expect(state).toEqual(['B']);
    expect(disk).toEqual([['B']]);
  });

  it('A receipt 失败保留其 durable 投影，B 在其后成功提交', async () => {
    const queue = new SerialCommandQueue();
    const state: string[] = [];
    const disk: string[][] = [];
    const remaining = new Set<string>();
    const first = queue.run(async () => {
      state.push('A');
      disk.push([...state]);
      remaining.add('A');
      return 'completion-failed';
    });
    const second = queue.run(async () => {
      state.push('B');
      disk.push([...state]);
      return 'completed';
    });

    expect(await first).toBe('completion-failed');
    expect(await second).toBe('completed');
    expect(state).toEqual(['A', 'B']);
    expect(disk.at(-1)).toEqual(['A', 'B']);
    expect([...remaining]).toEqual(['A']);
  });
});
