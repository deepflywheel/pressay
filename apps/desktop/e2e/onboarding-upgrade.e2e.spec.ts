import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import {
  cleanupE2eResources,
  e2eAppEntry,
  e2eEnvironment,
  e2eExecutablePath,
  trackServerConnections,
  writeHelperScenario,
  writeSignedInState,
} from './runtime.js';

const upgradeScenarios = [
  {
    version: 0,
    completed: false,
    savedStep: 9,
    expectedStep: 9,
    expectedPage: 'onboarding',
    expectedControl: '[data-onboarding-step="translation-intro"]',
    description: '未完成引导时回到翻译介绍',
  },
  {
    version: 0,
    completed: true,
    savedStep: 9,
    expectedStep: 9,
    expectedPage: 'hub',
    expectedControl: '[data-testid="home-mode-guide"]',
    description: '已完成引导时直接进入主页',
  },
  {
    version: 1,
    completed: false,
    savedStep: 15,
    expectedStep: 15,
    expectedPage: 'onboarding',
    expectedControl: '[data-onboarding-step="practice-rewrite"]',
    description: '未完成引导时回到改写练习',
  },
  {
    version: 1,
    completed: true,
    savedStep: 15,
    expectedStep: 15,
    expectedPage: 'hub',
    expectedControl: '[data-testid="home-mode-guide"]',
    description: '已完成引导时直接进入主页',
  },
  {
    version: 2,
    completed: false,
    savedStep: 15,
    expectedStep: 15,
    expectedPage: 'onboarding',
    expectedControl: '[data-onboarding-step="practice-rewrite"]',
    description: '未完成引导时回到改写练习',
  },
  {
    version: 2,
    completed: true,
    savedStep: 15,
    expectedStep: 15,
    expectedPage: 'hub',
    expectedControl: '[data-testid="home-mode-guide"]',
    description: '已完成引导时直接进入主页',
  },
  {
    version: 3,
    completed: false,
    savedStep: 3,
    expectedStep: 4,
    expectedPage: 'onboarding',
    expectedControl: '[data-onboarding-step="dictation-intro"]',
    description: '未完成引导时先显示口述介绍',
  },
  {
    version: 3,
    completed: true,
    savedStep: 3,
    expectedStep: 4,
    expectedPage: 'hub',
    expectedControl: '[data-testid="home-mode-guide"]',
    description: '已完成引导时直接进入主页',
  },
  {
    version: 4,
    completed: false,
    savedStep: 0,
    expectedStep: 0,
    expectedPage: 'onboarding',
    expectedControl: '[data-testid="provider-continue"]',
    description: '无进度时先显示隐私与服务商选择',
  },
  {
    version: 4,
    completed: false,
    savedStep: 4,
    expectedStep: 5,
    expectedPage: 'onboarding',
    expectedControl: '[data-onboarding-step="shortcut"]',
    description: '保留已到达的口述快捷键确认',
  },
  {
    version: 4,
    completed: true,
    savedStep: 0,
    expectedStep: 0,
    expectedPage: 'hub',
    expectedControl: '[data-testid="home-mode-guide"]',
    description: '已完成的账号不重走服务商选择',
  },
] as const;

for (const {
  version,
  completed,
  savedStep,
  expectedStep,
  expectedPage,
  expectedControl,
  description,
} of upgradeScenarios) {
  test(`从引导版本 ${version} 升级，${description}，重启保留迁移结果`, async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pressay-onboarding-upgrade-'));
    const user = {
      id: '6e2e0000-0000-4000-8000-000000000041',
      email: 'dev@df.test',
      createdAt: '2026-01-01T00:00:00Z',
    };
    const preferences = {
      ...DEFAULT_MY_PREFERENCES,
      onboardingCompleted: completed,
      spokenLanguages: ['ja'],
      translationLanguages: ['de'],
    };
    writeSignedInState(directory, {
      token: 'onboarding-upgrade-token-0123456789',
      user,
      preferences,
      device: {
        onboardingFlowVersion: version,
        onboardingStep: savedStep,
        lastSeenProductUpdate: '1.2',
        voiceShortcut: ['F19'],
        commandShortcut: null,
      },
    });
    writeHelperScenario(directory, { accessibility: true, microphone: 'granted' });
    const server = createServer((request, response) => {
      if (request.url === '/api/v1/me') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            user,
            preferences,
            quota: {
              wordsUsedThisPeriod: 0,
              wordsLimitPerPeriod: 10000,
              periodEndsAt: '2099-01-01T00:00:00Z',
              noticeLevel: 'none',
            },
            stats: { totalRuns: 0, totalWords: 0, secondsSaved: 0, averageWordsPerMinute: 0 },
            entitlement: { source: 'free' },
          }),
        );
      } else if (request.url === '/api/v1/events') response.writeHead(204).end();
      else response.writeHead(503).end();
    });
    const closeConnections = trackServerConnections(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    let app: ElectronApplication | undefined;
    try {
      for (const stage of ['从旧版状态首次启动', '关闭应用后重新启动']) {
        await test.step(stage, async () => {
          const launchedApp = await electron.launch({
            executablePath: e2eExecutablePath,
            args: [
              e2eAppEntry,
              '--no-sandbox',
              '--use-fake-device-for-media-stream',
              '--use-fake-ui-for-media-stream',
            ],
            env: e2eEnvironment(directory, {
              PRESSAY_API_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
            }),
          });
          app = launchedApp;

          // The Electron debugging connection can complete the first window navigation before the application starts, with each cold start waiting independently for the first window.
          const expectedWindow = `${expectedPage}.html`;
          await expect
            .poll(
              () =>
                launchedApp
                  .windows()
                  .map((page) => new URL(page.url() || 'about:blank').pathname.split('/').at(-1)),
              { message: `${stage}应打开 ${expectedWindow}`, timeout: 15_000 },
            )
            .toContain(expectedWindow);
          const page = launchedApp.windows().find((page) => page.url().includes(expectedWindow))!;
          await expect(page.locator(expectedControl)).toBeVisible();
          expect(launchedApp.windows().some((page) => page.url().includes('login.html'))).toBe(
            false,
          );
          if (completed)
            expect(
              launchedApp.windows().some((page) => page.url().includes('onboarding.html')),
            ).toBe(false);

          const settings = await page.evaluate(() => window.pressay.settings.get());
          expect(settings).toMatchObject({
            device: { onboardingStep: expectedStep, voiceShortcut: ['F19'], commandShortcut: null },
            preferences: {
              onboardingCompleted: completed,
              spokenLanguages: ['ja'],
              translationLanguages: ['de'],
            },
          });

          await launchedApp.close();
          app = undefined;
          const savedDevice: unknown = JSON.parse(
            readFileSync(path.join(directory, 'device.json'), 'utf8'),
          );
          expect(savedDevice).toMatchObject({
            onboardingFlowVersion: 5,
            onboardingStep: expectedStep,
            lastSeenProductUpdate: '1.2',
          });
        });
      }
    } finally {
      await cleanupE2eResources({
        app,
        userDataDirectory: directory,
        servers: [server],
        closeServerConnections: [closeConnections],
      });
    }
  });
}
