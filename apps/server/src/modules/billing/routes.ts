import {
  storeContext,
  prepareStorePurchase,
  storePurchaseView,
  reconcileStorePurchases,
  recordStorePurchaseOutcome,
} from './store-repository.js';
import { VerifiedBillingEventIngestionError } from '@deepflywheel/billing';
import * as contracts from '@pressay/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { usageRecordRepository } from '../../data-access/usage-record.repository.js';
import { routeOptions } from '../../platform/http/http-semantics.js';
import { createKeyedRateLimiter } from '../../platform/http/keyed-rate-limit.js';
import { failure, sendServiceResult } from '../../platform/http/service-result.js';
import { logServerEvent } from '../../platform/logger.js';
import { BillingError, OFFERS, TERMS_VERSION } from './model.js';
import { accountView, accountForUser, orderView, ingestEvent } from './repository.js';
import { createOrder, reconcileOrder } from './service.js';
import { consumeStripeHttpRequest } from './http-rate-limit.js';
import { billingProvider } from './runtime.js';

interface RouteContract {
  meta: contracts.EndpointMeta;
  request: z.ZodTypeAny;
  response: z.ZodTypeAny;
}
export function registerBillingRoutes(app: FastifyInstance): void {
  function route(
    contract: RouteContract,
    limit: number | 'stripe',
    operation: (request: FastifyRequest, input: Record<string, unknown>) => Promise<unknown>,
    status = 200,
  ): void {
    const limiter = limit === 'stripe' ? null : createKeyedRateLimiter({ maxPerMinute: limit });
    app.route({
      method: contract.meta.method,
      url: contract.meta.path,
      ...routeOptions(contract.meta),
      handler: async (request, reply) => {
        if (limiter) {
          const key = contract.meta.auth === 'public' ? request.ip : request.authUser!.id;
          const bucket = limiter.consume(key);
          if (!bucket.allowed) {
            return sendServiceResult(
              reply,
              failure('rate_limited', '请求过于频繁', {
                retryAfterSeconds: bucket.retryAfterSeconds,
              }),
            );
          }
        } else {
          const denied = await consumeStripeHttpRequest(request.authUser!.id);
          if (denied) return sendServiceResult(reply, denied);
        }
        const input = contract.request.safeParse({
          ...(request.body !== undefined ? { body: request.body } : {}),
          ...(Object.keys(request.params as object).length ? { params: request.params } : {}),
        });
        if (!input.success)
          return sendServiceResult(reply, failure('invalid_request', '账单请求无效'));
        try {
          const body = contracts
            .deepStrict(contract.response)
            .parse(await operation(request, input.data as Record<string, unknown>));
          return reply.code(status).send(body);
        } catch (error) {
          return sendBillingFailure(reply, error);
        }
      },
    });
  }
  route(contracts.createBillingStoreContextContract, 10, async (request, input) =>
    storeContext(
      request.authUser!.id,
      (input['body'] as contracts.CreateBillingStoreContextBody).store,
    ),
  );
  route(
    contracts.createBillingStorePurchaseContract,
    10,
    async (request, input) =>
      prepareStorePurchase(
        request.authUser!.id,
        input['body'] as contracts.CreateBillingStorePurchaseBody,
      ),
    202,
  );
  route(contracts.getBillingStorePurchaseContract, 60, async (request, input) =>
    storePurchaseView((input['params'] as { orderId: string }).orderId, request.authUser!.id),
  );
  route(
    contracts.createBillingStorePurchaseOutcomeContract,
    30,
    async (request, input) =>
      recordStorePurchaseOutcome(
        request.authUser!.id,
        (input['params'] as { orderId: string }).orderId,
        (input['body'] as contracts.CreateBillingStorePurchaseOutcomeBody).outcome,
        (input['body'] as contracts.CreateBillingStorePurchaseOutcomeBody).attemptId,
      ),
    202,
  );
  route(
    contracts.reconcileBillingStorePurchasesContract,
    6,
    async (request) => reconcileStorePurchases(request.authUser!.id),
    202,
  );
  route(contracts.getBillingPlansContract, 120, async () => ({
    plans: [
      { id: 'free', action: 'use_free' },
      { id: 'pro', action: 'choose_pro' },
      { id: 'enterprise', action: 'contact_sales' },
    ],
    salesEmail: 'support@deepflywheel.com',
  }));
  route(contracts.getBillingOffersContract, 120, async () => ({
    offers: OFFERS,
    termsVersion: TERMS_VERSION,
    refundPolicyVersion: TERMS_VERSION,
  }));
  route(contracts.getBillingAccountContract, 60, async (request) => {
    const user = request.authUser!;
    const policy = await usageRecordRepository.quotaPolicy(user.id, user.plan);
    return accountView(user.id, policy.source);
  });
  route(
    contracts.createBillingOrderContract,
    'stripe',
    async (request, input) =>
      createOrder(request.authUser!.id, input['body'] as contracts.CreateBillingOrderBody),
    202,
  );
  route(contracts.getBillingOrderContract, 60, async (request, input) =>
    orderView((input['params'] as { orderId: string }).orderId, request.authUser!.id),
  );
  route(
    contracts.reconcileBillingOrderContract,
    'stripe',
    async (request, input) =>
      reconcileOrder(request.authUser!.id, (input['params'] as { orderId: string }).orderId),
    202,
  );
  route(contracts.createBillingPortalSessionContract, 'stripe', async (request, input) => {
    const account = await accountForUser(request.authUser!.id);
    if (!account?.provider_customer_id) throw new BillingError('conflict');
    return {
      url: await billingProvider().portal(
        account.provider_customer_id,
        (input['body'] as contracts.CreateBillingPortalSessionBody).locale,
      ),
    };
  });
}
function sendBillingFailure(reply: FastifyReply, error: unknown) {
  return sendServiceResult(
    reply,
    failure(
      error instanceof BillingError ? error.code : 'upstream_unavailable',
      '账单操作暂时无法完成',
    ),
  );
}
export async function registerBillingWebhook(app: FastifyInstance): Promise<void> {
  await app.register(async (webhook) => {
    webhook.removeContentTypeParser('application/json');
    webhook.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_request, body, done) => done(null, body),
    );
    webhook.post(
      contracts.BILLING_STRIPE_WEBHOOK_ENDPOINT.path,
      routeOptions(contracts.BILLING_STRIPE_WEBHOOK_ENDPOINT),
      async (request, reply) => {
        const signature = request.headers['stripe-signature'];
        if (typeof signature !== 'string' || !Buffer.isBuffer(request.body)) {
          logServerEvent('warn', {
            eventName: 'billing.webhook.rejected',
            decisionReason: 'invalid_envelope',
            retryable: false,
          });
          return sendServiceResult(reply, failure('invalid_request', 'Stripe 通知格式无效'));
        }
        let event;
        try {
          event = billingProvider().event(request.body, signature);
        } catch {
          logServerEvent('warn', {
            eventName: 'billing.webhook.rejected',
            decisionReason: 'verification_failed',
            retryable: false,
          });
          return sendServiceResult(reply, failure('invalid_request', 'Stripe 通知验签失败'));
        }
        try {
          await billingProvider().assertAccount();
          await ingestEvent(event, request.body);
          return reply.code(204).send();
        } catch (error) {
          logServerEvent('warn', {
            eventName: 'billing.webhook.rejected',
            decisionReason:
              error instanceof VerifiedBillingEventIngestionError
                ? error.reason === 'payload_conflict'
                  ? 'payload_conflict'
                  : 'ingestion_rejected'
                : 'ingestion_failed',
            retryable: !(error instanceof VerifiedBillingEventIngestionError),
          });
          return sendServiceResult(
            reply,
            failure(
              error instanceof VerifiedBillingEventIngestionError
                ? 'invalid_request'
                : 'internal_error',
              'Stripe 通知暂时无法接收',
            ),
          );
        }
      },
    );
  });
}
