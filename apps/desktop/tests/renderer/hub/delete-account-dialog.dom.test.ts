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

/**
 * Double confirmation for account deletion: First, manually enter the account email, then enter the verification code sent to the account email (reusable login verification code).
 * The server-side mandatory verification is proven by the `me.delete-*` test cases of the server; it is proven that the interface does not skip steps or access unauthorized resources.
 */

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

it('是 md 尺寸的 HeroUI Modal 而不是整窗：页脚右对齐取消与 danger 主动作', () => {
  expect(dialog().className).toContain('modal__dialog--md');
  expect(dialog().closest('.modal__container')?.className).not.toContain('modal__container--full');
  const footer = dialog().querySelector('.modal__footer')!;
  const actions = [...footer.querySelectorAll('button')];

  expect(actions.map((item) => item.textContent)).toEqual(['取消', '发送验证码']);
  expect(actions[0]!.classList.contains('button--tertiary')).toBe(true);
  expect(actions[1]!.classList.contains('button--danger')).toBe(true);
  // The fields are placed on the surface of the pop-up window with a secondary gray background.
  expect(input().classList.contains('input--secondary')).toBe(true);
});

it('邮箱与账户邮箱一致前不能发码；比对忽略大小写与首尾空白', async () => {
  expect(dialog().querySelector('h2')?.textContent).toBe('永久删除账户？');
  expect(dialog().textContent).toContain(ACCOUNT_EMAIL);
  expect(document.activeElement).toBe(input());
  expect(button('发送验证码').disabled).toBe(true);

  await act(async () => {
    await userEvent.type(input(), 'someone@pressay.a{Enter}');
  });

  expect(button('发送验证码').disabled).toBe(true);
  expect(requestDeletionCode).not.toHaveBeenCalled();

  await act(async () => {
    await userEvent.type(input(), 'i  ');
  });

  expect(button('发送验证码').disabled).toBe(false);

  await act(async () => {
    await userEvent.click(button('发送验证码'));
  });

  expect(requestDeletionCode).toHaveBeenCalledTimes(1);
  expect(dialog().querySelector('h2')?.textContent).toBe('输入验证码');
});

it('输码确认：错码清空重输，正确码才调用删除；重发受冷却约束', async () => {
  await act(async () => {
    await userEvent.type(input(), `${ACCOUNT_EMAIL}{Enter}`);
  });

  expect(dialog().querySelector('h2')?.textContent).toBe('输入验证码');
  expect(button('永久删除').disabled).toBe(true);
  expect(button('60 秒后可重发').disabled).toBe(true);

  deleteAccount.mockResolvedValueOnce({ ok: false, message: { key: 'error.otp_invalid' } });
  await act(async () => {
    await userEvent.type(input(), '000000{Enter}');
  });

  expect(deleteAccount).toHaveBeenLastCalledWith('000000');
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('验证码不正确');
  expect(input().value).toBe('');

  // After success, the main process clears the screen and switches windows; the interface remains in the busy state and does not automatically switch.
  deleteAccount.mockReturnValueOnce(new Promise(() => undefined));
  await act(async () => {
    await userEvent.type(input(), '12a3456');
  });

  expect(input().value).toBe('123456');

  await act(async () => {
    await userEvent.click(button('永久删除'));
  });

  expect(deleteAccount).toHaveBeenLastCalledWith('123456');
  // Request in progress: The pending circle icon on the take button will remain active, and pressing it again will not result in a duplicate submission. The request will be canceled and the icon will disappear together with the close button in the top right corner.
  const pending = button('正在删除…');

  expect(pending.getAttribute('data-pending')).toBe('true');
  expect(pending.querySelector('.spinner')).not.toBeNull();

  await act(async () => {
    await userEvent.click(pending);
  });

  expect(deleteAccount).toHaveBeenCalledTimes(2);
  expect(button('取消').disabled).toBe(true);
  expect(dialog().querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!.disabled).toBe(
    true,
  );
});

it('取消关闭窗口且不触发任何删号请求', async () => {
  await act(async () => {
    await userEvent.click(button('取消'));
  });

  expect(onClose).toHaveBeenCalledTimes(1);
  expect(requestDeletionCode).not.toHaveBeenCalled();
  expect(deleteAccount).not.toHaveBeenCalled();
});

it('删号确认说明立即停服、商店须另行取消、不会自动退款并保留法定财务资料', () => {
  expect(dialog().textContent).toContain('删除账户会立即结束服务，不会自动退款');
  expect(dialog().textContent).toContain(
    'Apple 或 Google Play 订阅须在原商店取消，否则可能继续扣款',
  );
  expect(dialog().textContent).toContain('账单与订阅');
  expect(dialog().textContent).toContain('依法需要保留的财务记录');
});

it('删号前可打开当前语言账单以管理原渠道，不提交删除或验证码', async () => {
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
