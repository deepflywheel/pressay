import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EMAIL_OTP_PURPOSE_HEADER,
  getBillingOffersContract,
  type BillingOrderView,
  type GetBillingAccountResponse,
} from '@pressay/contracts';
import {
  billingApi,
  billingRequest,
  BillingError,
  currentStoreSubscriptions,
  localOrderId,
  openCheckout,
  pollBilling,
  stripeUrl,
} from '../../src/lib/billing';
import { safeNext } from '../../src/lib/login-flow';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it('托管URL只接受指定Stripe origin，不接受协议、userinfo、域名欺骗或已过期订单', () => {
  for (const value of [
    'javascript:alert(1)',
    'https://checkout.stripe.com.evil.org/c/pay/x',
    'https://evil@checkout.stripe.com/c/pay/x',
    'http://checkout.stripe.com/c/pay/x',
    'https://checkout.stripe.com:4433/c/pay/x',
    null,
  ])
    expect(stripeUrl(value, 'checkout')).toBeNull();

  expect(stripeUrl('https://checkout.stripe.com/c/pay/x', 'checkout')).toBe(
    'https://checkout.stripe.com/c/pay/x',
  );
  expect(stripeUrl('https://billing.stripe.com/p/session/x', 'portal')).toBe(
    'https://billing.stripe.com/p/session/x',
  );
  const order = {
    status: 'pending',
    checkoutState: 'open',
    checkoutExpiresAt: '2030-01-01T00:00:00Z',
    checkoutUrl: 'https://checkout.stripe.com/c/pay/x',
  } as BillingOrderView;

  expect(openCheckout(order, 0)).toBe(order.checkoutUrl);
  expect(openCheckout({ ...order, status: 'paid' }, 0)).toBeNull();
  expect(openCheckout({ ...order, checkoutState: 'preparing' }, 0)).toBeNull();
  expect(openCheckout({ ...order, checkoutExpiresAt: null }, 0)).toBeNull();
  expect(openCheckout(order, Date.parse('2030-01-02'))).toBeNull();
});
it('登录next白名单只携带本地orderId，不接受订单查询中的凭据或任意页', () => {
  expect(localOrderId(`?orderId=${id}`)).toBe(id);
  expect(localOrderId('?orderId=cus_123')).toBeNull();
  expect(safeNext(`/en/billing/return/?orderId=${id}`)).toBe(`/en/billing/return/?orderId=${id}`);
  for (const bad of [
    `/en/billing/return/?orderId=${id}&token=x`,
    '/en/unknown/',
    '/en/billing/return/?customer=cus_x',
    '/en/billing',
  ])
    expect(safeNext(bad)).toBeNull();
});
it('请求带同源Cookie/no-store和AbortSignal，合同不合法响应拒绝进入视图', async () => {
  const signal = new AbortController().signal;
  const fetcher = vi.fn(async () => Response.json({ offers: [] }));
  vi.stubGlobal('fetch', fetcher);

  await expect(billingApi.offers(signal)).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledWith(
    '/api/v1/billing/offers',
    expect.objectContaining({ credentials: 'same-origin', cache: 'no-store', signal }),
  );
  await expect(billingRequest(getBillingOffersContract, signal, { price: 1 })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('错误只暴露稳定行动，不将上游诊断message转入页面', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ code: 'unauthorized', message: 'secret-provider-payload' }, { status: 401 }),
    ),
  );

  await expect(billingApi.account()).rejects.toMatchObject({ action: 'reauth', status: 401 });
  await expect(billingApi.account()).rejects.not.toThrow('secret-provider-payload');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('invalid', { status: 500 })),
  );

  await expect(billingApi.account()).rejects.toBeInstanceOf(BillingError);
});
it.each([
  [401, '', 'reauth'],
  [401, '{"code":"internal_error"}', 'reauth'],
  [503, '{"code":"unauthorized"}', 'report_defect'],
  [403, '{"code":"unauthorized"}', 'report_defect'],
  [409, '{"code":"conflict"}', 'reread_then_retry'],
] as const)('受保护账单返回 %s 且正文为 %s 时客户端执行 %s', async (status, body, action) => {
  vi.stubGlobal('fetch', async () => new Response(body, { status }));
  await expect(billingApi.account()).rejects.toMatchObject({ action, status });
});
it('公开验证码请求的 401 不退出已登录的账单账号', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ code: 'unauthorized' }, { status: 401 }));
  await expect(
    billingApi.challenge('test@example.com', 'en-US', new AbortController().signal),
  ).rejects.toMatchObject({ action: 'report_defect', status: 401 });
});
describe('有界本地轮询', () => {
  it('到终态停止且只读接口，不继续等待', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const receive = vi.fn();
    const read = vi.fn().mockResolvedValueOnce('pending').mockResolvedValue('paid');
    const running = pollBilling(read, (value) => value === 'paid', receive, controller.signal);
    await vi.advanceTimersByTimeAsync(1500);
    await running;

    expect(read).toHaveBeenCalledTimes(2);
    expect(receive).toHaveBeenLastCalledWith('paid');
  });
  it('30秒后停止且保留pending，不改成付款失败', async () => {
    vi.useFakeTimers();
    const receive = vi.fn();
    const read = vi.fn(async () => 'pending');
    const running = pollBilling(read, () => false, receive, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(30_001);
    await running;

    expect(read.mock.calls.length).toBe(20);
    expect(receive).toHaveBeenLastCalledWith('pending');
  });
  it('账户失效时迟到回执不落地，挂起等待取消后不继续请求', async () => {
    const controller = new AbortController();
    const receive = vi.fn();
    let finish!: (value: string) => void;
    const running = pollBilling(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
      () => true,
      receive,
      controller.signal,
    );
    controller.abort();
    finish('paid');
    await running;

    expect(receive).not.toHaveBeenCalled();
  });
});

it('即使只读请求悬挂，30秒仍结束轮询并中止该网络请求', async () => {
  vi.useFakeTimers();
  const read = vi.fn((_signal: AbortSignal) => new Promise<string>(() => undefined));
  const receive = vi.fn();
  const running = pollBilling(read, () => false, receive, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(30_000);
  await running;

  expect(read).toHaveBeenCalledOnce();
  expect(read.mock.calls[0]![0].aborted).toBe(true);
  expect(receive).not.toHaveBeenCalled();
});

it('删号复验仅在发码和重发时标明邮件用途，复验与永久删除不携带用途头', async () => {
  const signal = new AbortController().signal;
  const proof = 'p'.repeat(43);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ challengeToken: 'first', resendAfterSeconds: 0 }))
    .mockResolvedValueOnce(Response.json({ challengeToken: 'second', resendAfterSeconds: 60 }))
    .mockResolvedValueOnce(Response.json({ kind: 'verified', proof }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetcher);

  await billingApi.challenge('owner@example.com', 'zh-CN', signal);
  const { challengeToken } = await billingApi.challenge('owner@example.com', 'zh-CN', signal);
  const verification = { action: 'email' as const, challengeToken, emailOtpCode: '123456' };
  await expect(billingApi.deletionAuth(verification, signal)).resolves.toEqual({
    kind: 'verified',
    proof,
  });
  await billingApi.deleteAccount({ proof }, signal);

  const sent = fetcher.mock.calls.map(([, init]) => ({
    purpose: new Headers(init.headers).get(EMAIL_OTP_PURPOSE_HEADER),
    body: JSON.parse(init.body),
  }));
  const challenge = {
    purpose: 'delete_account',
    body: { email: 'owner@example.com', locale: 'zh-CN' },
  };
  expect(sent).toEqual([
    challenge,
    challenge,
    { purpose: null, body: verification },
    { purpose: null, body: { proof } },
  ]);
});

it('每个Billing调用只使用契约规定的路径、方法与正文，不接受Stripe对象路由', async () => {
  const fetcher = vi.fn(async () => Response.json({ code: 'not_found' }, { status: 404 }));
  vi.stubGlobal('fetch', fetcher);
  const acceptance = {
    locale: 'en-US' as const,
    termsVersion: '2026-11-02',
    refundPolicyVersion: '2026-11-02',
  };
  const scenarios = [
    [() => billingApi.session(), '/auth/website-sessions/current', 'GET'],
    [() => billingApi.plans(), '/billing/plans', 'GET'],
    [
      () =>
        billingApi.createOrder({
          requestId: id,
          offerId: 'pressay_pro_monthly_usd_v2',
          acceptance,
        }),
      '/billing/orders',
      'POST',
    ],
    [() => billingApi.order(id), `/billing/orders/${id}`, 'GET'],
    [() => billingApi.reconcile(id), `/billing/orders/${id}/reconcile`, 'POST'],
    [
      () => billingApi.signOut(new AbortController().signal),
      '/auth/website-sessions/current',
      'DELETE',
    ],
    [
      () =>
        billingApi.deleteAccount(
          { challengeToken: 'challenge', emailOtpCode: '123456' },
          new AbortController().signal,
        ),
      '/me',
      'DELETE',
    ],
    [
      () => billingApi.challenge('a@example.com', 'en-US', new AbortController().signal),
      '/browser/auth/email-otp/challenges',
      'POST',
    ],
    [() => billingApi.portal('en-US'), '/billing/portal-sessions', 'POST'],
  ] as const;
  for (const [call, path, method] of scenarios) {
    await expect(call()).rejects.toMatchObject({ status: 404 });
    expect(fetcher).toHaveBeenLastCalledWith(`/api/v1${path}`, expect.objectContaining({ method }));
  }
});
it('仅通过响应schema的真实Catalog进入消费方；非法URL与缺少orderId被拒绝', async () => {
  const { billingCatalog: catalog } = await import('../browser/billing-fixture');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(catalog)),
  );

  expect(await billingApi.offers()).toEqual(catalog);
  expect(stripeUrl('not a url', 'checkout')).toBeNull();
  expect(localOrderId('')).toBeNull();
});
it('轮询读取故障交给恢复界面；终止期间的网络拒绝不会污染新账户', async () => {
  await expect(
    pollBilling(
      async () => {
        throw new Error('offline');
      },
      () => false,
      vi.fn(),
      new AbortController().signal,
    ),
  ).rejects.toThrow('offline');
  const controller = new AbortController();
  const receive = vi.fn();
  await pollBilling(
    async () => {
      controller.abort();
      throw new Error('aborted');
    },
    () => false,
    receive,
    controller.signal,
  );

  expect(receive).not.toHaveBeenCalled();

  await pollBilling(
    async () => 'pending',
    () => false,
    receive,
    controller.signal,
  );

  expect(receive).not.toHaveBeenCalled();
});
it('观察者使账户失效时，不再排下一次轮询', async () => {
  const controller = new AbortController();
  const read = vi.fn(async () => 'pending');
  await pollBilling(
    read,
    () => false,
    () => controller.abort(),
    controller.signal,
  );

  expect(read).toHaveBeenCalledOnce();
});
it('历史桌面协议帮助器保留fragment安全边界和开发主机白名单', async () => {
  const { handoffDeepLink, desktopSchemeForHost } = await import('../../src/lib/desktop-app-link');

  expect(handoffDeepLink('pressay-dev', 'public-test-ticket')).toBe(
    'pressay-dev://auth/handoff#ticket=public-test-ticket',
  );
  expect(desktopSchemeForHost('127.0.0.1')).toBe('pressay-dev');
  expect(desktopSchemeForHost('192.168.1.2', 'development', true)).toBe('pressay-dev');
  expect(desktopSchemeForHost('192.168.1.2', 'production', true)).toBeNull();
  expect(desktopSchemeForHost('pressay.ai')).toBe('pressay');
});

it('登出和删号接受204，无需读取空响应JSON', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 204 })),
  );

  await expect(billingApi.signOut(new AbortController().signal)).resolves.toBeNull();
  await expect(
    billingApi.deleteAccount(
      { challengeToken: 'challenge', emailOtpCode: '123456' },
      new AbortController().signal,
    ),
  ).resolves.toBeNull();
});
it('登录next只接受新账单页，旧页不再提供兼容', () => {
  for (const prefix of ['en', 'zh-hans', 'zh-hant']) {
    expect(safeNext(`/${prefix}/billing-subscription/`)).toBe(`/${prefix}/billing-subscription/`);
    expect(safeNext(`/${prefix}/billing/`)).toBeNull();
  }
});

it('Store subscriptions that have ended, or will not renew and no longer grant access, are not managed', () => {
  vi.useFakeTimers({ now: Date.parse('2027-01-01T00:00:00Z') });
  type StoreSubscription = NonNullable<GetBillingAccountResponse['storeSubscriptions']>[number];
  const subscription = (
    value: string,
    overrides: Partial<StoreSubscription>,
  ): StoreSubscription => ({
    id: value,
    provider: 'apple',
    interval: 'year',
    productId: 'pressay_pro_yearly_v1',
    basePlanId: null,
    status: 'active',
    autoRenews: true,
    accessExpiresAt: null,
    managementUrl: null,
    canSwitchInterval: false,
    ...overrides,
  });
  const ids = (storeSubscriptions?: StoreSubscription[]) =>
    currentStoreSubscriptions({ storeSubscriptions } as GetBillingAccountResponse).map(
      (sub) => sub.id,
    );
  expect(ids()).toEqual([]);
  expect(
    ids([
      subscription('renewing', {}),
      subscription('ended', { status: 'ended' }),
      subscription('lapsed-without-expiry', { autoRenews: false }),
      subscription('lapsed', { autoRenews: false, accessExpiresAt: '2026-12-31T00:00:00Z' }),
      subscription('cancelled-with-access', {
        autoRenews: false,
        accessExpiresAt: '2027-02-01T00:00:00Z',
      }),
    ]),
  ).toEqual(['renewing', 'cancelled-with-access']);
});

it('官网向当前会话查询注销方式', async () => {
  const options = { kind: 'options', current: 'apple', methods: ['apple', 'email_otp'] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(options)),
  );
  expect(
    await billingApi.deletionAuth({ action: 'options' }, new AbortController().signal),
  ).toEqual(options);
  expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain('/me/deletion-auth');
});
