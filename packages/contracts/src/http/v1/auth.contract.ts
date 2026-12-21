import { z } from 'zod';
import { LEGAL_ACCEPTANCE_SCHEMA, OAUTH_SECRET_SCHEMA } from './oauth.contract.js';

import {
  AUTH_SESSION_SCHEMA,
  AUTH_USER_SCHEMA,
  DISPLAY_LOCALE_SCHEMA,
} from '../../common/auth-session.js';
import { COMMERCE_ENTITLEMENT_SCHEMA } from '../../common/commerce.js';
import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  NO_CONTENT_RESPONSE_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
  type InferEndpointRequest,
  type InferEndpointResponse,
} from '../../common/endpoint.js';

/* -------------------------------------------------------------------------- */
/* POST /v1/auth/email-otp/challenges — Sending email verification codes                          */
/* -------------------------------------------------------------------------- */

// Optional presentation hint. Keep the request body compatible with strict older servers.
// It cannot grant permissions or select the operation that redeems a code.
export const EMAIL_OTP_PURPOSE_HEADER = 'x-df-otp-purpose';
export const EMAIL_OTP_PURPOSE_SCHEMA = z.enum(['login', 'delete_account']);
export type EmailOtpPurpose = z.infer<typeof EMAIL_OTP_PURPOSE_SCHEMA>;

export const CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT = {
  key: 'auth.emailOtpChallenges.create',
  method: 'POST',
  path: '/v1/auth/email-otp/challenges',
  auth: 'public',
  idempotent: false,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '向邮箱发送一次性验证码，并返回用于兑换 session 的 challenge token。',
} as const satisfies EndpointMeta;

export const CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        /** Trim and lowercase normalization are completed at the schema level; valid addresses with leading and trailing spaces are not allowed by 400. */
        email: z.string().trim().toLowerCase().email().max(320),
        locale: DISPLAY_LOCALE_SCHEMA.optional(),
      })
      .strict(),
  })
  .strict();

export const CREATE_EMAIL_OTP_CHALLENGE_RESPONSE_SCHEMA = z.object({
  challengeToken: z.string().min(1),
  /** Seconds until the next retry, used for countdown by the client. */
  resendAfterSeconds: z.number().int().nonnegative(),
});

export const createEmailOtpChallengeContract = defineEndpointContract({
  meta: CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT,
  request: CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA,
  response: CREATE_EMAIL_OTP_CHALLENGE_RESPONSE_SCHEMA,
});

export type CreateEmailOtpChallengeRequest = InferEndpointRequest<
  typeof createEmailOtpChallengeContract
>;
export type CreateEmailOtpChallengeRequestBody = InferEndpointBody<
  typeof createEmailOtpChallengeContract
>;
export type CreateEmailOtpChallengeResponse = InferEndpointResponse<
  typeof createEmailOtpChallengeContract
>;

/* -------------------------------------------------------------------------- */
/* Session Issuing Envelope: The new login method only extends grantType, without adding new paths.                        */
/* -------------------------------------------------------------------------- */

export const EMAIL_SESSION_GRANT_SCHEMA = z
  .object({
    grantType: z.literal('email_otp'),
    legalAcceptance: LEGAL_ACCEPTANCE_SCHEMA.optional(),
    challengeToken: z.string().min(1),
    emailOtpCode: z.string().regex(/^\d{6}$/, 'expected a 6-digit code'),
  })
  .strict();
export const GOOGLE_SESSION_GRANT_SCHEMA = z
  .object({
    grantType: z.literal('google_oauth'),
    ticket: OAUTH_SECRET_SCHEMA,
    codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  })
  .strict();
export const APPLE_SESSION_GRANT_SCHEMA = GOOGLE_SESSION_GRANT_SCHEMA.extend({
  grantType: z.literal('apple_oauth'),
});
/**
 * Website ticket login: The only way for the website to pass the current Cookie session to the desktop app.
 * Bill and Google Billing are identical: 32 bytes random, base64url, only save the digest, 60 seconds, single use.
 */
export const HANDOFF_SESSION_GRANT_SCHEMA = z
  .object({
    grantType: z.literal('handoff_ticket'),
    ticket: OAUTH_SECRET_SCHEMA,
    codeVerifier: z
      .string()
      .regex(/^[A-Za-z0-9._~-]{43,128}$/)
      .optional(),
  })
  .strict();
export const SESSION_GRANT_BODY_SCHEMA = z.discriminatedUnion('grantType', [
  EMAIL_SESSION_GRANT_SCHEMA,
  GOOGLE_SESSION_GRANT_SCHEMA,
  APPLE_SESSION_GRANT_SCHEMA,
  HANDOFF_SESSION_GRANT_SCHEMA,
]);
export type SessionGrantBody = z.infer<typeof SESSION_GRANT_BODY_SCHEMA>;

/* -------------------------------------------------------------------------- */
/* POST /v1/auth/sessions — Issuing Bearer Sessions Based on GrantType                    */
/* -------------------------------------------------------------------------- */

export const CREATE_AUTH_SESSION_ENDPOINT = {
  key: 'auth.sessions.create',
  method: 'POST',
  path: '/v1/auth/sessions',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '按 grantType 校验凭据并签发 Bearer Session。',
} as const satisfies EndpointMeta;

export const CREATE_AUTH_SESSION_REQUEST_SCHEMA = z
  .object({ body: SESSION_GRANT_BODY_SCHEMA })
  .strict();

export const CREATE_AUTH_SESSION_RESPONSE_SCHEMA = z.object({
  session: AUTH_SESSION_SCHEMA,
  user: AUTH_USER_SCHEMA,
});

export const createAuthSessionContract = defineEndpointContract({
  meta: CREATE_AUTH_SESSION_ENDPOINT,
  request: CREATE_AUTH_SESSION_REQUEST_SCHEMA,
  response: CREATE_AUTH_SESSION_RESPONSE_SCHEMA,
});

export type CreateAuthSessionRequest = InferEndpointRequest<typeof createAuthSessionContract>;
export type CreateAuthSessionRequestBody = InferEndpointBody<typeof createAuthSessionContract>;
export type CreateAuthSessionResponse = InferEndpointResponse<typeof createAuthSessionContract>;

/* -------------------------------------------------------------------------- */
/* DELETE /v1/auth/sessions/current — Logout                                      */
/* -------------------------------------------------------------------------- */

export const DELETE_AUTH_SESSION_ENDPOINT = {
  key: 'auth.sessions.delete',
  method: 'DELETE',
  path: '/v1/auth/sessions/current',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '吊销当前 session。',
} as const satisfies EndpointMeta;

export const deleteAuthSessionContract = defineEndpointContract({
  meta: DELETE_AUTH_SESSION_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});

/* -------------------------------------------------------------------------- */
/* Website account session: The same grantType envelope, but the token only enters the HttpOnly Cookie            */
/* -------------------------------------------------------------------------- */

export const CREATE_WEBSITE_SESSION_ENDPOINT = {
  key: 'auth.websiteSessions.create',
  method: 'POST',
  path: '/v1/auth/website-sessions',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '按 grantType 校验凭据，并通过 HttpOnly Cookie 建立官网会话。',
} as const satisfies EndpointMeta;

export const createWebsiteSessionContract = defineEndpointContract({
  meta: CREATE_WEBSITE_SESSION_ENDPOINT,
  request: CREATE_AUTH_SESSION_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});

export type CreateWebsiteSessionRequestBody = InferEndpointBody<
  typeof createWebsiteSessionContract
>;

export const GET_WEBSITE_SESSION_ENDPOINT = {
  key: 'auth.websiteSessions.getCurrent',
  method: 'GET',
  path: '/v1/auth/website-sessions/current',
  auth: 'website-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回官网 Cookie Session 对应的账户。',
} as const satisfies EndpointMeta;

/**
 * GET must indicate: the website obtains both "logged in" status, "who it is", and "whether it is Pro", eliminating one roundtrip.
 * The rights are the same as those of `GET /v1/me`.
 */
export const GET_WEBSITE_SESSION_RESPONSE_SCHEMA = z.object({
  user: AUTH_USER_SCHEMA,
  entitlement: COMMERCE_ENTITLEMENT_SCHEMA,
});

export const getWebsiteSessionContract = defineEndpointContract({
  meta: GET_WEBSITE_SESSION_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: GET_WEBSITE_SESSION_RESPONSE_SCHEMA,
});

export type GetWebsiteSessionResponse = InferEndpointResponse<typeof getWebsiteSessionContract>;

export const DELETE_WEBSITE_SESSION_ENDPOINT = {
  key: 'auth.websiteSessions.deleteCurrent',
  method: 'DELETE',
  path: '/v1/auth/website-sessions/current',
  // Revoke the underlying session by carrying a Cookie, or clear the browser-side Cookie regardless of whether it is carried.
  // The endpoint does read credentials, and declaring it as public will distort the criterion that "public endpoints do not read credentials".
  auth: 'optional-website-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '吊销官网底层 Session 并清除官网 Cookie。',
} as const satisfies EndpointMeta;

export const deleteWebsiteSessionContract = defineEndpointContract({
  meta: DELETE_WEBSITE_SESSION_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: NO_CONTENT_RESPONSE_SCHEMA,
});

/* -------------------------------------------------------------------------- */
/* POST /v1/auth/handoff-tickets — Issuing desktop invocation tickets through the website                          */
/* -------------------------------------------------------------------------- */

/** The ticket can be exchanged within 60 seconds: long enough for the browser to trigger the App, yet short enough to be essentially useless after being leaked; the page generates a new ticket with each click. */
export const HANDOFF_TICKET_TTL_SECONDS = 60;

export const CREATE_HANDOFF_TICKET_ENDPOINT = {
  key: 'auth.handoffTickets.create',
  method: 'POST',
  path: '/v1/auth/handoff-tickets',
  auth: 'website-session',
  idempotent: false,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '为官网 Cookie 会话对应的账户签发一枚 60 秒内可兑换一次的桌面唤起票据。',
} as const satisfies EndpointMeta;

export const CREATE_HANDOFF_TICKET_RESPONSE_SCHEMA = z.object({
  ticket: OAUTH_SECRET_SCHEMA,
  expiresAt: z.string().datetime(),
});

export const CREATE_HANDOFF_TICKET_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        codeChallenge: OAUTH_SECRET_SCHEMA.optional(),
        expectedUserId: z.guid().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const createHandoffTicketContract = defineEndpointContract({
  meta: CREATE_HANDOFF_TICKET_ENDPOINT,
  request: CREATE_HANDOFF_TICKET_REQUEST_SCHEMA,
  response: CREATE_HANDOFF_TICKET_RESPONSE_SCHEMA,
});

export type CreateHandoffTicketResponse = InferEndpointResponse<typeof createHandoffTicketContract>;

export const CREATE_ADMIN_SESSION_ENDPOINT = {
  key: 'admin.sessions.create',
  method: 'POST',
  path: '/v1/admin/auth/sessions',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.compact,
  summary: '验证邮箱验证码并签发 Admin 专用会话。',
} as const satisfies EndpointMeta;
export const createAdminSessionContract = defineEndpointContract({
  meta: CREATE_ADMIN_SESSION_ENDPOINT,
  request: z.object({ body: EMAIL_SESSION_GRANT_SCHEMA }).strict(),
  response: CREATE_AUTH_SESSION_RESPONSE_SCHEMA,
});

export const CREATE_BROWSER_EMAIL_OTP_CHALLENGE_ENDPOINT = {
  ...CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT,
  key: 'browser.emailOtp.create',
  path: '/v1/browser/auth/email-otp/challenges',
  auth: 'public',
} as const satisfies EndpointMeta;

export const createBrowserEmailOtpChallengeContract = defineEndpointContract({
  meta: CREATE_BROWSER_EMAIL_OTP_CHALLENGE_ENDPOINT,
  request: createEmailOtpChallengeContract.request,
  response: createEmailOtpChallengeContract.response,
});

export const DELETE_ADMIN_SESSION_ENDPOINT = {
  ...DELETE_AUTH_SESSION_ENDPOINT,
  key: 'admin.sessions.delete',
  path: '/v1/admin/auth/sessions/current',
  auth: 'admin-session',
} as const satisfies EndpointMeta;

export const deleteAdminSessionContract = defineEndpointContract({
  meta: DELETE_ADMIN_SESSION_ENDPOINT,
  request: deleteAuthSessionContract.request,
  response: deleteAuthSessionContract.response,
});
