import { describe, expect, it } from 'vitest';
import { parseBillingEnvironment } from '../../src/config/billing.js';
const sandbox = {
  NODE_ENV: 'development',
  PRESSAY_BILLING_ENABLED: 'true',
  PRESSAY_BETA_PRO_ENABLED: 'false',
  PRESSAY_STRIPE_ENVIRONMENT: 'sandbox',
  PRESSAY_STRIPE_ACCOUNT_ID: 'acct_test',
  PRESSAY_STRIPE_SECRET_KEY: 'sk_test_fixture',
  PRESSAY_STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
  PRESSAY_STRIPE_PAYMENT_METHOD_CONFIGURATION_ID: 'pmc_fixture',
  PRESSAY_STRIPE_PORTAL_CONFIGURATION_ID: 'bpc_fixture',
};
describe('Billing 部署边界', () => {
  it('未配置默认关闭新购，生产空凭据不会回退Sandbox', () => {
    expect(parseBillingEnvironment({ NODE_ENV: 'production' })).toMatchObject({
      enabled: false,
      environment: 'live',
      secretKey: '',
    });
    expect(parseBillingEnvironment({ NODE_ENV: 'development' })).toMatchObject({
      enabled: false,
      environment: 'sandbox',
    });
  });
  it('Global Sandbox接通后暂停新购仍保留财务绑定', () => {
    expect(parseBillingEnvironment({ ...sandbox, PRESSAY_BILLING_ENABLED: 'false' })).toMatchObject(
      { enabled: false, accountId: 'acct_test' },
    );
  });
  it.each([
    { NODE_ENV: 'development', environment: 'sandbox', key: 'rk_test_pressay_fixture' },
    { NODE_ENV: 'production', environment: 'live', key: 'rk_live_pressay_fixture' },
  ])('Restricted key 与 $environment 环境正确绑定', ({ NODE_ENV, environment, key }) => {
    expect(
      parseBillingEnvironment({
        ...sandbox,
        NODE_ENV,
        PRESSAY_STRIPE_ENVIRONMENT: environment,
        PRESSAY_STRIPE_SECRET_KEY: key,
      }),
    ).toMatchObject({ environment, secretKey: key });
  });
  it.each([
    { NODE_ENV: 'development', environment: 'sandbox', key: 'rk_live_pressay_fixture' },
    { NODE_ENV: 'production', environment: 'live', key: 'rk_test_pressay_fixture' },
  ])('拒绝 $environment 中跨环境的 Restricted key', ({ NODE_ENV, environment, key }) => {
    expect(() =>
      parseBillingEnvironment({
        ...sandbox,
        NODE_ENV,
        PRESSAY_STRIPE_ENVIRONMENT: environment,
        PRESSAY_STRIPE_SECRET_KEY: key,
      }),
    ).toThrow();
  });
  it('获批 Alipay 月付绑定独立配置，年付及 Portal 保持 card-only 配置', () => {
    expect(
      parseBillingEnvironment({
        ...sandbox,
        PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED: 'true',
        PRESSAY_STRIPE_MONTHLY_PAYMENT_METHOD_CONFIGURATION_ID: 'pmc_monthly',
      }),
    ).toMatchObject({
      alipayRecurringEnabled: true,
      monthlyPaymentMethodConfigurationId: 'pmc_monthly',
      paymentMethodConfigurationId: 'pmc_fixture',
    });
  });

  it.each([
    { reason: '缺少配置 ID', monthlyId: '' },
    { reason: '配置 ID 格式错误', monthlyId: 'invalid' },
    { reason: '与年付共用同一个配置 ID', monthlyId: 'pmc_fixture' },
  ])('启用 Alipay 月付时拒绝$reason', ({ monthlyId }) => {
    const environment = {
      ...sandbox,
      PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED: 'true',
      PRESSAY_STRIPE_MONTHLY_PAYMENT_METHOD_CONFIGURATION_ID: monthlyId,
    };

    expect(() => parseBillingEnvironment(environment)).toThrow();
  });
  it.each([
    { PRESSAY_BETA_PRO_ENABLED: 'true' },
    { DF_REALM: 'cn' },
    { PRESSAY_STRIPE_ENVIRONMENT: 'live' },
    { NODE_ENV: 'production' },
    { PRESSAY_STRIPE_SECRET_KEY: 'sk_live_fixture' },
    { PRESSAY_STRIPE_ACCOUNT_ID: '' },
    { PRESSAY_STRIPE_WEBHOOK_SECRET: '' },
    { PRESSAY_STRIPE_PAYMENT_METHOD_CONFIGURATION_ID: '' },
    { PRESSAY_STRIPE_PORTAL_CONFIGURATION_ID: '' },
    { PRESSAY_BILLING_ENABLED: '1' },
    { PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED: 'yes' },
    { PRESSAY_STRIPE_AUTOMATIC_TAX_ENABLED: '0' },
  ])('拒绝不完整或越界配置 %j', (patch) => {
    expect(() => parseBillingEnvironment({ ...sandbox, ...patch })).toThrow();
  });
  it('Staging须显式Sandbox，生产须Live', () => {
    expect(() =>
      parseBillingEnvironment({ ...sandbox, RUN_MODE: 'staging', PRESSAY_STRIPE_ENVIRONMENT: '' }),
    ).toThrow();
    expect(
      parseBillingEnvironment({ ...sandbox, NODE_ENV: 'production', RUN_MODE: 'staging' })
        .environment,
    ).toBe('sandbox');
    expect(
      parseBillingEnvironment({
        ...sandbox,
        NODE_ENV: 'production',
        PRESSAY_STRIPE_ENVIRONMENT: 'live',
        PRESSAY_STRIPE_SECRET_KEY: 'sk_live_fixture',
      }).environment,
    ).toBe('live');
  });
  it.each([
    'https://evil.test',
    'http://127.0.0.1:10041/path',
    'http://evil@127.0.0.1:10041',
    'http://127.0.0.1:10041/?x=1',
  ])('拒绝外部回跳Origin %s', (origin) => {
    expect(() =>
      parseBillingEnvironment({ ...sandbox, PRESSAY_BILLING_WEBSITE_ORIGIN: origin }),
    ).toThrow();
  });
  it('允许worktree本机独立端口，生产必须固定官网', () => {
    expect(
      parseBillingEnvironment({
        ...sandbox,
        PRESSAY_BILLING_WEBSITE_ORIGIN: 'http://127.0.0.1:20041',
      }).websiteOrigin,
    ).toBe('http://127.0.0.1:20041');
    expect(() =>
      parseBillingEnvironment({
        NODE_ENV: 'production',
        PRESSAY_BILLING_WEBSITE_ORIGIN: 'http://127.0.0.1:20041',
      }),
    ).toThrow();
  });
});

it('Stripe与回跳共同按部署环境裁决，production构建的staging不回生产', () => {
  const staging = { ...sandbox, NODE_ENV: 'production', DF_ENVIRONMENT: 'staging' };

  expect(parseBillingEnvironment(staging)).toMatchObject({
    environment: 'sandbox',
    websiteOrigin: 'http://127.0.0.1:10041',
  });
  expect(() =>
    parseBillingEnvironment({ ...staging, PRESSAY_BILLING_WEBSITE_ORIGIN: 'https://pressay.ai' }),
  ).toThrow();

  const live = {
    ...sandbox,
    NODE_ENV: 'development',
    RUN_MODE: 'production',
    PRESSAY_STRIPE_ENVIRONMENT: 'live',
    PRESSAY_STRIPE_SECRET_KEY: 'sk_live_fixture',
  };

  expect(parseBillingEnvironment(live)).toMatchObject({
    environment: 'live',
    websiteOrigin: 'https://pressay.ai',
  });
  expect(() =>
    parseBillingEnvironment({ ...live, PRESSAY_BILLING_WEBSITE_ORIGIN: 'http://127.0.0.1:10041' }),
  ).toThrow();
});
