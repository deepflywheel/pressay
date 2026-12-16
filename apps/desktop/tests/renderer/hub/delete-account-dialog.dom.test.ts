// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AccountCleanupNotice } from '../../../src/renderer/shared/account-cleanup-notice.js';
import { DeleteAccountDialog } from '../../../src/renderer/hub/settings/delete-account-dialog.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

const ACCOUNT_EMAIL = 'Someone@Pressay.ai';
const requestDeletionCode = vi.fn();
const deleteAccount = vi.fn();
const getLocalCleanup = vi.fn();
const retryLocalCleanup = vi.fn();
const openExternal = vi.fn();
const onClose = vi.fn();

let root: Root;
let host: HTMLDivElement;
// The delete confirmation is a md-sized HeroUI Modal, which is linked to the body using React Aria, and is not within the host node.
const dialog = () =>
  document.body.querySelector<HTMLElement>('[data-testid="delete-account-dialog"]')!;
const button = (name: string) =>
  [...dialog().querySelectorAll('button')].find((item) => item.textContent === name)!;
const input = () => dialog().querySelector('input')!;

beforeEach(async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  requestDeletionCode.mockResolvedValue({ ok: true, resendAfterSeconds: 60 });
  const settings = defaultSettingsView('darwin', 'zh-CN');
  const bridge = {
    app: { getPlatform: () => 'darwin', openExternal },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    auth: {
      deletionAuth: async (method: string, code: string) =>
        method === 'options'
          ? { kind: 'options', methods: ['apple', 'email_otp'], current: 'apple' }
          : code === '000000'
            ? null
            : { kind: 'verified', proof: 'handle' },
      requestDeletionCode,
      deleteAccount,
      getLocalCleanup,
      retryLocalCleanup,
      onLocalCleanupChanged: () => () => undefined,
    },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(DeleteAccountDialog, { accountEmail: ACCOUNT_EMAIL, onClose }));
  });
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

async function press(label: string) {
  await act(async () => {
    await userEvent.click(button(label));
  });
}
it('桌面弹窗默认仅展示本次 Apple 登录，复验后必须明确确认才删除', async () => {
  expect(dialog().className).toContain('modal__dialog--md');
  expect(dialog().textContent).toContain(ACCOUNT_EMAIL);
  expect(button('发送验证码')).toBeUndefined();
  await press('使用 Apple 验证');
  expect(deleteAccount).not.toHaveBeenCalled();
  expect(button('永久删除账户').classList.contains('button--danger')).toBe(true);
  deleteAccount.mockReturnValueOnce(new Promise(() => undefined));
  await press('永久删除账户');
  expect(deleteAccount).toHaveBeenCalledWith('handle');
  expect(button('取消').disabled).toBe(true);
  expect(button('永久删除账户').getAttribute('data-pending')).toBe('true');
});
it('切换到邮箱不需要手输邮箱，错码不能删除，正确码仍需确认且发码受冷却约束', async () => {
  await press('使用其他方式验证');
  await press('发送验证码');
  expect(button('60 秒后可重发').disabled).toBe(true);
  expect(button('验证').disabled).toBe(true);
  await act(async () => {
    await userEvent.type(input(), '000000{Enter}');
  });
  expect(input().value).toBe('');
  expect(dialog().querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => {
    await userEvent.type(input(), '12a3456');
  });
  expect(input().value).toBe('123456');
  await press('验证');
  expect(deleteAccount).not.toHaveBeenCalled();
  expect(button('永久删除账户')).toBeDefined();
});
it('取消关闭窗口且不触发任何删号请求', async () => {
  await act(async () => {
    await userEvent.click(button('取消'));
  });

  expect(onClose).toHaveBeenCalledTimes(1);
  expect(requestDeletionCode).not.toHaveBeenCalled();
  expect(deleteAccount).not.toHaveBeenCalled();
});

it('删号确认说明立即停服、商店须另行取消、不会自动退款并保留法定财务资料', async () => {
  await press('使用 Apple 验证');
  expect(dialog().textContent).toContain('删除账户会立即结束服务，不会自动退款');
  expect(dialog().textContent).toContain(
    'Apple 或 Google Play 订阅须在原商店取消，否则可能继续扣款',
  );
  expect(dialog().textContent).toContain('账单与订阅');
  expect(dialog().textContent).toContain('依法需要保留的财务记录');
});

it('删号前可打开当前语言账单以管理原渠道，不提交删除或验证码', async () => {
  await press('使用 Apple 验证');
  await act(async () => {
    await userEvent.click(button('账单与订阅'));
  });

  expect(openExternal).toHaveBeenCalledWith(
    expect.stringContaining('/zh-hans/billing-subscription/'),
  );
  expect(deleteAccount).not.toHaveBeenCalled();
  expect(requestDeletionCode).not.toHaveBeenCalled();
});

it('本机清理未确认时显示重试，清理确认后移除提示', async () => {
  getLocalCleanup.mockResolvedValue('pending');
  retryLocalCleanup.mockResolvedValueOnce('pending').mockResolvedValueOnce('clear');
  await act(async () => {
    root.render(createElement(AccountCleanupNotice));
  });

  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    '账号已注销。此设备上的部分数据尚未清除',
  );
  const retryButton = host.querySelector('button')!;

  expect(retryButton.textContent).toBe('重试清理');

  await act(async () => {
    await userEvent.click(retryButton);
  });

  expect(host.querySelector('[role="alert"]')).not.toBeNull();

  await act(async () => {
    await userEvent.click(retryButton);
  });

  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(retryLocalCleanup).toHaveBeenCalledTimes(2);
  expect(deleteAccount).not.toHaveBeenCalled();
});
