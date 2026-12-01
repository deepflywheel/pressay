import type { FastifyInstance } from 'fastify';
import {
  GRANT_SPEECH_FILE_ENDPOINT,
  COMPLETE_SPEECH_FILE_ENDPOINT,
  GRANT_SPEECH_FILE_REQUEST_SCHEMA,
  COMPLETE_SPEECH_FILE_BODY_SCHEMA,
  SPEECH_FILE_LIMIT_HEADER,
} from '@pressay/contracts';
import { supportsSpeechFiles } from '../client-policy/identity.js';
import { routeOptions } from '../../platform/http/http-semantics.js';
import { failure, sendServiceResult } from '../../platform/http/service-result.js';
import { parseBody } from '../../platform/http/validate.js';
import { createKeyedRateLimiter } from '../../platform/http/keyed-rate-limit.js';
import { logServerEvent } from '../../platform/logger.js';
import { speechFileService } from './service.js';

export function registerSpeechFileRoutes(app: FastifyInstance): void {
  const requests = createKeyedRateLimiter({ maxPerMinute: 30 });
  app.post(
    GRANT_SPEECH_FILE_ENDPOINT.path,
    routeOptions(GRANT_SPEECH_FILE_ENDPOINT),
    async (request, reply) => {
      if (!supportsSpeechFiles(request))
        return sendServiceResult(reply, failure('forbidden', '当前客户端不支持文件恢复'));
      const parsed = parseBody(GRANT_SPEECH_FILE_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      const limit = requests.consume(request.authUser!.id);
      if (!limit.allowed) {
        reply.header(SPEECH_FILE_LIMIT_HEADER, 'request_rate');
        return sendServiceResult(reply, failure('rate_limited', '请求过于频繁', limit));
      }
      const result = await speechFileService.grant(request.authUser!.id, parsed.body);
      return sendServiceResult(reply, result);
    },
  );
  app.post(
    COMPLETE_SPEECH_FILE_ENDPOINT.path,
    routeOptions(COMPLETE_SPEECH_FILE_ENDPOINT),
    async (request, reply) => {
      if (!supportsSpeechFiles(request))
        return sendServiceResult(reply, failure('forbidden', '当前客户端不支持文件恢复'));
      const parsed = parseBody(COMPLETE_SPEECH_FILE_BODY_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      return sendServiceResult(
        reply,
        await speechFileService.complete(request.authUser!.id, parsed.body),
      );
    },
  );
}
export function installSpeechFileWorker(app: FastifyInstance): void {
  // Persistent tasks must still be recovered after capability closure or credential removal.
  let pending: Promise<void> | null = null;
  const tick = () => {
    if (!pending)
      pending = speechFileService
        .tick()
        .catch(() => {
          logServerEvent('error', {
            eventName: 'speech.files.worker_failed',
            attrs: { error_class: 'Error' },
          });
        })
        .finally(() => {
          pending = null;
        });
  };
  const timer = setInterval(tick, 5_000);
  timer.unref();
  app.addHook('onReady', async () => {
    tick();
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await pending;
  });
}
