import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

const desktopContext = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('missing desktop context');
  }),
);
vi.mock('../../../../scripts/verification/e2e/desktop-execution.mjs', () => ({
  assertPressayDesktopExecution: desktopContext,
}));

import { RUNTIME_PROFILE_DEFINITION as development } from '../../src/shared/runtime-profiles/development.js';
import { RUNTIME_PROFILE_DEFINITION as e2e } from '../../src/shared/runtime-profiles/e2e.js';
import { RUNTIME_PROFILE_DEFINITION as production } from '../../src/shared/runtime-profiles/production.js';
import {
  HOST_EXCLUSIVE_ENV,
  isHostNeutralRuntime,
  resetRuntimeProfileForTesting,
} from '../../src/main/runtime/runtime-profile.js';

/**
 * Host neutrality is the foundational principle of layering: it determines whether automation can share a machine with humans.
 * These test cases do not focus on a specific implementation, but rather on the boundary of "what runtime resources are allowed to be reserved exclusively by the host".
 */

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('宿主中立的 Profile 边界', () => {
  it('只有 e2e 是宿主中立；正式版与开发态必须占有真实宿主', () => {
    // Once the official version is determined to be host-neutral, global voice shortcuts, screen writing, and front-end rendering will all become ineffective simultaneously.
    // That's exactly the product itself.
    expect(production.hostNeutral).toBe(false);
    expect(development.hostNeutral).toBe(false);
    expect(e2e.hostNeutral).toBe(true);
  });

  it('逃生阀只能单向：能退出中立，不能把非中立的 Profile 变中立', () => {
    resetRuntimeProfileForTesting();
    // Fall back to build definition when Profile is not configured (production under testing).
    expect(isHostNeutralRuntime({ [HOST_EXCLUSIVE_ENV]: '1' })).toBe(false);
    expect(isHostNeutralRuntime({})).toBe(false);
  });
});

describe('分层的执行范围', () => {
  const packageJson = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };

  it('默认验收不包含宿主独占用例', () => {
    // The verify function must be able to run in the background during the developer's normal work; once it is pulled into test:host,
    // Every acceptance check will compete for the attention of the keyboard and event tapping; hierarchical organization would be useless.
    expect(packageJson.scripts['verify']).not.toContain('test:host');
    expect(packageJson.scripts['verify:full']).toBeUndefined();
  });

  it('宿主独占 workload 不再暴露可绕过路由的 package 别名', () => {
    for (const removed of ['test:host', 'test:host:run', 'test:e2e:in-guest']) {
      expect(packageJson.scripts[removed]).toBeUndefined();
    }
    const config = readFileSync(path.join(appRoot, 'vitest.host.config.ts'), 'utf8');

    expect(config).toContain("assertPressayDesktopExecution('df-macos-host'");
  });

  it('verify 执行真实 collection 对账，而不是只检查脚本文本', () => {
    expect(packageJson.scripts['verify']).toContain('test:collection');
    expect(packageJson.scripts['test:collection']).toBe(
      'node scripts/verification/verify-test-collection.mjs',
    );
  });

  it('注入目标缺少桌面上下文时在写入或启动进程前拒绝', async () => {
    desktopContext.mockClear();
    const { launchInjectionTarget } =
      await import('../../scripts/verification/host-probe-target.mjs');

    await expect(launchInjectionTarget('/nonexistent-probe-target-directory')).rejects.toThrow(
      'missing desktop context',
    );
    expect(desktopContext).toHaveBeenCalledWith(
      'df-macos-host',
      path.resolve(appRoot, '../..') + path.sep,
    );
  });

  it('更新框架入口也验证桌面上下文，只读收集不启动 workload', async () => {
    const argv = [...process.argv];
    try {
      vi.resetModules();
      desktopContext.mockClear();
      process.argv = process.argv.filter((argument) => argument !== '--list');

      await expect(import('../../playwright.update-smoke.config')).rejects.toThrow(
        'missing desktop context',
      );
      expect(desktopContext).toHaveBeenCalledWith(
        'df-macos-e2e',
        path.resolve(appRoot, '../..') + path.sep,
      );
      vi.resetModules();
      desktopContext.mockClear();
      process.argv.push('--list');

      await expect(import('../../playwright.update-smoke.config')).resolves.toBeDefined();
      expect(desktopContext).not.toHaveBeenCalled();
    } finally {
      process.argv = argv;
      vi.resetModules();
    }
  });
});
