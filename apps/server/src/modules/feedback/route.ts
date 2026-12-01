import { discardMalformedContext } from '../../platform/context-envelope.js';
import {
  ADMIN_FEEDBACK_QUERY_SCHEMA,
  CONFIRM_FEEDBACK_AUDIO_ENDPOINT,
  CREATE_ADMIN_FEEDBACK_AUDIO_URL_ENDPOINT,
  CREATE_ADMIN_FEEDBACK_DELETION_ENDPOINT,
  CREATE_ADMIN_FEEDBACK_DELETION_REQUEST_SCHEMA,
  CREATE_FEEDBACK_ENDPOINT,
  CREATE_FEEDBACK_REQUEST_SCHEMA,
  GET_ADMIN_FEEDBACK_ENDPOINT,
  LIST_ADMIN_FEEDBACK_ENDPOINT,
  REPLACE_ADMIN_FEEDBACK_STATUS_ENDPOINT,
  REPLACE_ADMIN_FEEDBACK_STATUS_REQUEST_SCHEMA,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { routeOptions } from '../../platform/http/http-semantics.js';
import { createKeyedRateLimiter } from '../../platform/http/keyed-rate-limit.js';
import {
  failure,
  sendNoContentResult,
  sendServiceResult,
} from '../../platform/http/service-result.js';
import { parseBody } from '../../platform/http/validate.js';
import { logServerEvent } from '../../platform/logger.js';
import { feedbackService } from './service.js';

const FEEDBACK_PARAMS_SCHEMA = z.object({ feedbackId: z.string().uuid() }).strict();

/** Maximum number of submissions per minute per account. */
export const feedbackSubmissions = createKeyedRateLimiter({ maxPerMinute: 5 });

export function registerFeedbackRoutes(app: FastifyInstance): void {
  app.post(
    CREATE_FEEDBACK_ENDPOINT.path,
    routeOptions(CREATE_FEEDBACK_ENDPOINT),
    async (request, reply) => {
      const body = request.body;
      if (body && typeof body === 'object' && 'entry' in body)
        discardMalformedContext(body.entry, null);
      const parsed = parseBody(CREATE_FEEDBACK_REQUEST_SCHEMA, body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      const limit = feedbackSubmissions.consume(request.authUser!.id);
      if (!limit.allowed)
        return sendServiceResult(reply, failure('rate_limited', '请求过于频繁', limit));
      return sendServiceResult(
        reply,
        await feedbackService.create(request.authUser!.id, parsed.body),
      );
    },
  );

  app.post(
    CONFIRM_FEEDBACK_AUDIO_ENDPOINT.path,
    routeOptions(CONFIRM_FEEDBACK_AUDIO_ENDPOINT),
    async (request, reply) => {
      const params = FEEDBACK_PARAMS_SCHEMA.safeParse(request.params);
      if (!params.success)
        return sendNoContentResult(reply, failure('invalid_request', '反馈标识不合法'));
      return sendNoContentResult(
        reply,
        await feedbackService.confirmAudio(request.authUser!.id, params.data.feedbackId),
      );
    },
  );
}

export function registerAdminFeedbackRoutes(app: FastifyInstance): void {
  app.get(
    LIST_ADMIN_FEEDBACK_ENDPOINT.path,
    routeOptions(LIST_ADMIN_FEEDBACK_ENDPOINT),
    async (request, reply) => {
      const query = ADMIN_FEEDBACK_QUERY_SCHEMA.safeParse(request.query);
      if (!query.success)
        return sendServiceResult(reply, failure('invalid_request', '反馈筛选不合法'));
      return sendServiceResult(reply, { ok: true, body: await feedbackService.list(query.data) });
    },
  );

  app.get(
    GET_ADMIN_FEEDBACK_ENDPOINT.path,
    routeOptions(GET_ADMIN_FEEDBACK_ENDPOINT),
    async (request, reply) => {
      const params = FEEDBACK_PARAMS_SCHEMA.safeParse(request.params);
      if (!params.success)
        return sendServiceResult(reply, failure('invalid_request', '反馈标识不合法'));
      return sendServiceResult(reply, await feedbackService.detail(params.data.feedbackId));
    },
  );

  app.put(
    REPLACE_ADMIN_FEEDBACK_STATUS_ENDPOINT.path,
    routeOptions(REPLACE_ADMIN_FEEDBACK_STATUS_ENDPOINT),
    async (request, reply) => {
      const params = FEEDBACK_PARAMS_SCHEMA.safeParse(request.params);
      if (!params.success)
        return sendNoContentResult(reply, failure('invalid_request', '反馈标识不合法'));
      const body = parseBody(REPLACE_ADMIN_FEEDBACK_STATUS_REQUEST_SCHEMA, request.body);
      if (!body.ok) return sendNoContentResult(reply, body);
      return sendNoContentResult(
        reply,
        await feedbackService.setStatus(
          request.authUser!,
          params.data.feedbackId,
          body.body.status,
        ),
      );
    },
  );

  app.post(
    CREATE_ADMIN_FEEDBACK_AUDIO_URL_ENDPOINT.path,
    routeOptions(CREATE_ADMIN_FEEDBACK_AUDIO_URL_ENDPOINT),
    async (request, reply) => {
      const params = FEEDBACK_PARAMS_SCHEMA.safeParse(request.params);
      if (!params.success)
        return sendServiceResult(reply, failure('invalid_request', '反馈标识不合法'));
      return sendServiceResult(
        reply,
        await feedbackService.audioUrl(request.authUser!, params.data.feedbackId),
      );
    },
  );

  app.post(
    CREATE_ADMIN_FEEDBACK_DELETION_ENDPOINT.path,
    routeOptions(CREATE_ADMIN_FEEDBACK_DELETION_ENDPOINT),
    async (request, reply) => {
      const params = FEEDBACK_PARAMS_SCHEMA.safeParse(request.params);
      if (!params.success)
        return sendNoContentResult(reply, failure('invalid_request', '反馈标识不合法'));
      const body = parseBody(CREATE_ADMIN_FEEDBACK_DELETION_REQUEST_SCHEMA, request.body);
      if (!body.ok) return sendNoContentResult(reply, body);
      return sendNoContentResult(
        reply,
        await feedbackService.delete(request.authUser!, params.data.feedbackId, body.body.reason),
      );
    },
  );
}

/** Expiration deletion, orphan recycling, and recording object clearance; same lifecycle as dictionary recycling, performed every hour. */
export function registerFeedbackCleanup(app: FastifyInstance): void {
  let running: Promise<void> | undefined;
  const run = (): void => {
    if (running) return;
    running = feedbackService
      .sweep()
      .catch((error: unknown) => {
        logServerEvent('error', { eventName: 'feedback.cleanup.failed', error });
      })
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(run, 60 * 60 * 1_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await running;
  });
  run();
}
