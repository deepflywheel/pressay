import { createPrivateKey, randomBytes } from 'node:crypto';

import { getLlmFromEnv } from '@deepflywheel/llm';
import { z } from 'zod';

import { loadReviewAccounts } from './app-review.js';
import { readServerEnvironment } from './environment-names.js';
import { parseStoreBillingEnvironment, type StoreBillingConfig } from './store-billing.js';
import { parseBillingEnvironment, type BillingEnvironment } from './billing.js';

import { validateUserVisibleOutboundEnvironment } from '../platform/user-visible-outbound.js';
import { getNumberedRefineRuntimes } from '../integrations/llm/refine-provider.js';

const speechPoolPolicy = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  },
  z
    .object({
      minimum: z.number().int().min(1).max(20).default(2),
      maximum: z.number().int().min(1).max(20).default(2),
      minRemainingSeconds: z.number().int().min(1).max(90).default(20),
      backgroundRpm: z.number().int().min(1).max(20).default(2),
    })
    .strict()
    .prefault({})
    .refine((value) => value.maximum >= value.minimum, '共享池 maximum 不得低于 minimum'),
);

/**
 * Environmental variables are the only external configuration interface on the server.
 *
 * Validation should be completed once at process startup and be fail-fast: It's better not to start at all than to run with half-configured settings.
 * Then, it was only when the user spoke for the first time that the ASR's key was not paired.
 */
const envSchema = z.object({
  DF_GOOGLE_CLIENT_ID: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(1).optional(),
  ),
  DF_GOOGLE_CLIENT_SECRET: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(1).optional(),
  ),
  DF_GOOGLE_REDIRECT_URI: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().optional(),
  ),
  DF_APPLE_CLIENT_ID: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(1).optional(),
  ),
  DF_APPLE_TEAM_ID: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^[A-Z0-9]{10}$/)
      .optional(),
  ),
  DF_APPLE_KEY_ID: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^[A-Z0-9]{10}$/)
      .optional(),
  ),
  DF_APPLE_PRIVATE_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(1).optional(),
  ),
  DF_APPLE_REDIRECT_URI: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().optional(),
  ),
  PORT: z.coerce.number().int().positive().default(10040),
  /**
   * The runtime mode must be explicitly declared; there is no default value. It was previously set to `development`, and the cost is that any part of the deployment chain may be affected.
   * Discard this variable (missed `sops exec-env`, unit lost in Environment), the service will start silently with development semantics:
   * Fixed verification code allows login, key stored as constant, Cookie sent securely, entire OTP email sent to console.
   * Six fail-open conditions occur simultaneously. Better not start at all.
   */
  NODE_ENV: z.enum(['development', 'test', 'production'], {
    error: (issue) =>
      issue.input === undefined
        ? '必须显式声明 NODE_ENV=development|test|production；缺省不再默认 development'
        : undefined,
  }),
  HOST: z.string().default('127.0.0.1'),

  /**
   * PostgreSQL connection string. Required for production; for non-production environments, it defaults to the local database of `pnpm run pressay:db:start`.
   * When connecting to a database that is not local, it is necessary to include `sslmode=verify-full` and `sslrootcert`. See assertDatabaseTransport for details.
   */
  DATABASE_URL: z.string().min(1).optional(),
  /** The development entry point assigns a PostgreSQL host port based on the worktree. */
  PRESSAY_DB_PORT: z.coerce.number().int().min(1).max(65535).optional(),

  /** Key used to issue the session token. Required for production environments. */
  AUTH_SESSION_SIGNING_KEY: z.string().min(32).optional(),
  /** Session validity period. Default is 30 days; the desktop version will automatically renew before expiration. */
  AUTH_SESSION_TTL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(30 * 24 * 3600),
  /** Sources allowed for cross-domain access, separated by commas. */
  CORS_ALLOWED_ORIGINS: z.string().default('http://127.0.0.1:10041,http://127.0.0.1:10042'),
  /** Internal Admin Email OTP Login Allowlist, separated by commas; if empty, all Admin APIs will be denied by default. */
  AUTH_ADMIN_EMAIL_ALLOWLIST: z.string().default(''),
  /**
   * The maximum number of characters per week for the Free version must be a positive number. It remains at 50,000 both before and after the charge.
   * Do not accept 0: "Unlimited" is the definition of Pro. Use a sentinel value to turn Free into Unlimited.
   * It's about stuffing the semantics of two levels into a single number—if one bit is written wrong, the payment wall will collapse completely, and there's no error message.
   */
  PRESSAY_FREE_WEEKLY_WORD_LIMIT: z.coerce.number().int().positive().default(50_000),
  /**
   * Public Beta Pro toggle switch. Available for collection on the website at `true`. No limit on the number of items available for accounts that have already collected them.
   * `false` time, receive a 403 response. The received records are retained but no longer effective. Everything reverts to the original state or becomes Free—this is the switch that determines the end of the public beta.
   * Only recognize the literal `true` / `false`: `z.coerce.boolean()` will convert the string "false" to true, which is exactly the pit to avoid.
   */
  PRESSAY_BETA_PRO_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  /** The jurisdiction is selected by the deployment configuration, not determined by the request. */
  DF_REALM: z.enum(['global', 'cn']).default('global'),

  /**
   * Running mode signal, for @deepflywheel/dev-account to determine the access control for the dev test account;
   * Production and staging signals have veto power; when both are disabled, the access control remains closed.
   */
  RUN_MODE: z.string().optional(),
  DF_ENVIRONMENT: z.string().optional(),

  /** PostgreSQL connection string for the mail idempotency library; defaults to sharing the database with the product database (see @deepflywheel/mail). */
  DF_MAIL_IDEMPOTENCY_DATABASE_URL: z.string().min(1).optional(),
  /** Provider has a single timeout; Pressay uses it to calculate the crash handling for OTP delivery and claim. */
  DF_MAIL_TIMEOUT_MS: z.coerce.number().int().positive().max(60_000).default(10_000),
  /** Soniox long-term key; used only for issuing short-term grants on the server side, never distributed to clients. */
  DF_SPEECH_SONIOX_API_KEY: z.string().min(1).optional(),
  /**
   * Advanced ASR dedicated long-term key; only used for issuing short-term grants on the server side, never distributed to clients.
   *
   * The Hundred Refinement Short-term key inherits all the permissions of its long-term key (including model access restrictions), and does not support single-use.
   * Conversation duration or capability statement. Therefore, the permission domain of the parent Key is the permission domain of the credentials delivered to the client:
   * This Key must be granted to the ASR model on the provider side and must not be shared with the Text Reasoning Key.
   * When absent, the document cannot be issued without returning to DF_LLM_API_KEY.
   */
  DF_SPEECH_BAILIAN_API_KEY: z.string().min(1).optional(),
  DF_SPEECH_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  /** The issued RPM assigned to the current Realm after confirmation by the provider. 0 maintains the existing ticket retrieval path. */
  DF_SPEECH_SONIOX_POOL_RPM: z.coerce.number().int().min(0).max(10_000).default(0),
  DF_SPEECH_BAILIAN_POOL_RPM: z.coerce.number().int().min(0).max(10_000).default(0),
  DF_SPEECH_SONIOX_POOL_POLICY: speechPoolPolicy,
  DF_SPEECH_BAILIAN_POOL_POLICY: speechPoolPolicy,
  /** File recovery independent switch; audio is directly transmitted from the client to ElevenLabs. */
  DF_SPEECH_FILE_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /** The master switch for historical record feedback; kept off before public disclosure, so the client does not display the entry. */
  DF_FEEDBACK_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /** Private storage bucket for feedback recordings; feedback is still available when absent, but recordings are not accepted. */
  DF_FEEDBACK_AUDIO_BUCKET: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(3).max(63).optional(),
  ),
  DF_FEEDBACK_AUDIO_REGION: z.string().min(1).default('us-west-2'),

  // Provider, Model, Endpoint, Credentials, and Timeout are managed by the LLM Package
  // DF_LLM_* environment convention parsing (assembled once at startup with fail-fast behavior), no repeated parsing of products.
  DF_LLM_API_KEY: z.string().min(1).optional(),

  /**
   * The key sent with `X-DF-Origin-Verify` during CloudFront origin-pull (from the deployment configuration "Client Address").
   * Only requests with consistent verification are routed through the CloudFront two-hop proxy to access the visitor address; otherwise, they are processed as direct connections.
   */
  DF_CLOUDFRONT_ORIGIN_VERIFY_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(32).optional(),
  ),
});

export type ServerEnv = z.infer<typeof envSchema> & {
  readonly isProduction: boolean;
  readonly reviewAccounts: ReadonlyMap<string, string>;
  readonly billing: BillingEnvironment;
  readonly storeBilling: StoreBillingConfig;
  readonly authSecret: string;
  readonly corsAllowedOrigins: readonly string[];
  readonly adminEmails: ReadonlySet<string>;
  readonly databaseUrl: string;
  /** Production defaults are shared with the product library; if not explicitly configured for non-production use, they are null and loaded into the process memory library via the mail packet. */
  readonly mailIdempotencyDatabaseUrl: string | null;
};

/**
 * It can run without a key under non-production environments, eliminating the first hurdle of local development.
 * However, the key is a process-level random value, not a constant in the source code: OTP can be reconstructed using the key and HMAC.
 * A hardcoded public constant means that anyone who has access to the source code can generate verification codes for any email address offline.
 * Randomize to set the misconfigured explosion radius to "disappear upon restart".
 */
const DEVELOPMENT_AUTH_SECRET = randomBytes(32).toString('hex');

/** `pnpm run pressay:db:start` The local development library is started; the DATABASE_URL must be explicitly configured for production. */
const DEVELOPMENT_DATABASE_URL = 'postgres://pressay:pressay@127.0.0.1:5437/pressay';

/** The local database operates without a network, does not require TLS; an empty host is considered local only when there is an explicit Unix socket path. */
const LOOPBACK_DATABASE_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * To produce a connection to a database that is not local, both certificate and hostname verifications are required.
 *
 * RDS automatically enforces TLS. Connections that do not use TLS will be rejected. However, if TLS is enabled but certificates are not verified, it’s equivalent to having no security measures at all.
 * Hand it over to anyone who can intercept the network. The rules are based on the connection string, not the connection pool options: product library and email idempotency library
 * There are two connection pools, and the connection string is the only common input for both. `pg` reads `sslmode` and the CA file from it.
 */
export function assertDatabaseTransport(name: string, connectionString: string): void {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error(`${name} 不是合法的 PostgreSQL 连接串`);
  }
  const socketHost = url.searchParams.get('host');
  if (LOOPBACK_DATABASE_HOSTS.has(url.hostname)) return;
  if (url.hostname === '' && socketHost?.startsWith('/')) return;
  if (url.searchParams.get('sslmode') !== 'verify-full' || !url.searchParams.get('sslrootcert')) {
    throw new Error(`${name} 连接非本机数据库必须使用 sslmode=verify-full 并指定 sslrootcert`);
  }
}

let cached: ServerEnv | null = null;

export function loadServerEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  const input = readServerEnvironment(source);
  const parsed = envSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`环境变量校验失败：${issues}`);
  }

  const configured = [
    parsed.data.DF_GOOGLE_CLIENT_ID,
    parsed.data.DF_GOOGLE_CLIENT_SECRET,
    parsed.data.DF_GOOGLE_REDIRECT_URI,
  ].filter(Boolean).length;
  if (configured !== 0 && configured !== 3) throw new Error('DF_GOOGLE 配置必须完整');
  if (parsed.data.DF_GOOGLE_REDIRECT_URI) {
    const url = new URL(parsed.data.DF_GOOGLE_REDIRECT_URI);
    const production = parsed.data.NODE_ENV === 'production';
    if (
      url.pathname !== '/api/v1/auth/oauth/google/callback' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      (production
        ? url.origin !== 'https://api.pressay.ai'
        : url.protocol !== 'http:' || url.hostname !== '127.0.0.1')
    )
      throw new Error('DF_GOOGLE_REDIRECT_URI 非法');
  }
  const appleCount = [
    parsed.data.DF_APPLE_CLIENT_ID,
    parsed.data.DF_APPLE_TEAM_ID,
    parsed.data.DF_APPLE_KEY_ID,
    parsed.data.DF_APPLE_PRIVATE_KEY,
    parsed.data.DF_APPLE_REDIRECT_URI,
  ].filter(Boolean).length;
  if (appleCount !== 0 && appleCount !== 5) throw new Error('DF_APPLE 配置必须完整');
  if (parsed.data.DF_APPLE_REDIRECT_URI) {
    const url = new URL(parsed.data.DF_APPLE_REDIRECT_URI);
    if (
      url.protocol !== 'https:' ||
      url.hostname === 'localhost' ||
      /^[\d.]+$/.test(url.hostname) ||
      url.hostname.includes(':') ||
      url.pathname !== '/api/v1/auth/oauth/apple/callback' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      (parsed.data.NODE_ENV === 'production' && url.origin !== 'https://api.pressay.ai')
    )
      throw new Error('DF_APPLE_REDIRECT_URI 非法');
    try {
      const key = createPrivateKey(parsed.data.DF_APPLE_PRIVATE_KEY!.replaceAll('\\n', '\n'));
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
        throw new Error();
    } catch {
      throw new Error('DF_APPLE_PRIVATE_KEY 非法');
    }
  }
  const isProduction = parsed.data.NODE_ENV === 'production';
  const developmentDatabaseUrl = new URL(DEVELOPMENT_DATABASE_URL);
  if (parsed.data.NODE_ENV === 'development' && parsed.data.PRESSAY_DB_PORT) {
    developmentDatabaseUrl.port = String(parsed.data.PRESSAY_DB_PORT);
  }
  const databaseUrl = parsed.data.DATABASE_URL ?? developmentDatabaseUrl.href;
  const mailIdempotencyDatabaseUrl =
    parsed.data.DF_MAIL_IDEMPOTENCY_DATABASE_URL ?? (isProduction ? databaseUrl : null);
  const numberedRuntimes = getNumberedRefineRuntimes(input);

  if (isProduction) {
    const required: readonly (readonly [string, string | undefined])[] = [
      ['DATABASE_URL', parsed.data.DATABASE_URL],
      ['AUTH_SESSION_SIGNING_KEY', parsed.data.AUTH_SESSION_SIGNING_KEY],
      ['DF_SPEECH_SONIOX_API_KEY', parsed.data.DF_SPEECH_SONIOX_API_KEY],
    ];
    const missing = required.filter(([, value]) => !value).map(([name]) => name);
    if (missing.length > 0) {
      throw new Error(`production 模式缺少必填环境变量：${missing.join(', ')}`);
    }
    assertDatabaseTransport('DATABASE_URL', databaseUrl);
    if (parsed.data.DF_MAIL_IDEMPOTENCY_DATABASE_URL) {
      assertDatabaseTransport(
        'DF_MAIL_IDEMPOTENCY_DATABASE_URL',
        parsed.data.DF_MAIL_IDEMPOTENCY_DATABASE_URL,
      );
    }
    // The software development annotations indicate that the environment variables are also within the LLM package (including the BaiLian endpoint host whitelist).
    // The binding between Realm and providers is described in the product behavior, and is expressed through the deployment environment.
    if (!numberedRuntimes) getLlmFromEnv({ env: input });
  }

  // The parsing of the email env, the generation of credentials, and the fail-fast approach for the idempotent library are all handled within the mail package.
  // The verification is completed once during startup. If no credentials are available during non-production, a sink is automatically used for degradation.
  validateUserVisibleOutboundEnvironment({
    mailIdempotencyDatabaseUrl,
    env: {
      ...input,
      ...(mailIdempotencyDatabaseUrl
        ? { DF_MAIL_IDEMPOTENCY_DATABASE_URL: mailIdempotencyDatabaseUrl }
        : {}),
    },
  });

  const reviewAccounts = loadReviewAccounts(input);
  return {
    ...parsed.data,
    reviewAccounts,
    isProduction,
    billing: parseBillingEnvironment(input),
    storeBilling: parseStoreBillingEnvironment(input, reviewAccounts.size > 0),
    authSecret: parsed.data.AUTH_SESSION_SIGNING_KEY ?? DEVELOPMENT_AUTH_SECRET,
    databaseUrl,
    // Email idempotency records are stored in the same database as the product library: persistent and shared across instances.
    // Non-production strong connection to database not allowed; if not configured, data is stored in the process memory library via mail packets.
    mailIdempotencyDatabaseUrl,
    corsAllowedOrigins: parsed.data.CORS_ALLOWED_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    adminEmails: new Set(
      parsed.data.AUTH_ADMIN_EMAIL_ALLOWLIST.split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    ),
  };
}

export function getServerEnv(): ServerEnv {
  cached ??= loadServerEnv();
  return cached;
}

/** For testing reset purposes only. */
export function resetServerEnvForTests(): void {
  cached = null;
}
