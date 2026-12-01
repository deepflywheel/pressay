import { createHash } from 'node:crypto';
import { pkceChallenge, randomSecret } from './pkce.js';
import type { GoogleOAuth } from './google.js';
import type { GoogleIdentity, OAuthProvider } from './provider.js';

export const secretHash = (value: string): string =>
  createHash('sha256').update(value).digest('hex');
export interface OAuthFlow<M> {
  readonly provider?: 'google' | 'apple';
  readonly stateHash: string;
  readonly nonce: string;
  readonly googleVerifier: string;
  readonly clientChallenge: string;
  readonly returnUrl: string;
  readonly client: 'web' | 'extension' | 'desktop';
  readonly metadata: M;
  readonly clientFlowId?: string;
  readonly expiresAt: Date;
}
export interface OAuthFlowStore<M> {
  create(flow: OAuthFlow<M>): Promise<void>;
  takeState(
    stateHash: string,
    now: Date,
    provider?: 'google' | 'apple',
  ): Promise<OAuthFlow<M> | null>;
  authorize(
    stateHash: string,
    input: { ticketHash: string; identity: GoogleIdentity; expiresAt: Date },
  ): Promise<void>;
}
export function createOAuthHandshake<M>(input: {
  google?: GoogleOAuth;
  provider?: OAuthProvider;
  providerId?: 'google' | 'apple';
  store: OAuthFlowStore<M>;
  allowedReturnUrls: readonly string[];
  now?: () => Date;
}) {
  const provider = input.provider ?? input.google;
  if (!provider) throw new Error('Missing OAuth provider');
  const providerId = input.providerId ?? 'google';
  const now = input.now ?? (() => new Date());
  return {
    async start(request: {
      clientChallenge: string;
      returnUrl: string;
      client: 'web' | 'extension' | 'desktop';
      clientFlowId?: string;
      metadata: M;
    }) {
      if (
        !input.allowedReturnUrls.includes(request.returnUrl) ||
        !/^[A-Za-z0-9_-]{43}$/u.test(request.clientChallenge)
      )
        throw new Error('Invalid OAuth request');
      if (request.clientFlowId !== undefined && !/^[A-Za-z0-9_-]{43}$/u.test(request.clientFlowId))
        throw new Error('Invalid client flow');
      const state = randomSecret();
      const nonce = randomSecret();
      const googleVerifier = randomSecret();
      const expiresAt = new Date(now().getTime() + 600_000);
      await input.store.create({
        ...request,
        provider: providerId,
        stateHash: secretHash(state),
        nonce,
        googleVerifier,
        expiresAt,
      });
      return {
        authorizationUrl: provider.authorizationUrl({
          state,
          nonce,
          codeChallenge: await pkceChallenge(googleVerifier),
        }),
      };
    },
    async callback(request: { state: string; code?: string; error?: string }): Promise<string> {
      if (!/^[A-Za-z0-9_-]{43}$/u.test(request.state)) throw new Error('Invalid OAuth state');
      const stateHash = secretHash(request.state);
      const flow = await input.store.takeState(stateHash, now(), providerId);
      if (!flow || (flow.provider ?? 'google') !== providerId)
        throw new Error('Invalid OAuth state');
      const url = new URL(flow.returnUrl);
      if (request.error || !request.code) {
        url.hash = new URLSearchParams({
          ...(flow.clientFlowId ? { oauth_flow: flow.clientFlowId } : {}),
          oauth_error: 'cancelled',
        }).toString();
        return url.toString();
      }
      try {
        const identity = await provider.exchange({
          code: request.code,
          codeVerifier: flow.googleVerifier,
          nonce: flow.nonce,
        });
        const ticket = randomSecret();
        await input.store.authorize(stateHash, {
          ticketHash: secretHash(ticket),
          identity,
          expiresAt: new Date(now().getTime() + 60_000),
        });
        url.hash = new URLSearchParams({
          ...(flow.clientFlowId ? { oauth_flow: flow.clientFlowId } : {}),
          oauth_ticket: ticket,
        }).toString();
      } catch {
        url.hash = new URLSearchParams({
          ...(flow.clientFlowId ? { oauth_flow: flow.clientFlowId } : {}),
          oauth_error: 'failed',
        }).toString();
      }
      return url.toString();
    },
  };
}
