import { z } from 'zod';
import { DISPLAY_LOCALE_SCHEMA } from '../../common/auth-session.js';
import {
  defineEndpointContract,
  NO_CONTENT_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
} from '../../common/endpoint.js';

/** Current clause version; the privacy policy can be revised separately. Please refer to PRIVACY_VERSION for the current version. */
export const LEGAL_VERSION = '2026-11-05' as const;
/** This revision clarifies the scope and recipients of dictionary corrections. */
export const PRIVACY_VERSION = '2026-12-22' as const;
export const LEGAL_ACCEPTANCE_SCHEMA = z
  .object({
    termsVersion: z.enum([LEGAL_VERSION, '2026-11-02', '2026-09-17']),
    privacyVersion: z.enum([
      PRIVACY_VERSION,
      '2026-12-16',
      '2026-12-08',
      '2026-11-25',
      '2026-11-17',
      '2026-11-16',
      '2026-11-11',
      '2026-11-09',
      LEGAL_VERSION,
      '2026-11-02',
      '2026-09-17',
    ]),
    locale: DISPLAY_LOCALE_SCHEMA,
  })
  .strict();
export type LegalAcceptance = z.infer<typeof LEGAL_ACCEPTANCE_SCHEMA>;
export const OAUTH_SECRET_SCHEMA = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const GOOGLE_START_BODY_SCHEMA = z
  .object({
    client: z.enum(['web', 'desktop']),
    returnUrl: z.string().url(),
    codeChallenge: OAUTH_SECRET_SCHEMA,
    flowId: OAUTH_SECRET_SCHEMA,
    legalAcceptance: LEGAL_ACCEPTANCE_SCHEMA,
  })
  .strict();
export type GoogleStartBody = z.infer<typeof GOOGLE_START_BODY_SCHEMA>;
export const GOOGLE_START_ENDPOINT = {
  key: 'auth.google.start',
  method: 'POST',
  path: '/v1/auth/oauth/google/start',
  auth: 'public',
  idempotent: false,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '创建 Google 授权流程。',
} as const satisfies EndpointMeta;
export const GOOGLE_START_REQUEST_SCHEMA = z.object({ body: GOOGLE_START_BODY_SCHEMA }).strict();
export const googleStartContract = defineEndpointContract({
  meta: GOOGLE_START_ENDPOINT,
  request: GOOGLE_START_REQUEST_SCHEMA,
  response: z.object({ authorizationUrl: z.string().url() }),
});
export const GOOGLE_CALLBACK_ENDPOINT = {
  key: 'auth.google.callback',
  method: 'GET',
  path: '/v1/auth/oauth/google/callback',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '验证 Google 并回跳客户端。',
} as const satisfies EndpointMeta;
export const GOOGLE_CALLBACK_QUERY_SCHEMA = z
  .object({
    iss: z.literal('https://accounts.google.com').optional(),
    state: OAUTH_SECRET_SCHEMA,
    code: z.string().min(1).max(4096).optional(),
    error: z.string().min(1).max(256).optional(),
    scope: z.string().max(4096).optional(),
    authuser: z.string().max(256).optional(),
    prompt: z.string().max(256).optional(),
    hd: z.string().max(256).optional(),
  })
  .strict();
export const googleCallbackContract = defineEndpointContract({
  meta: GOOGLE_CALLBACK_ENDPOINT,
  request: z.object({ query: GOOGLE_CALLBACK_QUERY_SCHEMA }).strict(),
  response: NO_CONTENT_RESPONSE_SCHEMA,
});

export const APPLE_START_BODY_SCHEMA = GOOGLE_START_BODY_SCHEMA.extend({
  client: z.literal('web'),
});
export type AppleStartBody = z.infer<typeof APPLE_START_BODY_SCHEMA>;
export const APPLE_START_ENDPOINT = {
  key: 'auth.apple.start',
  method: 'POST',
  path: '/v1/auth/oauth/apple/start',
  auth: 'public',
  idempotent: false,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '创建 Apple 授权流程。',
} as const satisfies EndpointMeta;
export const APPLE_START_REQUEST_SCHEMA = z.object({ body: APPLE_START_BODY_SCHEMA }).strict();
export const appleStartContract = defineEndpointContract({
  meta: APPLE_START_ENDPOINT,
  request: APPLE_START_REQUEST_SCHEMA,
  response: z.object({ authorizationUrl: z.string().url() }),
});
export const APPLE_CALLBACK_ENDPOINT = {
  key: 'auth.apple.callback',
  method: 'POST',
  path: '/v1/auth/oauth/apple/callback',
  auth: 'public',
  idempotent: false,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '验证 Apple 并回跳官网。',
} as const satisfies EndpointMeta;
export const APPLE_CALLBACK_BODY_SCHEMA = z
  .object({
    state: OAUTH_SECRET_SCHEMA,
    code: z.string().min(1).max(4096).optional(),
    error: z.string().min(1).max(256).optional(),
    id_token: z.string().max(16384).optional(),
    user: z.string().max(8192).optional(),
  })
  .strict();
export const appleCallbackContract = defineEndpointContract({
  meta: APPLE_CALLBACK_ENDPOINT,
  request: z.object({ body: APPLE_CALLBACK_BODY_SCHEMA }).strict(),
  response: NO_CONTENT_RESPONSE_SCHEMA,
});
