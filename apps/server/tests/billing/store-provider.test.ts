import { createHmac } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { RevenueCatProvider } from '../../src/modules/billing/store-provider.js';
import { parseStoreBillingEnvironment } from '../../src/config/store-billing.js';
export const storeConfig = {
  projectId: 'proj_pressay',
  secretKey: 'sk_test_fixture',
  webhookAuthorization: 'a'.repeat(32),
  webhookSigningSecret: 's'.repeat(32),
  appleAppId: 'app_apple',
  applePublicKey: 'appl_fixture',
  appleEnabled: true,
  googleAppId: 'app_google',
  googlePackageName: 'com.deepflywheel.pressay',
  googlePublicKey: 'goog_fixture',
  googleEnabled: true,
  stripePublicKey: 'strp_fixture',
  reviewSandboxEnabled: false,
};
function signature(body: Buffer, time = Math.floor(Date.now() / 1000)) {
  return `t=${time},v1=${createHmac('sha256', storeConfig.webhookSigningSecret).update(`${time}.`).update(body).digest('hex')}`;
}
describe('RevenueCat trusted boundary', () => {
  it('仅绑定已注册的 Google 包，拒绝生产环境中的开发包', () => {
    expect(parseStoreBillingEnvironment({}).googlePackageName).toBe('com.deepflywheel.pressay');
    expect(
      parseStoreBillingEnvironment({
        NODE_ENV: 'development',
        PRESSAY_GOOGLE_PLAY_PACKAGE_NAME: 'com.deepflywheel.pressay.dev',
      }).googlePackageName,
    ).toBe('com.deepflywheel.pressay.dev');
    expect(() =>
      parseStoreBillingEnvironment({
        NODE_ENV: 'production',
        PRESSAY_GOOGLE_PLAY_PACKAGE_NAME: 'com.deepflywheel.pressay.dev',
      }),
    ).toThrow();
    expect(() =>
      parseStoreBillingEnvironment({ PRESSAY_GOOGLE_PLAY_PACKAGE_NAME: 'other.app' }),
    ).toThrow();
  });
  it.each([
    { status: 'trialing', expectedTransactionsPaid: [] },
    { status: 'active', expectedTransactionsPaid: [false] },
  ])(
    '[billing.store-unpaid-evidence] $status 订阅的零收入交易不作为付费凭证',
    async ({ status, expectedTransactionsPaid }) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            items: [
              {
                id: 'sub_trial',
                customer_id: 'known',
                original_customer_id: 'known',
                product_id: 'prod1',
                store: 'app_store',
                environment: 'sandbox',
                store_subscription_identifier: 'tx_trial',
                ownership: 'purchased',
                current_period_starts_at: 1000,
                current_period_ends_at: 2000,
                ends_at: 2000,
                status,
                auto_renewal_status: 'will_renew',
                gives_access: true,
                pending_payment: false,
              },
            ],
            next_page: null,
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            id: 'prod1',
            app_id: 'app_apple',
            store_identifier: 'pressay_pro_monthly_v1',
            type: 'subscription',
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            items: [
              {
                id: 'tx_trial',
                purchased_at: 1000,
                expiration_date: 2000,
                product_store_identifier: 'pressay_pro_monthly_v1',
                revenue_in_local_currency: { gross: 0, currency: 'USD' },
              },
            ],
            next_page: null,
          }),
        );
      const [result] = await new RevenueCatProvider(storeConfig, fetcher).subscriptions(
        'known',
        'sandbox',
      );
      expect(result?.transactions.map((transaction) => transaction.paid)).toEqual(
        expectedTransactionsPaid,
      );
    },
  );

  it('[billing.store-webhook-verification] 校验秘密、原始字节和交付时间戳；传输可省略环境', () => {
    const p = new RevenueCatProvider(storeConfig);
    const body = Buffer.from(
      JSON.stringify({
        api_version: '1.0',
        event: {
          id: 'event',
          type: 'TRANSFER',
          event_timestamp_ms: 1,
          transferred_from: ['old'],
          transferred_to: ['new'],
        },
      }),
    );

    expect(p.event(body, storeConfig.webhookAuthorization, signature(body))).toMatchObject({
      appUserIds: ['old', 'new'],
      environment: null,
      ignored: false,
    });
    expect(() => p.event(body, 'wrong', signature(body))).toThrow();
    expect(() => p.event(body, storeConfig.webhookAuthorization, signature(body, 1))).toThrow();
    expect(() =>
      p.event(
        Buffer.concat([body, Buffer.from(' ')]),
        storeConfig.webhookAuthorization,
        signature(body),
      ),
    ).toThrow();
  });
  it.each([
    { type: 'TEST' },
    { type: 'TEMPORARY_ENTITLEMENT_GRANT' },
    { type: 'INITIAL_PURCHASE', store: 'STRIPE' },
  ])('[billing.store-webhook-no-grant] RevenueCat 忽略 $type 事件 $store', (event) => {
    const provider = new RevenueCatProvider(storeConfig);
    const body = Buffer.from(
      JSON.stringify({
        api_version: '1.0',
        event: { id: 'e', event_timestamp_ms: 1, ...event },
      }),
    );

    const result = provider.event(body, storeConfig.webhookAuthorization, signature(body));

    expect(result.ignored).toBe(true);
  });

  it('[billing.store-environment-config] 拒绝部分配置，CN 和 bita 计费默认购买', () => {
    expect(parseStoreBillingEnvironment({})).toMatchObject({
      appleEnabled: false,
      googleEnabled: false,
    });
    expect(() => parseStoreBillingEnvironment({ PRESSAY_REVENUECAT_PROJECT_ID: 'proj' })).toThrow();
    expect(() =>
      parseStoreBillingEnvironment({ DF_REALM: 'cn', PRESSAY_APPLE_IAP_ENABLED: 'true' }),
    ).toThrow();
  });
  it('[billing.store-transactions-pagination] 获取每个周期，验证环境、拥有者、产品和限制的页数', async () => {
    const user = 'known';
    const sub = {
      id: 'sub1',
      customer_id: user,
      original_customer_id: user,
      product_id: 'prod1',
      store: 'app_store',
      environment: 'sandbox',
      store_subscription_identifier: 'tx1',
      ownership: 'purchased',
      current_period_starts_at: 1000,
      current_period_ends_at: 3000,
      ends_at: 3000,
      status: 'active',
      auto_renewal_status: 'will_renew',
      gives_access: true,
      pending_payment: false,
    };
    const transaction = (id: string, start: number) => ({
      id,
      purchased_at: start,
      product_store_identifier: 'pressay_pro_monthly_v1',
      expiration_date: start + 1000,
      revenue_in_local_currency: { gross: 15, currency: 'USD' },
    });
    const next = '/v2/projects/proj_pressay/subscriptions/sub1/transactions?starting_after=tx1';
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ items: [sub], next_page: null }))
      .mockResolvedValueOnce(
        Response.json({
          id: 'prod1',
          app_id: 'app_apple',
          store_identifier: 'pressay_pro_monthly_v1',
          type: 'subscription',
        }),
      )
      .mockResolvedValueOnce(Response.json({ items: [transaction('tx1', 1000)], next_page: next }))
      .mockResolvedValueOnce(Response.json({ items: [transaction('tx2', 2000)], next_page: null }));

    const result = await new RevenueCatProvider(storeConfig, fetcher).subscriptions(
      user,
      'sandbox',
    );
    expect(result[0]?.transactions.map((t) => t.id)).toEqual(['tx1', 'tx2']);
    expect(fetcher).toHaveBeenCalledTimes(4);

    const wrong = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ items: [{ ...sub, environment: 'production' }], next_page: null }),
      );

    await expect(
      new RevenueCatProvider(storeConfig, wrong).subscriptions(user, 'sandbox'),
    ).rejects.toThrow();

    const escape = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ items: [], next_page: 'https://attacker.invalid/steal' }));

    await expect(
      new RevenueCatProvider(storeConfig, escape).subscriptions(user, 'sandbox'),
    ).rejects.toThrow();
    expect(escape).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['app_store', 'expired', 'will_change_product', false],
    ['app_store', 'expired', 'will_renew', false],
    ['app_store', 'active', 'will_change_product', true],
    ['play_store', 'expired', 'will_change_product', true],
  ] as const)(
    '[billing.apple-expired-renewal] %s %s %s 的续扣关系为 %s',
    async (store, status, renewal, expected) => {
      const google = store === 'play_store';
      const sub = {
        id: 'sub1',
        customer_id: 'known',
        original_customer_id: 'known',
        product_id: 'prod1',
        store,
        environment: 'sandbox',
        store_subscription_identifier: 'tx1',
        ownership: 'purchased',
        current_period_starts_at: 1000,
        current_period_ends_at: 2000,
        ends_at: 2000,
        status,
        auto_renewal_status: renewal,
        gives_access: status === 'active',
        pending_payment: false,
      };
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ items: [sub], next_page: null }))
        .mockResolvedValueOnce(
          Response.json({
            id: 'prod1',
            app_id: google ? 'app_google' : 'app_apple',
            store_identifier: google ? 'pressay_pro:monthly' : 'pressay_pro_monthly_v1',
            type: 'subscription',
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            items: [
              {
                id: 'tx1',
                purchased_at: 1000,
                product_store_identifier: google ? 'pressay_pro:monthly' : 'pressay_pro_monthly_v1',
                expiration_date: 2000,
                revenue_in_local_currency: { gross: 15, currency: 'USD' },
              },
            ],
            next_page: null,
          }),
        );

      const [result] = await new RevenueCatProvider(storeConfig, fetcher).subscriptions(
        'known',
        'sandbox',
      );
      expect(result?.autoRenews).toBe(expected);
    },
  );
  it('[billing.store-stripe-import-transport] 仅使用 Stripe 公钥导入原始 Stripe 订阅和服务器身份', async () => {
    const user = randomUUID();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ subscriber: {} }));

    await new RevenueCatProvider(storeConfig, fetcher).importStripe(user, 'sub_original');
    expect(fetcher).toHaveBeenCalledTimes(1);

    const [url, request] = fetcher.mock.calls[0]!;

    expect(String(url)).toBe('https://api.revenuecat.com/v1/receipts');
    expect(request?.method).toBe('POST');

    const headers = new Headers(request?.headers);

    expect(headers.get('authorization')).toBe('Bearer strp_fixture');
    expect(headers.get('x-platform')).toBe('stripe');
    expect(JSON.parse(String(request?.body))).toEqual({
      app_user_id: user,
      fetch_token: 'sub_original',
      presented_offering_identifier: 'default',
    });
  });
  it('[billing.store-pending-payment] 当前付款尚未确认时不生成已付交易，既有已付交易仍可读取', async () => {
    const sub = {
      id: 'sub1',
      customer_id: 'known',
      original_customer_id: 'known',
      product_id: 'prod1',
      store: 'app_store',
      environment: 'sandbox',
      store_subscription_identifier: 'tx2',
      ownership: 'purchased',
      current_period_starts_at: 2000,
      current_period_ends_at: 3000,
      ends_at: 3000,
      status: 'active',
      auto_renewal_status: 'will_renew',
      gives_access: true,
      pending_payment: true,
    };
    const transaction = (id: string, start: number) => ({
      id,
      purchased_at: start,
      product_store_identifier: 'pressay_pro_monthly_v1',
      expiration_date: start + 1000,
      revenue_in_local_currency: { gross: 15, currency: 'USD' },
    });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ items: [sub], next_page: null }))
      .mockResolvedValueOnce(
        Response.json({
          id: 'prod1',
          app_id: 'app_apple',
          store_identifier: 'pressay_pro_monthly_v1',
          type: 'subscription',
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          items: [transaction('tx1', 1000), transaction('tx2', 2000)],
          next_page: null,
        }),
      );

    const [result] = await new RevenueCatProvider(storeConfig, fetcher).subscriptions(
      'known',
      'sandbox',
    );
    expect(result?.state).toBe('pending');
    expect(result?.transactions.map((t) => ({ id: t.id, paid: t.paid }))).toEqual([
      { id: 'tx1', paid: true },
      { id: 'tx2', paid: false },
    ]);
  });
  it.each([
    ['in_billing_retry', 'on_hold'],
    ['in_grace_period', 'grace'],
    ['active', 'pending'],
  ])(
    '[billing.google-zero-unpaid-period] Google 零长度未付款续费保留 %s 与历史已付记录',
    async (status, expectedState) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            items: [
              {
                id: 'sub_google',
                customer_id: 'known',
                original_customer_id: 'known',
                product_id: 'prod_google',
                store: 'play_store',
                environment: 'sandbox',
                store_subscription_identifier: 'original',
                ownership: 'purchased',
                current_period_starts_at: 2000,
                current_period_ends_at: 2000,
                ends_at: 2000,
                status,
                auto_renewal_status: 'will_renew',
                gives_access: false,
                pending_payment: true,
              },
            ],
            next_page: null,
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            id: 'prod_google',
            app_id: 'app_google',
            store_identifier: 'pressay_pro:monthly',
            type: 'subscription',
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            items: [
              {
                id: 'original',
                purchased_at: 1000,
                expiration_date: 2000,
                product_store_identifier: 'pressay_pro:monthly',
              },
              {
                id: 'original..0',
                purchased_at: 2000,
                expiration_date: 2000,
                product_store_identifier: 'pressay_pro:monthly',
              },
            ],
            next_page: null,
          }),
        );

      const [result] = await new RevenueCatProvider(storeConfig, fetcher).subscriptions(
        'known',
        'sandbox',
      );
      expect(result).toMatchObject({
        state: expectedState,
        originalId: 'original',
        accessExpiresAt: null,
      });
      expect(
        result?.transactions.map((transaction) => ({ id: transaction.id, paid: transaction.paid })),
      ).toEqual([
        { id: 'original', paid: true },
        { id: 'original..0', paid: false },
      ]);
    },
  );

  it.each([1000, 999])(
    '[billing.google-invalid-paid-period] Google 已付交易的无效截止 %s 仍拒绝验收',
    async (expirationDate) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            items: [
              {
                id: 'sub_google',
                customer_id: 'known',
                original_customer_id: 'known',
                product_id: 'prod_google',
                store: 'play_store',
                environment: 'sandbox',
                store_subscription_identifier: 'original',
                ownership: 'purchased',
                current_period_starts_at: 1000,
                current_period_ends_at: 2000,
                ends_at: 2000,
                status: 'active',
                auto_renewal_status: 'will_renew',
                gives_access: true,
                pending_payment: false,
              },
            ],
            next_page: null,
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            id: 'prod_google',
            app_id: 'app_google',
            store_identifier: 'pressay_pro:monthly',
            type: 'subscription',
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            items: [
              {
                id: 'original',
                purchased_at: 1000,
                expiration_date: expirationDate,
                product_store_identifier: 'pressay_pro:monthly',
              },
            ],
            next_page: null,
          }),
        );

      await expect(
        new RevenueCatProvider(storeConfig, fetcher).subscriptions('known', 'sandbox'),
      ).rejects.toThrow();
    },
  );
});
