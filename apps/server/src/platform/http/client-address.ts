import { timingSafeEqual } from 'node:crypto';

import type { FastifyRequest } from 'fastify';

import { getServerEnv } from '../../config/env.js';

/**
 * Visitor address resolution (the deployment configuration "client address").
 *
 * The production proxy policy trusts one hop: When connecting directly to the API domain name, Fastify's
 * `request.ip` refers to the visitor's address added to the last item in `X-Forwarded-For`. Website via
 * CloudFront to ALB is a two-hop process, with the last element becoming the CloudFront edge node; use the edge address as the visitor's address.
 * Will share a login throttling bucket among all users after the same node.
 *
 * Only trust one additional hop when the source server header matches the key. Do not trust two hops uniformly based on the number of hops.
 * The second-to-last item in the direct request is written by the visitor themselves; trusting it means allowing the visitor to choose the throttling bucket.
 */
export function trustProductionProxy(_address: string, hop: number): boolean {
  return hop === 0;
}

export const ORIGIN_VERIFY_HEADER = 'x-df-origin-verify';

export interface ClientAddressInput {
  /** Fastify resolves the address according to `trustProxy`: the production version is the last term of `X-Forwarded-For`. */
  readonly ip: string;
  readonly forwardedFor: string | readonly string[] | undefined;
  readonly originVerify: string | readonly string[] | undefined;
  readonly originVerifyKey: string | undefined;
}

function sameSecret(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function resolveClientAddress(input: ClientAddressInput): string {
  const { originVerify, originVerifyKey } = input;
  if (
    !originVerifyKey ||
    typeof originVerify !== 'string' ||
    !sameSecret(originVerify, originVerifyKey)
  ) {
    return input.ip;
  }
  const forwarded = (
    typeof input.forwardedFor === 'string' ? [input.forwardedFor] : (input.forwardedFor ?? [])
  )
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
  return forwarded.length >= 2 ? forwarded[forwarded.length - 2]! : input.ip;
}

export function clientAddress(request: FastifyRequest): string {
  return resolveClientAddress({
    ip: request.ip,
    forwardedFor: request.headers['x-forwarded-for'],
    originVerify: request.headers[ORIGIN_VERIFY_HEADER],
    originVerifyKey: getServerEnv().DF_CLOUDFRONT_ORIGIN_VERIFY_KEY,
  });
}
