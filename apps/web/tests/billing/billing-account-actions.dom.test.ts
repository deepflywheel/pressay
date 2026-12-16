// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BillingAccountActions } from '../../src/react/billing-account-actions';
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
  expect(emailInput()).toBeNull();
}
async function toCode() {
  await confirmEmail();
  await click(button(copy.sendCode));
  await type(codeInput(), '123456');
  await click(button('Verify'));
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
  vi.spyOn(billingApi, 'deletionAuth').mockImplementation(async (b) =>
    b.action === 'options'
      ? { kind: 'options', methods: ['email_otp'], current: 'email_otp' }
      : { kind: 'verified', proof: 'proof' },
  );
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

  expect(emailInput()).toBeNull();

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
it('删除要求六位数字验证码和最终确认，失败后保留凭证并允许重试', async () => {
  vi.mocked(billingApi.deleteAccount).mockRejectedValueOnce(new Error('offline'));
  await open('deleteAccount');

  expect(emailInput()).toBeNull();
  await confirmEmail();
  await click(button(copy.sendCode));

  expect(billingApi.challenge).toHaveBeenCalledWith(
    'owner@example.com',
    'en-US',
    expect.any(AbortSignal),
  );
  expect(emailInput()).toBeNull();
  for (const value of ['12345', 'abcdef']) {
    await type(codeInput(), value);
    expect(button('Verify').disabled).toBe(true);
  }
  await type(codeInput(), '123456');
  await click(button('Verify'));
  expect(billingApi.deleteAccount).not.toHaveBeenCalled();
  await click(button('Permanently delete account'));

  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(copy.deleteFailed);
  expect(codeInput()).toBeNull();
  expect(replace).not.toHaveBeenCalled();

  await click(button('Permanently delete account'));

  expect(billingApi.deleteAccount).toHaveBeenLastCalledWith(
    { proof: 'proof' },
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
    await click(button(kind === 'challenge' ? copy.sendCode : 'Permanently delete account'));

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
          ? 'Permanently delete account'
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
            ? 'Permanently delete account'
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

  expect(emailInput()).toBeNull();

  await click(button(copy.sendCode));

  expect(codeInput()).not.toBeNull();
});

it('官网 OAuth 回跳只恢复同账户的复验，清掉 verifier 后仍需点击永久删除', async () => {
  const flow = 'f'.repeat(43),
    ticket = 't'.repeat(43),
    verifier = 'v'.repeat(43);
  window.location.hash = '#oauth_flow=' + flow + '&oauth_ticket=' + ticket;
  sessionStorage.setItem(
    'pressay.deletion',
    JSON.stringify({ flow, verifier, id: 'owner@example.com', expires: Date.now() + 60000 }),
  );
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
  expect(sessionStorage.getItem('pressay.deletion')).toBeNull();
  expect(billingApi.deletionAuth).toHaveBeenCalledWith(
    { action: 'exchange', ticket, verifier },
    expect.any(AbortSignal),
  );
  expect(billingApi.deleteAccount).not.toHaveBeenCalled();
  await click(button('Permanently delete account'));
  expect(billingApi.deleteAccount).toHaveBeenCalledWith(
    { proof: 'proof' },
    expect.any(AbortSignal),
  );
});

const linked = () =>
  vi.mocked(billingApi.deletionAuth).mockResolvedValueOnce({
    kind: 'options',
    current: 'google',
    methods: ['google', 'apple', 'email_otp'],
  });
const rejected = (reauth: boolean) =>
  reauth ? new BillingError('reauth', 401) : new Error('offline');
it('默认 Google，可切换至邮箱再返回，并通过 Apple 在同一标签页授权', async () => {
  const assign = vi.fn();
  window.location.assign = assign;
  const url = 'https://appleid.apple.com/auth/authorize?state=test';
  linked().mockResolvedValueOnce({ kind: 'start', authorizationUrl: url });
  await open('deleteAccount');
  expect(button('Verify with Google')).toBeDefined();
  await click(button('Use another method'));
  await click(button(copy.sendCode));
  await click(button('Back'));
  expect(codeInput()).toBeNull();
  await click(button('Back'));
  await click(button('Use another method'));
  await click(button('Verify with Apple'));
  await settle();
  const saved = JSON.parse(sessionStorage.getItem('pressay.deletion')!);
  expect(saved).toMatchObject({ id: 'owner@example.com', verifier: expect.any(String) });
  expect(billingApi.deletionAuth).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: 'start',
      provider: 'apple',
      flowId: saved.flow,
      codeChallenge: expect.any(String),
    }),
    expect.any(AbortSignal),
  );
  expect(assign).toHaveBeenCalledWith(url);
  sessionStorage.removeItem('pressay.deletion');
});
it.each(['options', 'start', 'exchange'] as const)(
  '%s 网络故障可取消，会话失效返回登录',
  async (action) => {
    for (const reauth of [false, true]) {
      const api = vi.mocked(billingApi.deletionAuth);
      if (action === 'start') linked();
      api.mockRejectedValueOnce(rejected(reauth));
      if (action === 'exchange') await callback();
      else {
        await open('deleteAccount');
        if (action === 'start') await click(button('Verify with Google'));
      }
      await settle();
      if (reauth) expect(replace).toHaveBeenCalled();
      else expect(dialog().textContent).toContain('Verification failed');
      await mounted!.unmount();
      mounted = undefined;
    }
  },
);

async function callback(mode = 'ok') {
  const flow = 'f'.repeat(43);
  window.location.hash =
    '#oauth_flow=' +
    flow +
    (mode === 'cancel' ? '&oauth_error=cancelled' : '&oauth_ticket=' + 't'.repeat(43));
  sessionStorage.setItem(
    'pressay.deletion',
    mode === 'corrupt'
      ? '{'
      : JSON.stringify({
          flow,
          id: mode === 'other' ? 'other' : 'owner@example.com',
          verifier: 'v'.repeat(43),
          expires: mode === 'expired' ? 0 : Date.now() + 60000,
        }),
  );
  mounted = await mount(BillingPage, { locale: 'en-US', copy, mode: 'billing' });
  await settle();
}
it.each(['corrupt', 'expired', 'cancel', 'other', 'mismatch'])(
  '拒绝未通过的复验回跳 %s',
  async (mode) => {
    if (mode === 'mismatch')
      vi.mocked(billingApi.deletionAuth).mockResolvedValueOnce({ kind: 'mismatch' });
    await callback(mode);
    if (mode === 'other') expect(dialog()).toBeNull();
    else
      expect(dialog().textContent).toContain(
        mode === 'mismatch' ? 'Account mismatch' : 'Verification failed',
      );
    expect(billingApi.deleteAccount).not.toHaveBeenCalled();
    sessionStorage.removeItem('pressay.deletion');
  },
);
it('验证码错误清空输入，挑战失效回到选择方式', async () => {
  await open('deleteAccount');
  vi.mocked(billingApi.deletionAuth)
    .mockRejectedValueOnce(rejected(false))
    .mockRejectedValueOnce(new BillingError('restart_flow', 400));
  await toCode();
  expect(codeInput().value).toBe('');
  await type(codeInput(), '123456');
  await click(button('Verify'));
  expect(dialog().textContent).toContain('Verification expired');
  expect(codeInput()).toBeNull();
});
it('复验五分钟后删除凭证失效', async () => {
  await open('deleteAccount');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  await toCode();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300000);
  });
  expect(dialog().textContent).toContain('Verification expired');
  expect(button('Permanently delete account')).toBeUndefined();
});

it.each(['options', 'start', 'exchange', 'email'] as const)(
  '%s 请求中切换账户，旧响应和旧错误都不能影响新账户',
  async (action) => {
    for (const fail of [false, true]) {
      const pending = deferred<Awaited<ReturnType<typeof billingApi.deletionAuth>>>();
      vi.mocked(billingApi.session).mockResolvedValue(identity());
      const api = vi.mocked(billingApi.deletionAuth);
      if (action === 'start' || action === 'email') linked();
      api.mockReturnValueOnce(pending.promise);
      if (action === 'exchange') await callback();
      else {
        await open('deleteAccount');
        if (action === 'start') await click(button('Verify with Google'));
        if (action === 'email') {
          await click(button('Use another method'));
          await toCode();
        }
      }
      await settle();
      expect(api).toHaveBeenCalledWith(
        expect.objectContaining({ action }),
        expect.any(AbortSignal),
      );
      vi.mocked(billingApi.session).mockResolvedValue(identity('other@example.com'));
      await act(async () => {
        window.dispatchEvent(new Event('pressay:auth-changed'));
      });
      await settle();
      await act(async () => {
        if (fail) pending.reject(rejected(true));
        else pending.resolve({ kind: 'verified', proof: 'old' });
      });
      expect(dialog()).toBeNull();
      expect(replace).not.toHaveBeenCalled();
      expect(mounted!.container.textContent).toContain('other@example.com');
      await mounted!.unmount();
      mounted = undefined;
    }
  },
);

it('会话在按钮呈现后失效，不再发起 Google 或邮箱验证', async () => {
  const controller = new AbortController();
  const session = {
    id: 'owner',
    email: 'owner@example.com',
    account,
    catalog: { offers: [], termsVersion: '2026-11-02', refundPolicyVersion: '2026-11-02' },
    signal: controller.signal,
  };
  vi.mocked(billingApi.deletionAuth).mockResolvedValueOnce({
    kind: 'options',
    current: null,
    methods: ['google', 'email_otp'],
  });
  mounted = await mount(BillingAccountActions, { locale: 'en-US', copy, session, fail: vi.fn() });
  await click(button(copy.deleteAccount, mounted.container));
  controller.abort();
  await click(button('Verify with Google'));
  await click(button(copy.sendCode));
  expect(billingApi.deletionAuth).toHaveBeenCalledTimes(1);
  expect(billingApi.challenge).not.toHaveBeenCalled();
});
