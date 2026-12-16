import type { DeletionAuthBody } from '@pressay/contracts';
import {
  createGoogleOAuth,
  createOAuthHandshake,
  type OAuthProvider,
  type GoogleOAuth,
} from '@deepflywheel/oauth';
import type { GoogleStartBody } from '@pressay/contracts';
import { getServerEnv } from '../../config/env.js';
import { oauthFlowStore } from '../../data-access/oauth.repository.js';

export function googleWebOrigins(): string[] {
  const env = getServerEnv();
  return env.isProduction
    ? ['https://pressay.ai']
    : env.corsAllowedOrigins.filter((origin) => {
        const url = new URL(origin);
        return url.hostname === '127.0.0.1' && url.port !== '10042';
      });
}
export function createGoogleLogin(provider?: GoogleOAuth) {
  const env = getServerEnv();
  if (env.DF_REALM !== 'global') return null;
  const configuredProvider = (requestPicture: boolean) =>
    provider ??
    (env.DF_GOOGLE_CLIENT_ID && env.DF_GOOGLE_CLIENT_SECRET && env.DF_GOOGLE_REDIRECT_URI
      ? createGoogleOAuth({
          requestPicture,
          clientId: env.DF_GOOGLE_CLIENT_ID,
          clientSecret: env.DF_GOOGLE_CLIENT_SECRET,
          redirectUri: env.DF_GOOGLE_REDIRECT_URI,
        })
      : null);
  const google = configuredProvider(true);
  const verification = configuredProvider(false);
  if (!google || !verification) return null;
  const desktopReturns = env.isProduction
    ? ['pressay://auth/google']
    : ['pressay://auth/google', 'pressay-dev://auth/google'];
  const webReturns = googleWebOrigins().flatMap((origin) =>
    ['en', 'zh-hans', 'zh-hant'].map((locale) => `${origin}/${locale}/login/`),
  );
  const handshake = createOAuthHandshake({
    google,
    store: oauthFlowStore,
    allowedReturnUrls: [...webReturns, ...desktopReturns],
  });
  return {
    startDeletion(input: DeletionAuthBody & { action: 'start' }, session: string, web: boolean) {
      return startDeletionOAuth(verification, 'google', input, session, web);
    },
    start(input: GoogleStartBody, origin?: string) {
      if (
        input.client === 'web'
          ? !webReturns.includes(input.returnUrl) || new URL(input.returnUrl).origin !== origin
          : !desktopReturns.includes(input.returnUrl) || origin !== undefined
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
    callback: createOAuthHandshake({
      google,
      allowedReturnUrls: [...webReturns, ...desktopReturns],
      store: {
        ...oauthFlowStore,
        async takeState(stateHash, now, provider) {
          const flow = await oauthFlowStore.takeState(stateHash, now, provider);
          if (!flow || flow.client !== 'desktop') return flow;
          const prefix = { 'en-US': 'en', 'zh-CN': 'zh-hans', 'zh-TW': 'zh-hant' }[
            flow.metadata.locale
          ];
          const completion = new URL(`/${prefix}/login-complete/`, googleWebOrigins()[0]);
          completion.searchParams.set(
            'app',
            flow.returnUrl === 'pressay://auth/google' ? 'production' : 'development',
          );
          return { ...flow, returnUrl: completion.toString() };
        },
      },
    }).callback,
  };
}

export function startDeletionOAuth(
  provider: OAuthProvider,
  providerId: 'apple' | 'google',
  input: DeletionAuthBody & { action: 'start' },
  deletionSession: string,
  web: boolean,
) {
  const env = getServerEnv();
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
    provider,
    providerId,
    store: oauthFlowStore,
    allowedReturnUrls: [returnUrl],
  }).start({
    client: 'web',
    returnUrl,
    clientChallenge: input.codeChallenge,
    clientFlowId: input.flowId,
    metadata: { deletionSession, locale: input.locale },
  });
}
