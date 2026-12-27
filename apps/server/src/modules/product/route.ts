import {
  ANSWER_ONBOARDING_SURVEY_ENDPOINT,
  ANSWER_ONBOARDING_SURVEY_REQUEST_SCHEMA,
  CLAIM_BETA_PRO_ENDPOINT,
  CREATE_CLIENT_EVENT_ENDPOINT,
  CREATE_CLIENT_EVENT_REQUEST_SCHEMA,
  GET_FEATURE_FLAGS_ENDPOINT,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';

import { readFeatureFlag } from '../../data-access/feature-flags.repository.js';
import { clientIdentityOf, clientPlatformOf } from '../client-policy/identity.js';
import {
  onboardingSurveyRepository,
  otherTextMatchesAnswer,
} from '../../data-access/onboarding-survey.repository.js';
import { productRepository } from '../../data-access/product.repository.js';
import {
  failure,
  sendNoContentResult,
  sendServiceResult,
} from '../../platform/http/service-result.js';
import { parseBody } from '../../platform/http/validate.js';
import { routeOptions } from '../../platform/http/http-semantics.js';
import { countRealtimeAsrFailure, countRunFailure } from './run-failure-alarm.js';
import { countSpeechConnectFailure } from './speech-connect-alarm.js';
import { registerWebsiteTrafficRoute } from './website-traffic.js';

export function registerProductRoutes(app: FastifyInstance): void {
  registerWebsiteTrafficRoute(app);

  app.get(
    GET_FEATURE_FLAGS_ENDPOINT.path,
    routeOptions(GET_FEATURE_FLAGS_ENDPOINT),
    async (request, reply) => {
      const platform = clientPlatformOf(request);
      const desktopOnboardingSurvey =
        (platform === 'macos' || platform === 'windows') &&
        (await readFeatureFlag('desktopOnboardingSurvey'));
      return sendServiceResult(reply, { ok: true, body: { flags: { desktopOnboardingSurvey } } });
    },
  );

  // Preserve the authenticated endpoint for old bookmarks and clients.
  app.post(
    CLAIM_BETA_PRO_ENDPOINT.path,
    routeOptions(CLAIM_BETA_PRO_ENDPOINT),
    async (_request, reply) =>
      sendServiceResult(reply, failure('forbidden', '公测 Pro 领取已结束')),
  );

  app.post(
    CREATE_CLIENT_EVENT_ENDPOINT.path,
    routeOptions(CREATE_CLIENT_EVENT_ENDPOINT),
    async (request, reply) => {
      const parsed = parseBody(CREATE_CLIENT_EVENT_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      const event = parsed.body;
      // Older Harmony keyboards share the Android event envelope. Only the version header distinguishes them.
      const harmonyRun =
        event.name.startsWith('run_') &&
        event.platform === 'android' &&
        clientIdentityOf(request)?.kind === 'pressay-harmony';
      const { inserted } = await productRepository.recordEvent(
        request.authUser!.id,
        event,
        harmonyRun,
      );
      // Retries for the same eventId are counted only during the first storage; the alarm count does not affect the event semantics or response.
      if (inserted && event.name === 'speech_connect_failed') {
        countSpeechConnectFailure(request.authUser!.id, event.speechProvider, event.reason);
      }
      if (inserted && event.name === 'run_failed') countRunFailure(request.authUser!.id, event);
      if (inserted) countRealtimeAsrFailure(event);
      return sendNoContentResult(reply, { ok: true, body: null });
    },
  );

  // Guide Questionnaire: One question per time, only the column being asked about is modified.
  app.patch(
    ANSWER_ONBOARDING_SURVEY_ENDPOINT.path,
    routeOptions(ANSWER_ONBOARDING_SURVEY_ENDPOINT),
    async (request, reply) => {
      const parsed = parseBody(ANSWER_ONBOARDING_SURVEY_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      if (!otherTextMatchesAnswer(parsed.body)) {
        return sendServiceResult(reply, failure('invalid_request', '自填说明只能随「其他」提交'));
      }
      await onboardingSurveyRepository.answer(request.authUser!.id, parsed.body);
      return sendNoContentResult(reply, { ok: true, body: null });
    },
  );
}
