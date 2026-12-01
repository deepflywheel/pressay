import { BillingError, type BillingConfig } from './model.js';
import { PressayStripeProvider, type BillingProvider } from './provider.js';
let configuration: BillingConfig = {
  enabled: false,
  realm: 'global',
  environment: 'sandbox',
  accountId: '',
  secretKey: '',
  webhookSecret: '',
  paymentMethodConfigurationId: '',
  monthlyPaymentMethodConfigurationId: '',
  portalConfigurationId: '',
  alipayRecurringEnabled: false,
  automaticTaxEnabled: false,
  websiteOrigin: 'https://pressay.ai',
};
let provider: BillingProvider | null = null;
export function configureBilling(config: BillingConfig, replacement?: BillingProvider): void {
  configuration = Object.freeze({ ...config });
  provider =
    replacement ??
    (config.secretKey && config.accountId && config.realm === 'global'
      ? new PressayStripeProvider(config)
      : null);
}
export function billingConfig(): BillingConfig {
  return configuration;
}
export function billingProvider(): BillingProvider {
  if (!provider) throw new BillingError('upstream_unavailable');
  return provider;
}
export function billingConfigured(): boolean {
  return provider !== null;
}
