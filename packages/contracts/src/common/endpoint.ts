import { z } from 'zod';

/**
 * Endpoint contract primitive.
 *
 * The path, method, authentication requirements, request body, and response body of an endpoint should be declared only once here.
 * The routing registration and response verification of the server, as well as the call encapsulation of the desktop, are all derived from the same contract.
 * Eliminate the problem of "writing one schema for both front-end and back-end, followed by drift."
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * `public` No credentials required; `bearer-session` Require `Authorization: Bearer <accessToken>`;
 * `admin-session` Also requires the issuance of a management scope and per-request current management qualification by the Admin-specific entrance. Returning a 403 error if either condition is missing.
 * `website-session` Only accepts the website's host-only HttpOnly Cookies, and does not expand into general API credentials.
 * `optional-website-session` Process as an official session when the Cookie is present, allow access without the Cookie as well.
 * The enumeration must cover every type of carrier actually read by the endpoint. Declaring it as public while it reads credentials is a violation of the endpoint authentication contract.
 * `billing-session` Accepts mutually exclusive desktop Bearer or website Cookies at the same endpoint; Cookie writing requests must be from the same origin.
 * `stripe-signature` Verify the raw request bytes before parsing JSON; does not accept user session substitution.
 * Server-side authentication preHandler derived from this enumeration, not implemented manually at the routing level; new values should be added to the derived table before going live.
 */
export type EndpointAuth =
  | 'public'
  | 'bearer-session'
  | 'admin-session'
  | 'website-session'
  | 'optional-website-session'
  | 'billing-session'
  | 'stripe-signature'
  | 'revenuecat-webhook';

/**
 * Request body limit level (the contract format).
 *
 * The upper limit is a contractual fact, declared point by point and enforced along the route; the framework default values only serve as a backup and must not exceed the maximum level.
 * The number of positions is determined based on the sum of the upper limits of each field: The Chinese characters are estimated based on UTF-8 three-byte encoding, with an additional buffer of twice the size for the JSON structure.
 */
export const REQUEST_BODY_LIMIT = {
  /** Endpoints with no request body: GET, DELETE, and endpoints with only path parameters. */
  none: 1024,
  /** Short fields such as identifiers, email addresses, reasons, and ID lists. */
  compact: 16 * 1024,
  /** One full copy of the editing area plus one baseline. */
  text: 256 * 1024,
  /** A full dictionary of editing area text with misheard forms. */
  textWithVocabulary: 512 * 1024,
  /** A recovered transcript, encrypted context and vocabulary, bounded like a speech frame. */
  speechWithContext: 1024 * 1024,
  /** Feedback includes Base64 encoded ciphertext, spoken original text, and written text. */
  feedbackWithContext: 1024 * 1024,
} as const;

export type RequestBodyLimit = (typeof REQUEST_BODY_LIMIT)[keyof typeof REQUEST_BODY_LIMIT];

export interface EndpointMeta<TKey extends string = string> {
  readonly key: TKey;
  readonly method: HttpMethod;
  /** Fastify-style path; versioned business path does not contain `/api`. The permanent strategy and Ops entry uses the full path. */
  readonly path: string;
  readonly auth: EndpointAuth;
  /**
   * Whether the server status remains the same after repeatedly sending the same request (intended effect of RFC 9110 §9.2.2).
   * Regardless of whether they are the same; audit rows and bypass records such as last-seen are not counted in the status.
   * `GET | PUT | DELETE` must be true, as asserted by the contract reconciliation test.
   */
  readonly idempotent: boolean;
  /** Upper limit of request body, taken from `REQUEST_BODY_LIMIT`; sent individually to Fastify during route registration. */
  readonly maxBodyBytes: RequestBodyLimit;
  readonly summary: string;
}

export interface EndpointContract<
  TKey extends string,
  TRequest extends z.ZodTypeAny,
  TResponse extends z.ZodTypeAny,
> {
  readonly meta: EndpointMeta<TKey>;
  readonly request: TRequest;
  readonly response: TResponse;
}

export function defineEndpointContract<
  TKey extends string,
  TRequest extends z.ZodTypeAny,
  TResponse extends z.ZodTypeAny,
>(
  contract: EndpointContract<TKey, TRequest, TResponse>,
): EndpointContract<TKey, TRequest, TResponse> {
  return contract;
}

export type InferEndpointRequest<T extends EndpointContract<string, z.ZodTypeAny, z.ZodTypeAny>> =
  z.infer<T['request']>;

export type InferEndpointBody<T extends EndpointContract<string, z.ZodTypeAny, z.ZodTypeAny>> =
  InferEndpointRequest<T> extends { body: infer TBody } ? TBody : never;

export type InferEndpointResponse<T extends EndpointContract<string, z.ZodTypeAny, z.ZodTypeAny>> =
  z.infer<T['response']>;

/** Empty request body: Use this for endpoints like GET and DELETE that have no body. Maintain consistency in the format. */
export const EMPTY_REQUEST_SCHEMA = z.object({}).strict();

/** Response contract for "204 No Content". */
export const NO_CONTENT_RESPONSE_SCHEMA = z.null();
