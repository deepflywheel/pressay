import type { StoreBillingConfig, StoreProvider } from './store-model.js';
import { RevenueCatProvider } from './store-provider.js';
import { BillingError } from './model.js';
let config: StoreBillingConfig = {
  projectId: '',
  secretKey: '',
  webhookAuthorization: '',
  webhookSigningSecret: '',
  appleAppId: '',
  applePublicKey: '',
  appleEnabled: false,
  googleAppId: '',
  googlePackageName: 'com.deepflywheel.pressay',
  googlePublicKey: '',
  googleEnabled: false,
  stripePublicKey: '',
  reviewSandboxEnabled: false,
};
let provider: StoreProvider | null = null;
export function configureStoreBilling(
  value: StoreBillingConfig,
  replacement?: StoreProvider,
): void {
  config = Object.freeze({ ...value });
  provider =
    replacement ?? (value.projectId && value.secretKey ? new RevenueCatProvider(config) : null);
}
export function storeBillingConfig(): StoreBillingConfig {
  return config;
}
export function storeBillingConfigured(): boolean {
  return provider !== null;
}
export function storeProvider(): StoreProvider {
  if (!provider) throw new BillingError('upstream_unavailable');
  return provider;
}
