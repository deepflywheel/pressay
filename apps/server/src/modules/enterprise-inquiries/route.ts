import {
  CREATE_ENTERPRISE_INQUIRY_ENDPOINT,
  GET_ADMIN_ENTERPRISE_INQUIRIES_ENDPOINT,
  createEnterpriseInquiryContract,
  ENTERPRISE_INQUIRIES_QUERY_SCHEMA,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';
import {
  createEnterpriseInquiry,
  listEnterpriseInquiries,
} from '../../data-access/enterprise-inquiry.repository.js';
import { routeOptions } from '../../platform/http/http-semantics.js';
import { createKeyedRateLimiter } from '../../platform/http/keyed-rate-limit.js';
import { failure, sendServiceResult } from '../../platform/http/service-result.js';

export function registerEnterpriseInquiryRoutes(app: FastifyInstance): void {
  const limiter = createKeyedRateLimiter({ maxPerMinute: 10 });
  app.post(
    CREATE_ENTERPRISE_INQUIRY_ENDPOINT.path,
    routeOptions(CREATE_ENTERPRISE_INQUIRY_ENDPOINT),
    async (request, reply) => {
      const limit = limiter.consume(request.ip);
      if (!limit.allowed)
        return sendServiceResult(
          reply,
          failure('rate_limited', '请求过于频繁', { retryAfterSeconds: limit.retryAfterSeconds }),
        );
      const input = createEnterpriseInquiryContract.request.safeParse({ body: request.body });
      if (!input.success)
        return sendServiceResult(reply, failure('invalid_request', '企业咨询信息无效'));
      const result = await createEnterpriseInquiry(input.data.body);
      if (result === 'rate-limited')
        return sendServiceResult(
          reply,
          failure('rate_limited', '请求过于频繁', { retryAfterSeconds: 3600 }),
        );
      if (result === 'conflict')
        return sendServiceResult(reply, failure('conflict', '提交标识已被使用'));
      return sendServiceResult(reply, { ok: true, body: { accepted: true } });
    },
  );
  app.get(
    GET_ADMIN_ENTERPRISE_INQUIRIES_ENDPOINT.path,
    routeOptions(GET_ADMIN_ENTERPRISE_INQUIRIES_ENDPOINT),
    async (request, reply) => {
      const query = ENTERPRISE_INQUIRIES_QUERY_SCHEMA.safeParse(request.query);
      if (!query.success)
        return sendServiceResult(reply, failure('invalid_request', '查询参数无效'));
      return sendServiceResult(reply, {
        ok: true,
        body: await listEnterpriseInquiries(query.data),
      });
    },
  );
}
