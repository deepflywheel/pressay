import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createBrowserLogin } from '../../src/main/account/browser-login.js';
const data = {
  user: { id: 'user-1', email: 'private@example.com', createdAt: new Date().toISOString() },
  session: { accessToken: 'secret', expiresAt: new Date().toISOString() },
};
function fixture() {
  const ports = {
    open: vi.fn(async (_url: string) => {}),
    redeem: vi.fn(async (_ticket: string, _verifier: string) => data),
    accept: vi.fn(() => true),
    discard: vi.fn(async () => {}),
    now: () => 1000,
  };
  const flow = createBrowserLogin(ports);
  const link = () =>
    `pressay-dev://auth/browser#flow=${new URLSearchParams(new URL(ports.open.mock.calls.at(-1)![0]).hash.slice(1)).get('flow')}&ticket=${'t'.repeat(43)}`;
  return { flow, ports, link };
}
it('PKCE 兑换后才接受会话；重放无效', async () => {
  const { flow, ports, link } = fixture();
  await flow.start('http://127.0.0.1:10041', 'pressay-dev', 'zh-CN');

  expect(await flow.receive(link())).toBe(true);
  expect(ports.accept).toHaveBeenCalledWith(data);
  const challenge = new URLSearchParams(new URL(ports.open.mock.calls[0]![0]).hash.slice(1)).get(
    'challenge',
  );

  expect(createHash('sha256').update(ports.redeem.mock.calls[0]![1]).digest('base64url')).toBe(
    challenge,
  );
  expect(await flow.receive(link())).toBe('ignored');
});
it('登录窗所点入口经 fragment 带给官网；不带入口时与旧版桌面一致', async () => {
  const { flow, ports } = fixture();
  const hash = () => new URLSearchParams(new URL(ports.open.mock.calls.at(-1)![0]).hash.slice(1));
  for (const method of ['google', 'apple', 'email'] as const) {
    await flow.start('https://pressay.ai', 'pressay', 'zh-CN', method);
    expect(new URL(ports.open.mock.calls.at(-1)![0]).pathname).toBe('/zh-hans/desktop-login/');
    expect([...hash().keys()]).toEqual(['flow', 'challenge', 'method']);
    expect(hash().get('method')).toBe(method);
  }
  await flow.start('https://pressay.ai', 'pressay', 'zh-CN');

  expect([...hash().keys()]).toEqual(['flow', 'challenge']);
});
it('取消在途兑换会吊销迟到会话，不落盘', async () => {
  const { flow, ports, link } = fixture();
  let done!: (value: typeof data) => void;
  ports.redeem.mockImplementation(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  await flow.start('https://pressay.ai', 'pressay-dev', 'en-US');
  const receiving = flow.receive(link());

  expect(await flow.receive(link())).toBe('ignored');
  flow.cancel();
  done(data);

  expect(await receiving).toBe('ignored');
  expect(ports.discard).toHaveBeenCalledWith(data);
  expect(ports.accept).not.toHaveBeenCalled();
});
it('错误 Profile、旧 flow、超时均不能兑换', async () => {
  const { flow, ports, link } = fixture();
  await flow.start('https://pressay.ai', 'pressay-dev', 'en-US');
  const old = link();
  await flow.start('https://pressay.ai', 'pressay-dev', 'en-US');

  expect(await flow.receive(old)).toBe('ignored');
  expect(await flow.receive(link().replace('pressay-dev:', 'pressay:'))).toBe('ignored');
  ports.now = () => 601001;

  expect(await flow.receive(link())).toBe(false);
  expect(ports.redeem).not.toHaveBeenCalled();
});
it('旧版邮箱交接在兑换期间过期，吊销迟到会话且不接受登录', async () => {
  const { flow, ports, link } = fixture();
  await flow.start('https://pressay.ai', 'pressay-dev', 'zh-CN', 'email');
  const receiving = flow.receive(link());
  ports.now = () => 601001;

  expect(await receiving).toBe('ignored');
  expect(ports.redeem).toHaveBeenCalledOnce();
  expect(ports.discard).toHaveBeenCalledWith(data);
  expect(ports.accept).not.toHaveBeenCalled();
});
it('当前兑换失败结束等待，旧流程失败不干扰新流程', async () => {
  const { flow, ports, link } = fixture();
  await flow.start('https://pressay.ai', 'pressay-dev', 'en-US');
  ports.redeem.mockRejectedValueOnce(new Error('expired'));

  expect(await flow.receive(link())).toBe(false);
  expect(await flow.receive(link())).toBe('ignored');
  await flow.start('https://pressay.ai', 'pressay-dev', 'en-US');
  let reject!: (error: Error) => void;
  ports.redeem.mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  const old = flow.receive(link());
  await flow.start('https://pressay.ai', 'pressay-dev', 'en-US');
  reject(new Error('offline'));

  expect(await old).toBe('ignored');
  expect(await flow.receive(link())).toBe(true);
});
