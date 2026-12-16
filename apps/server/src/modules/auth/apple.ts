import type { DeletionAuthBody } from '@pressay/contracts';
import { createAppleOAuth, createOAuthHandshake, type OAuthProvider } from '@deepflywheel/oauth';
import type { AppleStartBody } from '@pressay/contracts';
import { getServerEnv } from '../../config/env.js';
import { oauthFlowStore } from '../../data-access/oauth.repository.js';
import { googleWebOrigins } from './google.js';

export function createAppleLogin(provider?: OAuthProvider) {
  const env = getServerEnv();
  if (env.DF_REALM !== 'global') return null;
  const apple =
    provider ??
    (env.DF_APPLE_CLIENT_ID &&
    env.DF_APPLE_TEAM_ID &&
    env.DF_APPLE_KEY_ID &&
    env.DF_APPLE_PRIVATE_KEY &&
    env.DF_APPLE_REDIRECT_URI
      ? createAppleOAuth({
          clientId: env.DF_APPLE_CLIENT_ID,
          teamId: env.DF_APPLE_TEAM_ID,
          keyId: env.DF_APPLE_KEY_ID,
          privateKey: env.DF_APPLE_PRIVATE_KEY,
          redirectUri: env.DF_APPLE_REDIRECT_URI,
        })
      : null);
  if (!apple) return null;
  const returns = googleWebOrigins().flatMap((origin) =>
    ['en', 'zh-hans', 'zh-hant'].map((locale) => `${origin}/${locale}/login/`),
  );
  const handshake = createOAuthHandshake({
    provider: apple,
    providerId: 'apple',
    store: oauthFlowStore,
    allowedReturnUrls: returns,
  });
  return {
    startDeletion(
      input: DeletionAuthBody & { action: 'start' },
      deletionSession: string,
      web: boolean,
    ) {
      const prefix = { 'en-US': 'en', 'zh-CN': 'zh-hans', 'zh-TW': 'zh-hant' }[input.locale];
      const origin = web ? env.billing.websiteOrigin : googleWebOrigins()[0];
      const returnUrl =
        origin +
        '/' +
        prefix +
        '/' +
        (web
          ? 'billing-subscription/'
          : 'login-complete/?deletion=1&app=' + (env.isProduction ? 'production' : 'development'));
      return createOAuthHandshake({
        provider: apple,
        providerId: 'apple',
        store: oauthFlowStore,
        allowedReturnUrls: [returnUrl],
      }).start({
        client: 'web',
        returnUrl,
        clientChallenge: input.codeChallenge,
        clientFlowId: input.flowId,
        metadata: { deletionSession, locale: input.locale },
      });
    },
    start(input: AppleStartBody, origin?: string) {
      if (
        input.client !== 'web' ||
        !returns.includes(input.returnUrl) ||
        new URL(input.returnUrl).origin !== origin
      )
        throw new Error('Invalid OAuth return');
      return handshake.start({
        client: input.client,
        returnUrl: input.returnUrl,
        clientChallenge: input.codeChallenge,
        clientFlowId: input.flowId,
        metadata: input.legalAcceptance,
      });
    },
    callback: handshake.callback,
  };
}
