// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { startGoogleLogin, finishGoogleLogin, startOAuthLogin } from '../../src/lib/google-login';
import { LEGAL_VERSION } from '@pressay/contracts';
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
const legal = {
  termsVersion: LEGAL_VERSION,
  privacyVersion: LEGAL_VERSION,
  locale: 'en-US' as const,
};
it('存储验证器本地并仅发送 S256 挑战', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const navigate = vi.fn();
  const request = vi.fn(async () => ({
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  }));
  await startGoogleLogin(legal, { request, navigate });
  const saved = JSON.parse(sessionStorage.getItem('pressay.google')!);

  expect(request.mock.calls[0]?.[0]).not.toHaveProperty('codeVerifier');
  expect(saved.verifier).toHaveLength(43);
  expect(navigate).toHaveBeenCalledOnce();
});
it('使用默认登录返回 URL（无尾斜杠）', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const originalUrl = window.location.href;
  history.replaceState(null, '', '/en/login');
  try {
    const request = vi.fn(async () => ({
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    }));
    await startGoogleLogin(legal, { request, navigate: vi.fn() });

    expect(request.mock.calls[0]?.[0].returnUrl).toBe(`${window.location.origin}/en/login/`);
  } finally {
    history.replaceState(null, '', originalUrl);
  }
});
it('拒绝不相关回调并清除 URL 上的凭证', async () => {
  const clear = vi.fn();
  const complete = vi.fn();
  sessionStorage.setItem(
    'pressay.google',
    JSON.stringify({ flowId: 'expected', verifier: 'v', expires: Date.now() + 1000 }),
  );

  await expect(
    finishGoogleLogin('#oauth_flow=other&oauth_ticket=t', { clear, complete }),
  ).rejects.toThrow();
  expect(clear).toHaveBeenCalledOnce();
  expect(complete).not.toHaveBeenCalled();
});
it('先到上一轮迟到的回跳、再到本次回跳：旧回跳不兑换、不消费本次 verifier，本次回跳仍能完成登录', async () => {
  const clear = vi.fn();
  const complete = vi.fn(async () => {});
  const current = { flowId: 'current', verifier: 'v'.repeat(43), expires: Date.now() + 60_000 };
  sessionStorage.setItem('pressay.google', JSON.stringify(current));

  await expect(
    finishGoogleLogin(`#oauth_flow=previous&oauth_ticket=${'o'.repeat(43)}`, { clear, complete }),
  ).rejects.toThrow();
  expect(complete).not.toHaveBeenCalled();
  expect(JSON.parse(sessionStorage.getItem('pressay.google')!)).toEqual(current);

  await expect(
    finishGoogleLogin(`#oauth_flow=current&oauth_ticket=${'t'.repeat(43)}`, { clear, complete }),
  ).resolves.toBe(true);
  expect(complete).toHaveBeenCalledExactlyOnceWith({
    grantType: 'google_oauth',
    ticket: 't'.repeat(43),
    codeVerifier: current.verifier,
  });
});
it('上一轮的取消回跳迟到：不结束本次 Apple 流程，本次证明保留', async () => {
  const current = { flowId: 'current', verifier: 'v'.repeat(43), expires: Date.now() + 60_000 };
  sessionStorage.setItem('pressay.apple', JSON.stringify(current));

  await expect(
    finishGoogleLogin('#oauth_flow=previous&oauth_error=cancelled', {
      clear: vi.fn(),
      complete: vi.fn(),
    }),
  ).rejects.toThrow();
  expect(JSON.parse(sessionStorage.getItem('pressay.apple')!)).toEqual(current);
});
it.each(['google', 'apple'])(
  '%s 回跳在兑换期间或成功后重复到达都只创建一次官网会话',
  async (provider) => {
    const clear = vi.fn();
    const exchange = Promise.withResolvers<void>();
    const complete = vi.fn(() => exchange.promise);
    sessionStorage.setItem(
      'pressay.' + provider,
      JSON.stringify({ flowId: 'f', verifier: 'v'.repeat(43), expires: Date.now() + 60000 }),
    );
    const hash = `#oauth_flow=f&oauth_ticket=${'t'.repeat(43)}`;
    const pending = finishGoogleLogin(hash, { clear, complete });
    await expect(finishGoogleLogin(hash, { clear, complete })).rejects.toThrow();
    exchange.resolve();
    await expect(pending).resolves.toBe(true);
    await expect(finishGoogleLogin(hash, { clear, complete })).rejects.toThrow();
    expect(complete).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('pressay.' + provider)).toBeNull();
  },
);
it('切换至邮箱期间，导航不发生', async () => {
  vi.stubGlobal('crypto', webcrypto);
  let finish!: (r: { authorizationUrl: string }) => void;
  const navigate = vi.fn();
  const pending = startGoogleLogin(legal, {
    request: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    navigate,
  });
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  sessionStorage.removeItem('pressay.google');
  finish({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' });
  await pending;

  expect(navigate).not.toHaveBeenCalled();
});
it('清除失败启动并拒绝外部 Google 提供者 URL', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const navigate = vi.fn();

  await expect(
    startGoogleLogin(legal, {
      request: async () => ({ authorizationUrl: 'https://evil.example/login' }),
      navigate,
    }),
  ).rejects.toThrow();
  expect(navigate).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('pressay.google')).toBeNull();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 503 })),
  );

  await expect(startGoogleLogin(legal)).rejects.toThrow();
  expect(sessionStorage.getItem('pressay.google')).toBeNull();
});
it.each(['google', 'apple'])(
  '%s 确认新建官网会话后仅将公开回执带回原交接流程',
  async (provider) => {
    const receipt = 'a'.repeat(64);
    const context = {
      flow: 'f'.repeat(43),
      challenge: 'c'.repeat(43),
      expires: Date.now() + 60000,
    };
    sessionStorage.setItem('pressay.desktop-login', JSON.stringify(context));
    sessionStorage.setItem('pressay.login-next', '/en/desktop-login/');
    sessionStorage.setItem(
      'pressay.' + provider,
      JSON.stringify({ flowId: 'f', verifier: 'v'.repeat(43), expires: Date.now() + 60000 }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(null, {
            status: 204,
            headers: { 'X-Pressay-Login-Receipt': receipt },
          }),
      ),
    );
    expect(await finishGoogleLogin(`#oauth_flow=f&oauth_ticket=${'t'.repeat(43)}`)).toBe(true);
    expect(JSON.parse(sessionStorage.getItem('pressay.desktop-login')!)).toEqual({
      ...context,
      fresh: true,
      loginReceipt: receipt,
    });
  },
);
it('完成同一源的 Cookie 端点而不存储响应', async () => {
  const request = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  sessionStorage.setItem(
    'pressay.google',
    JSON.stringify({ flowId: 'f', verifier: 'v'.repeat(43), expires: Date.now() + 1000 }),
  );

  expect(await finishGoogleLogin(`#oauth_flow=f&oauth_ticket=${'t'.repeat(43)}`)).toBe(true);
  expect(request).toHaveBeenCalledWith(
    '/api/v1/auth/website-sessions',
    expect.objectContaining({ credentials: 'same-origin', method: 'POST' }),
  );
  expect(sessionStorage.getItem('pressay.google')).toBeNull();
  expect(await finishGoogleLogin('')).toBe(false);
});
it.each(['cancelled', 'expired', 'malformed'])('拒绝 %s 回调状态，无会话请求', async (kind) => {
  const complete = vi.fn();
  const clear = vi.fn();
  sessionStorage.setItem(
    'pressay.google',
    kind === 'malformed'
      ? '{'
      : JSON.stringify({
          flowId: 'f',
          verifier: 'v',
          expires: kind === 'expired' ? 0 : Date.now() + 1000,
        }),
  );

  await expect(
    finishGoogleLogin(
      `#oauth_flow=f&${kind === 'cancelled' ? 'oauth_error=cancelled' : 'oauth_ticket=' + 't'.repeat(43)}`,
      { clear, complete },
    ),
  ).rejects.toThrow();
  expect(clear).toHaveBeenCalledOnce();
  expect(complete).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('pressay.google')).toBeNull();
});
it('使用真实开始适配器，仅导航至返回的 Google URL', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' }),
        { status: 200 },
      ),
  );
  vi.stubGlobal('fetch', request);
  await startGoogleLogin(legal);

  expect(request).toHaveBeenCalledWith(
    '/api/v1/auth/oauth/google/start',
    expect.objectContaining({ credentials: 'same-origin' }),
  );
});
it('废弃失败的初始状态保留替换状态', async () => {
  vi.stubGlobal('crypto', webcrypto);
  let fail!: (error: Error) => void;
  const pending = startGoogleLogin(legal, {
    request: () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
    navigate: vi.fn(),
  });
  await vi.waitFor(() => expect(fail).toBeTypeOf('function'));
  sessionStorage.removeItem('pressay.google');
  fail(new Error('late failure'));

  await expect(pending).resolves.toBeUndefined();
  expect(sessionStorage.getItem('pressay.google')).toBeNull();
});

it('外部登录页仍返回给给定登录页', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const originalUrl = window.location.href;
  history.replaceState(null, '', '/en/desktop-login/');
  try {
    const request = vi.fn(async () => ({
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    }));
    await startOAuthLogin('google', legal, { request, navigate: vi.fn() }, '/en/login/');

    expect(request.mock.calls[0]?.[0].returnUrl).toBe(`${window.location.origin}/en/login/`);
  } finally {
    history.replaceState(null, '', originalUrl);
  }
});
it('Apple 入口页存储隔离证明，仅完成 Apple 授权', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const request = vi.fn(async () => ({
    authorizationUrl: 'https://appleid.apple.com/auth/authorize',
  }));
  sessionStorage.setItem('pressay.google', 'stale');
  await startOAuthLogin('apple', legal, { request, navigate: vi.fn() });

  expect(sessionStorage.getItem('pressay.google')).toBeNull();
  const saved = JSON.parse(sessionStorage.getItem('pressay.apple')!);
  const complete = vi.fn(async () => {});
  await finishGoogleLogin(`#oauth_flow=${saved.flowId}&oauth_ticket=${'t'.repeat(43)}`, {
    clear: vi.fn(),
    complete,
  });

  expect(complete).toHaveBeenCalledWith({
    grantType: 'apple_oauth',
    ticket: 't'.repeat(43),
    codeVerifier: saved.verifier,
  });
  expect(sessionStorage.getItem('pressay.apple')).toBeNull();
});
it('苹果拒绝 Google 授权 URLs', async () => {
  vi.stubGlobal('crypto', webcrypto);

  await expect(
    startOAuthLogin('apple', legal, {
      request: async () => ({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' }),
      navigate: vi.fn(),
    }),
  ).rejects.toThrow();
  expect(sessionStorage.getItem('pressay.apple')).toBeNull();
});
it('Apple 使用自己的真实启动适配器', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ authorizationUrl: 'https://appleid.apple.com/auth/authorize' }),
        { status: 200 },
      ),
  );
  vi.stubGlobal('fetch', request);
  await startOAuthLogin('apple', legal);

  expect(request).toHaveBeenCalledWith(
    '/api/v1/auth/oauth/apple/start',
    expect.objectContaining({ credentials: 'same-origin' }),
  );
});
