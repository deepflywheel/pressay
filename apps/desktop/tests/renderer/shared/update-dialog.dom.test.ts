// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StartupAdmissionGate } from '../../../src/renderer/shared/admission-gate.js';
import { UpdateDialog } from '../../../src/renderer/shared/update-dialog.js';
import type { AdmissionState, DesktopBridge } from '../../../src/shared/ipc-contract.js';
import type { UpdateState } from '../../../src/shared/desktop-status.js';

vi.mock('../../../src/renderer/shared/i18n.js', () => ({
  useDesktopLocalization: () => ({ t: (key: string) => key }),
}));

const setDialogOpen = vi.fn(async (_open: boolean) => state);
const check = vi.fn(async () => state);
const install = vi.fn(async () => undefined);
const onClose = vi.fn();
const state: UpdateState = {
  status: 'downloading',
  currentVersion: '1.2.1',
  latestVersion: '1.3.1',
  percent: 40,
  message: null,
};
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'pressay', {
    configurable: true,
    value: {
      app: { getPlatform: () => 'darwin' },
      updates: { setDialogOpen, check, install },
    } as unknown as DesktopBridge,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
});
const render = async (open: boolean, update = state) => {
  await act(async () => root.render(createElement(UpdateDialog, { open, state: update, onClose })));
};

it('[pressay-rf-2026-11-06] 打开检查、状态重绘不重复检查，取消只关闭弹窗', async () => {
  await render(false);

  expect(setDialogOpen).not.toHaveBeenCalled();

  await render(true);

  expect(setDialogOpen).toHaveBeenCalledExactlyOnceWith(true);

  await render(true, { ...state, percent: 70 });

  expect(setDialogOpen).toHaveBeenCalledOnce();
  const cancel = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === '取消',
  )!;
  await act(async () => cancel.click());

  expect(onClose).toHaveBeenCalledOnce();
  expect(check).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();

  await render(false);

  expect(setDialogOpen).toHaveBeenLastCalledWith(false);

  await render(true);

  expect(setDialogOpen.mock.calls.map(([open]) => open)).toEqual([true, false, true]);
});

it('弹窗卸载释放静默检查抑制', async () => {
  await render(true);
  act(() => root.unmount());

  expect(setDialogOpen).toHaveBeenLastCalledWith(false);
  root = createRoot(host);
});

it('启动窗口受版本限制时，更新按钮和系统菜单均可打开更新弹窗，关闭后仍阻断业务', async () => {
  const admission: AdmissionState = {
    dismissedVersion: null,
    policy: {
      minimumVersion: '1.3.0',
      recommendedVersion: '1.3.1',
      downloadUrl: 'https://pressay.ai/en/download/',
      status: 'unsupported',
    },
  };
  let requestRoute: (route: string) => void;
  Object.assign(window.pressay!, {
    admission: { get: async () => admission, onChanged: () => () => undefined },
    updates: {
      ...window.pressay!.updates,
      get: async () => state,
      onChanged: () => () => undefined,
      checkSilently: vi.fn(async () => undefined),
    },
    windows: {
      onHubRouteRequested: (listener: typeof requestRoute) => {
        requestRoute = listener;
        return () => undefined;
      },
    },
  });

  const button = (label: string) =>
    [...document.querySelectorAll('button')].find((element) => element.textContent === label)!;

  await act(async () => {
    root.render(createElement(StartupAdmissionGate, { children: '登录或引导内容' }));
  });
  expect(host.textContent).not.toContain('登录或引导内容');

  await act(async () => button('admission.blocked_update').click());
  expect(setDialogOpen).toHaveBeenCalledExactlyOnceWith(true);
  await act(async () => button('取消').click());
  expect(setDialogOpen).toHaveBeenLastCalledWith(false);

  await act(async () => requestRoute('/check-update'));
  expect(setDialogOpen).toHaveBeenLastCalledWith(true);
  await act(async () => button('取消').click());

  expect(setDialogOpen.mock.calls.map(([open]) => open)).toEqual([true, false, true, false]);
  expect(host.textContent).toContain('admission.blocked_title');
  expect(host.textContent).not.toContain('登录或引导内容');
});
