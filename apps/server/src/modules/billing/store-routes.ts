import type { FastifyInstance } from 'fastify';
import { BILLING_REVENUECAT_WEBHOOK_ENDPOINT } from '@pressay/contracts';
import { routeOptions } from '../../platform/http/http-semantics.js';
import { failure, sendServiceResult } from '../../platform/http/service-result.js';
import { BillingError } from './model.js';
import { storeProvider } from './store-runtime.js';
import { ingestStoreEvent } from './store-repository.js';
export async function registerStoreWebhook(app: FastifyInstance): Promise<void> {
  await app.register(async (webhook) => {
    webhook.removeContentTypeParser('application/json');
    webhook.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_request, body, done) => done(null, body),
    );
    webhook.post(
      BILLING_REVENUECAT_WEBHOOK_ENDPOINT.path,
      routeOptions(BILLING_REVENUECAT_WEBHOOK_ENDPOINT),
      async (request, reply) => {
        const auth = request.headers.authorization;
        const signature = request.headers['x-revenuecat-webhook-signature'];
        if (typeof auth !== 'string')
          return sendServiceResult(reply, failure('unauthorized', '通知认证失败'));
        if (typeof signature !== 'string' || !Buffer.isBuffer(request.body))
          return sendServiceResult(reply, failure('invalid_request', '通知格式无效'));
        let event;
        try {
          event = storeProvider().event(request.body, auth, signature);
        } catch (error) {
          return sendServiceResult(
            reply,
            failure(
              error instanceof BillingError && error.code === 'forbidden'
                ? 'unauthorized'
                : 'invalid_request',
              '通知验证失败',
            ),
          );
        }
        try {
          await ingestStoreEvent(event, request.body);
          return reply.code(200).send();
        } catch (error) {
          return sendServiceResult(
            reply,
            failure(
              error instanceof BillingError && error.code === 'invalid_request'
                ? 'invalid_request'
                : 'internal_error',
              '通知暂时无法接收',
            ),
          );
        }
      },
    );
  });
}
