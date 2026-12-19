import { retryPendingUsage } from './modules/metering/record-usage.js';
import { segmentedSpeechRunRepository } from './data-access/segmented-speech-run.repository.js';
import { registerEnterpriseInquiryRoutes } from './modules/enterprise-inquiries/route.js';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';

import {
  LIVEZ_ENDPOINT,
  READYZ_DEGRADED_RESPONSE_SCHEMA,
  READYZ_ENDPOINT,
  type WritingRuntimeIdentity,
} from '@pressay/contracts';

import {
  SUPPORTED_SPEECH_PROVIDERS,
  findSupportedSpeechProvider,
} from './modules/speech/provider-directory.js';
import { getServerEnv } from './config/env.js';
import {
  configureBilling,
  configureStoreBilling,
  registerStoreWebhook,
  registerBillingRoutes,
  registerBillingWebhook,
  installBillingWorker,
} from './modules/billing/index.js';
import {
  modelPriceRepository,
  type PriceCapability,
} from './data-access/model-price.repository.js';
import {
  getBoundedRuntime,
  getFullRefineRuntimes,
  getRefineRuntimeIdentity,
} from './integrations/llm/refine-provider.js';
import { registerAdminRoutes } from './modules/admin/route.js';
import { registerCommandRoutes } from './modules/writing/route.js';
import { registerDictionaryRoutes } from './modules/dictionary/route.js';
import { registerAuthRoutes } from './modules/auth/route.js';
import {
  registerAdminClientPolicies,
  installClientAdmissionGate,
  registerClientPolicyRoutes,
} from './modules/client-policy/route.js';
import { registerMeRoutes } from './modules/me/route.js';
import { registerProductRoutes } from './modules/product/route.js';
import { registerAdminFeedbackRoutes, registerFeedbackRoutes } from './modules/feedback/route.js';
import { registerSpeechRoutes } from './modules/speech/route.js';
import {
  installTicketSweeper,
  registerSpeechFlowWebSocket,
  registerSpeechRunRoutes,
} from './modules/speech-runs/route.js';
import { registerSpeechFileRoutes, installSpeechFileWorker } from './modules/speech-files/route.js';
import { getPool } from './platform/db/database.js';
import { trustProductionProxy } from './platform/http/client-address.js';
import {
  API_PREFIX,
  MAX_REQUEST_BODY_BYTES,
  installHttpSemantics,
  routeOptions,
} from './platform/http/http-semantics.js';
import { failure, internalFailure, sendServiceResult } from './platform/http/service-result.js';
import { installServerDevlog, logServerEvent } from './platform/logger.js';

export { API_PREFIX };

/**
 * Operations routing.
 *
 * `/livez` To determine whether the load balancing task is stuck: if the process can respond, it passes; deliberately avoid querying the database and upstream.
 * Otherwise, a single database switch could cause all tasks to be replaced and interrupted midstream.
 * `/readyz` Called from within the host by the deployer, detects the database and reports the modified runtime identity.
 * Load balancing and Nginx only forward `/api/` and `/ws/`, so these two paths will not be exposed to the public network.
 *
 * Separate export is used to allow routing reconciliation tests to collect data without launching the full app.
 */
/** All models that generate cost records: the ASR providers and two-level rewriting models listed in the directory; each must have a price row. */
export function billableModels(): { capability: PriceCapability; model: string }[] {
  const models = new Map<string, { capability: PriceCapability; model: string }>();
  for (const entry of SUPPORTED_SPEECH_PROVIDERS) {
    const model = findSupportedSpeechProvider(entry.id)?.model ?? entry.model;
    models.set(`asr:${model}`, { capability: 'asr', model });
  }
  for (const runtime of [...getFullRefineRuntimes(), getBoundedRuntime()]) {
    if (runtime)
      models.set(`llm:${runtime.identity.model}`, {
        capability: 'llm',
        model: runtime.identity.model,
      });
  }
  return [...models.values()];
}

export function registerOperationalRoutes(app: FastifyInstance): void {
  const env = getServerEnv();
  // Serialize the degraded response with the contract schema and keep this implementation aligned with readyz,
  // The handwritten text volume will silently diverge from the contract as fields are added or removed.
  const sendDegraded = (reply: FastifyReply, writing: WritingRuntimeIdentity): FastifyReply =>
    reply
      .status(503)
      .send(
        READYZ_DEGRADED_RESPONSE_SCHEMA.parse({ status: 'degraded', mode: env.NODE_ENV, writing }),
      );
  app.get(LIVEZ_ENDPOINT.path, routeOptions(LIVEZ_ENDPOINT), async () => ({
    status: 'alive' as const,
  }));
  app.get(
    READYZ_ENDPOINT.path,
    routeOptions(READYZ_ENDPOINT),
    async (_request: unknown, reply: FastifyReply) => {
      const writing = getRefineRuntimeIdentity();
      try {
        await getPool().query('SELECT 1');
        // Price closure: If any model in the directory does not have a valid price line, it is not ready. In this case, the usage outside the gate will be recorded as free.
        // Directory-level gaps and incremental measurement `metering.price_missing` are two different things; event names are not reused:
        // The former does not have an operation id, while the latter must be included according to the documentation; each item must be issued separately to maintain the property as a flat scalar.
        const unpriced = await modelPriceRepository.unpriced(billableModels());
        if (unpriced.length > 0) {
          for (const { capability, model } of unpriced) {
            logServerEvent('error', {
              eventName: 'metering.catalog.unpriced',
              attrs: { capability, model },
            });
          }
          return sendDegraded(reply, writing);
        }
        return { status: 'ready', mode: env.NODE_ENV, writing };
      } catch {
        return sendDegraded(reply, writing);
      }
    },
  );
}

export async function createApp(): Promise<FastifyInstance> {
  const env = getServerEnv();
  configureBilling(env.billing);
  configureStoreBilling(env.storeBilling);

  const app = Fastify({
    logger: false, // Log events structured by the platform/logger, avoiding coexistence of two formats
    // The default upper limit is taken from the largest endpoint upper limit in the contract; the actual upper limit for each route is determined by routeOptions.
    bodyLimit: MAX_REQUEST_BODY_BYTES,
    // Only one hop proxy is trusted for production; the second hop through CloudFront is determined by clientAddress based on the origin server header verification.
    trustProxy: env.isProduction ? trustProductionProxy : false,
  });

  // No endpoint consuming text/plain: Default framework parsers are registered, which increases the attack surface.
  // Requests with this Content-Type will now be routed to the error handler with code 415 at the parsing layer, and will still be classified under the exception table "Content-Type does not match the parser".
  app.removeContentTypeParser('text/plain');

  installServerDevlog(app);

  await app.register(cors, {
    origin(origin, callback) {
      // When making requests from the desktop via file://, there is no Origin header, which must be allowed.
      if (!origin) return callback(null, true);
      callback(null, env.corsAllowedOrigins.includes(origin));
    },
    credentials: false,
  });

  await app.register(websocket, {
    options: { maxPayload: 1024 * 1024 },
  });

  installHttpSemantics(app);

  // The last two exits of the contract error body. All business errors are processed through sendServiceResult, only this is covered here.
  // Framework layer and uncaught exceptions: 4xx (invalid JSON, over limit, incorrect Content-Type) are client request defects.
  // All requests with status code 400 are treated as invalid requests. All other requests are considered to be 500 internal errors. Any errors are reported to devlog.
  // Only the exception class name is provided: diagnostics. The message/stack/cause are structurally discarded, which is intentional.
  // The cause chain of the mail error contains a provider payload with plaintext verification codes, which can be detected if the caller fails to pass it without a verification.
  // Investigating the root cause of 500 errors relies on event names and routing templates, rather than the stack here.
  app.setErrorHandler((error, request, reply) => {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return sendServiceResult(reply, failure('invalid_request', '请求无法解析'));
    }
    logServerEvent('error', {
      eventName: 'http.unhandled_error',
      // Only route templates are recorded, not the actual URLs: The query string may contain credentials such as tickets.
      attrs: { method: request.method, route: request.routeOptions.url ?? '<unmatched>' },
      error,
    });
    return sendServiceResult(reply, internalFailure());
  });

  app.setNotFoundHandler((_request, reply) =>
    sendServiceResult(reply, failure('not_found', '接口不存在')),
  );

  registerOperationalRoutes(app);
  registerClientPolicyRoutes(app);
  await registerBillingWebhook(app);
  await registerStoreWebhook(app);

  await app.register(
    async (instance) => {
      installClientAdmissionGate(instance);
      registerAuthRoutes(instance);
      registerAdminRoutes(instance);
      registerAdminClientPolicies(instance);
      registerMeRoutes(instance);
      registerBillingRoutes(instance);
      registerSpeechRoutes(instance);
      registerProductRoutes(instance);
      registerEnterpriseInquiryRoutes(instance);
      registerFeedbackRoutes(instance);
      registerAdminFeedbackRoutes(instance);
      registerSpeechRunRoutes(instance);
      registerSpeechFileRoutes(instance);
      registerCommandRoutes(instance);
      registerDictionaryRoutes(instance);
    },
    { prefix: API_PREFIX },
  );

  await app.register(async (instance) => {
    installClientAdmissionGate(instance);
    registerSpeechFlowWebSocket(instance);
  });
  installTicketSweeper(app);
  let settling: Promise<void> | undefined;
  const meter = setInterval(() => {
    settling ??= retryPendingUsage()
      .catch((error) => {
        logServerEvent('error', { eventName: 'metering.sweep_failed', error });
      })
      .finally(() => {
        settling = undefined;
      });
  }, 60000);
  meter.unref();
  app.addHook('onClose', async () => {
    clearInterval(meter);
    await settling;
  });
  installBillingWorker(app);
  installSpeechFileWorker(app);
  if (process.env.DF_PRESSAY_SEGMENTED_SPEECH === 'true') {
    const sweepSegmentedRuns = () => {
      void segmentedSpeechRunRepository.clearExpired().catch((error) => {
        logServerEvent('warn', { eventName: 'voice.segmented.cleanup_failed', error });
      });
    };
    sweepSegmentedRuns();
    const cleanup = setInterval(sweepSegmentedRuns, 60_000);
    cleanup.unref();
    app.addHook('onClose', async () => clearInterval(cleanup));
  }

  return app;
}
