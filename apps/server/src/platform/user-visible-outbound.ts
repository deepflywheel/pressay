import { execFile } from 'node:child_process';

import { getMailSenderFromEnv, MailDeliveryError, type MailSender } from '@deepflywheel/mail';
import { DISPLAY_LOCALE_SCHEMA, type DisplayLocale } from '@pressay/contracts';

import { readServerEnvironment } from '../config/environment-names.js';
import { recordAlarmMetric } from './alarm-metrics.js';
import { logServerEvent } from './logger.js';

/**
 * User-visible server exit channel closure set.
 *
 * The responsibilities for external delivery primitives, producer modules, and locales are declared in the same record; the producer can only access what is required.
 * Narrow adapter for registry channel id; original sender cannot be obtained.
 */
export const USER_VISIBLE_OUTBOUND_CHANNELS = [
  {
    id: 'auth.email-otp',
    kind: 'email',
    primitive: '@deepflywheel/mail',
    module: 'src/integrations/email/otp-mailer.ts',
    locales: DISPLAY_LOCALE_SCHEMA.options,
  },
  {
    id: 'legal.privacy-notice',
    kind: 'email',
    primitive: '@deepflywheel/mail',
    module: 'src/integrations/email/privacy-notice.ts',
    locales: DISPLAY_LOCALE_SCHEMA.options,
  },
] as const;

export const AUTH_EMAIL_OTP_OUTBOUND_CHANNEL = USER_VISIBLE_OUTBOUND_CHANNELS[0];
export const PRIVACY_NOTICE_CHANNEL = USER_VISIBLE_OUTBOUND_CHANNELS[1];

/**
 * Structural roles of each production dependency in the server; new dependencies in package.json must be categorized first.
 * `provider-egress` and `user-visible-outbound` need to reconcile the data for each module individually. It is not allowed to assume capabilities in any business module.
 */
export const SERVER_PRODUCTION_DEPENDENCY_ROLES = {
  '@aws-sdk/client-s3': 'provider-egress',
  '@aws-sdk/s3-request-presigner': 'provider-egress',
  '@deepflywheel/oauth': 'provider-egress',
  '@deepflywheel/billing': 'provider-egress',
  stripe: 'provider-egress',
  '@deepflywheel/dev-account': 'in-process',
  '@deepflywheel/devlog': 'in-process',
  '@deepflywheel/llm': 'provider-egress',
  '@deepflywheel/mail': 'user-visible-outbound',
  '@deepflywheel/speech': 'provider-egress',
  '@pressay/billing-catalog': 'in-process',
  '@pressay/word-count': 'in-process',
  '@fastify/cors': 'server-framework',
  '@fastify/websocket': 'server-framework',
  '@pressay/contracts': 'in-process',
  diff: 'in-process',
  fastify: 'server-framework',
  pg: 'database-egress',
  semver: 'in-process',
  ws: 'egress-capable',
  zod: 'in-process',
} as const;

/** The network capability package can only be referenced by these specific modules; new references must explicitly extend the egress owner. */
export const SERVER_EGRESS_DEPENDENCY_OWNERS = {
  // Feedback recording bucket: Only issues pre-signed addresses, HEAD checks the size and deletes objects, does not read or write object bytes.
  '@aws-sdk/client-s3': ['src/platform/object-store.ts'],
  '@aws-sdk/s3-request-presigner': ['src/platform/object-store.ts'],
  '@deepflywheel/billing': [
    'src/modules/billing/provider.ts',
    'src/modules/billing/repository.ts',
    'src/modules/billing/routes.ts',
    'src/modules/billing/service.ts',
    'src/modules/billing/worker.ts',
    'src/modules/billing/store-provider.ts',
  ],
  stripe: ['src/modules/billing/provider.ts'],
  '@deepflywheel/oauth': [
    'src/modules/auth/google.ts',
    'src/modules/auth/apple.ts',
    'src/data-access/avatar.repository.ts',
    'src/data-access/oauth.repository.ts',
  ],
  '@deepflywheel/llm': [
    'src/config/env.ts',
    'src/modules/speech-runs/draft-engine.ts',
    'src/modules/dictionary/lexeme-engine.ts',
    'src/integrations/llm/refine-provider.ts',
    'src/integrations/llm/region-fallback.ts',
    'src/modules/writing/rewrite-engine.ts',
  ],
  '@deepflywheel/mail': ['src/platform/user-visible-outbound.ts'],
  '@deepflywheel/speech': [
    'src/integrations/asr/client-grant.ts',
    'src/modules/speech-files/configuration.ts',
  ],
  pg: ['src/platform/db/database.ts'],
  ws: [],
} as const;

/** The Node builtin functions actually referenced in the production source code must also be categorized individually; new functions like child_process/dns will not be skipped by default. */
export const SERVER_BUILTIN_MODULE_ROLES = {
  'node:async_hooks': 'in-process',
  'node:child_process': 'local-notification',
  'node:crypto': 'in-process',
  'node:events': 'in-process',
  'node:fs': 'filesystem',
  'node:path': 'in-process',
  'node:timers/promises': 'in-process',
  'node:util': 'in-process',
} as const;

/** The product business source code is prohibited from being directly obtained; external distribution must go through the controlled package owner mentioned above. */
export const FORBIDDEN_DIRECT_EGRESS_MODULES = [
  'http',
  'https',
  'http2',
  'net',
  'tls',
  'dgram',
  'node:http',
  'node:https',
  'node:http2',
  'node:net',
  'node:tls',
  'node:dgram',
  'child_process',
  'node:child_process',
  'dns',
  'dns/promises',
  'node:dns',
  'node:dns/promises',
  'undici',
  'node-fetch',
  'axios',
  'got',
  'superagent',
  'nodemailer',
] as const;

/** The registry is the sole factual source of the primitive list, and the structure access prohibits other modules from directly importing or forwarding it. */
export const USER_VISIBLE_OUTBOUND_PRIMITIVE_MODULES = [
  ...new Set(USER_VISIBLE_OUTBOUND_CHANNELS.map((channel) => channel.primitive)),
] as const;

type UserVisibleOutboundChannel = (typeof USER_VISIBLE_OUTBOUND_CHANNELS)[number];
type UserVisibleMailChannelId = Extract<UserVisibleOutboundChannel, { kind: 'email' }>['id'];

interface OutboundRuntimeConfiguration {
  readonly mailIdempotencyDatabaseUrl: string | null;
  readonly env?: NodeJS.ProcessEnv;
}

interface UserVisibleMailInput {
  readonly idempotencyKey: string;
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly locale: DisplayLocale;
}

export type OutboundFailureDisposition = 'retryable' | 'uncertain' | 'permanent';

/**
 * Bring the fine failure semantics of Mail Package to the business state machine, while not exposing the raw sender.
 * `retryable` Not explicitly accepted; `uncertain` Prohibition of changing the identity key; `permanent` Different versions of the same key
 * Implementation errors such as local exceptions before receiving from the provider.
 */
export class UserVisibleOutboundDeliveryError extends Error {
  readonly disposition: OutboundFailureDisposition;

  constructor(disposition: OutboundFailureDisposition, cause: unknown) {
    super('用户可见出境投递失败', { cause });
    this.name = 'UserVisibleOutboundDeliveryError';
    this.disposition = disposition;
  }
}

/** Module-level constants: The package caches the sender based on the configuration fingerprint, and the callback must maintain the same reference within the process. */
const recordMailFallback = (): void => recordAlarmMetric('MailDelivery', { Outcome: 'fallback' });

function getConfiguredMailSender(configuration: OutboundRuntimeConfiguration): MailSender {
  const env = readServerEnvironment(configuration.env);
  return getMailSenderFromEnv({
    onFallback: recordMailFallback,
    env: {
      ...env,
      ...(configuration.mailIdempotencyDatabaseUrl
        ? {
            DF_MAIL_IDEMPOTENCY_DATABASE_URL: configuration.mailIdempotencyDatabaseUrl,
          }
        : {}),
    },
  });
}

/** During the startup phase, a fail-fast verification is performed, and during operation, the same unique primitive owner is reused. */
export function validateUserVisibleOutboundEnvironment(
  configuration: OutboundRuntimeConfiguration,
): void {
  getConfiguredMailSender(configuration);
}

/**
 * Unique ability to send emails visible to users.
 *
 * `channelId` is a closed set derived from the registry, and callers cannot create unregistered channels; the return value does not expose the sender.
 * Therefore, the local wrapper cannot bypass the locale and channel registration before delivering the message on its own.
 */
export async function sendUserVisibleMail(
  channelId: UserVisibleMailChannelId,
  input: UserVisibleMailInput,
  configuration: OutboundRuntimeConfiguration,
): Promise<{ readonly sink: boolean }> {
  const channel = USER_VISIBLE_OUTBOUND_CHANNELS.find((candidate) => candidate.id === channelId);
  if (!channel || channel.kind !== 'email') {
    throw new Error(`未登记的用户可见邮件通道：${channelId}`);
  }
  if (!(channel.locales as readonly DisplayLocale[]).includes(input.locale)) {
    throw new Error(`用户可见邮件通道 ${channelId} 未声明 locale：${input.locale}`);
  }

  const sender = getConfiguredMailSender(configuration);
  // In-process sink does not reach the provider, and does not count towards delivery alerts.
  const realProvider = sender.sink === null;
  if (realProvider) recordAlarmMetric('MailDelivery', { Outcome: 'attempted' });
  try {
    await sender.send({
      idempotencyKey: input.idempotencyKey,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });
  } catch (error) {
    const disposition =
      error instanceof MailDeliveryError
        ? error.retryable
          ? 'retryable'
          : error.code === 'idempotency_conflict'
            ? 'permanent'
            : 'uncertain'
        : 'permanent';
    // Only provider-side failures are counted: retries are allowed and results are uncertain; idempotent conflicts and local verification errors are not considered provider failures.
    // When the backup is available, the failed attempts have been retried by the backup. At this point, neither the primary nor the backup has attempted any operations.
    if (realProvider && disposition !== 'permanent')
      recordAlarmMetric('MailDelivery', { Outcome: 'failed' });
    throw new UserVisibleOutboundDeliveryError(disposition, error);
  }
  return { sink: sender.sink !== null };
}

export function notifyLocalOtp(
  code: string,
  subject: string,
  env: { NODE_ENV: string; HOST: string },
): void {
  if (
    env.NODE_ENV !== 'development' ||
    !['127.0.0.1', '::1', 'localhost'].includes(env.HOST) ||
    process.platform !== 'darwin' ||
    !/^\d{6}$/u.test(code)
  ) {
    return;
  }
  const notification = execFile('/usr/bin/osascript', { timeout: 3_000 }, (error) => {
    if (error) logServerEvent('warn', { eventName: 'auth.email_otp.dev_notification_failed' });
  });
  // Use stdin so the code stays out of the process argument list.
  notification.stdin?.on('error', () => undefined);
  notification.stdin?.end(
    `display notification ${JSON.stringify(subject)} with title "Pressay DEV"\n`,
  );
}
