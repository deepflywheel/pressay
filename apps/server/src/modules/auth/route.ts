import { DELETION_AUTH_ENDPOINT, DELETION_AUTH_REQUEST_SCHEMA } from '@pressay/contracts';
import { deletionAuth } from './deletion.js';
import { consumeStripeHttpRequest } from '../billing/http-rate-limit.js';
import { hasBillingCookie } from '../../platform/http/billing-session.js';
import { createAppleLogin } from './apple.js';
import {
  APPLE_START_ENDPOINT,
  APPLE_START_REQUEST_SCHEMA,
  APPLE_CALLBACK_ENDPOINT,
  APPLE_CALLBACK_BODY_SCHEMA,
  GOOGLE_START_ENDPOINT,
  GOOGLE_START_REQUEST_SCHEMA,
  GOOGLE_CALLBACK_ENDPOINT,
  GOOGLE_CALLBACK_QUERY_SCHEMA,
} from '@pressay/contracts';
import { createGoogleLogin, googleWebOrigins } from './google.js';
import {
  DELETE_ADMIN_SESSION_ENDPOINT,
  CREATE_BROWSER_EMAIL_OTP_CHALLENGE_ENDPOINT,
  CREATE_ADMIN_SESSION_ENDPOINT,
  createAdminSessionContract,
  REQUEST_BODY_LIMIT,
  CREATE_AUTH_SESSION_ENDPOINT,
  CREATE_AUTH_SESSION_REQUEST_SCHEMA,
  CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT,
  CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA,
  EMAIL_OTP_PURPOSE_HEADER,
  EMAIL_OTP_PURPOSE_SCHEMA,
  CREATE_HANDOFF_TICKET_ENDPOINT,
  CREATE_HANDOFF_TICKET_REQUEST_SCHEMA,
  CREATE_WEBSITE_SESSION_ENDPOINT,
  DELETE_AUTH_SESSION_ENDPOINT,
  DELETE_WEBSITE_SESSION_ENDPOINT,
  GET_WEBSITE_SESSION_ENDPOINT,
  WEBSITE_LOGIN_RECEIPT_HEADER,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';

import {
  adminBrowserOrigin,
  clearAdminCookie,
  issueAdminCookie,
} from '../../platform/http/admin-browser.js';
import { getServerEnv } from '../../config/env.js';
import { handoffTicketRepository } from '../../data-access/handoff-ticket.repository.js';
import { usageRecordRepository } from '../../data-access/usage-record.repository.js';
import { toAuthUser } from '../../data-access/user.repository.js';
import {
  readWebsiteSessionToken,
  revokeWebsiteSession,
  serializeExpiredWebsiteSessionCookie,
  issueWebsiteCookies,
  currentWebsiteLoginReceipt,
} from '../../platform/http/website-session.js';
import { parseBody } from '../../platform/http/validate.js';
import {
  failure,
  sendNoContentResult,
  sendServiceResult,
} from '../../platform/http/service-result.js';

import { authService } from './service.js';
import { invalidateSpeechRunTicketsForSession } from '../speech-runs/route.js';
import { routeOptions } from '../../platform/http/http-semantics.js';

/**
 * The routing is only responsible for registration and middleware orchestration. All paths and methods are derived from the contracts.
 * Such drift issues as "changing the contract without changing the route" will be exposed during the compilation phase.
 */
function requestIsAppleCallback(url: string | undefined): boolean {
  return url === APPLE_CALLBACK_ENDPOINT.path || url === `/api${APPLE_CALLBACK_ENDPOINT.path}`;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  dependencies: {
    apple?: ReturnType<typeof createAppleLogin>;
    google?: ReturnType<typeof createGoogleLogin>;
  } = {},
): void {
  // Each Server instance reuses the OIDC/JWKS cache; configuration changes take effect after service restart.
  const apple = dependencies.apple === undefined ? createAppleLogin() : dependencies.apple;
  const google = dependencies.google === undefined ? createGoogleLogin() : dependencies.google;
  app.post(
    DELETION_AUTH_ENDPOINT.path,
    routeOptions(DELETION_AUTH_ENDPOINT),
    async (request, reply) => {
      const parsed = parseBody(DELETION_AUTH_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      const account = request.authUser!;
      if (parsed.body.action !== 'options') {
        const denied = await consumeStripeHttpRequest(account.id);
        if (denied) return sendServiceResult(reply, denied);
      }
      return sendServiceResult(
        reply,
        await deletionAuth(
          parsed.body,
          account,
          request.authToken!,
          hasBillingCookie(request.headers.cookie),
          { apple, google },
        ),
      );
    },
  );
  // Login initiation for session exchange is not within the process, and IP throttling is applied: Decision of access to WAF is based solely on the source IP.
  // The cooling time based on the email code and the maximum attempts per challenge are consistent across tasks in the database.
  if (!app.hasContentTypeParser('application/x-www-form-urlencoded'))
    app.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: REQUEST_BODY_LIMIT.compact },
      (_request, body, done) => {
        if (!requestIsAppleCallback(_request.routeOptions.url))
          return done(Object.assign(new Error('Invalid form route'), { statusCode: 400 }));
        const params = new URLSearchParams(String(body));
        if ([...params.keys()].some((key) => params.getAll(key).length !== 1))
          return done(Object.assign(new Error('Invalid form body'), { statusCode: 400 }));
        done(null, Object.fromEntries(params));
      },
    );
  app.post(
    APPLE_START_ENDPOINT.path,
    routeOptions(APPLE_START_ENDPOINT),
    async (request, reply) => {
      const parsed = parseBody(APPLE_START_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      if (!apple)
        return sendServiceResult(
          reply,
          failure('upstream_unavailable', 'Apple 登录暂不可用，请使用其他方式'),
        );
      try {
        return reply.send(await apple.start(parsed.body, request.headers.origin));
      } catch {
        return sendServiceResult(reply, failure('invalid_request', 'Apple 登录请求无效'));
      }
    },
  );
  app.post(
    APPLE_CALLBACK_ENDPOINT.path,
    routeOptions(APPLE_CALLBACK_ENDPOINT),
    async (request, reply) => {
      const parsed = APPLE_CALLBACK_BODY_SCHEMA.safeParse(request.body);
      if (!parsed.success)
        return sendServiceResult(reply, failure('invalid_request', 'Apple 回调无效'));
      if (!apple)
        return sendServiceResult(reply, failure('upstream_unavailable', 'Apple 登录暂不可用'));
      try {
        return reply
          .code(303)
          .header('Referrer-Policy', 'no-referrer')
          .redirect(
            await apple.callback({
              state: parsed.data.state,
              ...(parsed.data.code ? { code: parsed.data.code } : {}),
              ...(parsed.data.error ? { error: parsed.data.error } : {}),
            }),
          );
      } catch {
        return sendServiceResult(reply, failure('invalid_request', 'Apple 登录请求已失效'));
      }
    },
  );
  app.post(
    GOOGLE_START_ENDPOINT.path,
    routeOptions(GOOGLE_START_ENDPOINT),
    async (request, reply) => {
      const parsed = parseBody(GOOGLE_START_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      if (!google)
        return sendServiceResult(
          reply,
          failure('upstream_unavailable', 'Google 登录暂不可用，请使用邮箱'),
        );
      try {
        return reply.send(await google.start(parsed.body, request.headers.origin));
      } catch {
        return sendServiceResult(reply, failure('invalid_request', 'Google 登录请求无效'));
      }
    },
  );
  app.get(
    GOOGLE_CALLBACK_ENDPOINT.path,
    routeOptions(GOOGLE_CALLBACK_ENDPOINT),
    async (request, reply) => {
      const parsed = GOOGLE_CALLBACK_QUERY_SCHEMA.safeParse(request.query);
      if (!parsed.success)
        return sendServiceResult(reply, failure('invalid_request', 'Google 回调无效'));
      if (!google)
        return sendServiceResult(reply, failure('upstream_unavailable', 'Google 登录暂不可用'));
      try {
        return reply.header('Referrer-Policy', 'no-referrer').redirect(
          await google.callback({
            state: parsed.data.state,
            ...(parsed.data.code ? { code: parsed.data.code } : {}),
            ...(parsed.data.error ? { error: parsed.data.error } : {}),
          }),
        );
      } catch {
        return sendServiceResult(reply, failure('invalid_request', 'Google 登录请求已失效'));
      }
    },
  );
  for (const endpoint of [
    CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT,
    CREATE_BROWSER_EMAIL_OTP_CHALLENGE_ENDPOINT,
  ]) {
    app.post(endpoint.path, routeOptions(endpoint), async (request, reply) => {
      const parsed = parseBody(CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      const purpose = EMAIL_OTP_PURPOSE_SCHEMA.optional().safeParse(
        request.headers[EMAIL_OTP_PURPOSE_HEADER],
      );
      if (!purpose.success)
        return sendServiceResult(reply, failure('invalid_request', '验证码邮件用途无效'));
      return sendServiceResult(
        reply,
        await authService.createEmailOtpChallenge({
          ...parsed.body,
          purpose: purpose.data,
        }),
      );
    });
  }

  app.post(
    CREATE_ADMIN_SESSION_ENDPOINT.path,
    routeOptions(CREATE_ADMIN_SESSION_ENDPOINT),
    async (request, reply) => {
      const input = createAdminSessionContract.request.safeParse({ body: request.body });
      if (!input.success)
        return sendServiceResult(reply, failure('invalid_request', '登录信息无效'));
      const browser = request.headers['x-pressay-admin-browser'] === '1';
      if (browser && !adminBrowserOrigin(request))
        return sendServiceResult(reply, failure('forbidden', '没有 Admin 权限'));
      const result = await authService.createAdminSession(input.data.body);
      if (!browser || !result.ok) return sendServiceResult(reply, result);
      const { session, user } = result.body;
      const accessToken = issueAdminCookie(reply, session.accessToken);
      return sendServiceResult(reply, {
        ok: true,
        body: { session: { ...session, accessToken }, user },
      });
    },
  );
  app.post(
    CREATE_AUTH_SESSION_ENDPOINT.path,
    routeOptions(CREATE_AUTH_SESSION_ENDPOINT),
    async (request, reply) => {
      const parsed = parseBody(CREATE_AUTH_SESSION_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      if (
        (parsed.body.grantType === 'google_oauth' || parsed.body.grantType === 'apple_oauth') &&
        request.headers.origin
      )
        return sendServiceResult(reply, failure('invalid_request', '客户端不匹配'));
      return sendServiceResult(reply, await authService.createSession(parsed.body));
    },
  );

  app.post(
    CREATE_WEBSITE_SESSION_ENDPOINT.path,
    routeOptions(CREATE_WEBSITE_SESSION_ENDPOINT),
    async (request, reply) => {
      const parsed = parseBody(CREATE_AUTH_SESSION_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);

      if (
        (parsed.body.grantType === 'google_oauth' || parsed.body.grantType === 'apple_oauth') &&
        !googleWebOrigins().includes(request.headers.origin ?? '')
      )
        return sendServiceResult(reply, failure('invalid_request', '来源不匹配'));
      const result = await authService.createSession(parsed.body, 'web', request.headers.origin);
      if (!result.ok) return sendServiceResult(reply, result);

      const env = getServerEnv();
      const { cookies, receipt } = issueWebsiteCookies(
        {
          token: result.body.session.accessToken,
          expiresAt: result.body.session.expiresAt,
          isProduction: env.isProduction,
        },
        request.headers.cookie,
      );
      reply.header('Set-Cookie', cookies);
      reply.header(WEBSITE_LOGIN_RECEIPT_HEADER, receipt);
      return reply.status(204).send();
    },
  );

  app.get(
    GET_WEBSITE_SESSION_ENDPOINT.path,
    routeOptions(GET_WEBSITE_SESSION_ENDPOINT),
    async (request, reply) => {
      // The authentication hook has been atomically postponed and reissued with a Cookie. The handler only returns the account view and rights; the rights are the same as those found in /v1/me.
      const account = request.authUser!;
      const policy = await usageRecordRepository.quotaPolicy(account.id, account.plan);
      const receipt = currentWebsiteLoginReceipt(
        request.headers.cookie,
        getServerEnv().isProduction,
      );
      if (receipt) reply.header(WEBSITE_LOGIN_RECEIPT_HEADER, receipt);
      return sendServiceResult(reply, {
        ok: true,
        body: { user: toAuthUser(account), entitlement: { source: policy.source } },
      });
    },
  );

  // Website-based ticket activation: The only way to transfer the current Cookie session to the desktop app.
  // Each call generates a new ticket. Every time the page clicks "Open Pressay", a new ticket is created, and expired tickets are not reused.
  app.post(
    CREATE_HANDOFF_TICKET_ENDPOINT.path,
    routeOptions(CREATE_HANDOFF_TICKET_ENDPOINT),
    async (request, reply) => {
      const parsed = CREATE_HANDOFF_TICKET_REQUEST_SCHEMA.safeParse({ body: request.body });
      if (!parsed.success)
        return sendServiceResult(reply, failure('invalid_request', 'Invalid handoff request'));
      if (
        parsed.data.body?.expectedUserId &&
        parsed.data.body.expectedUserId !== request.authUser!.id
      )
        return sendServiceResult(reply, failure('invalid_request', 'Website account changed'));
      const issued = await handoffTicketRepository.issue(
        request.authUser!.id,
        new Date(),
        parsed.data.body?.codeChallenge,
        request.authToken,
      );
      return sendServiceResult(reply, { ok: true, body: issued });
    },
  );

  app.delete(
    DELETE_WEBSITE_SESSION_ENDPOINT.path,
    routeOptions(DELETE_WEBSITE_SESSION_ENDPOINT),
    async (request, reply) => {
      const env = getServerEnv();
      // Is isomorphic to Bearer-side DELETE /v1/auth/sessions: Logout invalidates the preheated session that was not exchanged.
      // Speech Run ticket; the survival verification on the exchange side is just a backup mechanism.
      const websiteToken = readWebsiteSessionToken(request.headers.cookie, env.isProduction);
      if (websiteToken) invalidateSpeechRunTicketsForSession(websiteToken);
      await revokeWebsiteSession(request.headers.cookie);
      reply.header(
        'Set-Cookie',
        serializeExpiredWebsiteSessionCookie(env.isProduction, request.headers.cookie),
      );
      return reply.status(204).send();
    },
  );

  for (const endpoint of [DELETE_AUTH_SESSION_ENDPOINT, DELETE_ADMIN_SESSION_ENDPOINT]) {
    app.delete(endpoint.path, routeOptions(endpoint), async (request, reply) => {
      // Logout and invalidation of the session voids ongoing tasks:
      // The unredeemed speech run tickets that were preheated during the session are cleared along with the revoked tickets. The redemption side has additional survival checks in place.
      invalidateSpeechRunTicketsForSession(request.authToken as string);
      const result = await authService.deleteSession(request.authToken as string);
      if (result.ok) clearAdminCookie(request, reply);
      return sendNoContentResult(reply, result);
    });
  }
}
