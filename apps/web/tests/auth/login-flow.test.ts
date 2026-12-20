import { API_ERROR_ACTION } from '@pressay/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  LOGIN_NEXT_KEY,
  DESKTOP_LOGIN_KEY,
  captureDesktopLogin,
  RequestFailure,
  LOGIN_ARRIVAL_RUNTIME_SOURCE,
  countdownLabel,
  digitsOnly,
  loginArrival,
  loginDestination,
  loginRequest,
  normalizeEmail,
  rememberNext,
  safeNext,
} from '../../src/lib/login-flow';

/** Login page process rules. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}
const broken = {
  getItem: () => {
    throw new Error('denied');
  },
  setItem: () => {
    throw new Error('denied');
  },
  removeItem: () => {
    throw new Error('denied');
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('登录回跳', () => {
  it('无效、过期或不可写的交接上下文均不能自动接手官网会话', () => {
    const store = memoryStorage({ [LOGIN_NEXT_KEY]: '/en/desktop-login/' });
    vi.stubGlobal('sessionStorage', store);
    expect(captureDesktopLogin()).toBeUndefined();
    store.setItem(DESKTOP_LOGIN_KEY, '{');
    expect(captureDesktopLogin()).toBeUndefined();
    const session = new Response(null, {
      status: 204,
      headers: { 'X-Pressay-Login-Receipt': 'a'.repeat(64) },
    });
    const context = { flow: 'f'.repeat(43), challenge: 'c'.repeat(43), expires: Date.now() - 1 };
    store.setItem(DESKTOP_LOGIN_KEY, JSON.stringify(context));
    captureDesktopLogin()!(session);
    expect(JSON.parse(store.getItem(DESKTOP_LOGIN_KEY)!)).toEqual(context);
    context.expires = Date.now() + 60000;
    store.setItem(DESKTOP_LOGIN_KEY, JSON.stringify(context));
    const capture = captureDesktopLogin()!;
    capture(new Response(null, { status: 204 }));
    capture(new Response(null, { status: 200, headers: session.headers }));
    store.setItem(LOGIN_NEXT_KEY, '/en/');
    capture(session);
    vi.stubGlobal('sessionStorage', broken);
    expect(() => capture(session)).not.toThrow();
    expect(JSON.parse(store.getItem(DESKTOP_LOGIN_KEY)!)).toEqual(context);
  });
  it('回跳目标只接受站内语言前缀路径，拒绝外站、协议相对与非字符串', () => {
    expect(safeNext('/en/pricing/')).toBe('/en/pricing/');
    expect(safeNext('/zh-hant/desktop-login/')).toBe('/zh-hant/desktop-login/');
    for (const bad of [
      '//evil.example/',
      'https://evil.example/',
      '/fr/pricing/',
      '/en/pricing',
      null,
      42,
    ])
      expect(safeNext(bad)).toBeNull();
  });

  it('暂存目标优先、读取即删除，其次查询串，再次当前语言首页；存储不可用时照常回跳', () => {
    const storage = memoryStorage();
    rememberNext(storage, '/en/claim-pro/');
    rememberNext(storage, null);

    expect(storage.data.get(LOGIN_NEXT_KEY)).toBe('/en/claim-pro/');
    expect(loginDestination(storage, '/en/pricing/', '/en/')).toBe('/en/claim-pro/');
    expect(storage.data.has(LOGIN_NEXT_KEY)).toBe(false);
    expect(loginDestination(storage, '/en/pricing/', '/en/')).toBe('/en/pricing/');
    expect(
      loginDestination(memoryStorage({ [LOGIN_NEXT_KEY]: 'https://evil.example/' }), null, '/en/'),
    ).toBe('/en/');
    expect(() => rememberNext(broken, '/en/')).not.toThrow();
    expect(loginDestination(broken, null, '/zh-hans/')).toBe('/zh-hans/');
  });

  it('到达判定：授权回跳，或回跳目标是交接页且 App 选了邮箱；Google / Apple 由交接页直接发起，不经登录页', () => {
    expect(loginArrival('', `#oauth_flow=f&oauth_ticket=${'t'.repeat(43)}`)).toBe('oauth-callback');
    expect(loginArrival('?next=%2Fen%2Fpricing%2F', '#oauth_error=denied')).toBe('oauth-callback');
    expect(loginArrival('?next=%2Fzh-hans%2Fdesktop-login%2F&method=email', '')).toBe('app-email');
    for (const search of [
      '?next=%2Fen%2Fdesktop-login%2F&method=google',
      '?next=%2Fen%2Fdesktop-login%2F&method=apple',
      '?next=%2Fen%2Fpricing%2F&method=email',
      '?next=%2Fen%2Fdesktop-login%2F&method=sms',
      '?method=email',
      '?next=https%3A%2F%2Fevil.example%2Fen%2Fdesktop-login%2F&method=email',
      '',
    ]) {
      expect(loginArrival(search, ''), search).toBeNull();
    }
  });

  it('内联脚本注入的是同一份到达判定', () => {
    const injected = new Function(
      'search',
      'hash',
      `${LOGIN_ARRIVAL_RUNTIME_SOURCE} return loginArrival(search, hash);`,
    ) as typeof loginArrival;
    for (const [search, hash] of [
      ['', '#oauth_ticket=x'],
      ['?next=%2Fen%2Fdesktop-login%2F&method=email', ''],
      ['?next=%2Fen%2Fdesktop-login%2F&method=google', ''],
    ]) {
      expect(injected(search, hash)).toBe(loginArrival(search, hash));
    }
  });
});

describe('登录输入与请求', () => {
  it('邮箱去空白转小写；验证码粘贴只留数字；冷却文案回填原文与秒数', () => {
    expect(normalizeEmail('  OWNER@Example.COM ')).toBe('owner@example.com');
    expect(digitsOnly('12a34b567')).toBe('1234567');
    expect(countdownLabel('{label} ({seconds}s)', 'Resend', 3)).toBe('Resend (3s)');
  });

  it('失败时行动只从契约映射派生、文案按 code 取副本；未登记 code 视为客户端缺陷；204 返回 null', async () => {
    const copy = { failed: 'Failed', byCode: { otp_invalid: 'Wrong code' } };
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 'otp_invalid', message: 'internal detail' }), {
            status: 400,
          }),
      ),
    );
    const known = await loginRequest('/api/x', copy).catch((error: unknown) => error);

    expect(known).toBeInstanceOf(RequestFailure);
    expect(known).toMatchObject({ action: API_ERROR_ACTION.otp_invalid, message: 'Wrong code' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not json', { status: 500 })),
    );

    await expect(loginRequest('/api/x', copy)).rejects.toMatchObject({
      action: 'report_defect',
      message: 'Failed',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ code: 42 }), { status: 400 })),
    );

    await expect(loginRequest('/api/x', copy)).rejects.toMatchObject({
      action: 'report_defect',
      message: 'Failed',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );

    await expect(loginRequest('/api/x', copy)).resolves.toBeNull();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 })),
    );

    await expect(loginRequest('/api/x', copy)).resolves.toEqual({ ok: 1 });
  });
});
