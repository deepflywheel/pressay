// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GetBillingAccountResponse } from '@pressay/contracts';
import { BILLING_COPY, type BillingCopy } from '../../src/content/billing';
import { billingApi, BillingError } from '../../src/lib/billing';
import BillingPage from '../../src/react/billing';
import { act, click, mount, settle, type Mounted } from '../support/react-dom';

const copy = Object.fromEntries(
  Object.entries(BILLING_COPY).map(([key, value]) => [key, value['en-US']]),
) as BillingCopy;
const identity = (email = 'owner@example.com') => ({
  user: { id: email, email, createdAt: '2026-01-01T00:00:00Z' },
  entitlement: { source: 'free' as const },
});
const account: GetBillingAccountResponse = {
  entitlement: { source: 'free', paidThrough: null },
  subscription: null,
  purchasableOfferIds: [],
  switchableOfferIds: [],
  actions: [],
  availability: 'available',
};
const challenge = { challengeToken: 'test-challenge', resendAfterSeconds: 0 };
let mounted: Mounted | undefined;
let replace: ReturnType<typeof vi.fn>;
const dialog = () => document.querySelector('[role="alertdialog"]')!;
const button = (label: string, root: ParentNode = dialog()) =>
  [...root.querySelectorAll('button')].find((item) => item.textContent?.startsWith(label))!;
const emailInput = () => dialog().querySelector<HTMLInputElement>('input[type="email"]')!;
const codeInput = () => dialog().querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function open(kind: 'signOut' | 'deleteAccount') {
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  await click(button(copy[kind], mounted.container));
}
async function confirmEmail() {
  await type(emailInput(), ' OWNER@example.com ');
}
async function toCode() {
  await confirmEmail();
  await click(button(copy.sendCode));
  await type(codeInput(), '123456');
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  return {
    promise: new Promise<T>((yes, no) => {
      resolve = yes;
      reject = no;
    }),
    resolve,
    reject,
  };
}
beforeEach(() => {
  replace = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...window.location,
      pathname: '/en/billing-subscription/',
      search: '',
      hash: '',
      replace,
    },
  });
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.spyOn(billingApi, 'session').mockResolvedValue(identity());
  vi.spyOn(billingApi, 'account').mockResolvedValue(account);
  vi.spyOn(billingApi, 'offers').mockResolvedValue({
    offers: [],
    termsVersion: '2026-11-02',
    refundPolicyVersion: '2026-11-02',
  });
  vi.spyOn(billingApi, 'challenge').mockResolvedValue(challenge);
  vi.spyOn(billingApi, 'deleteAccount').mockResolvedValue(null);
  vi.spyOn(billingApi, 'signOut').mockResolvedValue(null);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('取消与 Escape 关闭确认，不发送登出或删除请求，重开清空邮箱', async () => {
  await open('deleteAccount');
  await confirmEmail();
  await click(button(copy.dismiss));

  expect(dialog()).toBeNull();

  await click(button(copy.deleteAccount, mounted!.container));

  expect(emailInput().value).toBe('');

  await act(async () => {
    dialog().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }),
    );
  });

  expect(dialog()).toBeNull();
  expect(billingApi.deleteAccount).not.toHaveBeenCalled();
  expect(billingApi.signOut).not.toHaveBeenCalled();
});
it.each([
  { scenario: '登出成功', reauth: false },
  { scenario: '登出返回会话失效', reauth: true },
])('登出成功或会话已失效均通知其他标签并返回首页（$scenario）', async ({ reauth }) => {
  const postMessage = vi.fn();
  const close = vi.fn();
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      addEventListener = vi.fn();
      postMessage = postMessage;
      close = close;
    },
  );
  if (reauth) vi.mocked(billingApi.signOut).mockRejectedValue(new BillingError('reauth', 401));
  await open('signOut');
  await click(button(copy.signOut));

  expect(billingApi.signOut).toHaveBeenCalledWith(expect.any(AbortSignal));
  expect(postMessage).toHaveBeenCalledWith('changed');
  expect(close).toHaveBeenCalled();
  expect(replace).toHaveBeenCalledWith('/en/');
});
it('登出网络失败保留当前账户，确认重试成功后才导航', async () => {
  vi.mocked(billingApi.signOut).mockRejectedValueOnce(new Error('offline'));
  await open('signOut');
  await click(button(copy.signOut));

  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(copy.failed);
  expect(mounted!.container.textContent).toContain('owner@example.com');
  expect(replace).not.toHaveBeenCalled();

  await click(button(copy.signOut));

  expect(replace).toHaveBeenCalledWith('/en/');
});
it('删除要求匹配邮箱和六位数字验证码，失败后保留挑战并允许重试', async () => {
  vi.mocked(billingApi.deleteAccount).mockRejectedValueOnce(new Error('offline'));
  await open('deleteAccount');

  expect(button(copy.sendCode).disabled).toBe(true);
  expect(button(copy.deleteAccount).disabled).toBe(true);

  await type(emailInput(), 'wrong@example.com');

  expect(button(copy.sendCode).disabled).toBe(true);
  await confirmEmail();
  await click(button(copy.sendCode));

  expect(billingApi.challenge).toHaveBeenCalledWith(
    'owner@example.com',
    'en-US',
    expect.any(AbortSignal),
  );
  expect(emailInput().disabled).toBe(true);
  for (const value of ['12345', 'abcdef']) {
    await type(codeInput(), value);
    expect(button(copy.deleteAccount).disabled).toBe(true);
  }
  await type(codeInput(), '123456');
  await click(button(copy.deleteAccount));

  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(copy.deleteFailed);
  expect(codeInput().value).toBe('123456');
  expect(replace).not.toHaveBeenCalled();

  await click(button(copy.deleteAccount));

  expect(billingApi.deleteAccount).toHaveBeenLastCalledWith(
    { challengeToken: challenge.challengeToken, emailOtpCode: '123456' },
    expect.any(AbortSignal),
  );
  expect(replace).toHaveBeenCalledWith('/en/');
});
it('发码错误可重试，重发冷却到期后可重新申请且清空旧验证码', async () => {
  vi.mocked(billingApi.challenge)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ ...challenge, resendAfterSeconds: 1 });
  await open('deleteAccount');
  await confirmEmail();
  await click(button(copy.sendCode));

  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(copy.failed);
  expect(codeInput()).toBeNull();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  await click(button(copy.sendCode));
  await type(codeInput(), '123456');

  expect(button(copy.sendCode).disabled).toBe(true);
  expect(button(copy.sendCode).textContent).toContain('(1)');

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });

  expect(button(copy.sendCode).disabled).toBe(false);

  await click(button(copy.sendCode));

  expect(codeInput().value).toBe('');
  expect(billingApi.challenge).toHaveBeenCalledTimes(3);
});
it.each(['challenge', 'deleteAccount'] as const)(
  '%s发现会话失效时清空确认并回到当前任务登录',
  async (kind) => {
    await open('deleteAccount');
    if (kind === 'deleteAccount') await toCode();
    else await confirmEmail();
    vi.mocked(billingApi[kind]).mockRejectedValue(new BillingError('reauth', 401));
    await click(button(kind === 'challenge' ? copy.sendCode : copy.deleteAccount));

    expect(dialog()).toBeNull();
    expect(mounted!.container.textContent).not.toContain('owner@example.com');
    expect(replace).toHaveBeenCalledWith('/en/login/?next=%2Fen%2Fbilling-subscription%2F');
  },
);
it.each(['challenge', 'deleteAccount', 'signOut'] as const)(
  '%s在途时禁止重复提交和关闭，焦点重验后可继续当前确认',
  async (kind) => {
    await open(kind === 'signOut' ? 'signOut' : 'deleteAccount');
    if (kind === 'deleteAccount') await toCode();
    else if (kind === 'challenge') await confirmEmail();
    const pending = deferred<never>();
    vi.mocked(billingApi[kind]).mockReturnValueOnce(pending.promise);
    const label =
      kind === 'challenge'
        ? copy.sendCode
        : kind === 'deleteAccount'
          ? copy.deleteAccount
          : copy.signOut;
    await click(button(label));

    expect(button(copy.dismiss).disabled).toBe(true);

    await click(button(copy.dismiss));

    expect(dialog()).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle();

    expect(button(label).disabled).toBe(false);

    await act(async () => {
      pending.reject(new BillingError('reauth', 401));
    });

    expect(replace).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    await click(button(label));
    if (kind === 'challenge') expect(codeInput()).not.toBeNull();
    else expect(replace).toHaveBeenCalledWith('/en/');
  },
);
it.each(['challenge', 'deleteAccount', 'signOut'] as const)(
  '%s的旧账户成功响应在换号后不能导航或恢复确认',
  async (kind) => {
    await open(kind === 'signOut' ? 'signOut' : 'deleteAccount');
    if (kind === 'deleteAccount') await toCode();
    else if (kind === 'challenge') await confirmEmail();
    const pending = deferred<never>();
    vi.mocked(billingApi[kind]).mockReturnValueOnce(pending.promise);
    await click(
      button(
        kind === 'challenge'
          ? copy.sendCode
          : kind === 'deleteAccount'
            ? copy.deleteAccount
            : copy.signOut,
      ),
    );
    vi.mocked(billingApi.session).mockResolvedValue(identity('other@example.com'));
    await act(async () => {
      window.dispatchEvent(new Event('pressay:auth-changed'));
    });
    await settle();
    await act(async () => {
      pending.resolve((kind === 'challenge' ? challenge : null) as never);
    });

    expect(dialog()).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    expect(mounted!.container.textContent).toContain('other@example.com');
  },
);
it('焦点重验未完成时不使用已取消身份发验证码，同一身份返回后保留输入', async () => {
  await open('deleteAccount');
  await confirmEmail();
  const pending = deferred<ReturnType<typeof identity>>();
  vi.mocked(billingApi.session).mockReturnValueOnce(pending.promise);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await click(button(copy.sendCode));

  expect(billingApi.challenge).not.toHaveBeenCalled();

  await act(async () => {
    pending.resolve(identity());
  });

  expect(emailInput().value).toBe('OWNER@example.com');

  await click(button(copy.sendCode));

  expect(codeInput()).not.toBeNull();
});
