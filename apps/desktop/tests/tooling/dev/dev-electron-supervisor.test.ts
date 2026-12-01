import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createDebouncedElectronStartup,
  createElectronSupervisor,
  createGuardedPreloadReload,
} from '../../../scripts/dev/dev-electron-supervisor.mjs';
import devElectronRuntime from '../../../scripts/dev/dev-electron-runtime.mjs';
import {
  DEV_STARTUP_FAILURE,
  DEV_STARTUP_FAILURE_MESSAGE,
  validateDevMain,
} from '../../../scripts/dev/dev-electron-entry.mjs';

const execFileAsync = promisify(execFile);
const devEntry = fileURLToPath(
  new URL('../../../scripts/dev/dev-electron-entry.mjs', import.meta.url),
);

class FakeChild extends EventEmitter {
  connected = true;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly send = vi.fn();
  readonly kill = vi.fn();
}

afterEach(() => vi.useRealTimers());

describe('Electron Dev supervisor', () => {
  it('用当前 Node 启动 supervisor，避免 Windows 直接 spawn ESM 脚本', () => {
    expect(devElectronRuntime).toBe(process.execPath);
  });

  it('用户正常退出 Electron 后保持关闭', () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => child);
    const supervisor = createElectronSupervisor({
      electronExecutable: '/tmp/Pressay Dev',
      argv: ['.', '--pressay-profile=development'],
      spawnProcess,
      log: vi.fn(),
    });

    supervisor.launch();

    expect(spawnProcess).toHaveBeenCalledTimes(1);
    child.emit('exit', 0, null);
    vi.advanceTimersByTime(500);

    expect(spawnProcess).toHaveBeenCalledTimes(1);
  });

  it('Electron 异常退出后保持 watcher 存活并自动拉起新实例', () => {
    vi.useFakeTimers();
    const children = [new FakeChild(), new FakeChild()];
    const spawnProcess = vi.fn(() => children.shift() as FakeChild);
    const supervisor = createElectronSupervisor({
      electronExecutable: '/tmp/Pressay Dev',
      argv: ['.', '--pressay-profile=development'],
      spawnProcess,
      log: vi.fn(),
    });

    supervisor.launch();
    const first = spawnProcess.mock.results[0]?.value;
    first?.emit('exit', 1, null);
    vi.advanceTimersByTime(500);

    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });

  it('[pressay-rf-2026-10-25-7] 启动失败后保持 watcher 存活，不循环重试坏产物', () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => child);
    const log = vi.fn();
    const onStartupFailure = vi.fn();
    const supervisor = createElectronSupervisor({
      electronExecutable: '/tmp/Pressay Dev',
      argv: ['.'],
      spawnProcess,
      log,
      onStartupFailure,
    });
    supervisor.launch();
    child.emit('exit', DEV_STARTUP_FAILURE, null);
    vi.advanceTimersByTime(60_000);

    expect(spawnProcess).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('等待下一次构建'));
    expect(onStartupFailure).toHaveBeenCalledTimes(1);
  });

  it('把插件 IPC 热重载消息转发给当前 Electron', () => {
    const child = new FakeChild();
    const supervisor = createElectronSupervisor({
      electronExecutable: '/tmp/Pressay Dev',
      argv: ['.'],
      spawnProcess: vi.fn(() => child),
      log: vi.fn(),
    });

    supervisor.launch();
    supervisor.forwardMessage('electron-vite&type=hot-reload');

    expect(child.send).toHaveBeenCalledWith('electron-vite&type=hot-reload');
  });

  it('preload 构建完成而 Electron 未由 Main 启动时不热重载，避免退化成生产入口', () => {
    const reload = vi.fn();
    const log = vi.fn();
    const reloadPreload = createGuardedPreloadReload({ hasElectronApp: () => false, log });

    reloadPreload(reload);

    expect(reload).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('跳过热重载'));
  });

  it('preload 构建完成且 Electron 已受管时照常热重载', () => {
    const reload = vi.fn();
    const reloadPreload = createGuardedPreloadReload({ hasElectronApp: () => true, log: vi.fn() });

    reloadPreload(reload);

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('合并连续 Main rebuild，最终只执行最后一次 startup', async () => {
    vi.useFakeTimers();
    const startup = vi.fn();
    const queueStartup = createDebouncedElectronStartup({
      delayMs: 500,
      onError: vi.fn(),
    });

    queueStartup(startup);
    vi.advanceTimersByTime(300);
    queueStartup(startup);
    vi.advanceTimersByTime(499);

    expect(startup).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(startup).toHaveBeenCalledTimes(1);
  });

  it('停止开发任务后不再重启 Electron', () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => child);
    const supervisor = createElectronSupervisor({
      electronExecutable: '/tmp/Pressay Dev',
      argv: ['.'],
      spawnProcess,
      log: vi.fn(),
    });

    supervisor.launch();
    supervisor.stop();
    child.emit('exit', null, 'SIGTERM');
    vi.runAllTimers();

    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(spawnProcess).toHaveBeenCalledTimes(1);
  });

  it('交付重写相同构建内容不重启 Dev，真实代码变化才重新启动', async () => {
    vi.useFakeTimers();
    let fingerprint = 'build-a';
    const startup = vi.fn();
    const queue = createDebouncedElectronStartup({ getBuildFingerprint: () => fingerprint });
    queue(startup);
    await vi.advanceTimersByTimeAsync(1_000);
    queue(startup);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(startup).toHaveBeenCalledTimes(1);
    fingerprint = 'build-b';
    queue(startup);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(startup).toHaveBeenCalledTimes(2);
  });

  it('启动失败不记作已启动，相同构建下次仍可重试', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const startup = vi
      .fn()
      .mockRejectedValueOnce(new Error('launch failed'))
      .mockResolvedValue(undefined);
    const queue = createDebouncedElectronStartup({ getBuildFingerprint: () => 'build-a', onError });
    queue(startup);
    await vi.advanceTimersByTimeAsync(1_000);
    queue(startup);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(startup).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('[pressay-rf-2026-10-25-7] 损坏的新构建不替换旧实例，修正后重新启动', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'pressay-dev-check-'));
    vi.useFakeTimers();
    const entry = path.join(directory, 'main.mjs');
    let code = 'export const value = 1;';
    const startup = vi.fn();
    const onError = vi.fn();
    const queue = createDebouncedElectronStartup({
      getBuildFingerprint: () => code,
      validateBuild: () => validateDevMain(entry),
      onError,
    });
    try {
      // Let the real Node child process complete the check, and then refresh the queue with an asynchronous continuation.
      const attempt = async () => {
        await writeFile(entry, code);
        queue(startup);
        await vi.advanceTimersByTimeAsync(1_000);
        await vi.waitFor(
          () => expect(startup.mock.calls.length + onError.mock.calls.length).toBe(attempts),
          { interval: 10 },
        );
      };
      let attempts = 1;
      await attempt();

      expect(startup).toHaveBeenCalledTimes(1);
      code = 'export const value = "unfinished';
      attempts++;
      await attempt();

      expect(startup).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledTimes(1);
      code = 'export const value = 2;';
      attempts++;
      await attempt();

      expect(startup).toHaveBeenCalledTimes(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('语法检查尚未结束又有构建时，不执行旧启动请求', async () => {
    vi.useFakeTimers();
    let finishCheck = () => {};
    const check = new Promise<void>((resolve) => {
      finishCheck = resolve;
    });
    const startup = vi.fn();
    const queue = createDebouncedElectronStartup({ validateBuild: () => check });
    queue(startup);
    await vi.advanceTimersByTimeAsync(1_000);
    queue(startup);
    finishCheck();
    await vi.advanceTimersByTimeAsync(0);

    expect(startup).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);

    expect(startup).toHaveBeenCalledTimes(1);
  });

  it('[pressay-rf-2026-10-25-7] 主模块加载失败后，入口内容相同的下次构建也可重试', async () => {
    vi.useFakeTimers();
    const app = new FakeChild();
    const startup = vi.fn();
    const queue = createDebouncedElectronStartup({
      getBuildFingerprint: () => 'same-main',
      getElectronApp: () => app,
    });
    queue(startup);
    await vi.advanceTimersByTimeAsync(1_000);
    app.emit('message', DEV_STARTUP_FAILURE_MESSAGE);
    queue(startup);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(startup).toHaveBeenCalledTimes(2);
  });
});

describe('Dev 主模块加载保护', () => {
  it.each([
    ['入口语法损坏', 'export const value = "unfinished'],
    ['依赖语法损坏', 'import "./broken.mjs";'],
    ['依赖缺失', 'import "./missing.mjs";'],
    ['顶层初始化失败', 'throw new Error("startup failed");'],
  ])('[pressay-rf-2026-10-25-7] %s时捕获启动错误并输出终端，修正后可启动', async (_name, code) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'pressay-dev-entry-'));
    const entry = path.join(directory, 'main.mjs');
    try {
      await writeFile(entry, code);
      await writeFile(path.join(directory, 'broken.mjs'), 'const x = "unfinished');
      const result = await execFileAsync(process.execPath, [
        devEntry,
        entry,
        '--pressay-profile=development',
      ]).catch((error: { code: number; stderr: string }) => error);

      expect(result).toMatchObject({ code: DEV_STARTUP_FAILURE });
      expect(result.stderr).toContain('[pressay-dev] 主模块加载失败，等待下一次构建');
      // Top-level await, module relative path, and the original argv must all be retained.
      await writeFile(
        entry,
        'await Promise.resolve(); console.log(JSON.stringify(process.argv.slice(1)));',
      );
      const recovered = await execFileAsync(process.execPath, [
        devEntry,
        entry,
        '--pressay-profile=development',
      ]);

      expect(JSON.parse(recovered.stdout)).toEqual([entry, '--pressay-profile=development']);
      expect(recovered.stderr).toBe('');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
