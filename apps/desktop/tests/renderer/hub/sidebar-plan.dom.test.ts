// @vitest-environment jsdom

import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { SidebarPlanBadge, SidebarQuota } from '../../../src/renderer/hub/sidebar-quota.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { AuthState, DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

/**
 * Sidebar Packages and Quotas: The package name appears only next to the logo.
 * The quota card only displays the limited quota, and does not appear when the limit is unlimited (Pro).
 */
let root: Root;
let host: HTMLDivElement;
let auth: AuthState;

const USER = {
  id: '6e2e0000-0000-4000-8000-000000000003',
  email: 'dev@df.test',
  createdAt: '2026-01-01T00:00:00Z',
};
const quota = (limit: number | null) => ({
  wordsUsedThisPeriod: 6,
  wordsLimitPerPeriod: limit,
  periodEndsAt: '2026-10-05T00:00:00Z',
  noticeLevel: 'none' as const,
});

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const settings = defaultSettingsView('darwin', 'zh-CN');
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    auth: { getState: async () => auth, onStateChanged: () => () => undefined },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
  __resetDocumentLocalizationForTests();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false;
});

async function render(state: AuthState): Promise<void> {
  auth = state;
  await act(async () => {
    root.render(
      createElement(
        Fragment,
        null,
        createElement(SidebarPlanBadge, { auth }),
        createElement(SidebarQuota, { auth }),
      ),
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it('Free：字标旁是中性软徽标 Free，额度卡显示用量与升级，不再重复套餐名', async () => {
  await render({
    user: USER,
    signedIn: true,
    preferences: null,
    stats: null,
    quota: quota(50_000),
    entitlement: { source: 'free' },
  });

  expect(host.querySelector('[data-plan="free"]')?.textContent).toBe('Free');
  expect(host.querySelector('[data-plan="pro"]')).toBeNull();
  const card = host.querySelector('[data-testid="sidebar-quota"]');

  expect(card?.textContent).toContain('50,000');
  expect(card?.querySelector('button')).not.toBeNull();
  expect(card?.textContent).not.toContain('Free');
});

it('Pro 不限量：字标旁是强调软徽标 Pro，额度卡整块不出现', async () => {
  await render({
    user: USER,
    signedIn: true,
    preferences: null,
    stats: null,
    quota: quota(null),
    quotaBackupEnabled: true,
    entitlement: { source: 'pro' },
  });

  expect(host.querySelector('[data-plan="pro"]')?.textContent).toBe('Pro');
  expect(host.querySelector('[data-testid="sidebar-quota"]')).toBeNull();
});

it.each([
  [4, 'none', '4 / 5,000 字', '本周实时额度'],
  [5_200, 'exhausted', '5,000 / 5,000 字', '本周实时额度已用完'],
] as const)(
  'Free 实时用量 %i 使用当前额度和对应说明',
  async (used, noticeLevel, display, description) => {
    await render({
      user: USER,
      signedIn: true,
      preferences: null,
      stats: null,
      quotaBackupEnabled: true,
      entitlement: { source: 'free' },
      quota: { ...quota(5_000), wordsUsedThisPeriod: used, noticeLevel },
    });
    const card = host.querySelector('[data-testid="sidebar-quota"]');

    expect(card?.classList.contains('card')).toBe(false);
    expect(card?.querySelector('[role="meter"]')?.textContent).toBe(display);
    expect(card?.textContent).toContain(description);
    expect(card?.textContent).not.toContain('升级 Pro，享受不限字数的快速处理。');
    expect(
      Array.from(card?.querySelectorAll('button') ?? [], (button) => button.textContent),
    ).toContain('升级 Pro');
    expect(card?.querySelector('button[aria-label="了解额度"]')).not.toBeNull();
    expect(card?.textContent).not.toContain('下次重置时间');
    expect(card?.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe(
      String(Math.min(100, used / 50)),
    );
  },
);

it('点击信息图标直接显示额度说明，再次点击保持显示，Esc 关闭', async () => {
  await render({
    user: USER,
    signedIn: true,
    preferences: null,
    stats: null,
    quota: quota(5_000),
    quotaBackupEnabled: true,
    entitlement: { source: 'free' },
  });
  const info = host.querySelector<HTMLButtonElement>('button[aria-label="了解额度"]')!;

  expect(info.hasAttribute('aria-describedby')).toBe(false);
  await act(async () => {
    info.click();
  });
  const descriptionId = info.getAttribute('aria-describedby');

  expect(descriptionId).toBeTruthy();
  expect(document.getElementById(descriptionId!)?.textContent).toContain(
    '升级 Pro，享受不限字数的快速处理。',
  );
  expect(document.getElementById(descriptionId!)?.textContent).toContain('下次重置时间');
  expect(document.getElementById(descriptionId!)?.textContent).toContain(
    '口述、翻译和指令每周共用 5,000 字。',
  );

  await act(async () => {
    info.click();
  });

  expect(info.getAttribute('aria-describedby')).toBe(descriptionId);

  await act(async () => {
    info.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  expect(info.hasAttribute('aria-describedby')).toBe(false);
});

it('没有额度快照：不猜套餐，徽标与额度卡都不出现', async () => {
  await render({
    user: USER,
    signedIn: true,
    preferences: null,
    stats: null,
    quota: null,
    entitlement: null,
  });

  expect(host.textContent).toBe('');
});
