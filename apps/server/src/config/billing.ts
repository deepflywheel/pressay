/** The server configuration only determines the deployment binding, and the commercial directory does not change with environment variables. */
export interface BillingEnvironment {
  enabled: boolean;
  realm: 'global' | 'cn';
  environment: 'sandbox' | 'live';
  accountId: string;
  secretKey: string;
  webhookSecret: string;
  paymentMethodConfigurationId: string;
  monthlyPaymentMethodConfigurationId: string;
  portalConfigurationId: string;
  alipayRecurringEnabled: boolean;
  automaticTaxEnabled: boolean;
  websiteOrigin: string;
}

function booleanSetting(input: NodeJS.ProcessEnv, name: string, fallback = false): boolean {
  const value = input[name];
  if (value === undefined || value === '') return fallback;
  if (value !== 'true' && value !== 'false') throw new Error(`${name} 必须为 true 或 false`);
  return value === 'true';
}

export function parseBillingEnvironment(input: NodeJS.ProcessEnv): BillingEnvironment {
  const enabled = booleanSetting(input, 'PRESSAY_BILLING_ENABLED');
  const realm = input.DF_REALM === 'cn' ? 'cn' : 'global';
  const staging = [input.DF_ENVIRONMENT, input.RUN_MODE].some(
    (value) => value?.toLowerCase() === 'staging',
  );
  const production =
    !staging &&
    (input.NODE_ENV === 'production' ||
      [input.DF_ENVIRONMENT, input.RUN_MODE].some((value) =>
        ['prod', 'production'].includes(value?.toLowerCase() ?? ''),
      ));
  const environment = input.PRESSAY_STRIPE_ENVIRONMENT || (production ? 'live' : 'sandbox');
  if (environment !== 'live' && environment !== 'sandbox')
    throw new Error('PRESSAY_STRIPE_ENVIRONMENT 非法');
  const accountId = input.PRESSAY_STRIPE_ACCOUNT_ID || '';
  const secretKey = input.PRESSAY_STRIPE_SECRET_KEY || '';
  const webhookSecret = input.PRESSAY_STRIPE_WEBHOOK_SECRET || '';
  const paymentMethodConfigurationId = input.PRESSAY_STRIPE_PAYMENT_METHOD_CONFIGURATION_ID || '';
  const monthlyPaymentMethodConfigurationId =
    input.PRESSAY_STRIPE_MONTHLY_PAYMENT_METHOD_CONFIGURATION_ID || '';
  const alipayRecurringEnabled = booleanSetting(input, 'PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED');
  const portalConfigurationId = input.PRESSAY_STRIPE_PORTAL_CONFIGURATION_ID || '';
  const configured = Boolean(
    accountId ||
    secretKey ||
    webhookSecret ||
    paymentMethodConfigurationId ||
    monthlyPaymentMethodConfigurationId ||
    portalConfigurationId,
  );
  if (enabled || configured) {
    if ((production && environment !== 'live') || (!production && environment !== 'sandbox')) {
      throw new Error('Stripe 环境与部署环境不匹配');
    }
    if (staging && input.PRESSAY_STRIPE_ENVIRONMENT !== 'sandbox')
      throw new Error('Staging 必须显式绑定 Stripe Sandbox');
    if (realm !== 'global') throw new Error('Billing 仅允许 Global');
    if (!/^acct_[A-Za-z0-9]+$/.test(accountId))
      throw new Error('PRESSAY_STRIPE_ACCOUNT_ID 缺失或非法');
    const prefix = environment === 'live' ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/;
    if (!prefix.test(secretKey)) throw new Error('PRESSAY_STRIPE_SECRET_KEY 缺失或环境不匹配');
    if (!webhookSecret.startsWith('whsec_'))
      throw new Error('PRESSAY_STRIPE_WEBHOOK_SECRET 缺失或非法');
  }
  if (enabled) {
    if (booleanSetting(input, 'PRESSAY_BETA_PRO_ENABLED', true))
      throw new Error('Billing 与公测 Pro 不得同时启用');
    if (!paymentMethodConfigurationId.startsWith('pmc_'))
      throw new Error('PRESSAY_STRIPE_PAYMENT_METHOD_CONFIGURATION_ID 缺失或非法');
    if (
      alipayRecurringEnabled &&
      (!monthlyPaymentMethodConfigurationId.startsWith('pmc_') ||
        monthlyPaymentMethodConfigurationId === paymentMethodConfigurationId)
    )
      throw new Error(
        'Alipay 月付必须绑定独立的 PRESSAY_STRIPE_MONTHLY_PAYMENT_METHOD_CONFIGURATION_ID',
      );
    if (!portalConfigurationId.startsWith('bpc_'))
      throw new Error('PRESSAY_STRIPE_PORTAL_CONFIGURATION_ID 缺失或非法');
  }
  const websiteOrigin =
    input.PRESSAY_BILLING_WEBSITE_ORIGIN ||
    (production ? 'https://pressay.ai' : 'http://127.0.0.1:10041');
  let url: URL;
  try {
    url = new URL(websiteOrigin);
  } catch {
    throw new Error('PRESSAY_BILLING_WEBSITE_ORIGIN 非法');
  }
  const validOrigin = production
    ? url.origin === 'https://pressay.ai'
    : url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (
    !validOrigin ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('PRESSAY_BILLING_WEBSITE_ORIGIN 必须是当前环境受信任 Origin');
  }
  return {
    enabled,
    realm,
    environment,
    accountId,
    secretKey,
    webhookSecret,
    paymentMethodConfigurationId,
    monthlyPaymentMethodConfigurationId,
    portalConfigurationId,
    alipayRecurringEnabled,
    automaticTaxEnabled: booleanSetting(input, 'PRESSAY_STRIPE_AUTOMATIC_TAX_ENABLED'),
    websiteOrigin: url.origin,
  };
}
