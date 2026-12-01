import { z } from 'zod';

import {
  defineEndpointContract,
  EMPTY_REQUEST_SCHEMA,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
} from '../common/endpoint.js';

/**
 * Health Ops Contract: Survivability endpoints for load balancing and readiness endpoints for deployers.
 *
 * They are not under `/v1` and do not participate in business authentication, but they still require reconciliation as HTTP surfaces.
 * Register it once in the contract, and the routing will be covered only when there is an account reconciliation.
 */

export const LIVEZ_RESPONSE_SCHEMA = z.object({
  status: z.literal('alive'),
});

/** Used for load balancing health checks; does not probe the database or upstream, and does not trigger task replacement in case of dependency failures. Load balancing only forwards requests to /api/ and /ws/. */
export const LIVEZ_ENDPOINT = {
  key: 'ops.livez.get',
  method: 'GET',
  path: '/livez',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '存活检查：进程能应答即通过，不探测数据库与上游。',
} as const satisfies EndpointMeta;

export const livezContract = defineEndpointContract({
  meta: LIVEZ_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: LIVEZ_RESPONSE_SCHEMA,
});

/** Current writing model runtime identity; null when not configured, which is used by the deployer to verify the model and configuration. */
export const WRITING_RUNTIME_IDENTITY_SCHEMA = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
});
export type WritingRuntimeIdentity = z.infer<typeof WRITING_RUNTIME_IDENTITY_SCHEMA> | null;

export const READYZ_RESPONSE_SCHEMA = z.object({
  status: z.literal('ready'),
  mode: z.string().min(1),
  writing: WRITING_RUNTIME_IDENTITY_SCHEMA.nullable(),
});

export const READYZ_DEGRADED_RESPONSE_SCHEMA = z.object({
  status: z.literal('degraded'),
  mode: z.string().min(1),
  writing: WRITING_RUNTIME_IDENTITY_SCHEMA.nullable(),
});

/** The deployer is used internally by the host; it detects dependencies and verifies the identity of the running models. The production agent only forwards requests to /api/ and /ws/. */
export const READYZ_ENDPOINT = {
  key: 'ops.readyz.get',
  method: 'GET',
  path: '/readyz',
  auth: 'public',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '就绪检查：探测数据库并回报当前改写运行时身份。',
} as const satisfies EndpointMeta;

export const readyzContract = defineEndpointContract({
  meta: READYZ_ENDPOINT,
  request: EMPTY_REQUEST_SCHEMA,
  response: READYZ_RESPONSE_SCHEMA,
});
