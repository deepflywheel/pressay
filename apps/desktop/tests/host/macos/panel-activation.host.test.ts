import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { desktopArtifacts, desktopRoot as appRoot } from '../../../scripts/desktop-artifacts.mjs';

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { prepareElectronShell } from '../../../scripts/dev/prepare-electron-shell.mjs';

/**
 * Tier 3: Capsule window clicks do not activate Pressay (runtime process and window).
 *
 * This test case requires the exclusive resources of the host—actual WindowServer, actual CGEvent clicks, and actual application activation state.
 * So it doesn't go through default acceptance, it only runs within `pnpm run test:host`.
 *
 * What can be asserted depends on the macOS version: clicking the `panel` window to activate the application is a behavior observed on macOS 26.
 * (Development Machine 2026-09-08 Probe: The cursor becomes active when it lands inside the capsule; the Hub is brought to the foreground)
 * On the macOS 15 guest operating system, clicking on the same window does not activate it. Therefore, the statement "must be activated if not fixed" is not written as an assertion here.
 * Instead, first calibrate the environment observation to activate (activate with a single point on the ordinary window), then prove the repaired window:
 * The title bar is set, hidden; clicking still leads to the page; the application is not activated.
 *
 * Prerequisite: `pnpm run build:native`. If the output is explicitly failed, it will not be silently skipped.
 */
vi.mock('electron', () => ({ app: { getAppPath: () => appRoot } }));
// The host configuration does not inject __PRESSAY_VERSION__, which will be encountered by the facade through the logger; only the path constant is required here.
vi.mock('../../../src/main/diagnostics/logger.js', () => ({ logger: { event: () => {} } }));

let electronBinary = '';

const { panelActivationModuleRelativePath } =
  await import('../../../src/main/windows/panel-activation.js');

const modulePath = path.join(desktopArtifacts, ...panelActivationModuleRelativePath());
const probe = path.join(appRoot, 'tests/host/macos/fixtures/panel-activation-probe.cjs');
const clickSource = path.join(appRoot, 'tests/host/macos/fixtures/click.swift');
let clickBinary = '';

interface WindowFacts {
  preventsActivation: boolean | null;
  hasTitledStyle: boolean;
  hasNonactivatingPanelMask: boolean;
  isNSPanel: boolean;
  className: string;
}

interface ProbeReport {
  startupBecameActive: boolean;
  mode: 'control' | 'fixed';
  target: 'body' | 'button' | 'regular';
  becameActive: boolean;
  clickReceived: boolean;
  foregroundBeforeClick: string | null;
  before: WindowFacts;
  after: WindowFacts;
  error: string | null;
}

function runProbe(args: readonly string[]): ProbeReport {
  const result = spawnSync(
    electronBinary,
    [probe, ...args, `--module=${modulePath}`, `--click=${clickBinary}`],
    { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `窗口激活探针失败（exit=${result.status}, signal=${result.signal}）：\n${result.stdout}\n${result.stderr}`,
      { cause: result.error },
    );
  }
  const line = result.stdout.trim().split('\n').at(-1) ?? '';
  const report = JSON.parse(line) as ProbeReport;
  expect(report.startupBecameActive, '准备窗口不得激活应用；只有被测点击允许改变前台').toBe(false);
  expect(report.foregroundBeforeClick).toBe('com.apple.finder');
  return report;
}

describe('胶囊窗点击 · 真实 WindowServer', () => {
  beforeAll(() => {
    // Host runner is ready for caching; independent test:host must also use the same backend launch shell.
    electronBinary = prepareElectronShell('e2e');
    if (!existsSync(modulePath)) {
      throw new Error(
        `缺少 panel-activation 模块产物：${modulePath}；先运行 pnpm run build:native`,
      );
    }
    // `xcrun swift` Explaining that cold start can take several seconds, which may cause the probe to time out; it should only be compiled into an executable file once.
    clickBinary = path.join(mkdtempSync(path.join(tmpdir(), 'df-click-')), 'click');
    execFileSync('xcrun', ['swiftc', '-O', clickSource, '-o', clickBinary], { stdio: 'ignore' });
  }, 120_000);

  it('校准：本环境点一扇普通窗必须观测到应用激活，否则后面的「未激活」不构成证据', () => {
    const report = runProbe(['--mode=control', '--target=regular']);

    expect(report.error).toBeNull();
    expect(report.clickReceived).toBe(true);
    expect(report.becameActive, JSON.stringify(report)).toBe(true);
  }, 60_000);

  it('Electron 的 panel 类型只在 getter 上拼掩码：窗口不是 NSPanel，WindowServer 标记从未设置', () => {
    const report = runProbe(['--mode=control', '--target=button']);

    expect(report.error).toBeNull();
    expect(report.before.hasNonactivatingPanelMask).toBe(true);
    expect(report.before.isNSPanel).toBe(false);
    expect(report.before.preventsActivation).toBe(false);
    expect(report.clickReceived).toBe(true);
  }, 60_000);

  it('胶囊窗定稿：标记已置、无隐藏标题栏、点击到达页面、应用不被激活（旁边开着 Hub 也一样）', () => {
    const report = runProbe(['--mode=fixed', '--target=button', '--rounded=0', '--regular=1']);

    expect(report.error).toBeNull();
    expect(report.after.preventsActivation).toBe(true);
    expect(report.after.hasTitledStyle).toBe(false);
    expect(report.clickReceived).toBe(true);
    expect(report.becameActive).toBe(false);
  }, 60_000);
});
