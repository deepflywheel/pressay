import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '@deepflywheel/billing/stripe';
import { readServerEnvironment } from '../src/config/environment-names.js';

import { OFFERS, STRIPE_TAX_CODE, type BillingConfig } from '../src/modules/billing/model.js';
import { PressayStripeProvider } from '../src/modules/billing/provider.js';

const OWNER = {
  product: 'pressay',
  realm: 'global',
  environment: 'sandbox',
  purpose: 'billing-sandbox-catalog',
};
const CONFIG_NAME = 'Pressay Sandbox card-only v1';
const MONTHLY_CONFIG_NAME = 'Pressay Sandbox monthly card-alipay v1';
const namespace = 'pressay:sandbox:catalog-v1';
let stage = 'parameters';
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
const idOf = (value: string | { id: string } | null | undefined): string | null =>
  typeof value === 'string' ? value : (value?.id ?? null);
const delay = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export function sandboxOptions(
  input: NodeJS.ProcessEnv,
  args: readonly string[],
): {
  mode: 'configure-portal' | 'provision' | 'verify' | 'probe' | 'product-probe' | 'checkout-probe';
  config: BillingConfig;
  taxCode: string | null;
} {
  const modes = args.filter((arg) =>
    [
      '--configure-portal',
      '--provision',
      '--verify',
      '--probe',
      '--product-probe',
      '--checkout-probe',
    ].includes(arg),
  );
  if (modes.length !== 1)
    throw new Error(
      '指定且只指定 --configure-portal、--provision、--verify、--probe、--product-probe 或 --checkout-probe',
    );
  const taxIndex = args.indexOf('--tax-code');
  const taxCode = taxIndex < 0 ? null : (args[taxIndex + 1] ?? null);
  const known = new Set([...modes, '--tax-code', ...(taxCode ? [taxCode] : [])]);
  if (args.some((arg) => !known.has(arg))) throw new Error('未知参数');
  if (
    input.PRESSAY_STRIPE_ENVIRONMENT !== 'sandbox' ||
    !/^(sk|rk)_test_/.test(input.PRESSAY_STRIPE_SECRET_KEY ?? '')
  )
    throw new Error('仅允许显式 Sandbox 和 test key');
  if (
    [input.NODE_ENV, input.DF_ENVIRONMENT, input.RUN_MODE].some(
      (value) => value !== undefined && ['prod', 'production'].includes(value.toLowerCase()),
    ) ||
    readServerEnvironment(input).DF_REALM === 'cn'
  ) {
    throw new Error('禁止在 Production 或 CN 运行');
  }
  if (!/^acct_[A-Za-z0-9]+$/.test(input.PRESSAY_STRIPE_ACCOUNT_ID ?? ''))
    throw new Error('必须显式指定预期 Stripe Account');
  if (modes[0] === '--provision' && taxCode !== STRIPE_TAX_CODE) {
    throw new Error(
      'provision 必须通过 --tax-code 指定已核验存在的 Sandbox 税码；不代表 Live 专业复核',
    );
  }
  return {
    mode: modes[0]!.slice(2) as
      | 'configure-portal'
      | 'provision'
      | 'verify'
      | 'probe'
      | 'product-probe'
      | 'checkout-probe',
    taxCode,
    config: {
      enabled: false,
      realm: 'global',
      environment: 'sandbox',
      accountId: input.PRESSAY_STRIPE_ACCOUNT_ID!,
      secretKey: input.PRESSAY_STRIPE_SECRET_KEY!,
      webhookSecret: input.PRESSAY_STRIPE_WEBHOOK_SECRET || 'whsec_sandbox_probe_unused',
      paymentMethodConfigurationId: input.PRESSAY_STRIPE_PAYMENT_METHOD_CONFIGURATION_ID ?? '',
      monthlyPaymentMethodConfigurationId:
        input.PRESSAY_STRIPE_MONTHLY_PAYMENT_METHOD_CONFIGURATION_ID ?? '',
      portalConfigurationId: input.PRESSAY_STRIPE_PORTAL_CONFIGURATION_ID ?? '',
      alipayRecurringEnabled: input.PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED === 'true',
      automaticTaxEnabled: input.PRESSAY_STRIPE_AUTOMATIC_TAX_ENABLED === 'true',
      websiteOrigin: input.PRESSAY_BILLING_WEBSITE_ORIGIN ?? 'http://127.0.0.1:10041',
    },
  };
}

function owned(metadata: Stripe.Metadata | null): boolean {
  return Object.entries(OWNER).every(([key, value]) => metadata?.[key] === value);
}
function unique<T>(items: readonly T[], label: string): T | undefined {
  assert(items.length <= 1, `${label} 有多个匹配，拒绝猜测或修改`);
  return items[0];
}
function methods(config: Stripe.PaymentMethodConfiguration): string[] {
  return Object.entries(config)
    .filter(([, value]) => typeof record(value)['available'] === 'boolean')
    .map(([key]) => key);
}
function assertPaymentMethods(
  config: Stripe.PaymentMethodConfiguration,
  allowed: readonly string[],
): void {
  assert(!config.livemode && config.active, '支付方式配置必须是活跃 Sandbox');
  const active = methods(config).filter((key) => {
    const value = record(record(config)[key]);
    return value['available'] === true && record(value['display_preference'])['value'] === 'on';
  });
  assert.deepEqual(active.sort(), [...allowed].sort(), '专用配置的可用支付方式必须与周期策略一致');
}
function assertProduct(product: Stripe.Product, taxCode?: string): void {
  assert(
    !product.livemode && product.active && owned(product.metadata),
    '拒绝采用其他产品或失效 Product',
  );
  assert.equal(product.statement_descriptor, 'PRESSAY');
  assert.equal(
    idOf(product.tax_code),
    STRIPE_TAX_CODE,
    'Product Tax Code 必须与 Pressay 当前税务分类一致',
  );
  if (taxCode) assert.equal(idOf(product.tax_code), taxCode);
}

async function provision(sdk: Stripe, config: BillingConfig, taxCode: string): Promise<void> {
  await sdk.taxCodes.retrieve(taxCode);
  const products = [];
  for await (const product of sdk.products.list({ active: true, limit: 100 }))
    if (owned(product.metadata)) products.push(product);
  const product =
    unique(products, 'Pressay Product') ??
    (await sdk.products.create(
      {
        name: 'Pressay Pro',
        statement_descriptor: 'PRESSAY',
        tax_code: taxCode,
        metadata: OWNER,
      },
      { idempotencyKey: `${namespace}:product` },
    ));
  assertProduct(product, taxCode);
  for (const offer of OFFERS) {
    const matches = await sdk.prices.list({ lookup_keys: [offer.id], limit: 100 });
    const price =
      unique(matches.data, offer.id) ??
      (await sdk.prices.create(
        {
          product: product.id,
          lookup_key: offer.id,
          currency: 'usd',
          unit_amount: offer.amountMinor,
          tax_behavior: offer.taxInclusive ? 'inclusive' : 'unspecified',
          recurring: { interval: offer.interval, interval_count: 1, usage_type: 'licensed' },
          metadata: OWNER,
        },
        { idempotencyKey: `${namespace}:${offer.id}` },
      ));
    assert(
      !price.livemode && price.active && idOf(price.product) === product.id,
      'Price 归属或状态不符',
    );
    assert.equal(price.unit_amount, offer.amountMinor);
    assert.equal(price.currency, 'usd');
    assert.equal(price.tax_behavior, offer.taxInclusive ? 'inclusive' : 'unspecified');
    assert.equal(price.recurring?.interval, offer.interval);
    assert.equal(price.recurring?.interval_count, 1);
    assert.equal(price.recurring?.usage_type, 'licensed');
  }
  const configurations = [];
  for await (const value of sdk.paymentMethodConfigurations.list({ limit: 100 }))
    configurations.push(value);
  let methodConfig = unique(
    configurations.filter((value) => value.name === CONFIG_NAME && !value.livemode),
    'Pressay Payment Method Configuration',
  );
  if (!methodConfig) {
    const template = configurations.find((value) => value.is_default && !value.livemode);
    assert(template, 'Sandbox 默认支付方式配置缺失，无法穷尽禁用钱包');
    const preferences = Object.fromEntries(
      methods(template).map((key) => [
        key,
        { display_preference: { preference: key === 'card' ? 'on' : 'off' } },
      ]),
    );
    methodConfig = await sdk.paymentMethodConfigurations.create(
      { name: CONFIG_NAME, ...preferences },
      { idempotencyKey: `${namespace}:payment-method-configuration` },
    );
  }
  assertPaymentMethods(methodConfig, ['card']);
  if (config.alipayRecurringEnabled) {
    const preferences = Object.fromEntries(
      methods(methodConfig).map((key) => [
        key,
        {
          display_preference: { preference: ['card', 'alipay'].includes(key) ? 'on' : 'off' },
        },
      ]),
    );
    const monthly =
      unique(
        configurations.filter((value) => value.name === MONTHLY_CONFIG_NAME),
        'Pressay 月付支付配置',
      ) ??
      (await sdk.paymentMethodConfigurations.create(
        { name: MONTHLY_CONFIG_NAME, ...preferences },
        {
          idempotencyKey: 'pressay:sandbox:monthly-card-alipay-v1',
        },
      ));
    assertPaymentMethods(monthly, ['card', 'alipay']);
    config.monthlyPaymentMethodConfigurationId = monthly.id;
  }
  const portals = [];
  for await (const value of sdk.billingPortal.configurations.list({ limit: 100 }))
    if (owned(value.metadata)) portals.push(value);
  const portal =
    unique(portals, 'Pressay Portal') ??
    (await sdk.billingPortal.configurations.create(
      {
        metadata: OWNER,
        business_profile: {
          headline: 'Pressay',
          terms_of_service_url: 'https://pressay.ai/en/terms/',
          privacy_policy_url: 'https://pressay.ai/en/privacy/',
        },
        default_return_url: `${config.websiteOrigin}/en/billing-subscription/`,
        features: {
          customer_update: { enabled: false },
          invoice_history: { enabled: true },
          payment_method_update: { enabled: true, payment_method_configuration: methodConfig.id },
          subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
          subscription_update: { enabled: false },
        },
      },
      { idempotencyKey: `${namespace}:portal` },
    ));
  assert(!portal.livemode && portal.active, 'Portal 必须是活跃 Sandbox');
  config.paymentMethodConfigurationId = methodConfig.id;
  config.portalConfigurationId = portal.id;
  await configurePortal(sdk, config, portal);
}

async function configurePortal(
  sdk: Stripe,
  config: BillingConfig,
  portal: Stripe.BillingPortal.Configuration,
): Promise<void> {
  assert(
    owned(portal.metadata) && !portal.livemode && portal.active,
    '只允许修改当前 Pressay Sandbox Portal',
  );
  if (
    portal.default_return_url !== `${config.websiteOrigin}/en/billing-subscription/` ||
    portal.features.payment_method_update.payment_method_configuration !==
      config.paymentMethodConfigurationId ||
    !portal.features.subscription_cancel.enabled ||
    portal.features.subscription_cancel.mode !== 'at_period_end' ||
    portal.features.subscription_cancel.proration_behavior !== 'none'
  ) {
    assert(owned(portal.metadata), '只允许修复当前 Pressay Sandbox Portal 的管理能力');
    await sdk.billingPortal.configurations.update(
      portal.id,
      {
        default_return_url: `${config.websiteOrigin}/en/billing-subscription/`,
        features: {
          payment_method_update: {
            enabled: true,
            payment_method_configuration: config.paymentMethodConfigurationId,
          },
          subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
        },
      },
      {
        idempotencyKey: `${namespace}:${portal.id}:manage-renewal-v1:${config.paymentMethodConfigurationId}`,
      },
    );
  }
}

async function verify(
  sdk: Stripe,
  config: BillingConfig,
): Promise<{ provider: PressayStripeProvider; priceIds: string[] }> {
  assert(
    config.paymentMethodConfigurationId && config.portalConfigurationId,
    '必须显式配置 Pressay PMC 和 Portal ID',
  );
  const methodConfig = await sdk.paymentMethodConfigurations.retrieve(
    config.paymentMethodConfigurationId,
  );
  assert.equal(methodConfig.name, CONFIG_NAME, '拒绝采用其他产品的支付配置');
  assertPaymentMethods(methodConfig, ['card']);
  const portal = await sdk.billingPortal.configurations.retrieve(config.portalConfigurationId);
  assert(
    owned(portal.metadata) && !portal.livemode && portal.active,
    '拒绝采用其他产品或Live Portal',
  );
  assert(
    !portal.features.customer_update.enabled &&
      portal.features.invoice_history.enabled &&
      portal.features.payment_method_update.enabled &&
      portal.features.payment_method_update.payment_method_configuration ===
        config.paymentMethodConfigurationId &&
      portal.features.subscription_cancel.enabled &&
      portal.features.subscription_cancel.mode === 'at_period_end' &&
      portal.features.subscription_cancel.proration_behavior === 'none' &&
      !portal.features.subscription_update.enabled,
    'Portal 能力必须只含发票历史、支付方式更新与期末取消恢复',
  );
  const provider = new PressayStripeProvider(config);
  const priceIds = [];
  for (const offer of OFFERS) {
    const binding = await provider.catalog(offer);
    assertProduct(await sdk.products.retrieve(binding.productId));
    priceIds.push(binding.priceId);
  }
  process.stdout.write(
    `${JSON.stringify({
      result: 'verified',
      environment: 'sandbox',
      accountId: config.accountId,
      paymentMethodConfigurationId: config.paymentMethodConfigurationId,
      monthlyPaymentMethodConfigurationId: config.monthlyPaymentMethodConfigurationId,
      portalConfigurationId: config.portalConfigurationId,
      priceIds,
      taxReview: 'sandbox-fixture-only',
      paymentMethods: {
        month: config.alipayRecurringEnabled ? ['card', 'alipay'] : ['card'],
        year: ['card'],
      },
    })}\n`,
  );
  return { provider, priceIds };
}

async function ready(sdk: Stripe, clockId: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const clock = await sdk.testHelpers.testClocks.retrieve(clockId);
    if (clock.status === 'ready') return;
    assert.equal(clock.status, 'advancing', 'Test Clock 非预期状态');
    await delay(1000);
  }
  throw new Error('Test Clock 90 秒内未完成推进');
}
async function advance(sdk: Stripe, clockId: string, time: number): Promise<void> {
  await sdk.testHelpers.testClocks.advance(clockId, { frozen_time: time });
  await ready(sdk, clockId);
}
function probeResult(caseId: string): void {
  process.stdout.write(
    `${JSON.stringify({ caseId, result: 'passed', layer: 'stripe-provider-api' })}\n`,
  );
}

async function probe(
  sdk: Stripe,
  config: BillingConfig,
  provider: PressayStripeProvider,
  priceIds: string[],
): Promise<void> {
  const clock = await sdk.testHelpers.testClocks.create({
    frozen_time: Math.floor(Date.now() / 1000),
    name: `Pressay Billing probe ${randomUUID()}`,
  });
  assert(!clock.livemode);
  try {
    const customer = await sdk.customers.create({
      test_clock: clock.id,
      metadata: { ...OWNER, purpose: 'billing-sandbox-probe' },
    });
    stage = 'monthly.attach-card';
    const card = await sdk.paymentMethods.attach('pm_card_mastercard', { customer: customer.id });
    stage = 'monthly.create-subscription';
    const subscription = await sdk.subscriptions.create({
      customer: customer.id,
      items: [{ price: priceIds[0]!, quantity: 1 }],
      default_payment_method: card.id,
      payment_behavior: 'allow_incomplete',
      payment_settings: { payment_method_types: ['card'] },
      metadata: {
        product: 'pressay',
        realm: 'global',
        environment: 'sandbox',
        billing_account_id: randomUUID(),
        initial_order_id: randomUUID(),
      },
    });
    if (subscription.status !== 'active') {
      const failed = await provider.invoice(idOf(subscription.latest_invoice)!);
      const intentId = failed.payments.find((value) => value.paymentIntentId)?.paymentIntentId;
      const intent = intentId ? await sdk.paymentIntents.retrieve(intentId) : null;
      const chargeId = idOf(intent?.latest_charge);
      const charge = chargeId ? await sdk.charges.retrieve(chargeId) : null;
      process.stderr.write(
        `${JSON.stringify({
          stage,
          result: 'payment-diagnostic',
          subscriptionStatus: subscription.status,
          intentStatus: intent?.status,
          declineCode: intent?.last_payment_error?.decline_code,
          failureCode: charge?.failure_code,
          outcome: charge?.outcome?.type,
          reason: charge?.outcome?.reason,
          testCardExpiry: { month: card.card?.exp_month, year: card.card?.exp_year },
        })}\n`,
      );
    }
    assert.equal(subscription.status, 'active');
    const initialInvoice = await provider.invoice(idOf(subscription.latest_invoice)!);
    assert.equal(initialInvoice.amountPaid, 1500);
    const payment = await provider.payment(initialInvoice);
    assert(payment?.charge.paid, '首购必须有真实成功 Charge');
    probeResult('stripe-sandbox-monthly-paid');

    stage = 'monthly.refunds';
    const firstRefund = await sdk.refunds.create({ charge: payment.charge.id, amount: 500 });
    assert.equal((await provider.refund(firstRefund.id)).status, 'succeeded');
    const remainder = await sdk.refunds.create({ charge: payment.charge.id, amount: 1000 });
    assert.equal((await provider.refund(remainder.id)).status, 'succeeded');
    assert.equal((await sdk.charges.retrieve(payment.charge.id)).amount_refunded, 1500);
    probeResult('stripe-sandbox-partial-and-full-refund');

    stage = 'monthly.period-end-cancellation';
    const boundary = subscription.items.data[0]!.current_period_end;
    const cancelled = await sdk.subscriptions.update(subscription.id, {
      cancel_at_period_end: true,
      proration_behavior: 'none',
    });
    assert.equal(cancelled.status, 'active');
    assert.equal(cancelled.items.data[0]!.current_period_end, boundary);
    await advance(sdk, clock.id, boundary + 3601);
    assert.equal((await sdk.subscriptions.retrieve(subscription.id)).status, 'canceled');
    probeResult('stripe-sandbox-monthly-period-end-cancellation');

    stage = 'yearly.repurchase-after-expiry';
    const yearly = await sdk.subscriptions.create({
      customer: customer.id,
      items: [{ price: priceIds[1]!, quantity: 1 }],
      default_payment_method: card.id,
      payment_behavior: 'allow_incomplete',
      payment_settings: { payment_method_types: ['card'] },
      metadata: { ...subscription.metadata, initial_order_id: randomUUID() },
    });
    assert.equal(yearly.status, 'active');
    assert.notEqual(yearly.id, subscription.id);
    const annualInvoice = await provider.invoice(idOf(yearly.latest_invoice)!);
    assert.equal(annualInvoice.amountPaid, 12000);
    assert((await provider.payment(annualInvoice))?.charge.paid);
    assert.deepEqual(yearly.payment_settings?.payment_method_types, ['card']);
    probeResult('stripe-sandbox-yearly-repurchase-after-expiry');

    stage = 'yearly.period-end-cancellation';
    await sdk.subscriptions.update(yearly.id, {
      cancel_at_period_end: true,
      proration_behavior: 'none',
    });
    await advance(sdk, clock.id, yearly.items.data[0]!.current_period_end + 3601);
    assert.equal((await sdk.subscriptions.retrieve(yearly.id)).status, 'canceled');
    probeResult('stripe-sandbox-period-end-cancellation');
  } finally {
    // Test Clock deletion only clears the reasons for this detection, and does not clean up the created customers and subscriptions. Shared directory resources are not cleared.
    await sdk.testHelpers.testClocks.del(clock.id);
  }
  for (const [method, expected] of [
    ['pm_card_chargeCustomerFail', 'requires_payment_method'],
    ['pm_card_authenticationRequired', 'requires_action'],
  ] as const) {
    const customer = await sdk.customers.create({
      metadata: { ...OWNER, purpose: 'billing-sandbox-probe' },
    });
    let subscriptionId: string | null = null;
    try {
      stage = `failure.${expected}`;
      const card = await sdk.paymentMethods.attach(method, { customer: customer.id });
      const subscription = await sdk.subscriptions.create({
        customer: customer.id,
        items: [{ price: priceIds[0]!, quantity: 1 }],
        default_payment_method: card.id,
        payment_behavior: 'allow_incomplete',
        payment_settings: { payment_method_types: ['card'] },
      });
      subscriptionId = subscription.id;
      assert.equal(subscription.status, 'incomplete');
      const invoice = await provider.invoice(idOf(subscription.latest_invoice)!);
      assert.equal(invoice.amountPaid, 0);
      assert.equal(await provider.payment(invoice), null);
      const intentId = invoice.payments.find((value) => value.paymentIntentId)?.paymentIntentId;
      assert(intentId, '失败路径应保留可恢复 PaymentIntent');
      assert.equal((await sdk.paymentIntents.retrieve(intentId)).status, expected);
      probeResult(`stripe-sandbox-${expected}`);
    } finally {
      if (subscriptionId) await sdk.subscriptions.cancel(subscriptionId);
      await sdk.customers.del(customer.id);
    }
  }
  process.stdout.write(
    `${JSON.stringify({
      result: 'passed',
      layer: 'stripe-provider-api',
      accountId: config.accountId,
      pending: [
        'hosted-checkout-browser',
        'product-database-fulfillment',
        '3ds-human-challenge',
        'alipay-recurring',
      ],
    })}\n`,
  );
}

export async function runSandbox(input: NodeJS.ProcessEnv, args: readonly string[]): Promise<void> {
  const options = sandboxOptions(input, args);
  const sdk = new Stripe(options.config.secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: 20_000,
  });
  const account = await sdk.accounts.retrieveCurrent();
  assert.equal(account.id, options.config.accountId, 'Stripe Account 与显式绑定不一致');
  // Balance explicitly carries livemode; the key prefix verification cannot replace the facts of the provider environment.
  assert.equal((await sdk.balance.retrieve()).livemode, false, '禁止 Live');
  if (options.mode === 'configure-portal') {
    assert(
      options.config.portalConfigurationId && options.config.paymentMethodConfigurationId,
      '需要既有 Portal 与 PMC',
    );
    await configurePortal(
      sdk,
      options.config,
      await sdk.billingPortal.configurations.retrieve(options.config.portalConfigurationId),
    );
  }
  if (options.mode === 'provision') await provision(sdk, options.config, options.taxCode!);
  const { provider, priceIds } = await verify(sdk, options.config);
  if (options.mode === 'probe') await probe(sdk, options.config, provider, priceIds);
  if (options.mode === 'checkout-probe') {
    process.env.NODE_ENV = 'development';
    process.env.PRESSAY_BETA_PRO_ENABLED = 'false';
    const { runBillingCheckoutProbe } = await import('./billing-checkout-probe.mjs');
    await runBillingCheckoutProbe(sdk, options.config);
  }
  if (options.mode === 'product-probe') {
    process.env.NODE_ENV = 'development';
    process.env.PRESSAY_BETA_PRO_ENABLED = 'false';
    const { runBillingProductProbe } = await import('./billing-product-probe.mjs');
    await runBillingProductProbe(sdk, options.config, provider, priceIds);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runSandbox(process.env, process.argv.slice(2)).catch((error) => {
    // Do not print SDK error/raw/request objects to prevent credentials or user information from entering the log.
    const details = record(error);
    process.stderr.write(
      `${JSON.stringify({ result: 'failed', stage, declineCode: details['decline_code'] ?? null, requestId: details['requestId'] ?? null, type: details['type'] ?? 'verification_error', code: details['code'] ?? null, message: error instanceof assert.AssertionError ? error.message : 'Sandbox 验证失败；检查参数与 Stripe 请求记录。' })}\n`,
    );
    process.exitCode = 1;
  });
}
