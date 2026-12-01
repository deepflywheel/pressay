import {
  ADMIN_TIMING_QUERY_SCHEMA,
  GET_ADMIN_AUDIT_LOGS_ENDPOINT,
  GET_ADMIN_OVERVIEW_ENDPOINT,
  GET_ADMIN_TIMING_SAMPLE_ENDPOINT,
  GET_ADMIN_SPEECH_POLICY_ENDPOINT,
  GET_ADMIN_SPEECH_PROVIDERS_ENDPOINT,
  GET_ADMIN_USERS_ENDPOINT,
  REPLACE_ADMIN_SPEECH_POLICY_ENDPOINT,
  REPLACE_ADMIN_FEATURE_FLAG_ENDPOINT,
  replaceAdminFeatureFlagContract,
  REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { replaceFeatureFlag } from '../../data-access/feature-flags.repository.js';
import { failure, sendServiceResult } from '../../platform/http/service-result.js';
import { parseBody } from '../../platform/http/validate.js';

import { adminService } from './service.js';
import { routeOptions } from '../../platform/http/http-semantics.js';

const EVENT_PARAMS_SCHEMA = z.object({ eventId: z.string().uuid() }).strict();

export function registerAdminRoutes(app: FastifyInstance): void {
  app.put(
    REPLACE_ADMIN_FEATURE_FLAG_ENDPOINT.path,
    routeOptions(REPLACE_ADMIN_FEATURE_FLAG_ENDPOINT),
    async (request, reply) => {
      const parsed = replaceAdminFeatureFlagContract.request.safeParse({
        params: request.params,
        body: request.body,
      });
      if (!parsed.success)
        return sendServiceResult(reply, failure('invalid_request', '功能开关配置不合法'));
      const { params, body } = parsed.data;
      const flag = { key: params.key, enabled: body.enabled };
      await replaceFeatureFlag(flag, request.authUser!, body.reason);
      return sendServiceResult(reply, { ok: true, body: flag });
    },
  );
  app.get(
    GET_ADMIN_OVERVIEW_ENDPOINT.path,
    routeOptions(GET_ADMIN_OVERVIEW_ENDPOINT),
    async (request, reply) => {
      const query = ADMIN_TIMING_QUERY_SCHEMA.safeParse(request.query);
      if (!query.success)
        return sendServiceResult(reply, failure('invalid_request', '耗时筛选不合法'));
      const filtered = Object.keys(query.data).length > 0;
      return sendServiceResult(reply, {
        ok: true,
        body: await adminService.overview(new Date(), filtered ? query.data : undefined),
      });
    },
  );

  app.get(
    GET_ADMIN_TIMING_SAMPLE_ENDPOINT.path,
    routeOptions(GET_ADMIN_TIMING_SAMPLE_ENDPOINT),
    async (request, reply) => {
      const params = EVENT_PARAMS_SCHEMA.safeParse(request.params);
      if (!params.success)
        return sendServiceResult(reply, failure('invalid_request', '事件标识不合法'));
      return sendServiceResult(reply, await adminService.timingSample(params.data.eventId));
    },
  );

  app.get(
    GET_ADMIN_USERS_ENDPOINT.path,
    routeOptions(GET_ADMIN_USERS_ENDPOINT),
    async (_request, reply) =>
      sendServiceResult(reply, { ok: true, body: await adminService.users() }),
  );

  app.get(
    GET_ADMIN_AUDIT_LOGS_ENDPOINT.path,
    routeOptions(GET_ADMIN_AUDIT_LOGS_ENDPOINT),
    async (_request, reply) =>
      sendServiceResult(reply, { ok: true, body: await adminService.auditLogs() }),
  );

  app.get(
    GET_ADMIN_SPEECH_PROVIDERS_ENDPOINT.path,
    routeOptions(GET_ADMIN_SPEECH_PROVIDERS_ENDPOINT),
    async (_request, reply) => sendServiceResult(reply, await adminService.speechProviders()),
  );

  app.get(
    GET_ADMIN_SPEECH_POLICY_ENDPOINT.path,
    routeOptions(GET_ADMIN_SPEECH_POLICY_ENDPOINT),
    async (_request, reply) => sendServiceResult(reply, await adminService.speechPolicy()),
  );

  app.put(
    REPLACE_ADMIN_SPEECH_POLICY_ENDPOINT.path,
    routeOptions(REPLACE_ADMIN_SPEECH_POLICY_ENDPOINT),
    async (request, reply) => {
      const body = parseBody(REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA, request.body);
      if (!body.ok) return sendServiceResult(reply, body);
      return sendServiceResult(
        reply,
        await adminService.replaceSpeechPolicy(request.authUser!, body.body),
      );
    },
  );
}
