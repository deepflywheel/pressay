// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PermissionsStep } from '../../../src/renderer/onboarding/permissions-step.js';
import { ONBOARDING_STEPS } from '../../../src/renderer/onboarding/steps.js';
import type { PermissionState } from '../../../src/shared/desktop-status.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const next = vi.fn();
const requestAccessibility = vi.fn(async () => undefined);
const repairAccessibility = vi.fn(async () => undefined);
const openSettings = vi.fn(async () => undefined);
const step = ONBOARDING_STEPS.find((item) => item.kind === 'permissions')!;
const render = async (permissions: PermissionState, platform = 'darwin'): Promise<void> => {
  await act(async () =>
    root.render(
      createElement(PermissionsStep, {
        step,
        permissions,
        platform,
        onBack: () => undefined,
        onNext: next,
      }),
    ),
  );
};
const continueButton = (): HTMLButtonElement =>
  host.querySelector('[data-testid="permissions-continue"]')!;
const card = (permission: string): HTMLElement =>
  host.querySelector(`[data-permission="${permission}"]`)!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  Object.defineProperty(window, 'pressay', {
    configurable: true,
    value: {
      app: { getPlatform: () => 'darwin' },
      settings: {
        get: () => Promise.resolve(defaultSettingsView('darwin', 'zh-CN')),
        onChanged: () => () => undefined,
      },
      permissions: {
        requestAccessibility,
        openSettings,
        requestMicrophone: vi.fn(),
        repairAccessibility,
      },
    },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it('opens macOS accessibility settings and advances only after both system grants', async () => {
  await render({ accessibility: false, microphone: 'not-determined', keyMonitorRunning: false });

  expect(host.querySelector('h1')?.textContent).toBe('在电脑上设置 Pressay');
  expect(card('accessibility').hasAttribute('data-active')).toBe(true);
  expect(card('microphone').hasAttribute('data-active')).toBe(false);
  expect(host.textContent).not.toMatch(/[+−]/u);
  expect(host.querySelector('details')).toBeNull();
  expect(host.querySelector('[data-testid="permission-accessibility-repair"]')).toBeNull();
  expect(continueButton().disabled).toBe(true);

  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[data-testid="permission-accessibility-request"]')!
      .click(),
  );

  expect(openSettings).toHaveBeenCalledExactlyOnceWith('accessibility');
  expect(requestAccessibility).not.toHaveBeenCalled();
  expect(continueButton().disabled).toBe(true);

  await render({ accessibility: true, microphone: 'not-determined', keyMonitorRunning: true });

  expect(card('accessibility').hasAttribute('data-granted')).toBe(true);
  expect(card('accessibility').querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
    '已允许',
  );
  expect(card('microphone').hasAttribute('data-active')).toBe(true);
  expect(continueButton().disabled).toBe(true);

  await render({ accessibility: true, microphone: 'granted', keyMonitorRunning: true });

  expect(host.querySelector('h1')?.textContent).toBe('感谢你的信任，我们重视你的隐私');
  expect(continueButton().disabled).toBe(false);

  await act(async () => continueButton().click());

  expect(next).toHaveBeenCalledOnce();
});

it('右栏按激活的权限显示 macOS 授权演示图，两项都允许后换成隐私卡', async () => {
  await render({ accessibility: false, microphone: 'not-determined', keyMonitorRunning: false });
  const walkthrough = host.querySelector('picture[data-permission-visual="accessibility"]')!;

  expect(walkthrough).not.toBeNull();
  expect(walkthrough.querySelector('img')?.getAttribute('src')).toBe(
    './artwork/permissions/accessibility-light.gif',
  );
  expect(walkthrough.querySelector('source')?.getAttribute('srcset')).toBe(
    './artwork/permissions/accessibility-dark.gif',
  );
  expect(walkthrough.querySelector('img')?.getAttribute('alt')).toContain('系统设置');

  await render({ accessibility: true, microphone: 'not-determined', keyMonitorRunning: true });

  expect(
    host.querySelector('picture[data-permission-visual="microphone"] img')?.getAttribute('src'),
  ).toBe('./artwork/permissions/microphone-light.gif');

  await render({ accessibility: true, microphone: 'granted', keyMonitorRunning: true });

  expect(host.querySelector('picture')).toBeNull();
  const privacy = host.querySelector('[data-testid="permissions-privacy"]')!;

  expect([...privacy.querySelectorAll('h3')].map((node) => node.textContent)).toEqual([
    '语音识别音频不发送到我们的服务器',
    '数据不用于模型训练',
    '历史只保存在设备上',
  ]);
  expect(privacy.querySelector('li p')?.textContent).toBe(
    '用于语音识别的录音从你的设备直接发送给语音识别服务商。',
  );
  // No demo image for non-MacOS; only background image in the right column.
  await render(
    { accessibility: false, microphone: 'not-determined', keyMonitorRunning: false },
    'win32',
  );

  expect(host.querySelector('picture')).toBeNull();
});

it('说明图标展开的辅助功能用途覆盖读与写，不只承诺写', async () => {
  await render({ accessibility: false, microphone: 'not-determined', keyMonitorRunning: false });

  expect(card('accessibility').textContent).toContain('用于读取口述上下文并输入文字');
  expect(host.querySelector('[data-testid="permission-accessibility-help"]')).toBeNull();
  await act(async () =>
    card('accessibility').querySelector<HTMLButtonElement>('button[aria-expanded]')!.click(),
  );
  const help = host.querySelector('[data-testid="permission-accessibility-help"]')!.textContent!;
  for (const claim of ['语音快捷键', '读一次选区', '当前窗口、网页与输入框', '写进输入框', '学词'])
    expect(help).toContain(claim);
});

it('macOS 辅助功能说明提供手动修复入口，状态仍由系统授权决定', async () => {
  const denied: PermissionState = {
    accessibility: false,
    microphone: 'granted',
    keyMonitorRunning: false,
  };
  await render(denied);
  await act(async () =>
    card('accessibility').querySelector<HTMLButtonElement>('button[aria-expanded]')!.click(),
  );
  const repair = () =>
    host.querySelector<HTMLButtonElement>('[data-testid="permission-accessibility-repair"]');
  expect(repair()?.textContent).toBe('修复辅助功能授权');
  expect(repairAccessibility).not.toHaveBeenCalled();

  await act(async () => repair()!.click());

  expect(repairAccessibility).toHaveBeenCalledOnce();
  expect(continueButton().disabled).toBe(true);
  await render(denied, 'win32');
  expect(repair()).toBeNull();
  await render({ ...denied, accessibility: true, keyMonitorRunning: true });
  expect(repair()).toBeNull();
  expect(continueButton().disabled).toBe(false);
});

it('麦克风曾拒绝时给出系统设置入口，授权撤销后重新阻止继续', async () => {
  await render({ accessibility: true, microphone: 'denied', keyMonitorRunning: true });

  expect(host.querySelector('[data-testid="permission-microphone-request"]')?.textContent).toBe(
    '打开系统设置',
  );

  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="permission-microphone-request"]')!.click(),
  );

  expect(openSettings).toHaveBeenCalledWith('microphone');
  expect(continueButton().disabled).toBe(true);

  await render({ accessibility: true, microphone: 'granted', keyMonitorRunning: true });

  expect(continueButton().disabled).toBe(false);

  await render({ accessibility: false, microphone: 'granted', keyMonitorRunning: false });

  expect(continueButton().disabled).toBe(true);
});

it('keeps the accessibility permission request on Windows', async () => {
  await render(
    { accessibility: false, microphone: 'not-determined', keyMonitorRunning: false },
    'win32',
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[data-testid="permission-accessibility-request"]')!
      .click(),
  );

  expect(requestAccessibility).toHaveBeenCalledOnce();
  expect(openSettings).not.toHaveBeenCalled();
});
