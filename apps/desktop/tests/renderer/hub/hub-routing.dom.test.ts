// @vitest-environment jsdom

import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import type * as ReactDOMClient from 'react-dom/client';
import type * as SettingsDialogModule from '../../../src/renderer/hub/settings/dialog.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';

const mounted = vi.hoisted(() => ({ roots: [] as Root[] }));
const checkSilently = vi.fn(async () => undefined);
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactDOMClient>();
  return {
    ...actual,
    createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      const root = actual.createRoot(...args);
      mounted.roots.push(root);
      return root;
    },
  };
});
vi.mock('../../../src/renderer/shared/color-scheme.js', () => ({
  followSystemColorScheme: vi.fn(),
}));
vi.mock('../../../src/renderer/shared/i18n.js', () => ({
  useDesktopLocalization: () => ({ t: (key: string) => key, locale: 'zh-CN' }),
}));
const profile = vi.hoisted(() => ({ label: null as string | null }));
vi.mock('@runtime-profile-ui', () => ({ RuntimeProfileBadge: () => profile.label }));
vi.mock('../../../src/renderer/hub/pages/home-page.js', () => ({ HomePage: () => '首页内容' }));
vi.mock('../../../src/renderer/hub/pages/history/history-page.js', () => ({
  HistoryPage: ({ focusRecordingId }: { focusRecordingId?: string }) =>
    '历史内容' + (focusRecordingId ?? ''),
}));
vi.mock('../../../src/renderer/hub/pages/dictionary/dictionary-page.js', () => ({
  DictionaryPage: () => '词典内容',
}));
vi.mock('../../../src/renderer/shared/admission-gate.js', () => ({
  useAdmission: () => null,
  AdmissionBlockedOverlay: () => null,
}));
vi.mock('../../../src/renderer/hub/product-update-dialog.js', () => ({
  ProductUpdateDialog: () => null,
}));
vi.mock('../../../src/renderer/hub/sidebar-quota.js', () => ({
  SidebarPlanBadge: () => createElement('span', { 'data-plan': 'free' }, 'Free'),
  SidebarQuota: () => null,
}));
// The partition parsing retains the actual implementation; only the configuration settings are isolated, and the routing and pop-up status at the entry point are verified.
vi.mock('../../../src/renderer/hub/settings/dialog.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SettingsDialogModule>();
  return {
    ...actual,
    SettingsDialog: ({ section, onClose }: { section: string | null; onClose(): void }) =>
      section
        ? createElement('button', { 'data-testid': 'settings-dialog', onClick: onClose }, section)
        : null,
  };
});

let requestRoute: (route: string) => void;
let host: HTMLDivElement;
beforeEach(async () => {
  checkSilently.mockClear();
  vi.resetModules();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  host.id = 'root';
  document.body.append(host);
  Object.defineProperty(window, 'pressay', {
    configurable: true,
    value: {
      app: { getPlatform: () => 'darwin', getVersion: async () => '1.2.1' },
      settings: { get: async () => ({ preferences: { onboardingCompleted: false } }) },
      updates: {
        checkSilently,
        get: async () => ({ status: 'idle' }),
        onChanged: () => () => undefined,
      },
      auth: {
        getState: async () => ({ signedIn: false, user: null }),
        onStateChanged: () => () => undefined,
      },
      windows: {
        onEditableFocusProbeRequested: () => () => undefined,
        onHubRouteRequested: (listener: typeof requestRoute) => {
          requestRoute = listener;
          return () => undefined;
        },
      },
    } as unknown as DesktopBridge,
  });
  await act(async () => {
    await import('../../../src/renderer/hub/main.js');
  });
});
afterEach(() => {
  act(() => {
    for (const root of mounted.roots.splice(0)) root.unmount();
  });
  profile.label = null;
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
});
const main = () => host.querySelector('[data-testid="hub-main"]')!;
const dialog = () => document.querySelector('[data-testid="settings-dialog"]');

it('正式版侧栏在品牌旁仅显示套餐，开发版将环境标识单独放在右上角', () => {
  const nav = host.querySelector('nav')!;
  const plan = nav.querySelector('[data-plan]')!;
  expect(
    plan.previousElementSibling?.querySelector('[data-brand="wordmark"][aria-label="Pressay"]'),
  ).toBeTruthy();
  expect(nav.querySelector('.absolute')?.textContent).toBe('');

  profile.label = 'DEV';
  act(() => requestRoute('/history'));
  expect(nav.querySelector('.absolute')?.textContent).toBe('DEV');
  expect(plan.parentElement?.textContent).toBe('Free');
});

it('[pressay-rf-2026-11-06] 主界面挂载与每次恢复焦点检查，普通路由切换不重查', () => {
  expect(checkSilently).toHaveBeenCalled();
  checkSilently.mockClear();
  act(() => requestRoute('/history'));

  expect(checkSilently).not.toHaveBeenCalled();
  act(() => window.dispatchEvent(new Event('focus')));
  act(() => window.dispatchEvent(new Event('focus')));

  expect(checkSilently).toHaveBeenCalledTimes(2);
  act(() => {
    for (const root of mounted.roots.splice(0)) root.unmount();
  });
  window.dispatchEvent(new Event('focus'));

  expect(checkSilently).toHaveBeenCalledTimes(2);
});

it.each([
  ['/home', '首页内容'],
  ['/history', '历史内容'],
  ['/dictionary', '词典内容'],
])('有效路由 %s 显示对应页面', (route, content) => {
  act(() => requestRoute(route));

  expect(main().textContent).toBe(content);
  expect(dialog()).toBeNull();
});

it.each(['settings', '/unknown', '', '/home/unknown', '/settings-invalid'])(
  '[pressay-rf-2026-11-03-2] 无效路由 %j 从其他页面回退首页',
  (route) => {
    act(() => requestRoute('/history'));

    expect(main().textContent).toBe('历史内容');
    act(() => requestRoute(route));

    expect(main().textContent).toBe('首页内容');
    expect(dialog()).toBeNull();
  },
);

it.each([
  ['/settings', 'general'],
  ['/settings/account', 'account'],
  ['/settings/unknown', 'general'],
])('设置路由 %s 打开 %s 分区，关闭后保留原页面', (route, section) => {
  act(() => requestRoute('/dictionary'));
  act(() => requestRoute(route));

  expect(dialog()?.textContent).toBe(section);
  expect(main().textContent).toBe('词典内容');
  act(() => (dialog() as HTMLButtonElement).click());

  expect(dialog()).toBeNull();
  expect(main().textContent).toBe('词典内容');
});

it('查看录音路由保留 UUID 并进入历史，不误回首页或触发自动恢复', () => {
  const id = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
  act(() => requestRoute('/history?recording=' + id));

  expect(main().textContent).toBe('历史内容' + id);
  act(() => requestRoute('/history'));

  expect(main().textContent).toBe('历史内容');
});
