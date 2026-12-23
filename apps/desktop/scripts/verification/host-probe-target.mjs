import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPressayDesktopExecution } from '../../../../scripts/verification/e2e/desktop-execution.mjs';
import { cleanupE2eResources } from '../../e2e/resource-cleanup.ts';

const electronExecutable = createRequire(import.meta.url)('electron');
const fixture = fileURLToPath(
  new URL('../../tests/host/macos/fixtures/input-target.cjs', import.meta.url),
);

/** The actual input target is managed by its own fixed IPC command, preventing the second debugging session from having control over the page lifecycle. */
export async function launchInjectionTarget(directory) {
  assertPressayDesktopExecution(
    'df-macos-host',
    fileURLToPath(new URL('../../../../', import.meta.url)),
  );
  const profile = path.join(directory, 'profile');
  mkdirSync(profile, { recursive: true });
  const child = spawn(
    electronExecutable,
    [
      fixture,
      '--no-sandbox',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      `--user-data-dir=${profile}`,
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  let stderr = '',
    sequence = 0;
  const pending = new Map(),
    events = [];
  const record = (name) => {
    events.push({ at: Date.now(), name });
    if (events.length > 32) events.shift();
  };
  let readyResolve, readyReject;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const startupTimer = setTimeout(
    () => readyReject(new Error(`输入目标启动超时：${stderr}`)),
    30_000,
  );
  const exited = new Promise((resolve) =>
    child.once('exit', (code, signal) => {
      record(`process-exit:${code ?? signal}`);
      const error = new Error(`输入目标已退出（${code ?? signal}）：${stderr}`);
      readyReject(error);
      for (const request of pending.values()) request.reject(error);
      pending.clear();
      resolve();
    }),
  );
  child.once('error', (error) => readyReject(error));
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-16_000);
  });
  child.on('message', (response) => {
    if (response.event === 'ready') {
      readyResolve();
      return;
    }
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.error) request.reject(new Error(response.error));
    else request.resolve(response.result);
  });
  const command = async (method, value) => {
    const id = ++sequence;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timer = setTimeout(() => reject(new Error(`输入目标 IPC 超时：${method}`)), 5_000);
        child.send({ id, method, value }, (error) => {
          if (error) reject(error);
        });
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  };
  const application = {
    process: () => child,
    close: async () => {
      record('close-requested');
      if (child.exitCode === null && child.signalCode === null) await command('quit');
      await exited;
    },
  };
  try {
    await ready;
    return {
      ...application,
      diagnostics: () => ({
        pid: child.pid,
        exitCode: child.exitCode,
        signalCode: child.signalCode,
        events: [...events],
        stderr,
      }),
      windowState: () => command('state'),
      showInactive: () => command('show'),
      focus: () => command('focus-window'),
      focusEditor: () => command('focus-editor'),
      readInput: () => command('read-input'),
      resetInput: (focusFlip) => command('reset-input', focusFlip),
      setFocusFlip: (value) => command('focus-flip', value),
      beginBusy: () => command('busy'),
      readClipboard: () => command('clipboard-read'),
      writeClipboard: (value) => command('clipboard-write', value),
    };
  } catch (error) {
    await cleanupE2eResources({ app: application });
    throw error;
  } finally {
    clearTimeout(startupTimer);
  }
}
