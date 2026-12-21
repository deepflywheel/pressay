import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LEGAL_VERSION, PRIVACY_VERSION } from '@pressay/contracts';
import { mountDesktopLogin } from '../../src/lib/desktop-login';
import { startOAuthLogin } from '../../src/lib/google-login';
vi.mock('../../src/lib/google-login', () => ({ startOAuthLogin: vi.fn(async () => {}) }));
const flow = 'f'.repeat(43),
  challenge = 'c'.repeat(43);
const user = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  email: 'test@example.com',
  createdAt: '2026-01-01T00:00:00.000Z',
};
let dom: JSDOM;
let location: {
  hash: string;
  pathname: string;
  hostname: string;
  assign: ReturnType<typeof vi.fn>;
  replace: ReturnType<typeof vi.fn>;
};
let request: ReturnType<typeof vi.fn>;
const receipt = 'a'.repeat(64);
const response = (status: number, body: unknown, loginReceipt = receipt) => ({
  status,
  headers: new Headers({ 'X-Pressay-Login-Receipt': loginReceipt }),
  ok: status >= 200 && status < 300,
  json: async () => body,
});
const element = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
/** The handover process only recognizes structured views; here, the page DOM nodes are directly used as such (implemented in the browser using react/desktop-login.tsx with component states). */
const mount = () => {
  const panel = element('[data-desktop-login]');
  return mountDesktopLogin({
    loginHref: panel.dataset.login ?? '',
    locale: 'en-US',
    redirectTemplate: 'Opening {provider}…',
    accountTemplate: panel.dataset.account ?? '',
    failedText: panel.dataset.failed ?? '',
    status: element('[data-status]'),
    open: element<HTMLButtonElement>('[data-open]'),
    change: element<HTMLButtonElement>('[data-change-account]'),
    back: element<HTMLAnchorElement>('[data-return]'),
  });
};
beforeEach(() => {
  dom = new JSDOM(
    '<div data-desktop-login data-login="/en/login/" data-account="Continue as {email}" data-failed="failed"><p data-status></p><button data-open hidden></button><button data-change-account hidden></button><a data-return hidden></a></div>',
    { url: 'https://pressay.ai/en/desktop-login/' },
  );
  location = {
    hash: `#flow=${flow}&challenge=${challenge}`,
    pathname: '/en/desktop-login/',
    hostname: 'pressay.ai',
    assign: vi.fn(),
    replace: vi.fn(),
  };
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('Event', dom.window.Event);
  vi.stubGlobal('sessionStorage', dom.window.sessionStorage);
  vi.stubGlobal('location', location);
  vi.stubGlobal('history', { replaceState: vi.fn() });
  request = vi.fn().mockResolvedValue(response(200, { user }));
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  dom.window.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it('缺少交接上下文时不访问认证，非法站点不提供唤起', async () => {
  location.hostname = 'attacker.example';
  await mount();

  expect(request).not.toHaveBeenCalled();
  expect(element('[data-return]').hidden).toBe(true);
  location.hostname = 'pressay.ai';
  location.hash = '';
  sessionStorage.clear();
  await mount();

  expect(request).not.toHaveBeenCalled();
  expect(element('[data-status]').textContent).toBe('failed');
  expect(element('[data-return]').hidden).toBe(false);
});
it.each([0, 500, 401, 200])('会话失败或无效身份不签票据（%i）', async (status) => {
  request.mockImplementation(() =>
    status ? Promise.resolve(response(status, {})) : Promise.reject(new Error()),
  );
  await mount();
  if (status === 401)
    expect(location.replace).toHaveBeenCalledWith('/en/login/?next=%2Fen%2Fdesktop-login%2F');
  else expect(element('[data-status]').textContent).toBe('failed');

  expect(element('[data-open]').hidden).toBe(true);
});
it.each([
  ['google', 'Google'],
  ['apple', 'Apple'],
] as const)(
  '[desktop-login.direct-oauth] 未登录且首屏选了 %s：本页直接发起授权，回跳落登录页再回本页签票',
  async (method, provider) => {
    location.hash = `#flow=${flow}&challenge=${challenge}&method=${method}`;
    request.mockResolvedValue(response(401, {}));
    await mount();

    expect(startOAuthLogin).toHaveBeenCalledWith(
      method,
      { termsVersion: LEGAL_VERSION, privacyVersion: PRIVACY_VERSION, locale: 'en-US' },
      undefined,
      '/en/login/',
    );
    expect(element('[data-status]').textContent).toBe(`Opening ${provider}…`);
    expect(location.replace).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('pressay.login-next')).toBe('/en/desktop-login/');
    expect(JSON.parse(sessionStorage.getItem('pressay.desktop-login')!)).toEqual({
      flow,
      challenge,
      expires: expect.any(Number),
    });
  },
);
it('直接发起失败退回登录页由用户自己选入口；首屏选了邮箱则带着方式去登录页', async () => {
  location.hash = `#flow=${flow}&challenge=${challenge}&method=google`;
  request.mockResolvedValue(response(401, {}));
  vi.mocked(startOAuthLogin).mockRejectedValueOnce(new Error('down'));
  await mount();

  expect(location.replace).toHaveBeenCalledWith('/en/login/?next=%2Fen%2Fdesktop-login%2F');
  location.replace.mockClear();
  vi.mocked(startOAuthLogin).mockClear();
  location.hash = `#flow=${flow}&challenge=${challenge}&method=email`;
  await mount();

  expect(startOAuthLogin).not.toHaveBeenCalled();
  expect(location.replace).toHaveBeenCalledWith(
    '/en/login/?next=%2Fen%2Fdesktop-login%2F&method=email',
  );
  expect(JSON.parse(sessionStorage.getItem('pressay.desktop-login')!)).toEqual({
    flow,
    challenge,
    expires: expect.any(Number),
  });
});
it('当前标签页只完成未登录跳转，另一个标签页登录后返回必须手动确认', async () => {
  request.mockResolvedValueOnce(response(401, {}));
  await mount();
  location.hash = '';
  await mount();
  expect(request).toHaveBeenCalledTimes(2);
  expect(element('[data-status]').textContent).toContain(user.email);
  expect(element('[data-open]').hidden).toBe(false);
  expect(location.assign).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(response(200, { ticket: 't'.repeat(43) }));
  element<HTMLButtonElement>('[data-open]').click();
  await vi.waitFor(() => expect(location.assign).toHaveBeenCalledOnce());
});
it.each([undefined, 'b'.repeat(64)])(
  '旧版标记或登录回执不一致时只显示当前账号并等待确认（%s）',
  async (loginReceipt) => {
    location.hash = '';
    sessionStorage.setItem(
      'pressay.desktop-login',
      JSON.stringify({ flow, challenge, expires: Date.now() + 60000, fresh: true, loginReceipt }),
    );
    await mount();
    expect(request).toHaveBeenCalledOnce();
    expect(location.assign).not.toHaveBeenCalled();
    expect(element('[data-open]').hidden).toBe(false);
    expect(JSON.parse(sessionStorage.getItem('pressay.desktop-login')!).fresh).toBeUndefined();
  },
);
it('[desktop-login.fresh-handoff] 本次流程新建的会话回到交接页即签票回 App，只签一次且保留手动按钮', async () => {
  location.hash = '';
  sessionStorage.setItem(
    'pressay.desktop-login',
    JSON.stringify({
      flow,
      challenge,
      expires: Date.now() + 60000,
      fresh: true,
      loginReceipt: receipt,
    }),
  );
  request.mockImplementation(async (url: string) =>
    url.endsWith('/handoff-tickets')
      ? response(200, { ticket: 't'.repeat(43) })
      : response(200, { user }),
  );
  await mount();

  expect(location.assign).toHaveBeenCalledWith(
    `pressay://auth/browser#flow=${flow}&ticket=${'t'.repeat(43)}`,
  );
  expect(JSON.parse(request.mock.calls.at(-1)![1].body)).toEqual({
    codeChallenge: challenge,
    expectedUserId: user.id,
  });
  expect(element('[data-open]').hidden).toBe(false);
  expect(JSON.parse(sessionStorage.getItem('pressay.desktop-login')!).fresh).toBeUndefined();
  location.assign.mockClear();
  await mount();

  expect(location.assign).not.toHaveBeenCalled();
});
it('本次登录回执返回后首次刷新为 401 时不签票、不显示已登录的账户', async () => {
  location.hash = '';
  sessionStorage.setItem(
    'pressay.desktop-login',
    JSON.stringify({
      flow,
      challenge,
      expires: Date.now() + 60000,
      fresh: true,
      loginReceipt: receipt,
    }),
  );
  request.mockResolvedValueOnce(response(401, {}));
  await mount();

  expect(request).toHaveBeenCalledOnce();
  expect(element('[data-open]').hidden).toBe(true);
  expect(element('[data-status]').textContent).not.toContain(user.email);
  expect(location.assign).not.toHaveBeenCalled();
  expect(location.replace).toHaveBeenCalledWith('/en/login/?next=%2Fen%2Fdesktop-login%2F');
  expect(JSON.parse(sessionStorage.getItem('pressay.desktop-login')!)).not.toHaveProperty(
    'loginReceipt',
  );
});

it.each([
  { phase: '查询会话', status: 401, checkSession: true },
  { phase: '查询会话', status: 200, checkSession: true },
  { phase: '签发票据', status: 401, checkSession: false },
  { phase: '签发票据', status: 200, checkSession: false },
])(
  '$phase 期间同一标签页已更换流程，迟到的 $status 响应不能恢复或唤起旧流程',
  async ({ status, checkSession }) => {
    const next = JSON.stringify({
      flow: 'n'.repeat(43),
      challenge: 'd'.repeat(43),
      expires: Date.now() + 60000,
    });
    if (!checkSession) await mount();
    request.mockImplementationOnce(async () => {
      sessionStorage.setItem('pressay.desktop-login', next);
      return response(status, checkSession ? { user } : { ticket: 't'.repeat(43) });
    });
    if (checkSession) await mount();
    else {
      element<HTMLButtonElement>('[data-open]').click();
      await vi.waitFor(() =>
        expect(element<HTMLButtonElement>('[data-open]').disabled).toBe(false),
      );
    }
    expect(sessionStorage.getItem('pressay.desktop-login')).toBe(next);
    expect(location.replace).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
    expect(element('[data-status]').textContent).toBe('failed');
  },
);

it('授权发起失败时交接已过期，不再回到旧流程的登录页', async () => {
  location.hash += '&method=apple';
  request.mockResolvedValueOnce(response(401, {}));
  vi.mocked(startOAuthLogin).mockImplementationOnce(async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
    throw new Error('unavailable');
  });
  await mount();
  expect(location.replace).not.toHaveBeenCalled();
  expect(element('[data-status]').textContent).toBe('failed');
});

it('已过期的交接页点击换号不再删除官网会话', async () => {
  await mount();
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
  element<HTMLButtonElement>('[data-change-account]').click();
  expect(request).toHaveBeenCalledOnce();
  expect(location.replace).not.toHaveBeenCalled();
  expect(element('[data-status]').textContent).toBe('failed');
});

it('无法消费一次性交接标记时只允许手动确认', async () => {
  location.hash = '';
  sessionStorage.setItem(
    'pressay.desktop-login',
    JSON.stringify({
      flow,
      challenge,
      expires: Date.now() + 60000,
      fresh: true,
      loginReceipt: receipt,
    }),
  );
  vi.spyOn(dom.window.Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('storage unavailable');
  });
  await mount();
  expect(location.assign).not.toHaveBeenCalled();
  expect(element('[data-open]').hidden).toBe(false);
});
it('已有会话时换号沿用首屏所选方式', async () => {
  location.hash = `#flow=${flow}&challenge=${challenge}&method=email`;
  await mount();

  expect(location.assign).not.toHaveBeenCalled();
  request.mockResolvedValue(response(204, {}));
  element<HTMLButtonElement>('[data-change-account]').click();
  await vi.waitFor(() =>
    expect(location.replace).toHaveBeenCalledWith(
      '/en/login/?next=%2Fen%2Fdesktop-login%2F&method=email',
    ),
  );
});
it('无效 JSON 响应与缺少提示文案仍安全失败', async () => {
  delete element('[data-desktop-login]').dataset.failed;
  request.mockResolvedValue({
    ...response(200, {}),
    json: async () => {
      throw new Error();
    },
  });
  await mount();

  expect(element('[data-status]').textContent).toBe('');
});
it('接手前已存在的会话不自动签票；绑定已显示的账户与 challenge，每次点击签新票据', async () => {
  await mount();

  expect(element('[data-status]').textContent).toContain(user.email);
  expect(location.assign).not.toHaveBeenCalled();
  request.mockResolvedValue(response(200, { ticket: 't'.repeat(43) }));
  element<HTMLButtonElement>('[data-open]').click();
  await vi.waitFor(() =>
    expect(location.assign).toHaveBeenCalledWith(
      `pressay://auth/browser#flow=${flow}&ticket=${'t'.repeat(43)}`,
    ),
  );

  expect(JSON.parse(request.mock.calls.at(-1)![1].body)).toEqual({
    codeChallenge: challenge,
    expectedUserId: user.id,
  });
  element<HTMLButtonElement>('[data-open]').click();
  await vi.waitFor(() => expect(location.assign).toHaveBeenCalledTimes(2));
});
it.each([401, 400, 200, 0])('签票据失败恢复操作，不宣称完成（%i）', async (status) => {
  await mount();
  request.mockImplementation(() =>
    status ? Promise.resolve(response(status, { ticket: 'bad' })) : Promise.reject(new Error()),
  );
  element<HTMLButtonElement>('[data-open]').click();
  await vi.waitFor(() => expect(element<HTMLButtonElement>('[data-open]').disabled).toBe(false));

  expect(location.assign).not.toHaveBeenCalled();
  if (status === 401) expect(location.replace).toHaveBeenCalled();
  else expect(element('[data-status]').textContent).toBe('failed');
});
it.each([
  { scenario: '点击前已过期', inFlight: false },
  { scenario: '交接请求在途时过期', inFlight: true },
])('十分钟过期：点击前或请求在途均不交接（$scenario）', async ({ inFlight }) => {
  await mount();
  const later = Date.now() + 601000;
  if (inFlight)
    request.mockImplementation(async () => {
      vi.spyOn(Date, 'now').mockReturnValue(later);
      return response(200, { ticket: 't'.repeat(43) });
    });
  else vi.spyOn(Date, 'now').mockReturnValue(later);
  element<HTMLButtonElement>('[data-open]').click();
  await vi.waitFor(() => expect(element('[data-status]').textContent).toBe('failed'));

  expect(location.assign).not.toHaveBeenCalled();
});
it.each([204, 401, 500, 0])('换号只在退出成功或已失效时导航（%i）', async (status) => {
  delete element('[data-desktop-login]').dataset.account;
  await mount();

  expect(element('[data-status]').textContent).toBe('');
  request.mockImplementation(() =>
    status ? Promise.resolve(response(status, {})) : Promise.reject(new Error()),
  );
  element<HTMLButtonElement>('[data-change-account]').click();
  await vi.waitFor(() => {
    if ([204, 401].includes(status)) expect(location.replace).toHaveBeenCalled();
    else {
      expect(element('[data-status]').textContent).toBe('failed');
      expect(element<HTMLButtonElement>('[data-change-account]').disabled).toBe(false);
    }
  });
});
