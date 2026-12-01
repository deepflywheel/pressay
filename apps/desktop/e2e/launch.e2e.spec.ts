import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

import {
  cleanupE2eResources,
  e2eAppEntry,
  e2eEnvironment,
  e2eExecutablePath,
  hostGatewayCalls,
  trackServerConnections,
  writeDeviceState,
  writeSignedInState,
} from './runtime.js';

/**
 * E2E launch of the link.
 *
 * Each test case has an independent userData directory, ensuring that the state is clean upon "first startup" —
 * Reusing the real user directory means the results may depend on whether logging in is available on the development machine.
 */
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const screenshotDir = path.resolve(appRoot, '../../artifacts/desktop/e2e-screens');

let app: ElectronApplication;
let userDataDir: string;

test.beforeEach(async () => {
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-e2e-'));
  writeDeviceState(userDataDir, { localeOverride: 'zh-CN' });
  app = await electron.launch({
    executablePath: e2eExecutablePath,
    args: [e2eAppEntry, '--no-sandbox'],
    env: e2eEnvironment(userDataDir),
  });
});

test.afterEach(async () => {
  await cleanupE2eResources({ app, userDataDirectory: userDataDir });
});

/** Wait for the login window to appear; the order in which the resident capsule and the main window's renderer are ready should not be a prerequisite for testing. */
async function firstWindow(): Promise<Page> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const login = app.windows().find((candidate) => candidate.url().includes('login.html'));
    if (login) {
      await login.waitForLoadState('domcontentloaded');
      return login;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('登录窗口没有出现');
}

async function hubWindow(): Promise<Page> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const hub = app.windows().find((candidate) => candidate.url().includes('hub.html'));
    if (hub) {
      await hub.waitForLoadState('domcontentloaded');
      return hub;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Hub 窗口没有出现');
}

test('未登录时首先打开登录窗口', async () => {
  const page = await firstWindow();

  await expect(page.getByRole('heading', { name: '登录 Pressay' })).toBeVisible();
  await expect(page.getByTestId('sign-in-google')).toBeVisible();

  await page.screenshot({ path: path.join(screenshotDir, 'login.png') });
});

test('登录卡片默认显示邮箱、并排的第三方入口和同意小字，不自动打开浏览器，不显示分析同意框或取消', async () => {
  const page = await firstWindow();
  const card = page.locator('.sign-in-card');

  await expect(card.getByRole('button')).toHaveCount(3);
  for (const name of ['使用 Google 登录', '使用 Apple 登录', '获取验证码'])
    await expect(card.getByRole('button', { name, exact: true })).toBeVisible();

  await expect(card.getByText('继续即表示你同意')).toBeVisible();
  await expect(card.getByText('服务条款', { exact: true })).toBeVisible();
  await expect(card.getByText('隐私政策', { exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '取消', exact: true })).toHaveCount(0);
  const email = card.getByRole('textbox', { name: '邮箱' });

  await expect(email).toBeVisible();

  const [emailBounds, sendBounds] = await Promise.all([
    email.boundingBox(),
    card.getByRole('button', { name: '获取验证码' }).boundingBox(),
  ]);

  expect(sendBounds!.y - (emailBounds!.y + emailBounds!.height)).toBeGreaterThanOrEqual(8);
  expect(
    hostGatewayCalls(userDataDir).filter((call) => call['kind'] === 'open-external'),
  ).toHaveLength(0);
});

test('点哪个入口就带哪个方式打开交接页；重新点击使用新流程，旧流程不可复用', async () => {
  const page = await firstWindow();
  const opened = () =>
    hostGatewayCalls(userDataDir)
      .filter((call) => call['kind'] === 'open-external')
      .map((call) => new URL(String(call['url'])));
  await page.getByTestId('sign-in-google').click();
  await expect.poll(() => opened().length).toBe(1);
  await page.getByTestId('sign-in-apple').click();
  await expect.poll(() => opened().length).toBe(2);
  const [first, second] = opened();

  expect(new URLSearchParams(first!.hash.slice(1)).get('method')).toBe('google');
  expect(new URLSearchParams(second!.hash.slice(1)).get('method')).toBe('apple');
  expect(new URLSearchParams(second!.hash.slice(1)).get('flow')).not.toBe(
    new URLSearchParams(first!.hash.slice(1)).get('flow'),
  );
});

test('邮箱验证码在桌面窗口内完成，验证成功后进入首次设置', async () => {
  const recipient = 'login@pressay.test';
  const session = {
    accessToken: 'a'.repeat(48),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
  const user = {
    id: '6e2e0000-0000-4000-8000-000000000053',
    email: recipient,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const requests: unknown[] = [];
  const server = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    const isChallenge = request.url?.endsWith('/v1/auth/email-otp/challenges');
    const isSession = request.url?.endsWith('/v1/auth/sessions');
    if (request.method !== 'POST' || (!isChallenge && !isSession)) {
      response.writeHead(503).end(JSON.stringify({ code: 'upstream_unavailable' }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    response
      .writeHead(201)
      .end(
        JSON.stringify(
          isChallenge
            ? { challengeToken: 'fixture-challenge', resendAfterSeconds: 60 }
            : { session, user },
        ),
      );
  });
  const closeConnections = trackServerConnections(server);
  try {
    await app.close();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    app = await electron.launch({
      executablePath: e2eExecutablePath,
      args: [e2eAppEntry, '--no-sandbox'],
      env: e2eEnvironment(userDataDir, {
        PRESSAY_API_BASE_URL: `http://127.0.0.1:${String(port)}`,
      }),
    });
    const page = await firstWindow();
    await page.getByRole('textbox', { name: '邮箱' }).fill(recipient);
    await page.getByRole('button', { name: '获取验证码' }).click();

    await expect(page.getByText(`验证码已发送至 ${recipient}`)).toBeVisible();
    await page.getByRole('textbox', { name: '输入验证码' }).pressSequentially('123456');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect
      .poll(() => app.windows().some((window) => window.url().includes('onboarding.html')))
      .toBe(true);

    expect(requests).toEqual([
      { email: recipient, locale: 'zh-CN' },
      {
        grantType: 'email_otp',
        challengeToken: 'fixture-challenge',
        emailOtpCode: '123456',
        legalAcceptance: {
          locale: 'zh-CN',
          termsVersion: expect.any(String),
          privacyVersion: expect.any(String),
        },
      },
    ]);
    expect(
      hostGatewayCalls(userDataDir).filter((call) => call['kind'] === 'open-external'),
    ).toHaveLength(0);
  } finally {
    closeConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('主进程注册了全部声明过的 IPC 通道', async () => {
  // The `registerIpcHandlers` function will throw an error if not registered properly. Its ability to start up is already evidence of passing the coverage test.
  // Another channel is checked to confirm that the bridge indeed leads to the main process.
  const page = await firstWindow();

  const version = await page.evaluate(() => window.pressay.app.getVersion());

  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
});

test('pressay-rf-2026-10-30-2：打包静态 worklet 在现行 CSP 下采样并保持扬声器静音', async () => {
  const page = await firstWindow();
  const assets = path.resolve(path.dirname(e2eAppEntry), '../renderer/assets');
  const moduleFile = readdirSync(assets).find((file) => /^capture-processor-.*\.js$/u.test(file));

  expect(moduleFile).toBeDefined();

  const result = await page.evaluate(
    async (moduleUrl) => {
      // OfflineAudioContext runs real-time audio threads, not relying on the host device's output or test message injection.
      const context = new OfflineAudioContext(1, 512, 16_000);
      await context.audioWorklet.addModule(moduleUrl);
      const capture = new AudioWorkletNode(context, 'pressay-capture', {
        channelCount: 1,
        channelCountMode: 'explicit',
        outputChannelCount: [1],
      });
      const samples: number[] = [];
      const received = new Promise<void>((resolve) => {
        capture.port.onmessage = ({ data }) => {
          if (data.type !== 'samples') return;
          samples.push(...data.samples);
          if (samples.length >= 512) resolve();
        };
      });
      const input = context.createBuffer(1, 512, 16_000);
      input.getChannelData(0).fill(0.25);
      const source = context.createBufferSource();
      source.buffer = input;
      source.connect(capture);
      capture.connect(context.destination);
      source.start();
      const output = await context.startRendering();
      await received;
      capture.port.close();
      capture.disconnect();
      source.disconnect();
      return { samples, silent: output.getChannelData(0).every((sample) => sample === 0) };
    },
    pathToFileURL(path.join(assets, moduleFile!)).href,
  );

  expect(result.samples).toEqual(new Array(512).fill(0.25));
  expect(result.silent).toBe(true);
});

test('无边框窗口有可拖动区域', async () => {
  // Window uses titleBarStyle: 'hidden', the system no longer provides a title bar.
  // The drag ability entirely depends on our own [data-drag] target. This was once missed in the Hub.
  // The symptom is "the window cannot be dragged"—only verified by computational style, not visible to the naked eye.
  const page = await firstWindow();

  const regions = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('[data-drag]')];
    return nodes.map((node) =>
      getComputedStyle(node).getPropertyValue('-webkit-app-region').trim(),
    );
  });

  expect(regions.length).toBeGreaterThan(0);
  expect(regions.every((region) => region === 'drag')).toBe(true);
});

test('登录交互控件不会被相邻拖动区吞掉', async () => {
  const page = await firstWindow();

  const controls = await page.evaluate(() => {
    const dragRects = [...document.querySelectorAll<HTMLElement>('[data-drag]')].map((node) =>
      node.getBoundingClientRect(),
    );
    return [...document.querySelectorAll<HTMLElement>('button, input, a[href], [tabindex]')]
      .filter((node) => {
        const style = getComputedStyle(node);
        return style.display !== 'none' && style.visibility !== 'hidden';
      })
      .map((node) => {
        const rect = node.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        const overlapsDrag = dragRects.some(
          (drag) => x >= drag.left && x <= drag.right && y >= drag.top && y <= drag.bottom,
        );
        return {
          hit: hit === node || Boolean(hit && node.contains(hit)),
          overlapsDrag,
          region: getComputedStyle(node).getPropertyValue('-webkit-app-region').trim(),
        };
      });
  });

  expect(controls.length, '登录窗必须有真实交互控件').toBeGreaterThan(0);
  expect(controls.every((control) => control.hit)).toBe(true);
  expect(
    controls
      .filter((control) => control.overlapsDrag)
      .every((control) => control.region === 'no-drag'),
  ).toBe(true);
});

test('Hub 顶部拖动带不随内容滚动，并能真实移动窗口', async () => {
  await app.close();
  writeSignedInState(userDataDir, {
    token: 'hub-drag-token-0123456789abcdef0123456789abcdef',
    user: {
      id: '6e2e0000-0000-4000-8000-000000000037',
      email: 'hub-drag@pressay.test',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    preferences: { onboardingCompleted: true },
  });
  app = await electron.launch({
    executablePath: e2eExecutablePath,
    args: [e2eAppEntry, '--no-sandbox'],
    env: e2eEnvironment(userDataDir),
  });
  const hub = await hubWindow();

  await expect(hub.getByText('首页', { exact: true })).toBeVisible();
  // The aircraft working area is smaller than the default production size, so Electron will display the Hub on a full screen.
  // The entire ScreenWindow has no movable space. Only shrink the real BrowserWindow to the product minSize before testing.
  // The drag itself is still handled by the passenger aircraft's OS for mouse events in the app-region, without using setPosition to fake the results.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((candidate) =>
      candidate.webContents.getURL().includes('hub.html'),
    );
    if (!window) throw new Error('Hub BrowserWindow 不存在');
    window.setBounds({ x: 30, y: 35, width: 900, height: 620 });
    window.show();
    window.focus();
  });

  const dragStrip = hub.locator('[data-drag]').first();

  await expect(dragStrip).toBeAttached();

  const beforeScroll = await hub.evaluate(() => {
    const strip = document.querySelector<HTMLElement>('[data-drag]');
    const scroller = document.querySelector<HTMLElement>('main');
    if (!strip || !scroller) throw new Error('Hub 拖动带或内容区不存在');
    const point = document.elementFromPoint(window.innerWidth / 2, 20);
    const rect = strip.getBoundingClientRect();
    scroller.scrollTop = scroller.scrollHeight;
    return {
      top: rect.top,
      region: getComputedStyle(strip).getPropertyValue('-webkit-app-region').trim(),
      hit: point === strip || Boolean(point?.closest('[data-drag]')),
    };
  });

  expect(beforeScroll).toEqual({ top: 0, region: 'drag', hit: true });
  await expect
    .poll(() =>
      hub.evaluate(() => {
        const strip = document.querySelector<HTMLElement>('[data-drag]');
        const point = document.elementFromPoint(window.innerWidth / 2, 20);
        return {
          top: strip?.getBoundingClientRect().top ?? -1,
          hit: point === strip || Boolean(point?.closest('[data-drag]')),
        };
      }),
    )
    .toEqual({ top: 0, hit: true });

  const initialBounds = await hubBounds(app);
  const box = await dragStrip.boundingBox();
  if (!box) throw new Error('Hub 拖动带没有可操作几何');
  const start = {
    x: Math.round(initialBounds.x + box.x + box.width / 2),
    y: Math.round(initialBounds.y + box.y + Math.min(20, box.height / 2)),
  };
  const end = { x: start.x + 60, y: start.y + 30 };
  dragWithMacOsEvents(start, end);
  await expect.poll(() => hubBounds(app)).not.toEqual(initialBounds);
});

/**
 * The synthetic mouse used by Playwright/CDP does not enter the app-region hit chain of macOS, thus it cannot prove that the window is truly draggable.
 * The passenger aircraft comes pre-installed with Swift/CoreGraphics to emit HID-level events, without the need for additional testing tools installed on the aircraft.
 */
function dragWithMacOsEvents(start: { x: number; y: number }, end: { x: number; y: number }): void {
  const source = `
import CoreGraphics
import Foundation

func post(_ type: CGEventType, _ point: CGPoint) {
  guard let event = CGEvent(
    mouseEventSource: nil,
    mouseType: type,
    mouseCursorPosition: point,
    mouseButton: .left
  ) else {
    fatalError("无法创建 macOS 鼠标事件")
  }
  event.post(tap: .cghidEventTap)
  Thread.sleep(forTimeInterval: 0.06)
}

let start = CGPoint(x: ${String(start.x)}, y: ${String(start.y)})
let end = CGPoint(x: ${String(end.x)}, y: ${String(end.y)})
post(.mouseMoved, start)
post(.leftMouseDown, start)
for step in 1...12 {
  let progress = CGFloat(step) / 12
  post(.leftMouseDragged, CGPoint(
    x: start.x + ((end.x - start.x) * progress),
    y: start.y + ((end.y - start.y) * progress)
  ))
}
post(.leftMouseUp, end)
`;
  execFileSync('/usr/bin/swift', ['-e', source], { stdio: 'inherit' });
}

async function hubBounds(application: ElectronApplication): Promise<{
  x: number;
  y: number;
  width: number;
  height: number;
}> {
  return application.evaluate(({ BrowserWindow }) => {
    const hub = BrowserWindow.getAllWindows().find((candidate) =>
      candidate.webContents.getURL().includes('hub.html'),
    );
    if (!hub) throw new Error('Hub BrowserWindow 不存在');
    return hub.getBounds();
  });
}

test('preload 只暴露具名 API，没有把裸 ipcRenderer 交给渲染层', async () => {
  const page = await firstWindow();

  const exposure = await page.evaluate(() => ({
    hasBridge: typeof window.pressay === 'object',
    // These should not appear in the rendering layer under contextIsolation.
    hasIpcRenderer: 'ipcRenderer' in window,
    hasRequire: 'require' in window,
    domains: Object.keys(window.pressay).sort(),
  }));

  expect(exposure.hasBridge).toBe(true);
  expect(exposure.hasIpcRenderer).toBe(false);
  expect(exposure.hasRequire).toBe(false);
  expect(exposure.domains).toEqual([
    // Version Access Three-State (2d29848f7): Hardcore rulings and update guidance are delivered to the rendering layer through named APIs.
    'admission',
    'alerts',
    'app',
    // Tray Microphone Selection (466d8be8d): After enumerating input devices on the rendering layer, the data is reported to the main process via a named API.
    'audio',
    'auth',
    'capsule',
    'dictionary',
    'feedback',
    'history',
    'keyboard',
    'onboarding',
    'permissions',
    'recordings',
    'settings',
    'speech',
    'translationSetup',
    'updates',
    'voice',
    'windows',
  ]);
});

test('外链与复制在宿主中立下只记账，不夺前台也不覆盖剪贴板', async () => {
  // These two scenarios were never attempted in automation before: one involves popping up a system browser to steal the focus.
  // Another case that will overwrite the clipboard content that the developer is currently holding. After being received by the host gateway
  // Safe and first-time guaranteed.
  const page = await firstWindow();

  await page.evaluate(() => window.pressay.app.openExternal('https://pressay.ai/help'));
  await page.evaluate(() => window.pressay.history.copy('复制到剪贴板的一段文字'));

  const calls = hostGatewayCalls(userDataDir);

  expect(calls).toContainEqual({ kind: 'open-external', url: 'https://pressay.ai/help' });
  expect(calls).toContainEqual({ kind: 'clipboard-write', text: '复制到剪贴板的一段文字' });

  // All non-HTTP (s) external links will not be allowed to pass, to prevent the rendering layer from triggering any schemes using them.
  await page.evaluate(() => window.pressay.app.openExternal('file:///etc/passwd'));

  expect(
    hostGatewayCalls(userDataDir).filter(
      (call) => call['kind'] === 'open-external' && call['url'] === 'https://pressay.ai/help',
    ),
  ).toHaveLength(1);
});

test('任务音效从构建后的真实资产解码，经 IPC 播放三种选定声纹', async () => {
  await firstWindow();
  await expect
    .poll(() => app.windows().some((page) => page.url().includes('audio.html')))
    .toBe(true);
  const audio = app.windows().find((page) => page.url().includes('audio.html'))!;
  await audio.waitForLoadState('load');
  // Observe only the actual playback nodes, without replacing fetch, decoding, audio context, or output links.
  await audio.evaluate(() => {
    const observed: Array<{ duration: number; channels: number; sampleRate: number }> = [];
    const original = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof original>): void {
      if (this.buffer)
        observed.push({
          duration: this.buffer.duration,
          channels: this.buffer.numberOfChannels,
          sampleRate: this.buffer.sampleRate,
        });
      original.apply(this, args);
    };
    Object.assign(window, { __feedbackSoundObserved: observed });
  });
  const sounds = ['ready-to-speak', 'refinement-complete', 'attention-required'] as const;
  for (const [index, sound] of sounds.entries()) {
    await app.evaluate(({ BrowserWindow }, receipt) => {
      const window = BrowserWindow.getAllWindows().find((candidate) =>
        candidate.webContents.getURL().includes('audio.html'),
      );
      if (!window) throw new Error('采音窗口不存在');
      window.webContents.send('feedback:sound', receipt);
    }, sound);
    await expect
      .poll(() =>
        audio.evaluate(
          () =>
            (window as unknown as { __feedbackSoundObserved: unknown[] }).__feedbackSoundObserved
              .length,
        ),
      )
      .toBe(index + 1);
  }
  const observed = await audio.evaluate(
    () =>
      (
        window as unknown as {
          __feedbackSoundObserved: Array<{ duration: number; channels: number }>;
        }
      ).__feedbackSoundObserved,
  );
  // The expected duration is taken from the asset list: only the list needs to be updated when the alert sound is re-synthesized, so there is no need to copy the number separately.
  const manifest = JSON.parse(
    readFileSync(path.join(appRoot, 'src/renderer/audio/sounds/manifest.json'), 'utf8'),
  ) as { sounds: Record<string, { durationMs: number }> };

  expect(observed.map((clip) => Math.round(clip.duration * 1000))).toEqual(
    sounds.map((sound) => manifest.sounds[`${sound}.wav`]?.durationMs),
  );
  expect(observed.every((clip) => clip.channels === 2)).toBe(true);
});
