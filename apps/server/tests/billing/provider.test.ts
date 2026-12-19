import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';

import {
  OFFERS,
  STRIPE_TAX_CODE,
  offerById,
  type BillingConfig,
  type CommandRow,
  type SubscriptionRow,
  type AccountRow,
  type OrderRow,
  type AttemptRow,
} from '../../src/modules/billing/model.js';
import { PressayStripeProvider, ForeignBillingObject } from '../../src/modules/billing/provider.js';

interface Request {
  path: string;
  method: string;
  data: URLSearchParams;
}
class JsonResponse extends Stripe.HttpClientResponse {
  constructor(private readonly body: unknown) {
    super(200, { 'request-id': 'req_pressay_fixture' });
  }
  override toJSON(): Promise<unknown> {
    return Promise.resolve(structuredClone(this.body));
  }
  override getRawResponse(): object {
    return {};
  }
}
class Transport extends Stripe.HttpClient {
  readonly requests: Request[] = [];
  constructor(private readonly responses: unknown[]) {
    super();
  }
  override getClientName(): string {
    return 'pressay-fixture';
  }
  override async makeRequest(
    ...args: Parameters<Stripe.HttpClient['makeRequest']>
  ): Promise<Stripe.HttpClientResponse> {
    this.requests.push({
      path: args[2],
      method: args[3],
      data: new URLSearchParams(args[5]),
    });
    const body = this.responses.shift();
    if (body === undefined) throw new Error('Unexpected Stripe call');
    return new JsonResponse(body);
  }
  expectConsumed(): void {
    expect(this.responses).toHaveLength(0);
  }
}
const config: BillingConfig = {
  enabled: true,
  realm: 'global',
  environment: 'sandbox',
  accountId: 'acct_pressay',
  secretKey: 'sk_test_pressay_fixture',
  webhookSecret: 'whsec_pressay_fixture',
  paymentMethodConfigurationId: 'pmc_pressay',
  monthlyPaymentMethodConfigurationId: 'pmc_pressaymonthly',
  portalConfigurationId: 'bpc_pressay',
  alipayRecurringEnabled: false,
  automaticTaxEnabled: false,
  websiteOrigin: 'http://127.0.0.1:10041',
};
const account = {
  id: 'acct_pressay',
  charges_enabled: true,
  details_submitted: true,
  country: 'HK',
  default_currency: 'usd',
};
const method = (on: boolean) => ({
  available: true,
  display_preference: { value: on ? 'on' : 'off' },
});
const pmc = {
  id: 'pmc_pressay',
  active: true,
  livemode: false,
  card: method(true),
  link: method(false),
  apple_pay: method(false),
  google_pay: method(false),
  alipay: method(false),
};
const list = (data: unknown[]) => ({
  object: 'list',
  data,
  has_more: false,
  url: '/v1/prices',
});
const price = {
  id: 'price_month',
  object: 'price',
  active: true,
  livemode: false,
  product: 'prod_pressay',
  lookup_key: OFFERS[0]!.id,
  currency: 'usd',
  unit_amount: 1500,
  billing_scheme: 'per_unit',
  type: 'recurring',
  tax_behavior: 'unspecified',
  recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
  custom_unit_amount: null,
  tiers_mode: null,
  transform_quantity: null,
  metadata: {},
};
const product = {
  id: 'prod_pressay',
  object: 'product',
  active: true,
  livemode: false,
  default_price: 'price_month',
  tax_code: STRIPE_TAX_CODE,
  statement_descriptor: 'PRESSAY',
  metadata: {},
};
const taxSettings = {
  object: 'tax.settings',
  livemode: false,
  status: 'active',
  defaults: { provider: 'stripe', tax_behavior: 'inferred_by_currency', tax_code: STRIPE_TAX_CODE },
  head_office: null,
  status_details: { active: {}, pending: { missing_fields: [] } },
};
const metadata = {
  product: 'pressay',
  realm: 'global',
  environment: 'sandbox',
  billing_account_id: 'account_local',
  initial_order_id: 'order_local',
};
const start = 2_000_000_000;
const boundary = start + 2_592_000;
const subscription = {
  id: 'sub_pressay',
  customer: 'cus_pressay',
  livemode: false,
  status: 'active',
  currency: 'usd',
  collection_method: 'charge_automatically',
  cancel_at_period_end: false,
  schedule: null,
  latest_invoice: null,
  canceled_at: null,
  ended_at: null,
  metadata,
  items: {
    has_more: false,
    data: [
      {
        id: 'si_pressay',
        quantity: 1,
        price: { id: 'price_month' },
        current_period_start: start,
        current_period_end: boundary,
      },
    ],
  },
};
const localSubscription: SubscriptionRow = {
  id: 'sub_local',
  billing_account_id: 'account_local',
  initial_order_id: 'order_local',
  provider_subscription_id: 'sub_pressay',
  provider_item_id: 'si_pressay',
  provider_schedule_id: null,
  offer_id: OFFERS[0]!.id,
  provider_price_id: 'price_month',
  status: 'active',
  period_starts_at: new Date(start * 1000),
  period_ends_at: new Date(boundary * 1000),
  cancel_at_period_end: false,
  scheduled_command_id: null,
  processing_command_id: null,
  revision: 0,
};
const command: CommandRow = {
  id: 'cmd_local',
  billing_account_id: 'account_local',
  subscription_id: 'sub_local',
  request_id: 'request_local',
  request_digest: 'digest',
  action: 'switch_interval',
  expected_revision: 0,
  target_offer_id: OFFERS[1]!.id,
  target_provider_price_id: 'price_year',
  effective_at: new Date(boundary * 1000),
  terms_version: '2026-11-02',
  refund_policy_version: '2026-11-02',
  acceptance_locale: 'en-US',
  state: 'processing',
  failure_code: null,
  provider_idempotency_key: 'pressay:command:local',
  created_at: new Date(start * 1000),
  accepted_at: new Date(start * 1000),
};
const portal = {
  id: 'bpc_pressay',
  object: 'billing_portal.configuration',
  active: true,
  livemode: false,
  features: {
    customer_update: { enabled: false, allowed_updates: [] },
    invoice_history: { enabled: true },
    payment_method_update: {
      enabled: true,
      payment_method_configuration: 'pmc_pressay',
    },
    subscription_cancel: {
      enabled: true,
      mode: 'at_period_end',
      proration_behavior: 'none',
    },
    subscription_update: { enabled: false, default_allowed_updates: [] },
  },
  metadata: {},
};
function setup(...responses: unknown[]): {
  provider: PressayStripeProvider;
  transport: Transport;
} {
  const transport = new Transport(responses);
  return {
    provider: new PressayStripeProvider(config, { httpClient: transport }),
    transport,
  };
}

describe('Pressay Stripe SDK 边界', () => {
  it.each([
    { reason: '月付配置关闭 Alipay', interval: 'month', alipayEnabled: false },
    { reason: '年付配置开启 Alipay', interval: 'year', alipayEnabled: true },
  ] as const)('$reason时不创建 Checkout', async ({ interval, alipayEnabled }) => {
    const transport = new Transport([account, { ...pmc, alipay: method(alipayEnabled) }]);
    const provider = new PressayStripeProvider(
      { ...config, alipayRecurringEnabled: true },
      { httpClient: transport },
    );
    const buyer = { ...accountFixture(), provider_customer_id: 'cus_pressay' };
    const order = { ...orderFixture(), interval };

    await expect(provider.checkout(buyer, order, attemptFixture())).rejects.toThrow();

    expect(transport.requests.every((request) => request.method === 'GET')).toBe(true);
    transport.expectConsumed();
  });

  it.each([
    {
      interval: 'month',
      enabled: true,
      expectedConfiguration: 'pmc_pressaymonthly',
      alipayInConfiguration: true,
      excluded: [],
    },
    {
      interval: 'year',
      enabled: true,
      expectedConfiguration: 'pmc_pressay',
      alipayInConfiguration: false,
      excluded: ['alipay'],
    },
    {
      interval: 'month',
      enabled: false,
      expectedConfiguration: 'pmc_pressay',
      alipayInConfiguration: false,
      excluded: ['alipay'],
    },
    {
      interval: 'year',
      enabled: false,
      expectedConfiguration: 'pmc_pressay',
      alipayInConfiguration: false,
      excluded: ['alipay'],
    },
  ] as const)(
    '按周期限定 Checkout 支付方式 $interval / Alipay $enabled',
    async ({ interval, enabled, expectedConfiguration, alipayInConfiguration, excluded }) => {
      const order =
        interval === 'month'
          ? orderFixture()
          : {
              ...orderFixture(),
              offer_id: OFFERS[1]!.id,
              interval,
              amount_minor: 12000,
              provider_price_id: 'price_year',
            };
      const session = {
        ...checkoutFixture(),
        amount_subtotal: Number(order.amount_minor),
        amount_total: Number(order.amount_minor),
      };
      const transport = new Transport([
        account,
        { ...pmc, alipay: method(alipayInConfiguration) },
        list([]),
        session,
      ]);
      const provider = new PressayStripeProvider(
        { ...config, alipayRecurringEnabled: enabled },
        { httpClient: transport },
      );
      await provider.checkout(
        { ...accountFixture(), provider_customer_id: 'cus_pressay' },
        order,
        attemptFixture(),
      );
      const request = transport.requests.at(-1)!.data;

      expect(request.get('payment_method_configuration')).toBe(expectedConfiguration);
      expect(request.getAll('excluded_payment_method_types[0]')).toEqual(excluded);
      expect(request.get('line_items[0][price]')).toBe(order.provider_price_id);
      expect(request.get('wallet_options[link][display]')).toBe('never');
      expect(request.has('payment_method_types[0]')).toBe(false);

      transport.expectConsumed();
    },
  );

  it.each([
    { interval: 'month', allowed: ['card', 'alipay'] },
    { interval: 'year', allowed: ['card'] },
  ])('续费及托管发票按 $interval 的支付方式限制收敛', async ({ interval, allowed }) => {
    // Alipay is still available for monthly subscription, so this example does not trigger customer Alipay clearing.
    const alipayInUse = list([
      { ...subscription, payment_settings: { payment_method_types: ['card', 'alipay'] } },
    ]);
    const transport = new Transport([
      { ...subscription, payment_settings: { payment_method_types: allowed } },
      alipayInUse,
      alipayInUse,
      alipayInUse,
    ]);
    const provider = new PressayStripeProvider(
      { ...config, alipayRecurringEnabled: true },
      { httpClient: transport },
    );
    const remote = {
      ...(await setup(subscription).provider.subscription(subscription.id)),
      paymentMethodTypes: ['card', 'alipay', 'link'],
    };
    const offer = OFFERS.find((value) => value.interval === interval)!;

    await provider.configureSubscriptionPayments(remote, offer);
    expect(Object.fromEntries(transport.requests[0]!.data)).toEqual(
      Object.fromEntries(
        allowed.map((method, index) => [
          `payment_settings[payment_method_types][${index}]`,
          method,
        ]),
      ),
    );

    await provider.configureSubscriptionPayments({ ...remote, paymentMethodTypes: allowed }, offer);
    await provider.configureSubscriptionPayments({ ...remote, status: 'cancelled' }, offer);
    expect(transport.requests.filter((request) => request.method === 'POST')).toHaveLength(1);

    transport.expectConsumed();
  });

  it('客户已无可用支付宝的订阅时移除保存的支付宝，Portal 只剩银行卡', async () => {
    const yearly = { ...subscription, payment_settings: { payment_method_types: ['card'] } };
    const ended = {
      ...subscription,
      id: 'sub_old',
      status: 'canceled',
      payment_settings: { payment_method_types: ['card', 'alipay'] },
    };
    const alipay = {
      id: 'pm_alipay',
      object: 'payment_method',
      type: 'alipay',
      livemode: false,
      customer: 'cus_pressay',
    };
    const transport = new Transport([
      account,
      pmc,
      portal,
      portal,
      list([yearly, ended]),
      list([alipay]),
      { ...alipay, customer: null },
      {
        id: 'bps_pressay',
        livemode: false,
        customer: 'cus_pressay',
        configuration: 'bpc_pressay',
        url: 'https://billing.stripe.com/p/session/test_fixture',
      },
    ]);
    const provider = new PressayStripeProvider(
      { ...config, alipayRecurringEnabled: true },
      { httpClient: transport },
    );
    await provider.portal('cus_pressay', 'en-US');
    const requests = transport.requests.map((request) => `${request.method} ${request.path}`);

    expect(
      requests.some((value) =>
        value.startsWith('GET /v1/customers/cus_pressay/payment_methods?type=alipay'),
      ),
    ).toBe(true);
    expect(requests.indexOf('POST /v1/payment_methods/pm_alipay/detach')).toBeGreaterThan(-1);
    expect(requests.indexOf('POST /v1/payment_methods/pm_alipay/detach')).toBeLessThan(
      requests.indexOf('POST /v1/billing_portal/sessions'),
    );

    transport.expectConsumed();
  });

  it.each([
    ['月付订阅仍使用支付宝', { payment_settings: { payment_method_types: ['card', 'alipay'] } }],
    ['订阅尚未收敛支付方式', { payment_settings: { payment_method_types: null } }],
    [
      '订阅不属于 Pressay',
      { metadata: { product: 'other' }, payment_settings: { payment_method_types: ['card'] } },
    ],
  ] as const)('%s时保留客户的支付宝', async (_, override) => {
    const transport = new Transport([list([{ ...subscription, ...override }])]);
    const provider = new PressayStripeProvider(
      { ...config, alipayRecurringEnabled: true },
      { httpClient: transport },
    );

    await provider.configureSubscriptionPayments(
      {
        ...(await setup(subscription).provider.subscription(subscription.id)),
        status: 'cancelled',
      },
      OFFERS[0]!,
    );
    expect(transport.requests.map((request) => request.path.split('?')[0])).toEqual([
      '/v1/subscriptions',
    ]);

    transport.expectConsumed();
  });

  it('年度支付方式收敛结果错误时保留失败供后台重试', async () => {
    for (const override of [
      { payment_settings: { payment_method_types: ['card', 'alipay'] } },
      { livemode: true, payment_settings: { payment_method_types: ['card'] } },
    ]) {
      const { provider } = setup({ ...subscription, ...override });
      await expect(
        provider.configureSubscriptionPayments(
          await setup(subscription).provider.subscription(subscription.id),
          OFFERS[1]!,
        ),
      ).rejects.toThrow();
    }
  });

  it('暂停收款时仍核验商户身份，拦截新购且拒绝错误商户的回调', async () => {
    const suspended = { ...account, charges_enabled: false };
    const { provider, transport } = setup(suspended, suspended, { ...suspended, id: 'acct_other' });
    await expect(provider.assertAccount()).resolves.toBeUndefined();
    await expect(provider.catalog(OFFERS[0]!)).rejects.toMatchObject({
      code: 'upstream_unavailable',
    });
    await expect(provider.assertAccount()).rejects.toMatchObject({ code: 'upstream_unavailable' });
    transport.expectConsumed();
  });
  it.each([true, false])(
    '新购 Alipay 开关为 %s 时仍核验月付实收 Invoice、PaymentIntent 与 Charge',
    async (enabled) => {
      const transport = new Transport([
        invoiceFixture(),
        { ...intentFixture(), payment_method_types: ['alipay'] },
        { ...chargeFixture(), payment_method_details: { type: 'alipay' } },
        balanceFixture(),
      ]);
      const provider = new PressayStripeProvider(
        { ...config, alipayRecurringEnabled: enabled },
        { httpClient: transport },
      );

      expect(await provider.payment(await provider.invoice('in_pressay'))).toMatchObject({
        intent: { status: 'succeeded', paymentMethodTypes: ['alipay'] },
        charge: { paymentMethodType: 'alipay', paid: true },
      });

      transport.expectConsumed();
    },
  );

  it.each(['requires_payment_method', 'requires_action', 'processing', 'canceled'])(
    'Alipay %s 不作为付款成功证明',
    async (status) => {
      const transport = new Transport([
        invoiceFixture(),
        { ...intentFixture(), status, amount_received: 0, payment_method_types: ['alipay'] },
      ]);
      const provider = new PressayStripeProvider(
        { ...config, alipayRecurringEnabled: true },
        { httpClient: transport },
      );

      expect(await provider.payment(await provider.invoice('in_pressay'))).toBeNull();
      expect(transport.requests.some((request) => request.path.startsWith('/v1/charges/'))).toBe(
        false,
      );

      transport.expectConsumed();
    },
  );
  it('billing-tax-automatic-default: 新购拒绝账户默认含税或环境漂移', async () => {
    for (const override of [
      { defaults: { ...taxSettings.defaults, tax_behavior: 'inclusive' } },
      { defaults: { ...taxSettings.defaults, tax_behavior: 'exclusive' } },
      { livemode: true },
    ]) {
      const { provider } = setup(account, pmc, list([price]), product, {
        ...taxSettings,
        ...override,
      });
      await expect(provider.catalog(OFFERS[0]!)).rejects.toThrow();
    }
    const transport = new Transport([
      account,
      pmc,
      list([price]),
      product,
      { ...taxSettings, status: 'pending' },
    ]);
    const provider = new PressayStripeProvider(
      { ...config, automaticTaxEnabled: true },
      { httpClient: transport },
    );

    await expect(provider.catalog(OFFERS[0]!)).rejects.toThrow();
  });

  it('billing-tax-checkout-subtotal: 创建与恢复均允许标价加税，拒绝错误小计和折扣', async () => {
    const local = { ...accountFixture(), provider_customer_id: 'cus_pressay' };
    const taxed = {
      ...checkoutFixture(),
      amount_total: 1650,
      total_details: { amount_tax: 150, amount_discount: 0, amount_shipping: 0 },
    };
    const created = setup(account, pmc, list([]), taxed);

    expect((await created.provider.checkout(local, orderFixture(), attemptFixture())).id).toBe(
      taxed.id,
    );
    expect((await setup(list([taxed])).provider.lookupCheckout(local, orderFixture()))?.id).toBe(
      taxed.id,
    );

    for (const override of [
      { amount_subtotal: 1400 },
      { amount_total: 1499 },
      { total_details: { ...taxed.total_details, amount_discount: 100 } },
    ]) {
      await expect(
        setup(list([{ ...taxed, ...override }])).provider.lookupCheckout(local, orderFixture()),
      ).rejects.toThrow();
    }
    const historical = { ...orderFixture(), offer_id: 'pressay_pro_monthly_usd_v1' };

    expect(offerById(historical.offer_id).taxInclusive).toBe(true);
    await expect(setup(list([taxed])).provider.lookupCheckout(local, historical)).rejects.toThrow();
  });
  it('billing-provider-catalog: 独立发现唯一 recurring Automatic USD Price并核验产品', async () => {
    const { provider, transport } = setup(account, pmc, list([price]), product, taxSettings);

    expect(await provider.catalog(OFFERS[0]!)).toEqual({
      productId: 'prod_pressay',
      priceId: 'price_month',
      taxCode: STRIPE_TAX_CODE,
    });

    const request = transport.requests.find((value) => value.path.startsWith('/v1/prices'))!;

    expect(
      new URL(`https://api.stripe.com${request.path}`).searchParams.get('lookup_keys[0]'),
    ).toBe(OFFERS[0]!.id);

    transport.expectConsumed();
  });

  it.each([
    { unit_amount: 1 },
    { currency: 'eur' },
    { type: 'one_time', recurring: null },
    { tax_behavior: 'inclusive' },
    { tax_behavior: 'exclusive' },
    {
      recurring: {
        interval: 'year',
        interval_count: 1,
        usage_type: 'licensed',
      },
    },
    { custom_unit_amount: { enabled: true } },
    { livemode: true },
  ])('billing-provider-catalog-drift: 漂移关闭新购 %j', async (override) => {
    const { provider } = setup(account, pmc, list([{ ...price, ...override }]), product);

    await expect(provider.catalog(OFFERS[0]!)).rejects.toThrow();
  });

  it.each(['link', 'apple_pay', 'google_pay', 'alipay'])(
    'billing-provider-wallet: 拒绝未授权方式 %s',
    async (name) => {
      const { provider, transport } = setup(account, {
        ...pmc,
        [name]: method(true),
      });

      await expect(provider.catalog(OFFERS[0]!)).rejects.toMatchObject({
        code: 'upstream_unavailable',
      });
      expect(transport.requests).toHaveLength(2);
    },
  );

  it('billing-provider-product: Product扣款名或缺失税码不能创建可购买映射', async () => {
    for (const override of [
      { statement_descriptor: 'TWINREAD' },
      { tax_code: null },
      { tax_code: 'txcd_10103100' },
      { active: false },
    ]) {
      const { provider } = setup(account, pmc, list([price]), {
        ...product,
        ...override,
      });
      await expect(provider.catalog(OFFERS[0]!)).rejects.toThrow();
    }
  });

  it('billing-provider-portal-binding: Portal必须使用受控PMC，不能回退默认支付方式', async () => {
    const wrong = {
      ...portal,
      features: {
        ...portal.features,
        payment_method_update: {
          enabled: true,
          payment_method_configuration: null,
        },
      },
    };
    const { provider, transport } = setup(account, pmc, wrong);

    await expect(provider.portal('cus_pressay', 'zh-CN')).rejects.toMatchObject({
      code: 'upstream_unavailable',
    });
    expect(transport.requests.some((value) => value.method === 'POST')).toBe(false);
  });

  it.each([
    { enabled: false },
    { mode: 'immediately' },
    { proration_behavior: 'create_prorations' },
  ])('Portal拒绝取消能力缺失或即时取消／按比例结算 %j', async (override) => {
    const drift = {
      ...portal,
      features: {
        ...portal.features,
        subscription_cancel: { ...portal.features.subscription_cancel, ...override },
      },
    };
    const { provider, transport } = setup(account, pmc, drift, drift);

    await expect(provider.portal('cus_pressay', 'en-US')).rejects.toMatchObject({
      code: 'upstream_unavailable',
    });
    expect(
      transport.requests.some((request) => request.path === '/v1/billing_portal/sessions'),
    ).toBe(false);
  });

  it('[billing.portal-controlled-return] billing-provider-portal: 受限Portal回跳从配置生成，不含客户端任意URL', async () => {
    const { provider, transport } = setup(account, pmc, portal, portal, {
      id: 'bps_pressay',
      livemode: false,
      customer: 'cus_pressay',
      configuration: 'bpc_pressay',
      url: 'https://billing.stripe.com/p/session/test_fixture',
    });

    expect(await provider.portal('cus_pressay', 'zh-TW')).toBe(
      'https://billing.stripe.com/p/session/test_fixture',
    );

    const request = transport.requests.at(-1)!;

    expect(request.data.get('configuration')).toBe('bpc_pressay');
    expect(request.data.get('customer')).toBe('cus_pressay');
    expect(request.data.get('return_url')).toBe(
      'http://127.0.0.1:10041/zh-hant/billing-subscription/',
    );

    transport.expectConsumed();
  });

  it.each(['month', 'year'] as const)(
    '[billing.switch-period-boundary] billing-provider-switch-boundary: Schedule保留当前phase，下一期换价且不按比例结算 %s',
    async (from) => {
      const target = from === 'month' ? 'year' : 'month';
      const currentPrice = `price_${from}`;
      const targetPrice = `price_${target}`;
      const currentEnd = from === 'month' ? boundary : start + 31536000;
      const current = {
        ...subscription,
        items: {
          has_more: false,
          data: [
            {
              ...subscription.items.data[0]!,
              price: { id: currentPrice },
              current_period_end: currentEnd,
            },
          ],
        },
      };
      const local = {
        ...localSubscription,
        provider_price_id: currentPrice,
        period_ends_at: new Date(currentEnd * 1000),
      };
      const change = {
        ...command,
        target_provider_price_id: targetPrice,
        target_offer_id: target === 'year' ? OFFERS[1]!.id : OFFERS[0]!.id,
        effective_at: new Date(currentEnd * 1000),
      };
      const scheduled = {
        id: 'sched_pressay',
        livemode: false,
        end_behavior: 'release',
        metadata: { billing_command_id: command.id },
        phases: [
          {
            start_date: start,
            end_date: currentEnd,
            items: [{ price: currentPrice, quantity: 1 }],
            proration_behavior: 'none',
          },
          {
            start_date: currentEnd,
            billing_cycle_anchor: 'phase_start',
            items: [{ price: targetPrice, quantity: 1 }],
            proration_behavior: 'none',
          },
        ],
      };
      const { provider, transport } = setup(
        current,
        list([]),
        { id: 'sched_pressay' },
        { id: 'sched_pressay', livemode: false, phases: [] },
        scheduled,
        scheduled,
        { ...current, schedule: 'sched_pressay' },
      );

      const result = await provider.change(local, change);
      expect(result.priceId).toBe(currentPrice);
      expect(result.periodEnd).toEqual(new Date(currentEnd * 1000));

      const request = transport.requests.find(
        (value) => value.method === 'POST' && value.path.endsWith('/sched_pressay'),
      )!;

      expect(Object.fromEntries(request.data)).toMatchObject({
        'phases[0][start_date]': String(start),
        'phases[0][end_date]': String(currentEnd),
        'phases[0][items][0][price]': currentPrice,
        'phases[1][start_date]': String(currentEnd),
        'phases[1][items][0][price]': targetPrice,
        'phases[1][duration][interval]': target,
        'phases[1][billing_cycle_anchor]': 'phase_start',
        'phases[0][proration_behavior]': 'none',
        'phases[1][proration_behavior]': 'none',
        proration_behavior: 'none',
        end_behavior: 'release',
      });

      transport.expectConsumed();
    },
  );

  it('[billing.cancel-clears-switch] billing-provider-control: 期末取消先释放未来切换，恢复只恢复原周期', async () => {
    for (const action of ['cancel_at_period_end', 'resume'] as const) {
      const { provider, transport } = setup(
        { ...subscription, schedule: 'sched_pressay' },
        {},
        subscription,
        {
          ...subscription,
          cancel_at_period_end: action === 'cancel_at_period_end',
        },
      );
      await provider.change(localSubscription, {
        ...command,
        action,
        target_offer_id: null,
        target_provider_price_id: null,
      });
      const writes = transport.requests.filter((value) => value.method === 'POST');
      expect(writes[0]!.path).toBe('/v1/subscription_schedules/sched_pressay/release');
      expect(writes[1]!.path).toBe('/v1/subscriptions/sub_pressay');
      expect(writes[1]!.data.get('cancel_at_period_end')).toBe(
        String(action === 'cancel_at_period_end'),
      );
      expect(writes[1]!.data.get('proration_behavior')).toBe('none');
      expect(writes[1]!.data.has('items')).toBe(false);
    }
  });

  it('[ST-03/LC-09] Portal 的 cancel_at 等于本期截止时仍应识别为期末取消', async () => {
    // 2026-11-10 The real Sandbox Portal returns this combination; cannot rely solely on the old boolean field.
    const { provider, transport } = setup({
      ...subscription,
      cancel_at_period_end: false,
      cancel_at: subscription.items.data[0]!.current_period_end,
    });

    const observed = await provider.subscription('sub_pressay');
    expect(observed.cancelAtPeriodEnd).toBe(true);

    transport.expectConsumed();
  });

  it('billing-provider-identity: 订阅的Provider环境、归属和单一quantity逐项核验', async () => {
    for (const override of [
      { livemode: true },
      { metadata: { ...metadata, product: 'other-product' } },
      { metadata: { ...metadata, environment: 'live' } },
      { items: { ...subscription.items, has_more: true } },
      {
        items: {
          ...subscription.items,
          data: [{ ...subscription.items.data[0], quantity: 2 }],
        },
      },
    ]) {
      const { provider } = setup({ ...subscription, ...override });
      await expect(provider.subscription('sub_pressay')).rejects.toThrow();
    }
  });

  it('billing-provider-webhook: 原始字节验签后校验环境与账户，篡改字节被拒绝', () => {
    const { provider } = setup();
    const sdk = new Stripe(config.secretKey);
    const event = {
      id: 'evt_pressay',
      type: 'invoice.paid',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      data: { object: { id: 'in_pressay' } },
    };
    const verify = (override: Record<string, unknown>) => {
      const payload = JSON.stringify({ ...event, ...override });
      const signature = sdk.webhooks.generateTestHeaderString({
        payload,
        secret: config.webhookSecret,
      });
      return provider.event(Buffer.from(payload), signature);
    };

    expect(verify({})).toMatchObject({
      id: 'evt_pressay',
      objectType: 'invoice',
      objectId: 'in_pressay',
    });
    expect(() => verify({ livemode: true })).toThrow();
    expect(() => verify({ account: 'acct_foreign' })).toThrow();

    const raw = JSON.stringify(event);
    const signature = sdk.webhooks.generateTestHeaderString({
      payload: raw,
      secret: config.webhookSecret,
    });

    expect(() => provider.event(Buffer.from(`${raw} `), signature)).toThrow();
  });
  it('通过稳定的账号元数据恢复 Customer，并拒绝归属不明或已删除的记录', async () => {
    const local = accountFixture();
    const customer = { id: 'cus_pressay', livemode: false, metadata };
    const recovered = setup(list([{ ...customer, id: 'cus_other', metadata: {} }, customer]));

    expect(await recovered.provider.customer(local, 'fixture@example.test')).toBe('cus_pressay');
    expect(recovered.transport.requests.every((request) => request.method === 'GET')).toBe(true);

    const created = setup(list([]), customer);

    expect(await created.provider.customer(local, 'fixture@example.test')).toBe('cus_pressay');
    expect(created.transport.requests.at(-1)!.data.get('metadata[billing_account_id]')).toBe(
      local.id,
    );

    const bound = setup(customer);

    expect(
      await bound.provider.customer(
        { ...local, provider_customer_id: customer.id },
        'fixture@example.test',
      ),
    ).toBe(customer.id);

    for (const responses of [
      [list([customer, customer])],
      [{ ...customer, deleted: true }],
      [{ ...customer, metadata: { ...metadata, billing_account_id: 'foreign' } }],
    ]) {
      const { provider } = setup(...responses);
      await expect(
        provider.customer(
          {
            ...local,
            provider_customer_id:
              responses.length === 1 && !(responses[0] as { object?: string }).object
                ? customer.id
                : null,
          },
          'fixture@example.test',
        ),
      ).rejects.toThrow();
    }
  });

  it('创建 Checkout 时固定订阅价格、受控返回地址和支付配置，并禁用促销', async () => {
    const local = { ...accountFixture(), provider_customer_id: 'cus_pressay' };
    const { provider, transport } = setup(account, pmc, list([]), checkoutFixture());

    expect(await provider.checkout(local, orderFixture(), attemptFixture())).toMatchObject({
      id: 'cs_test_fixture',
      accountId: local.id,
      orderId: 'order_local',
    });

    const request = transport.requests.at(-1)!;

    expect(Object.fromEntries(request.data)).toMatchObject({
      mode: 'subscription',
      customer: 'cus_pressay',
      'line_items[0][price]': 'price_month',
      'line_items[0][quantity]': '1',
      payment_method_configuration: 'pmc_pressay',
      'wallet_options[link][display]': 'never',
      'automatic_tax[enabled]': 'false',
      'adaptive_pricing[enabled]': 'false',
      allow_promotion_codes: 'false',
      success_url: 'http://127.0.0.1:10041/en/billing/return/?orderId=order_local',
      cancel_url: 'http://127.0.0.1:10041/en/billing/return/?orderId=order_local',
    });
    expect(request.data.has('payment_intent_data')).toBe(false);

    transport.expectConsumed();
  });

  it('创建 Checkout 结果不明时只恢复一个远程会话，不新增扣款路径', async () => {
    const local = { ...accountFixture(), provider_customer_id: 'cus_pressay' };
    for (const persisted of [false, true]) {
      const { provider, transport } = setup(
        account,
        pmc,
        persisted ? checkoutFixture() : list([checkoutFixture()]),
      );
      await provider.checkout(local, orderFixture(), {
        ...attemptFixture(),
        provider_checkout_id: persisted ? 'cs_test_fixture' : null,
      });
      expect(transport.requests.every((request) => request.method === 'GET')).toBe(true);
      transport.expectConsumed();
    }
    for (const matches of [
      [checkoutFixture(), checkoutFixture()],
      [{ ...checkoutFixture(), amount_total: 1 }],
      [{ ...checkoutFixture(), currency: 'eur' }],
    ]) {
      await expect(
        setup(list(matches)).provider.lookupCheckout(local, orderFixture()),
      ).rejects.toThrow();
    }

    expect(await setup().provider.lookupCheckout(accountFixture(), orderFixture())).toBeNull();
    await expect(
      setup(account, pmc, list([])).provider.checkout(local, orderFixture(), {
        ...attemptFixture(),
        expires_at: new Date(),
      }),
    ).rejects.toThrow();
  });

  it('Checkout 映射拒绝跨账号归属及带凭据的 URL，且只让仍打开的会话过期', async () => {
    for (const override of [
      { mode: 'payment' },
      { customer: null },
      { metadata: { ...metadata, product: 'other-product' } },
      { metadata: { ...metadata, initial_order_id: '' } },
      { url: 'https://checkout.stripe.com.evil.test/pay' },
      { url: 'https://user:pass@checkout.stripe.com/pay' },
      { livemode: true },
    ]) {
      await expect(
        setup({ ...checkoutFixture(), ...override }).provider.readCheckout('cs_test_fixture'),
      ).rejects.toThrow();
    }
    const expired = setup(checkoutFixture(), {
      ...checkoutFixture(),
      status: 'expired',
      url: null,
    });

    expect((await expired.provider.expireCheckout('cs_test_fixture')).status).toBe('expired');
    expect(expired.transport.requests.at(-1)!.method).toBe('POST');

    const paid = setup({
      ...checkoutFixture(),
      status: 'complete',
      subscription: { id: 'sub_pressay' },
      customer: { id: 'cus_pressay' },
      url: null,
    });

    expect(await paid.provider.expireCheckout('cs_test_fixture')).toMatchObject({
      status: 'complete',
      subscriptionId: 'sub_pressay',
    });
    expect(paid.transport.requests).toHaveLength(1);
  });

  it('支付凭证从已付款 Invoice 精确关联成功的 Intent、Charge 和结算事务', async () => {
    const { provider, transport } = setup(
      invoiceFixture(),
      intentFixture(),
      chargeFixture(),
      balanceFixture(),
    );
    const invoice = await provider.invoice('in_pressay');
    const payment = await provider.payment(invoice);
    expect(payment).toMatchObject({
      invoice: { id: 'in_pressay', amountPaid: 1500 },
      intent: { id: 'pi_pressay' },
      charge: { id: 'ch_pressay', paid: true },
      balance: { amount: 1500, fee: 74, net: 1426, sourceId: 'ch_pressay' },
    });
    expect(transport.requests.map((request) => request.path.split('?')[0])).toEqual([
      '/v1/invoices/in_pressay',
      '/v1/payment_intents/pi_pressay',
      '/v1/charges/ch_pressay',
      '/v1/balance_transactions/txn_pressay',
    ]);

    transport.expectConsumed();
    const delayed = setup(invoiceFixture(), intentFixture(), chargeFixture(), null);

    expect(
      (await delayed.provider.payment(await delayed.provider.invoice('in_pressay')))?.balance,
    ).toBeNull();
  });

  it('支付凭证拒绝金额、Customer 或币种不符，以及未经批准的支付方式', async () => {
    for (const override of [
      { paid: false },
      { payment_intent: 'pi_foreign' },
      { customer: 'cus_foreign' },
      { amount: 1 },
      { currency: 'eur' },
      { payment_method_details: { type: 'link' } },
      { payment_method_details: { type: 'alipay' } },
    ]) {
      const { provider } = setup(invoiceFixture(), intentFixture(), {
        ...chargeFixture(),
        ...override,
      });
      await expect(provider.payment(await provider.invoice('in_pressay'))).rejects.toThrow();
    }
    for (const override of [
      { customer: 'cus_foreign' },
      { amount_received: 1 },
      { currency: 'eur' },
    ]) {
      const { provider } = setup(
        invoiceFixture(),
        { ...intentFixture(), ...override },
        chargeFixture(),
      );
      await expect(provider.payment(await provider.invoice('in_pressay'))).rejects.toThrow();
    }
    for (const override of [{ status: 'requires_action' }, { latest_charge: null }]) {
      const { provider } = setup(invoiceFixture(), { ...intentFixture(), ...override });
      expect(await provider.payment(await provider.invoice('in_pressay'))).toBeNull();
    }
    const noPayment = setup(invoiceFixture());

    const invoice = await noPayment.provider.invoice('in_pressay');
    expect(await noPayment.provider.payment({ ...invoice, status: 'open' })).toBeNull();
    expect(await noPayment.provider.payment({ ...invoice, amountPaid: 0 })).toBeNull();
    await expect(noPayment.provider.payment({ ...invoice, payments: [] })).rejects.toThrow();
    await expect(
      noPayment.provider.payment({
        ...invoice,
        payments: [...invoice.payments, ...invoice.payments],
      }),
    ).rejects.toThrow();
  });

  it('Invoice 列表返回完整快照，退款归属由原发票付款确定', async () => {
    const invoices = setup(list([{ id: 'in_pressay' }]), invoiceFixture());

    expect(await invoices.provider.invoices('sub_pressay')).toMatchObject([
      { id: 'in_pressay', subscriptionId: 'sub_pressay' },
    ]);

    const refund = {
      id: 're_pressay',
      amount: 500,
      currency: 'usd',
      status: 'succeeded',
      charge: 'ch_pressay',
      payment_intent: 'pi_pressay',
      created: start,
      metadata: {},
    };
    const owned = setup(
      refund,
      chargeFixture(),
      list([{ invoice: 'in_pressay' }]),
      invoiceFixture(),
    );

    expect(await owned.provider.refund(refund.id)).toMatchObject({ id: refund.id, amount: 500 });

    const foreign = setup(refund, chargeFixture(), list([{ invoice: 'in_foreign' }]), {
      ...invoiceFixture(),
      parent: { subscription_details: { metadata: { product: 'other-product' } } },
    });

    await expect(foreign.provider.refund(refund.id)).rejects.toThrow(ForeignBillingObject);
    await expect(setup({ ...refund, charge: null }).provider.refund(refund.id)).rejects.toThrow(
      ForeignBillingObject,
    );

    const dispute = {
      id: 'dp_pressay',
      livemode: false,
      amount: 1500,
      currency: 'usd',
      status: 'needs_response',
      charge: 'ch_pressay',
      payment_intent: 'pi_pressay',
      created: start,
      metadata: {},
      evidence_details: {},
    };
    const ownedDispute = setup(
      dispute,
      chargeFixture(),
      list([{ invoice: { id: 'in_pressay' } }]),
      invoiceFixture(),
    );

    expect(await ownedDispute.provider.dispute(dispute.id)).toMatchObject({
      id: dispute.id,
      chargeId: 'ch_pressay',
    });
    await expect(
      setup(dispute, { ...chargeFixture(), payment_intent: null }).provider.dispute(dispute.id),
    ).rejects.toThrow(ForeignBillingObject);
  });

  it('资源对账逐阶段分页，过滤外部资源，并且不保留事件日志', async () => {
    const subscriptions = setup({
      ...list([
        { ...subscription, created: start },
        {
          ...subscription,
          id: 'sub_foreign',
          metadata: { product: 'other-product' },
          created: start,
        },
      ]),
      has_more: true,
    });

    expect(await subscriptions.provider.scan(null)).toMatchObject({
      cursor: 'subscriptions:sub_foreign',
      events: [{ objectType: 'subscription', objectId: 'sub_pressay' }],
    });

    const invoices = setup(list([invoiceFixture()]));

    expect(await invoices.provider.scan('invoices:in_previous')).toMatchObject({
      cursor: 'charges',
      events: [{ objectType: 'invoice', objectId: 'in_pressay' }],
    });
    expect(invoices.transport.requests[0]!.path).toContain('starting_after=in_previous');

    const charges = setup(
      list([
        chargeFixture(),
        {
          ...chargeFixture(),
          id: 'ch_orphan',
          payment_intent: null,
          metadata: { product: 'pressay' },
        },
        { ...chargeFixture(), id: 'ch_failed', paid: false },
      ]),
      list([{ invoice: 'in_pressay' }]),
      invoiceFixture(),
    );

    expect(await charges.provider.scan('charges')).toMatchObject({
      cursor: 'refunds',
      events: [{ objectId: 'in_pressay' }, { objectId: 'orphan:ch_orphan' }],
    });

    for (const stage of ['refunds', 'disputes']) {
      const type = stage === 'refunds' ? 'refund' : 'dispute';
      const scan = setup(
        list([
          { id: 'owned', charge: 'ch_pressay', created: start },
          { id: 'empty', charge: null, created: start },
        ]),
        chargeFixture(),
        list([{ invoice: 'in_pressay' }]),
        invoiceFixture(),
      );
      expect(await scan.provider.scan(stage)).toMatchObject({
        cursor: stage === 'refunds' ? 'disputes' : null,
        events: [{ objectType: type, objectId: 'owned' }],
      });
      scan.transport.expectConsumed();
    }

    await expect(setup().provider.scan('unknown')).rejects.toThrow();
    await expect(
      setup(list([{ ...subscription, livemode: true }])).provider.scan(null),
    ).rejects.toThrow();
  });

  it('立即终止时先释放后续计划，再停止周期扣款，不按比例计费', async () => {
    const cancelled = { ...subscription, status: 'canceled' };
    const terminal = setup(cancelled);

    expect((await terminal.provider.cancel('sub_pressay')).status).toBe('cancelled');
    expect(terminal.transport.requests).toHaveLength(1);

    const active = setup(
      { ...subscription, schedule: 'sched_pressay' },
      {},
      subscription,
      cancelled,
      cancelled,
      cancelled,
    );

    expect((await active.provider.cancel('sub_pressay')).status).toBe('cancelled');

    const writes = active.transport.requests.filter((request) => request.method !== 'GET');

    expect(writes[0]!.path).toBe('/v1/subscription_schedules/sched_pressay/release');
    expect(writes[1]!.method).toBe('DELETE');
    expect(
      Object.fromEntries(new URL(writes[1]!.path, 'https://api.stripe.com').searchParams),
    ).toMatchObject({ invoice_now: 'false', prorate: 'false' });

    active.transport.expectConsumed();
  });
});

function accountFixture(): AccountRow {
  return {
    id: 'account_local',
    user_id: 'user_local',
    realm: 'global',
    environment: 'sandbox',
    provider_account_id: config.accountId,
    provider_customer_id: null,
    revenuecat_project_id: null,
    revenuecat_app_user_id: null,
    deleting: false,
    deletion_accepted_at: null,
    deletion_cleanup_confirmed_at: null,
    monthly_pro_counted: false,
    yearly_pro_counted: false,
  };
}
function orderFixture(): OrderRow {
  return {
    id: 'order_local',
    billing_account_id: 'account_local',
    environment: 'sandbox',
    provider_account_id: config.accountId,
    request_id: 'req_local',
    request_digest: 'digest',
    kind: 'initial',
    subscription_id: null,
    provider_invoice_id: null,
    offer_id: OFFERS[0]!.id,
    interval: 'month',
    amount_minor: 1500,
    provider_product_id: 'prod_pressay',
    provider_price_id: 'price_month',
    terms_version: '2026-11-02',
    refund_policy_version: '2026-11-02',
    acceptance_locale: 'en-US',
    accepted_at: new Date(),
    status: 'pending',
    expires_at: null,
    paid_at: null,
    service_starts_at: null,
    service_ends_at: null,
    created_at: new Date(),
    buyer_country: null,
    buyer_subdivision: null,
    tax_collected_minor: null,
    tax_due_minor: null,
    tax_source_version: null,
    tax_registration: 'unknown',
  };
}
function attemptFixture(): AttemptRow {
  return {
    id: 'attempt_local',
    order_id: 'order_local',
    environment: 'sandbox',
    provider_account_id: config.accountId,
    status: 'preparing',
    provider_customer_id: 'cus_pressay',
    provider_checkout_id: null,
    checkout_url: null,
    provider_idempotency_key: 'fixture:checkout',
    expires_at: new Date(Date.now() + 3600000),
    created_at: new Date(),
  };
}
function checkoutFixture() {
  return {
    id: 'cs_test_fixture',
    livemode: false,
    mode: 'subscription',
    metadata,
    customer: 'cus_pressay',
    subscription: null,
    status: 'open',
    amount_subtotal: 1500,
    amount_total: 1500,
    currency: 'usd',
    url: 'https://checkout.stripe.com/c/pay/cs_test_fixture',
    expires_at: start + 3600,
  };
}
function invoiceFixture() {
  return {
    id: 'in_pressay',
    livemode: false,
    customer: 'cus_pressay',
    parent: { subscription_details: { subscription: 'sub_pressay', metadata } },
    amount_due: 1500,
    amount_paid: 1500,
    currency: 'usd',
    billing_reason: 'subscription_create',
    collection_method: 'charge_automatically',
    status: 'paid',
    attempted: true,
    status_transitions: { paid_at: start },
    period_start: start,
    period_end: boundary,
    created: start,
    payments: list([
      {
        id: 'ip_pressay',
        livemode: false,
        status: 'paid',
        amount_paid: 1500,
        currency: 'usd',
        status_transitions: { paid_at: start },
        payment: { payment_intent: 'pi_pressay' },
      },
    ]),
    payment_settings: { payment_method_types: ['card'] },
    automatic_tax: { enabled: false, status: null },
    hosted_invoice_url: null,
    lines: list([]),
    metadata,
  };
}
function intentFixture() {
  return {
    id: 'pi_pressay',
    livemode: false,
    amount: 1500,
    amount_received: 1500,
    currency: 'usd',
    customer: 'cus_pressay',
    status: 'succeeded',
    payment_method_types: ['card'],
    latest_charge: 'ch_pressay',
    metadata,
  };
}
function chargeFixture() {
  return {
    id: 'ch_pressay',
    livemode: false,
    amount: 1500,
    amount_refunded: 0,
    currency: 'usd',
    customer: 'cus_pressay',
    payment_intent: 'pi_pressay',
    balance_transaction: 'txn_pressay',
    payment_method_details: { type: 'card' },
    paid: true,
    refunded: false,
    receipt_url: null,
    billing_details: { address: { country: 'US' } },
    created: start,
    metadata,
  };
}
function balanceFixture() {
  return {
    id: 'txn_pressay',
    amount: 1500,
    fee: 74,
    net: 1426,
    currency: 'usd',
    source: 'ch_pressay',
    reporting_category: 'charge',
    status: 'available',
    type: 'charge',
  };
}
