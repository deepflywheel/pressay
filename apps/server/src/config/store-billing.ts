import { z } from 'zod';

export interface StoreBillingConfig {
  projectId: string;
  secretKey: string;
  webhookAuthorization: string;
  webhookSigningSecret: string;
  appleAppId: string;
  applePublicKey: string;
  appleEnabled: boolean;
  googleAppId: string;
  googlePackageName: string;
  googlePublicKey: string;
  googleEnabled: boolean;
  stripePublicKey: string;
  reviewSandboxEnabled: boolean;
}
const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');
export function parseStoreBillingEnvironment(
  input: NodeJS.ProcessEnv,
  reviewSandboxEnabled = false,
): StoreBillingConfig {
  const appleEnabled = flag.parse(input.PRESSAY_APPLE_IAP_ENABLED);
  const googleEnabled = flag.parse(input.PRESSAY_GOOGLE_PLAY_BILLING_ENABLED);
  const value = {
    projectId: input.PRESSAY_REVENUECAT_PROJECT_ID || '',
    secretKey: input.PRESSAY_REVENUECAT_SECRET_KEY || '',
    webhookAuthorization: input.PRESSAY_REVENUECAT_WEBHOOK_AUTHORIZATION || '',
    webhookSigningSecret: input.PRESSAY_REVENUECAT_WEBHOOK_SIGNING_SECRET || '',
    appleAppId: input.PRESSAY_REVENUECAT_APPLE_APP_ID || '',
    applePublicKey: input.PRESSAY_REVENUECAT_APPLE_PUBLIC_KEY || '',
    appleEnabled,
    googleAppId: input.PRESSAY_REVENUECAT_GOOGLE_APP_ID || '',
    googlePackageName: z
      .enum(['com.deepflywheel.pressay', 'com.deepflywheel.pressay.dev'])
      .default('com.deepflywheel.pressay')
      .parse(input.PRESSAY_GOOGLE_PLAY_PACKAGE_NAME),
    googlePublicKey: input.PRESSAY_REVENUECAT_GOOGLE_PUBLIC_KEY || '',
    googleEnabled,
    stripePublicKey: input.PRESSAY_REVENUECAT_STRIPE_PUBLIC_KEY || '',
    reviewSandboxEnabled,
  };
  if (input.NODE_ENV === 'production' && value.googlePackageName !== 'com.deepflywheel.pressay')
    throw new Error('Production 不得绑定 Google Development 包名');
  if (value.projectId || value.secretKey || appleEnabled || googleEnabled) {
    if (input.DF_REALM === 'cn') throw new Error('商店支付仅允许 Global');
    if (
      !value.projectId ||
      !value.secretKey ||
      value.webhookAuthorization.length < 32 ||
      value.webhookSigningSecret.length < 32
    )
      throw new Error('RevenueCat 服务端配置不完整');
    if (
      (value.appleAppId === '') !== (value.applePublicKey === '') ||
      (value.googleAppId === '') !== (value.googlePublicKey === '')
    )
      throw new Error('RevenueCat App 与公开 Key 必须配对');
    if (
      (appleEnabled && !value.appleAppId) ||
      (value.applePublicKey && !value.applePublicKey.startsWith('appl_'))
    )
      throw new Error('Apple RevenueCat 配置不完整');
    if (
      (googleEnabled && !value.googleAppId) ||
      (value.googlePublicKey && !value.googlePublicKey.startsWith('goog_'))
    )
      throw new Error('Google RevenueCat 配置不完整');
    if ((appleEnabled || googleEnabled) && input.PRESSAY_BETA_PRO_ENABLED !== 'false')
      throw new Error('商店支付与公测 Pro 不得同时启用');
  }
  return value;
}
