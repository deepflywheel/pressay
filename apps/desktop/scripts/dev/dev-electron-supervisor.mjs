#!/usr/bin/env node

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { prepareElectronShell } from './prepare-electron-shell.mjs';
import { prepareDevMacLauncher } from './prepare-dev-mac-launcher.mjs';
import { DEV_STARTUP_FAILURE, DEV_STARTUP_FAILURE_MESSAGE } from './dev-electron-entry.mjs';

const RESTART_DELAY_MS = 500;
const BUILD_RESTART_DEBOUNCE_MS = 1_000;

/** Vite Main watch: A batch of outputs is executed only during the last startup. */
export function createDebouncedElectronStartup(options = {}) {
  const {
    delayMs = BUILD_RESTART_DEBOUNCE_MS,
    schedule = setTimeout,
    cancelSchedule = clearTimeout,
    getBuildFingerprint = () => undefined,
    validateBuild = () => {},
    getElectronApp = () => process.electronApp,
    onError = (error) =>
      process.stderr.write(
        `[pressay-dev] Electron 启动失败：${error instanceof Error ? error.message : String(error)}\n`,
      ),
  } = options;
  let timer = null;
  let startedFingerprint;
  let generation = 0;

  return (startup) => {
    const request = ++generation;
    if (timer) cancelSchedule(timer);
    timer = schedule(() => {
      timer = null;
      Promise.resolve()
        .then(async () => {
          const fingerprint = getBuildFingerprint();
          if (fingerprint !== undefined && fingerprint === startedFingerprint) return;
          await validateBuild();
          if (request !== generation || fingerprint !== getBuildFingerprint()) return;
          await startup();
          startedFingerprint = fingerprint;
          const app = getElectronApp();
          app?.on('message', (message) => {
            if (message === DEV_STARTUP_FAILURE_MESSAGE && app === getElectronApp()) {
              startedFingerprint = undefined;
            }
          });
        })
        .catch(onError);
    }, delayMs);
  };
}

/**
 * Preload only hot reloads when there are already managed Electron instances.
 * The `reload()` of vite-plugin-electron degenerates to a bare `startup()` when there are no tracked processes.
 * The default parameters are `['.', '--no-sandbox']`—`.` follow the `main` in package.json, which means
 * `dist` of production. If the main build fails, the production profile will be silently loaded for the dev task.
 * Run development with production data directory and production API. Electron can only be started by the startup of the Main entry point.
 */
export function createGuardedPreloadReload(options = {}) {
  const {
    hasElectronApp = () => Boolean(process.electronApp),
    log = (message) => process.stderr.write(`${message}\n`),
  } = options;

  return (reload) => {
    if (hasElectronApp()) {
      reload();
      return;
    }
    log(
      '[pressay-dev] preload 已构建，但 Electron 尚未由 Main 入口启动；跳过热重载，等待 Main 构建成功。',
    );
  };
}

/**
 * Keep the Electron Dev process alive after an abnormal exit, while managing the IPC with vite-plugin-electron
 * The hot reload message is forwarded to it as is. Code 0 indicates that the user has exited or the single instance has rejected, and it must remain closed.
 */
export function createElectronSupervisor(options) {
  const {
    electronExecutable,
    argv,
    spawnProcess = spawn,
    schedule = setTimeout,
    cancelSchedule = clearTimeout,
    restartDelayMs = RESTART_DELAY_MS,
    onStartupFailure = () => {},
    log = (message) => process.stderr.write(`${message}\n`),
  } = options;

  let child = null;
  let restartTimer = null;
  let stopping = false;

  function scheduleRestart(reason) {
    if (stopping || restartTimer) return;
    log(
      `[pressay-dev] Electron ${reason}；${String(restartDelayMs)}ms 后自动重启。要停止开发环境请结束 dev 任务。`,
    );
    restartTimer = schedule(() => {
      restartTimer = null;
      launch();
    }, restartDelayMs);
  }

  function launch() {
    if (stopping || child) return;
    const nextChild = spawnProcess(electronExecutable, argv, {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });
    child = nextChild;
    let settled = false;

    const settle = (reason, shouldRestart = true) => {
      if (settled) return;
      settled = true;
      if (child === nextChild) child = null;
      if (shouldRestart) scheduleRestart(reason);
      else log(`[pressay-dev] Electron 已正常退出；开发服务继续运行。`);
    };

    nextChild.once('exit', (code, signal) => {
      if (code === DEV_STARTUP_FAILURE && signal === null) {
        settled = true;
        if (child === nextChild) child = null;
        log('[pressay-dev] 主模块未能加载；开发服务继续运行，等待下一次构建。');
        onStartupFailure();
        return;
      }
      const outcome = signal ? `收到 ${signal} 后退出` : `以代码 ${String(code ?? 0)} 退出`;
      settle(outcome, code !== 0 || signal !== null);
    });
    nextChild.once('error', (error) => settle(`启动失败（${error.message}）`));
  }

  function forwardMessage(message) {
    if (child?.connected) child.send(message);
  }

  function stop(signal = 'SIGTERM') {
    if (stopping) return;
    stopping = true;
    if (restartTimer) cancelSchedule(restartTimer);
    restartTimer = null;
    const activeChild = child;
    child = null;
    if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) {
      activeChild.kill(signal);
    }
  }

  return { launch, forwardMessage, stop };
}

function run() {
  const electronExecutable = prepareElectronShell('development');
  const launcher =
    process.platform === 'darwin'
      ? prepareDevMacLauncher(path.resolve(electronExecutable, '../../../..'))
      : null;
  const supervisor = createElectronSupervisor({
    electronExecutable: launcher ?? electronExecutable,
    argv: [
      ...(launcher ? [electronExecutable] : []),
      fileURLToPath(new URL('./dev-electron-entry.mjs', import.meta.url)),
      ...process.argv.slice(2),
    ],
    onStartupFailure: () => process.send?.(DEV_STARTUP_FAILURE_MESSAGE),
  });
  supervisor.launch();
  process.on('message', (message) => supervisor.forwardMessage(message));
  process.once('disconnect', () => {
    supervisor.stop();
    process.exit(0);
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      supervisor.stop(signal);
      process.exit(0);
    });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
