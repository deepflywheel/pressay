import { REQUEST_BODY_LIMIT, type EndpointMeta, type HttpMethod } from './endpoint.js';

/**
 * Deriving HTTP request formats from endpoint metadata (the contract format "Maximum Request Body Size").
 *
 * `Content-Type` and the presence of headers and request body are determined only once: endpoints without a request body do not include `Content-Type`.
 * Endpoints with a request body must include a body, and `bearer-session` must include a token. Each of the four TS clients should write a fetch function.
 * At the head, two are correct and two are incorrect—Fastify's approach of "declaring JSON but leaving the body empty" directly results in a 400 error. Refreshing, logging out, or canceling accounts has led to complete failure in the past.
 * A violation of the contract causes an error locally, without waiting for the server to return a 400 error before silently accepting it.
 */

export interface ContractRequestOptions {
  /** `bearer-session` and `admin-session` are required; `billing-session` is optional for selecting Bearer; other formats are prohibited. */
  readonly token?: string;
  /** Endpoints with a request body are required; endpoints without a request body should not be carried. Serialize to JSON. */
  readonly body?: unknown;
  /** Path parameter, the name of the key `:name` without the colon; must exactly cover all parameters in the path. */
  readonly params?: Readonly<Record<string, string>>;
  /** Additional request headers (`accept`, `traceparent`, etc.); do not override the `content-type` and `authorization` owned by this function. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Query parameters; the key of `undefined` does not appear in the query string. Values are encoded according to `encodeURIComponent`. */
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
}

export interface ContractRequestInit {
  readonly method: HttpMethod;
  /** Contract path (without the `/api` prefix), path parameters have been substituted; the external path is obtained using `externalApiPath`. */
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Only the endpoint with the request body exists. */
  readonly body?: string;
  /** The endpoint in the Cookie form requires the browser to carry the same-origin Cookie. */
  readonly credentials?: 'same-origin';
}

/** Caller violated endpoint contract: This is a client-side defect, not a runtime failure, and should not be retried or ignored. */
export class ContractRequestError extends Error {
  constructor(
    readonly endpointKey: string,
    detail: string,
  ) {
    super(`${endpointKey}: ${detail}`);
    this.name = 'ContractRequestError';
  }
}

const OWNED_HEADERS = new Set(['content-type', 'authorization']);
const PATH_PARAM = /:([A-Za-z_][A-Za-z0-9_]*)/gu;

/** The business endpoint contract path starts with `/v1` and is mounted under `/api`; the permanent strategy and operation endpoints have their own complete paths. */
export function externalApiPath(path: string): string {
  return path.startsWith('/v1/') ? `/api${path}` : path;
}

function resolvePath(meta: EndpointMeta, params: Readonly<Record<string, string>>): string {
  const expected = new Set<string>();
  const path = meta.path.replace(PATH_PARAM, (_match, name: string) => {
    expected.add(name);
    const value = params[name];
    if (value === undefined || value === '') {
      throw new ContractRequestError(meta.key, `路径参数 :${name} 缺失`);
    }
    return encodeURIComponent(value);
  });
  for (const name of Object.keys(params)) {
    if (!expected.has(name)) throw new ContractRequestError(meta.key, `路径不存在参数 :${name}`);
  }
  return path;
}

export function toRequestInit(
  meta: EndpointMeta,
  options: ContractRequestOptions = {},
): ContractRequestInit {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    const key = name.toLowerCase();
    if (OWNED_HEADERS.has(key))
      throw new ContractRequestError(meta.key, `请求头 ${key} 由契约派生，不得手写`);
    headers[key] = value;
  }

  const bodyless = meta.maxBodyBytes === REQUEST_BODY_LIMIT.none;
  if (bodyless && options.body !== undefined) {
    throw new ContractRequestError(meta.key, '端点声明无请求体，不得携带 body');
  }
  if (!bodyless && options.body === undefined) {
    throw new ContractRequestError(meta.key, '端点声明有请求体，必须携带 body');
  }
  if (!bodyless) headers['content-type'] = 'application/json';

  let credentials: 'same-origin' | undefined;
  switch (meta.auth) {
    case 'bearer-session':
    case 'admin-session':
      if (!options.token)
        throw new ContractRequestError(meta.key, 'Bearer 形态的端点必须携带 token');
      headers['authorization'] = `Bearer ${options.token}`;
      break;
    case 'billing-session':
      if (options.token) headers['authorization'] = `Bearer ${options.token}`;
      else credentials = 'same-origin';
      break;
    case 'website-session':
    case 'optional-website-session':
      if (options.token)
        throw new ContractRequestError(meta.key, 'Cookie 形态的端点不得携带 token');
      credentials = 'same-origin';
      break;
    case 'public':
      if (options.token) throw new ContractRequestError(meta.key, 'public 端点不得携带 token');
      break;
    case 'stripe-signature':
    case 'revenuecat-webhook':
      throw new ContractRequestError(meta.key, 'Provider 签名回调不得使用客户端 JSON 请求构造器');
    default: {
      const unsupported: never = meta.auth;
      throw new ContractRequestError(meta.key, `未支持的认证形态：${String(unsupported)}`);
    }
  }

  const pairs = Object.entries(options.query ?? {}).filter(
    (pair): pair is [string, string | number | boolean] => pair[1] !== undefined,
  );
  const search =
    pairs.length === 0
      ? ''
      : `?${pairs.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join('&')}`;

  return {
    method: meta.method,
    path: `${resolvePath(meta, options.params ?? {})}${search}`,
    headers,
    ...(bodyless ? {} : { body: JSON.stringify(options.body) }),
    ...(credentials ? { credentials } : {}),
  };
}
