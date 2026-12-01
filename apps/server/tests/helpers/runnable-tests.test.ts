import { describe, expect, it } from 'vitest';

import { collectRunnableTestTitles, containsRunnableTestSource } from './runnable-tests.js';

describe('可执行测试 AST 资格', () => {
  it('忽略注释、普通字符串、禁用及条件测试工厂', () => {
    const disabledOnly = `
      // it('[comment.fake]', () => {});
      const documentation = "test('[string.fake]', () => {})";
      it.todo('[todo.fake]');
      test.skip('[skip.fake]', () => {});
      it.skip.each([1])('[skip-each.fake] %s', () => {});
      test.each([1]).todo('[todo-each.fake] %s');
      it.skipIf(true)('[skip-if.fake]', () => {});
      test.runIf(false)('[run-if.fake]', () => {});
      it.concurrent.skipIf(false)('[conditional-chain.fake]', () => {});
      test.runIf(true).each([1])('[conditional-each.fake] %s', () => {});
    `;

    expect(collectRunnableTestTitles(disabledOnly)).toEqual([]);
    expect(containsRunnableTestSource(disabledOnly)).toBe(false);
  });

  it('收集直接、链式与表驱动的真正可执行标题', () => {
    const runnable = `
      it('[direct.live] direct', () => {});
      test.concurrent('[concurrent.live] concurrent', async () => {});
      it.each([1])('[each.live] %s', () => {});
      test.concurrent.for([1])('[for.live] %s', () => {});
    `;

    expect(collectRunnableTestTitles(runnable)).toEqual([
      '[direct.live] direct',
      '[concurrent.live] concurrent',
      '[each.live] %s',
      '[for.live] %s',
    ]);
    expect(containsRunnableTestSource(runnable)).toBe(true);
  });
});
