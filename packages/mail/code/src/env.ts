import {
  createMailSender,
  type MailSender,
  type MailSenderConfig,
  type ProviderCredential,
} from './runtime.js';
import { isProductionRuntime } from './sink.js';

/**
 * Produce an allowed DirectMail SMTP entry closure: Credentials can only be sent to official Alibaba Cloud regions.
 * The regions for sending emails are fixed based on the sender's region in DirectMail: East China 1 (Hangzhou) and Singapore.
 */
const DIRECTMAIL_SMTP_HOSTS: readonly string[] = [
  'smtpdm.aliyun.com',
  'smtpdm-ap-southeast-1.aliyun.com',
];

/** placeholder sender identity in non-production sink mode when DF_MAIL_FROM is missing; the email never leaves the local machine. */
const SINK_PLACEHOLDER_FROM = 'DF Dev Sink <message@notify.dev.invalid>';

export type MailProvider = 'resend' | 'directmail';

export interface MailSenderFromEnvOptions {
  readonly env?: Record<string, string | undefined>;
  /** The configuration is only allowed to be lower than the package default of 120/min; the retry strategy does not allow for tuning. */
  readonly rateLimitPerMinute?: number;
  /**
   * Call when switching to standby. Does not participate in the configuration fingerprint of getMailSenderFromEnv.
   * The same callback must always be passed in the same process; otherwise, the cached sender will still hold the first-time callback.
   */
  readonly onFallback?: () => void;
}

function readTimeoutMs(env: Record<string, string | undefined>): number {
  const raw = env['DF_MAIL_TIMEOUT_MS']?.trim();
  if (!raw) return 10_000;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error('DF_MAIL_TIMEOUT_MS 必须是正整数');
  }
  return value;
}

function readProvider(
  env: Record<string, string | undefined>,
  production: boolean,
): MailProvider | null {
  const raw = env['DF_MAIL_PROVIDER']?.trim().toLowerCase();
  if (!raw) {
    if (production) throw new Error('生产环境缺少 DF_MAIL_PROVIDER');
    return null;
  }
  if (raw !== 'resend' && raw !== 'directmail') {
    throw new Error('DF_MAIL_PROVIDER 必须是 resend 或 directmail');
  }
  return raw;
}

function readFrom(env: Record<string, string | undefined>, production: boolean): string | null {
  const from = env['DF_MAIL_FROM']?.trim();
  if (!from) {
    if (production) throw new Error('生产环境缺少 DF_MAIL_FROM');
    return null;
  }
  return from;
}

function fromMailbox(from: string): string {
  return /<([^<>]+)>/.exec(from)?.[1] ?? from;
}

function fromDisplayName(from: string): string {
  return /^([^<]+)</.exec(from)?.[1]?.trim() || fromMailbox(from);
}

function readCredential(
  provider: MailProvider,
  from: string,
  env: Record<string, string | undefined>,
  production: boolean,
): ProviderCredential | null {
  if (provider === 'resend') {
    const apiKey = env['DF_MAIL_RESEND_API_KEY']?.trim();
    if (!apiKey) {
      if (production) throw new Error('生产环境缺少 DF_MAIL_RESEND_API_KEY');
      return null;
    }
    return { provider: 'resend', apiKey };
  }
  const smtpHost = env['DF_MAIL_DIRECTMAIL_SMTP_HOST']?.trim();
  const smtpUser = env['DF_MAIL_DIRECTMAIL_SMTP_USER']?.trim();
  const smtpPassword = env['DF_MAIL_DIRECTMAIL_SMTP_PASSWORD']?.trim();
  if (!smtpHost || !smtpUser || !smtpPassword) {
    if (production) {
      throw new Error('生产环境缺少 DF_MAIL_DIRECTMAIL_SMTP_* Secret bundle');
    }
    return null;
  }
  const rawPort = env['DF_MAIL_DIRECTMAIL_SMTP_PORT']?.trim();
  const smtpPort = rawPort ? Number(rawPort) : 465;
  if (!Number.isInteger(smtpPort) || smtpPort <= 0 || smtpPort > 65_535) {
    throw new Error('DF_MAIL_DIRECTMAIL_SMTP_PORT 必须是 1–65535 的整数');
  }
  if (production) {
    if (!DIRECTMAIL_SMTP_HOSTS.includes(smtpHost)) {
      throw new Error(
        `生产环境 DF_MAIL_DIRECTMAIL_SMTP_HOST 必须是 ${DIRECTMAIL_SMTP_HOSTS.join(' 或 ')}`,
      );
    }
    if (smtpUser !== fromMailbox(from)) {
      throw new Error('生产环境 DirectMail 发件账号与 DF_MAIL_FROM 发件身份不一致');
    }
  }
  return { provider: 'directmail', smtpHost, smtpPort, smtpUser, smtpPassword };
}

function resolveMailSenderConfig(options: MailSenderFromEnvOptions): MailSenderConfig {
  const env = options.env ?? process.env;
  const production = isProductionRuntime(env);
  const provider = readProvider(env, production);
  const from = readFrom(env, production);
  const fallbackProvider = env['DF_MAIL_FALLBACK_PROVIDER']?.trim();
  if (fallbackProvider && (fallbackProvider !== 'directmail' || provider !== 'resend')) {
    throw new Error('DF_MAIL_FALLBACK_PROVIDER 仅支持 resend 主发、directmail 备用');
  }
  // Non-production allowed sections are default: true delivery only when provider, from, and credentials are all present; otherwise, downgrade to sink.
  let credential = provider && from ? readCredential(provider, from, env, production) : null;
  const fallbackCredential =
    fallbackProvider && from ? readCredential('directmail', from, env, production) : null;
  if (fallbackProvider && !fallbackCredential) credential = null;
  // Non-production sends real email when it has actual credentials. In that case, the sender identity must use the Dev sending domain
  // Pre-set production sender identity in env, only relying on "no key yet"
  // Blocking the real message is an accident of Key: who put a Key into the dev environment?
  // Dev sends messages to real users in production status, without any gatekeeping in between.
  if (!production && credential && from) {
    const domain = fromMailbox(from).split('@')[1] ?? '';
    // Only addresses that comply with the message@notify.<domain> convention are considered in the dev domain;
    // If the format itself is not compliant, the convention error will still be reported by the runtime's assertFrom, and no preemptive action will be taken here.
    if (domain.startsWith('notify.') && !domain.startsWith('notify.dev.')) {
      throw new Error(
        `非生产真实投递的 DF_MAIL_FROM 必须使用 dev 发件域 notify.dev.<域名>，当前为 ${domain}`,
      );
    }
  }
  const idempotencyDatabase = env['DF_MAIL_IDEMPOTENCY_DATABASE_FILE']?.trim() || ':memory:';
  const idempotencyDatabaseUrl = env['DF_MAIL_IDEMPOTENCY_DATABASE_URL']?.trim() || null;
  if (production && !idempotencyDatabaseUrl && idempotencyDatabase === ':memory:') {
    throw new Error(
      '生产环境必须配置 DF_MAIL_IDEMPOTENCY_DATABASE_URL 或持久 DF_MAIL_IDEMPOTENCY_DATABASE_FILE',
    );
  }
  return {
    from: from ?? SINK_PLACEHOLDER_FROM,
    credential: credential ?? { provider: 'sink' },
    ...(credential && fallbackCredential?.provider === 'directmail' ? { fallbackCredential } : {}),
    ...(options.onFallback ? { onFallback: options.onFallback } : {}),
    // Non-production real deliveries must be identifiable, and prefixes are enforced by the package.
    ...(credential && !production && from
      ? { subjectPrefix: `[DF DEV][${fromDisplayName(from)}] ` }
      : {}),
    idempotencyDatabase,
    // The PostgreSQL idempotent library takes precedence over the file library.
    ...(idempotencyDatabaseUrl ? { idempotencyDatabaseUrl } : {}),
    providerTimeoutMs: readTimeoutMs(env),
    ...(options.rateLimitPerMinute !== undefined
      ? { rateLimitPerMinute: options.rateLimitPerMinute }
      : {}),
  };
}

/**
 * Assemble the sender of the current product according to the DF_MAIL_* env convention.
 * The sender identity and provider are fixed by the product env during deployment (DF_MAIL_PROVIDER, DF_MAIL_FROM).
 * The request cannot be selected or overridden. Fail-fast if either configuration or credentials is missing.
 * When the non-production provider, from, and credentials are not available, it automatically degrades to an in-process sink.
 */
export function createMailSenderFromEnv(options: MailSenderFromEnvOptions = {}): MailSender {
  return createMailSender(resolveMailSenderConfig(options));
}

let cachedSender: { readonly fingerprint: string; readonly sender: MailSender } | null = null;

/**
 * Memorized version of createMailSenderFromEnv: Caches based on parsed configuration fingerprints.
 * The old sender is automatically closed and recreated when the environment changes (such as injecting or removing credentials in a non-production environment).
 * The product composition root should be called directly each time this function is invoked. Do not cache or close it manually.
 */
export function getMailSenderFromEnv(options: MailSenderFromEnvOptions = {}): MailSender {
  const config = resolveMailSenderConfig(options);
  const fingerprint = JSON.stringify(config);
  if (cachedSender && cachedSender.fingerprint === fingerprint) {
    return cachedSender.sender;
  }
  cachedSender?.sender.close();
  const sender = createMailSender(config);
  cachedSender = { fingerprint, sender };
  return sender;
}
