import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

import {
  cleanupE2eResources,
  e2eAppEntry,
  e2eEnvironment,
  e2eExecutablePath,
  updaterCalls,
} from './runtime.js';

/**
 * Update channel.
 *
 * Automatic updates are the most difficult to detect during the development phase: they only start running in the packaged application.
 * And at that time, any errors occurred on the user's machine, and they were silently handled by default. At least two things need to be ensured here—
 * The channel itself is accessible, and the informal Profile will not access the official update source.
 */

let app: ElectronApplication;
let userDataDir: string;

test.beforeEach(async () => {
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-e2e-'));
  app = await electron.launch({
    executablePath: e2eExecutablePath,
    args: [e2eAppEntry, '--no-sandbox'],
    env: e2eEnvironment(userDataDir),
  });
});

test.afterEach(async () => {
  await cleanupE2eResources({ app, userDataDirectory: userDataDir });
});

test('非正式 Profile 的更新 IPC 可读、空闲安装无副作用、检查不访问正式源', async () => {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');

  await test.step('读取初始更新状态', async () => {
    const state = await page.evaluate(() => window.pressay.updates.get());

    expect(state.currentVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(state.status).toBe('idle');
    expect(state.message).toBeNull();
    expect(updaterCalls(userDataDir)).toEqual([]);
  });

  await test.step('空闲时请求安装，原进程和窗口继续运行', async () => {
    const processId = await app.evaluate(() => process.pid);
    await page.evaluate(() => window.pressay.updates.install());

    expect(await app.evaluate(() => process.pid)).toBe(processId);
    expect(app.windows()).toContain(page);
    expect(await page.evaluate(() => window.pressay.updates.get())).toMatchObject({
      status: 'idle',
    });
    expect(updaterCalls(userDataDir)).toEqual([]);
  });

  await test.step('主动检查返回非正式身份提示', async () => {
    const state = await page.evaluate(() => window.pressay.updates.check());

    expect(state.status).toBe('up-to-date');
    expect(state.message).toBe('当前运行身份不检查正式版更新');
    expect(updaterCalls(userDataDir)).toEqual([]);
  });
});
