import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  assertPressayElectronUpdateRuntime,
  PRESSAY_ELECTRON_SUPPORT_END,
  PRESSAY_MINIMUM_SAFE_ELECTRON_VERSION,
  validatePressayElectronUpdateRuntime,
} from '../../scripts/verification/preflight/check-electron-update-runtime.mjs';

test('Electron 安全下限锁定包含 macOS ShipIt 修复的 42.0.0', () => {
  assert.equal(PRESSAY_MINIMUM_SAFE_ELECTRON_VERSION, '42.0.0');
  assert.deepEqual(
    validatePressayElectronUpdateRuntime({
      specifier: '^43.4.1',
      resolvedVersion: '43.4.1(supports-color@5.5.0)',
      now: new Date('2026-08-29T00:00:00Z'),
    }),
    {
      specifier: '^43.4.1',
      resolvedVersion: '43.4.1',
      supportEndsOn: '2027-01-05',
    },
  );
});

test('声明范围和 lock 任一可落入缺陷版本都 fail-fast', () => {
  assert.throws(
    () =>
      validatePressayElectronUpdateRuntime({
        specifier: '>=39.8.10',
        resolvedVersion: '43.4.1',
      }),
    /声明仍允许 ShipIt 缺陷版本/u,
  );
  assert.throws(
    () =>
      validatePressayElectronUpdateRuntime({
        specifier: '^43.4.1',
        resolvedVersion: '39.8.10',
      }),
    /声明与 lock 漂移/u,
  );
});

test('Electron 上游支持期结束后即使版本未降级也 fail-fast', () => {
  assert.equal(PRESSAY_ELECTRON_SUPPORT_END, '2027-01-05');
  assert.throws(
    () =>
      validatePressayElectronUpdateRuntime({
        specifier: '^43.4.1',
        resolvedVersion: '43.4.1',
        now: new Date('2027-01-05T00:00:00Z'),
      }),
    /结束上游支持/u,
  );
});

test('当前 Pressay package 声明与 lock 解析值通过门禁', () => {
  const runtime = assertPressayElectronUpdateRuntime();
  assert.equal(runtime.specifier, '^43.8.1');
  assert.equal(runtime.resolvedVersion, '43.8.13');
  assert.equal(runtime.supportEndsOn, '2027-01-05');
});

test('轻量校验 CLI 沿用原声明、lock 与当前时间，截止时刻立即失效且不接受时钟参数', () => {
  const deadline = Date.parse(`${PRESSAY_ELECTRON_SUPPORT_END}T00:00:00Z`);
  const runAt = (instant, args = []) => {
    const clock = `const NativeDate=Date; globalThis.Date=class extends NativeDate {
      constructor(...args){super(...(args.length?args:[${instant}]));} static now(){return ${instant};}
    };`;
    return spawnSync(
      process.execPath,
      [
        '--import',
        `data:text/javascript,${encodeURIComponent(clock)}`,
        fileURLToPath(
          new URL(
            '../../scripts/verification/preflight/check-electron-update-runtime.mjs',
            new URL('./pressay-electron-update-runtime.test.mjs', import.meta.url).href,
          ),
        ),
        ...args,
      ],
      { encoding: 'utf8' },
    );
  };
  const valid = runAt(deadline - 1);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).supportEndsOn, PRESSAY_ELECTRON_SUPPORT_END);
  for (const instant of [deadline, deadline + 1]) {
    const invalid = runAt(instant);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /结束上游支持/u);
  }
  const override = runAt(deadline - 1, ['--now', '2026-01-01']);
  assert.equal(override.status, 1);
  assert.match(override.stderr, /不接受参数/u);
});
