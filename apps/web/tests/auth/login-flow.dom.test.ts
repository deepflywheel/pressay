// @vitest-environment jsdom
import { EMAIL_OTP_PURPOSE_HEADER } from '@pressay/contracts';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LEGAL_UPDATED } from '../../src/content/legal';
import { finishGoogleLogin, startGoogleLogin, startOAuthLogin } from '../../src/lib/google-login';
import LoginFlow, { type LoginFlowProps } from '../../src/react/login-flow';
import { click, mount, prerender, settle, type Mounted } from '../support/react-dom';

vi.mock('../../src/lib/google-login', () => ({
  startGoogleLogin: vi.fn(async () => {}),
  startOAuthLogin: vi.fn(async () => {}),
  finishGoogleLogin: vi.fn(async () => false),
}));

/**
 * Full process of logging in to the website:
 * Three entry points, email code generation, verification code login, error handling for actions based on contracts, cooldown, and the selected method on the App's first screen and backtracking after login.
 */
const props: LoginFlowProps = {
  locale: 'en-US',
  homePath: '/en/',
  termsHref: '/en/terms/',
  privacyHref: '/en/privacy/',
  challengeEndpoint: '/api/v1/browser/auth/email-otp/challenges',
  websiteSessionEndpoint: '/api/v1/auth/website-sessions',
  sessionStatusEndpoint: '/api/v1/auth/website-sessions/current',
  copy: {
    google: 'Continue with Google',
    apple: 'Continue with Apple',
    heading: 'Sign in to Pressay',
    or: 'or',
    googleFailed: 'Google failed',
    appleFailed: 'Apple failed',
    consent: 'By signing up',
    terms: 'Terms',
    and: 'and',
    privacy: 'Privacy',
    back: 'Back',
    emailLabel: 'Email',
    send: 'Send code',
    codeTitle: 'Enter your code',
    codeLabel: 'Code',
    verify: 'Sign in',
    change: 'Change email',
    resend: 'Resend',
    sent: 'We sent a code to {email}',
    expiry: 'The code expires in 10 minutes.',
    failed: 'Something went wrong',
    signingIn: 'Signing in…',
    countdown: '{label} ({seconds}s)',
    errors: {
      otp_invalid: 'That code is incorrect',
      otp_expired: 'That code expired',
      rate_limited: 'Too many attempts',
    },
  },
};

type Route = (init: RequestInit | undefined) => Response | Promise<Response>;
let mounted: Mounted | undefined;
let routes: Record<string, Route>;
let requests: Array<{ url: string; body: unknown; purpose: string | null }>;
let replace: ReturnType<typeof vi.fn>;

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
function at(url: string, search = '', hash = '') {
  replace = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...window.location,
      href: `https://pressay.ai${url}${search}${hash}`,
      pathname: url,
      search,
      hash,
      replace,
      assign: vi.fn(),
    },
  });
}

beforeEach(() => {
  requests = [];
  sessionStorage.clear();
  routes = { [props.sessionStatusEndpoint]: () => json(401, { code: 'unauthorized' }) };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        purpose: new Headers(init?.headers).get(EMAIL_OTP_PURPOSE_HEADER),
      });
      const route = routes[url];
      if (!route) throw new Error(`unexpected ${url}`);
      return route(init);
    }),
  );
  at('/en/login/');
  vi.mocked(startGoogleLogin).mockResolvedValue(undefined);
  vi.mocked(startOAuthLogin).mockResolvedValue(undefined);
  vi.mocked(finishGoogleLogin).mockResolvedValue(false);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.documentElement.removeAttribute('data-login-arrival');
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const hidden = (selector: string) => $(selector).hasAttribute('hidden');
const message = () => $('[data-message]').textContent;
const codeInput = () => $<HTMLInputElement>('[data-code]');
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function submit(selector: string) {
  await act(async () => {
    $<HTMLFormElement>(selector).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
  });
  await settle();
}
async function toCodeStep(resendAfterSeconds = 0) {
  routes[props.challengeEndpoint] = () =>
    json(200, { challengeToken: 'challenge-1', resendAfterSeconds });
  mounted = await mount(LoginFlow, props);
  await settle();
  await type($<HTMLInputElement>('[data-email]'), '  OWNER@EXAMPLE.COM  ');
  await submit('[data-email-form]');
}

describe('登录入口', () => {
  it('入口在流程就绪后才可点；未登录时焦点交给邮箱；同意小字链接当前语言的条款与隐私', async () => {
    // The first three entrances are disabled before activation: pressing them will not trigger any processing, and the interface will swallow the first click made under slow network conditions.
    const before = prerender(LoginFlow, props);
    for (const entry of ['google', 'apple', 'send'])
      expect(before.querySelector(`[data-${entry}]`)?.hasAttribute('disabled'), entry).toBe(true);
    mounted = await mount(LoginFlow, props);
    await settle();

    expect($<HTMLButtonElement>('[data-google]').disabled).toBe(false);
    expect($<HTMLButtonElement>('[data-apple]').disabled).toBe(false);
    expect($<HTMLButtonElement>('[data-send]').disabled).toBe(false);
    expect(document.activeElement).toBe($('[data-email]'));
    expect(
      [...document.querySelectorAll('[data-methods] a')].map((link) => link.getAttribute('href')),
    ).toEqual(['/en/terms/', '/en/privacy/']);
    expect(hidden('[data-methods]')).toBe(false);
    expect(hidden('[data-code-form]')).toBe(true);
  });

  it('会话检查晚于用户的第一下操作返回时，不抢焦点、不覆盖用户已发起的选择', async () => {
    // Let the session check hang in the middle: The entrance is ready to be tapped (ready before the session check returns). The user takes the initiative, and comes back after the check.
    const deferred = () => {
      let resolve: (response: Response) => void = () => undefined;
      const promise = new Promise<Response>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    // Keyboard user has moved focus to Apple: Check that after returning 401, focus remains on Apple and is not moved back to Google (otherwise pressing Enter will initiate Google).
    let check = deferred();
    routes[props.sessionStatusEndpoint] = () => check.promise;
    mounted = await mount(LoginFlow, props);
    await settle();
    $<HTMLButtonElement>('[data-apple]').focus();
    check.resolve(json(401, { code: 'unauthorized' }));
    await settle();

    expect(document.activeElement).toBe($('[data-apple]'));
    await mounted.unmount();
    // 2. The user has pressed the submit button, so the late session query cannot be prioritized.
    check = deferred();
    routes[props.sessionStatusEndpoint] = () => check.promise;
    mounted = await mount(LoginFlow, props);
    await settle();
    const choice = $<HTMLButtonElement>('[data-send]');
    await act(async () => {
      choice.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }),
      );
    });
    check.resolve(json(401, { code: 'unauthorized' }));
    await settle();

    expect(document.activeElement).not.toBe($('[data-email]'));
    expect(hidden('[data-methods]')).toBe(false);
  });

  it('Google 与 Apple：带当前法律版本与语言发起；失败时说明并恢复入口', async () => {
    mounted = await mount(LoginFlow, props);
    await settle();
    await click($('[data-google]'));

    expect(startGoogleLogin).toHaveBeenCalledWith(
      expect.objectContaining({
        locale: 'en-US',
        termsVersion: LEGAL_UPDATED.terms,
        privacyVersion: LEGAL_UPDATED.privacy,
      }),
    );
    // Initiate in progress: HeroUI Button "Loading State" — The button automatically enters a pending state. The icon is changed to a spinner, and pressing the button again will not initiate another initiation.
    expect($('[data-google]').getAttribute('data-pending')).toBe('true');
    expect($('[data-google] .spinner')).not.toBeNull();
    expect($('[data-google]').textContent).toBe('Google');

    await click($('[data-google]'));

    expect(startGoogleLogin).toHaveBeenCalledOnce();
    vi.mocked(startGoogleLogin).mockRejectedValueOnce(new Error('down'));
    await mounted.unmount();
    mounted = await mount(LoginFlow, props);
    await settle();
    await click($('[data-google]'));
    await settle();

    expect(message()).toBe('Google failed');
    expect($<HTMLButtonElement>('[data-google]').disabled).toBe(false);
    expect($('[data-google]').hasAttribute('data-pending')).toBe(false);
    expect($('[data-google] .spinner')).toBeNull();
    vi.mocked(startOAuthLogin).mockRejectedValueOnce(new Error('down'));
    await click($('[data-apple]'));
    await settle();

    expect(startOAuthLogin).toHaveBeenCalledWith('apple', {
      locale: 'en-US',
      termsVersion: LEGAL_UPDATED.terms,
      privacyVersion: LEGAL_UPDATED.privacy,
    });
    expect(message()).toBe('Apple failed');
    expect($<HTMLButtonElement>('[data-apple]').disabled).toBe(false);
  });

  it('已有会话直接回到来源页；OAuth 回调完成后回到暂存的来源页，回调失败按往返的提供方说明', async () => {
    routes[props.sessionStatusEndpoint] = () => json(200, { user: { email: 'owner@example.com' } });
    at('/en/login/', '?next=%2Fen%2Fpricing%2F');
    mounted = await mount(LoginFlow, props);
    await settle();

    expect(replace).toHaveBeenCalledWith('/en/pricing/');
    await mounted.unmount();

    requests = [];
    sessionStorage.setItem('pressay.login-next', '/en/claim-pro/');
    // Consistent with real callback handling: Clear the tickets in the address before switching sessions. After clearing, it is no longer possible to check the session or make a second jump.
    vi.mocked(finishGoogleLogin).mockImplementationOnce(async () => {
      window.location.hash = '';
      return true;
    });
    at('/en/login/', '', `#oauth_flow=f&oauth_ticket=${'t'.repeat(43)}`);
    // The inline script before the first frame has been reached using the backtick marker: During the transition, only waiting is displayed, and after success, it will directly exit without revealing the entrance.
    document.documentElement.setAttribute('data-login-arrival', '');
    mounted = await mount(LoginFlow, props);
    await settle();

    expect(replace).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith('/en/claim-pro/');
    expect(document.documentElement.hasAttribute('data-login-arrival')).toBe(true);
    expect(requests.map((request) => request.url)).not.toContain(props.sessionStatusEndpoint);
    await mounted.unmount();

    sessionStorage.setItem('pressay.apple', '{}');
    vi.mocked(finishGoogleLogin).mockRejectedValueOnce(new Error('bad callback'));
    at('/en/login/', '', '#oauth_error=failed');
    mounted = await mount(LoginFlow, props);
    await settle();

    expect(message()).toBe('Apple failed');
    // Jump failure cancellation arrival marker: The entrance becomes visible again, and the user can retry.
    expect(document.documentElement.hasAttribute('data-login-arrival')).toBe(false);
    await mounted.unmount();

    // Storage unavailable (private mode), unable to read round-trip provider information: Failure according to Google instructions, access is still available.
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.mocked(finishGoogleLogin).mockRejectedValueOnce(new Error('bad callback'));
    at('/en/login/', '', '#oauth_error=failed');
    mounted = await mount(LoginFlow, props);
    await settle();

    expect(message()).toBe('Google failed');
    expect($<HTMLButtonElement>('[data-google]').disabled).toBe(false);
    expect($('[data-google]').hasAttribute('data-pending')).toBe(false);
    expect($('[data-google] .spinner')).toBeNull();
    getItem.mockRestore();
  });

  it('App 交接页选了邮箱：不等会话检查直接进入邮箱步骤并撤销到达标记；Google / Apple 与普通链接带的方式都不替用户点', async () => {
    // Session check is in progress: The handover page has been confirmed, but no login is available. The email step is not waiting for it.
    routes[props.sessionStatusEndpoint] = () => new Promise<Response>(() => undefined);
    document.documentElement.setAttribute('data-login-arrival', '');
    at('/en/login/', '?next=%2Fen%2Fdesktop-login%2F&method=email');
    mounted = await mount(LoginFlow, props);
    await settle();

    expect(hidden('[data-methods]')).toBe(false);
    expect(document.activeElement).toBe($('[data-email]'));
    expect(document.documentElement.hasAttribute('data-login-arrival')).toBe(false);
    expect(document.querySelector('[data-google]')).toBeNull();
    routes[props.challengeEndpoint] = () =>
      json(200, { challengeToken: 'app-challenge', resendAfterSeconds: 0 });
    await type($<HTMLInputElement>('[data-email]'), 'owner@example.com');
    await submit('[data-email-form]');

    expect(hidden('[data-code-form]')).toBe(false);

    await click($('[data-change]'));

    expect(document.querySelector('[data-google]')).toBeNull();

    await click($('[data-method-back]'));

    expect($('[data-google]').hasAttribute('disabled')).toBe(false);
    expect(document.querySelector('[data-method-back]')).toBeNull();
    await mounted.unmount();
    routes[props.sessionStatusEndpoint] = () => json(401, { code: 'unauthorized' });
    for (const search of [
      '?next=%2Fen%2Fdesktop-login%2F&method=google',
      '?next=%2Fen%2Fdesktop-login%2F&method=apple',
      '?next=%2Fen%2Fpricing%2F&method=email',
    ]) {
      at('/en/login/', search);
      mounted = await mount(LoginFlow, props);
      await settle();
      expect(hidden('[data-methods]'), search).toBe(false);
      expect(document.activeElement, search).toBe($('[data-email]'));
      await mounted.unmount();
    }

    expect(startGoogleLogin).not.toHaveBeenCalled();
    expect(startOAuthLogin).not.toHaveBeenCalled();
  });
});

describe('邮箱验证码', () => {
  it('A stale OAuth failure that settles after the app handover chose email leaves the email step quiet', async () => {
    routes[props.sessionStatusEndpoint] = () => new Promise<Response>(() => undefined);
    for (const provider of ['google', 'apple'] as const) {
      if (provider === 'apple') sessionStorage.setItem('pressay.apple', '{}');
      vi.mocked(finishGoogleLogin).mockRejectedValueOnce(new Error('bad callback'));
      at('/en/login/', '?next=%2Fen%2Fdesktop-login%2F&method=email');
      mounted = await mount(LoginFlow, props);
      await settle();

      expect(hidden('[data-methods]')).toBe(false);
      expect(document.activeElement).toBe($('[data-email]'));
      expect(message()).toBe('');
      await mounted.unmount();
      mounted = undefined;
    }
  });

  it.each([
    ['官网', ''],
    ['旧版应用交接', '?next=%2Fen%2Fdesktop-login%2F&method=email'],
  ])('%s 登录仅在发码和重发时标明邮件用途，兑换会话沿用原协议', async (_, search) => {
    at('/en/login/', search);
    await toCodeStep();
    await click($('[data-resend]'));
    await settle();
    const sent = requests.filter(({ url }) => url === props.challengeEndpoint);
    expect(sent).toHaveLength(2);
    for (const request of sent) {
      expect(request.purpose).toBe('login');
      expect(request.body).toEqual({ email: 'owner@example.com', locale: 'en-US' });
    }

    routes[props.websiteSessionEndpoint] = () => json(204);
    await type(codeInput(), '123456');
    await submit('[data-code-form]');
    expect(requests.at(-1)).toMatchObject({ url: props.websiteSessionEndpoint, purpose: null });
    expect(replace).toHaveBeenCalledWith(search ? '/en/desktop-login/' : '/en/');
  });

  it('邮箱规范化后发码，换邮箱回到邮箱优先的登录入口', async () => {
    await toCodeStep();

    expect(requests.find((request) => request.url === props.challengeEndpoint)?.body).toEqual({
      email: 'owner@example.com',
      locale: 'en-US',
    });
    expect(hidden('[data-methods]')).toBe(true);
    expect(hidden('[data-code-form]')).toBe(false);
    expect($('[data-delivery]').textContent).toBe('We sent a code to owner@example.com');
    expect(document.activeElement).toBe(codeInput());

    await click($('[data-change]'));

    expect(hidden('[data-code-form]')).toBe(true);
    expect(hidden('[data-methods]')).toBe(false);
    expect(document.activeElement).toBe($('[data-email]'));
  });

  it('验证码只收数字：非数字整体被拒，粘贴剔除非数字；错码按 fix_input 清空、标红验证码并把焦点留在验证码', async () => {
    await toCodeStep();
    await type(codeInput(), '12a34b');

    expect(codeInput().value).toBe('');

    await type(codeInput(), '123456');

    expect(codeInput().value).toBe('123456');
    expect($('[data-code-error]').hasAttribute('data-visible')).toBe(false);
    routes[props.websiteSessionEndpoint] = () => json(400, { code: 'otp_invalid' });
    await submit('[data-code-form]');

    expect(requests.at(-1)?.body).toMatchObject({
      grantType: 'email_otp',
      challengeToken: 'challenge-1',
      emailOtpCode: '123456',
      legalAcceptance: {
        locale: 'en-US',
        termsVersion: LEGAL_UPDATED.terms,
        privacyVersion: LEGAL_UPDATED.privacy,
      },
    });
    // Field error: HeroUI field error is close to the verification code, and the verification code entry is invalid. This indicates that the page status line is not repeated.
    const error = $('[data-code-error]');

    expect(error.textContent).toBe('That code is incorrect');
    expect(error.hasAttribute('data-visible')).toBe(true);
    expect(error.classList.contains('field-error')).toBe(true);
    expect(codeInput().getAttribute('aria-describedby')).toBe(error.id);
    expect(
      document.querySelectorAll('[data-code-form] [data-invalid="true"]').length,
    ).toBeGreaterThan(0);
    expect(message()).toBe('');
    expect(codeInput().value).toBe('');
    expect(document.activeElement).toBe(codeInput());
    expect(hidden('[data-code-form]')).toBe(false);
    // Re-enter to cancel field error.
    await type(codeInput(), '1');

    expect(error.hasAttribute('data-visible')).toBe(false);
    expect(document.querySelectorAll('[data-code-form] [data-invalid="true"]').length).toBe(0);
  });

  it('发码与登录提交在途时由提交按钮自带 pending 转圈承担，状态行不写进行中文案；结束后按钮复原', async () => {
    let deliver: (response: Response) => void = () => undefined;
    routes[props.challengeEndpoint] = () =>
      new Promise<Response>((resolve) => {
        deliver = resolve;
      });
    mounted = await mount(LoginFlow, props);
    await settle();
    await type($<HTMLInputElement>('[data-email]'), 'owner@example.com');
    await submit('[data-email-form]');
    // During transit, React Aria temporarily changes the type of the submit button to button to prevent duplicate submissions; it retrieves the value based on the data attribute.
    const send = $<HTMLButtonElement>('[data-send]');

    expect(send.getAttribute('data-pending')).toBe('true');
    expect(send.querySelector('.spinner')).not.toBeNull();
    expect(send.textContent).toBe('Send code');
    expect(message()).toBe('');

    await submit('[data-email-form]');

    expect(requests.filter((request) => request.url === props.challengeEndpoint)).toHaveLength(1);
    deliver(json(200, { challengeToken: 'challenge-1', resendAfterSeconds: 0 }));
    await settle();

    expect(send.hasAttribute('data-pending')).toBe(false);
    expect(hidden('[data-code-form]')).toBe(false);
    await type(codeInput(), '123456');
    let verify: (response: Response) => void = () => undefined;
    routes[props.websiteSessionEndpoint] = () =>
      new Promise<Response>((resolve) => {
        verify = resolve;
      });
    await submit('[data-code-form]');
    const signIn = $<HTMLButtonElement>('[data-verify]');

    expect(signIn.getAttribute('data-pending')).toBe('true');
    expect(signIn.querySelector('.spinner')).not.toBeNull();
    expect(message()).toBe('');

    await submit('[data-code-form]');

    expect(requests.filter((request) => request.url === props.websiteSessionEndpoint)).toHaveLength(
      1,
    );
    verify(json(400, { code: 'otp_invalid' }));
    await settle();

    expect(signIn.hasAttribute('data-pending')).toBe(false);
    expect(signIn.querySelector('.spinner')).toBeNull();
  });

  it.each([false, true])(
    '只有本标签成功创建会话且原交接流程未被替换才记录自动交接回执，替换流程=%s',
    async (replaceFlow) => {
      const key = 'pressay.desktop-login';
      const context = {
        flow: 'f'.repeat(43),
        challenge: 'c'.repeat(43),
        expires: Date.now() + 60000,
      };
      sessionStorage.setItem(key, JSON.stringify(context));
      at('/en/login/', '?next=%2Fen%2Fdesktop-login%2F');
      await toCodeStep();
      expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual(context);
      await type(codeInput(), '654321');
      const receipt = 'a'.repeat(64);
      const newer = { ...context, flow: 'g'.repeat(43) };
      routes[props.websiteSessionEndpoint] = () => {
        if (replaceFlow) sessionStorage.setItem(key, JSON.stringify(newer));
        return new Response(null, { status: 204, headers: { 'X-Pressay-Login-Receipt': receipt } });
      };
      await submit('[data-code-form]');
      expect(replace).toHaveBeenCalledWith('/en/desktop-login/');
      expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual(
        replaceFlow ? newer : { ...context, fresh: true, loginReceipt: receipt },
      );
    },
  );
  it('登录成功广播登录态变化并回到当前语言首页', async () => {
    await toCodeStep();
    await type(codeInput(), '654321');
    routes[props.websiteSessionEndpoint] = () => json(204);
    const changed = vi.fn();
    window.addEventListener('pressay:auth-changed', changed);
    await submit('[data-code-form]');

    expect(changed).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith('/en/');
    window.removeEventListener('pressay:auth-changed', changed);
  });

  it('过期验证码按 restart_flow 回到邮箱步；未登记的错误只给通用说明、不改步骤', async () => {
    await toCodeStep();
    await type(codeInput(), '111111');
    routes[props.websiteSessionEndpoint] = () => json(400, { code: 'otp_expired' });
    await submit('[data-code-form]');

    expect(message()).toBe('That code expired');
    expect(hidden('[data-methods]')).toBe(false);
    routes[props.challengeEndpoint] = () => new Response('oops', { status: 500 });
    await submit('[data-email-form]');

    expect(message()).toBe('Something went wrong');
    expect(hidden('[data-methods]')).toBe(false);
    routes[props.challengeEndpoint] = () => {
      throw new Error('');
    };
    await submit('[data-email-form]');

    expect(message()).toBe('Something went wrong');
  });

  it('发码限流按 retry_later 冷却对应按钮，倒数结束恢复；重发同样按 resendAfterSeconds 冷却', async () => {
    // Countdown in seconds: Only replace setInterval; pressing and asynchronous requests still use the real timer. Tests do not depend on machine speed.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const tick = (ms: number) =>
      act(async () => {
        vi.advanceTimersByTime(ms);
      });
    await toCodeStep(2);
    const resend = $<HTMLButtonElement>('[data-resend]');

    expect(resend.disabled).toBe(true);
    expect(resend.textContent).toBe('Resend (2s)');

    await tick(1000);

    expect(resend.disabled).toBe(true);
    expect(resend.textContent).toBe('Resend (1s)');

    await tick(1000);

    expect(resend.disabled).toBe(false);
    expect(resend.textContent).toBe('Resend');
    routes[props.challengeEndpoint] = () => json(429, { code: 'rate_limited' });
    await click(resend);
    await settle();

    expect(message()).toBe('Too many attempts');
    expect(resend.disabled).toBe(true);

    await tick(2000);

    expect(resend.disabled).toBe(false);
    routes[props.challengeEndpoint] = () =>
      json(200, { challengeToken: 'challenge-2', resendAfterSeconds: 1 });
    await click(resend);
    await settle();

    expect(message()).toBe('');
    expect(resend.textContent).toBe('Resend (1s)');
    // Sending and logging in have their own cooling periods: the rate-limiting occurs at the email step, cooling for "Sending", and at the verification code step, cooling for "Logging in".
    await click($('[data-change]'));
    routes[props.challengeEndpoint] = () => json(429, { code: 'rate_limited' });
    await submit('[data-email-form]');
    const send = $<HTMLButtonElement>('[data-email-form] button[type="submit"]');

    expect(send.disabled).toBe(true);
    expect(send.textContent).toBe('Send code (1s)');
  });
});
