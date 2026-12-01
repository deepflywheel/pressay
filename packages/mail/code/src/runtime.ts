import { createHash, randomUUID } from 'node:crypto';

import { z } from 'zod';

import {
  acceptedMailResponseSchema,
  sendMailBodySchema,
  type AcceptedMailResponse,
  type SendMailBody,
} from './contract.js';
import { IdempotencyStore, type MailIdempotencyStore } from './idempotency.js';
import { PostgresIdempotencyStore } from './idempotency-postgres.js';
import { createProviderDelivery, ProviderFailure, type DeliverMail } from './provider.js';
import { createSinkDelivery, isProductionRuntime, type CapturedMail } from './sink.js';

const uuidSchema = z.string().uuid();

export const MAIL_REPLY_TO = 'support@deepflywheel.com';

export type MailBinding = {
  readonly from: string;
  readonly replyTo: string;
  readonly provider: 'resend' | 'directmail' | 'sink';
};

export type ProviderCredential =
  | {
      readonly provider: 'resend';
      readonly apiKey: string;
    }
  | {
      readonly provider: 'directmail';
      readonly smtpHost: string;
      readonly smtpPort: number;
      readonly smtpUser: string;
      readonly smtpPassword: string;
    }
  | {
      readonly provider: 'sink';
    };

export interface MailSenderConfig {
  readonly from: string;
  readonly credential: ProviderCredential;
  readonly fallbackCredential?: Extract<ProviderCredential, { provider: 'directmail' }>;
  /** The primary service fails explicitly, and a synchronization call is made when switching to the backup; only for product counting, and callback exceptions do not affect delivery. */
  readonly onFallback?: () => void;
  /** Add a prefix to the subject of each email before delivery (such as `[DF DEV][<From display name>] ` for non-production actual delivery). */
  readonly subjectPrefix?: string;
  /** SQLite idempotent library file; default `:memory:`. */
  readonly idempotencyDatabase?: string;
  /** PostgreSQL idempotency database connection string; set before idempotencyDatabase. */
  readonly idempotencyDatabaseUrl?: string;
  readonly providerTimeoutMs?: number;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly rateLimitPerMinute?: number;
}

export interface SendMailInput extends SendMailBody {
  readonly idempotencyKey: string;
  readonly requestId?: string;
}

export class MailDeliveryError extends Error {
  readonly code: 'idempotency_conflict' | 'timeout' | 'unavailable' | 'rate_limited';
  readonly retryable: boolean;
  readonly requestId: string;

  constructor(input: {
    code: MailDeliveryError['code'];
    message: string;
    retryable: boolean;
    requestId: string;
  }) {
    super(input.message);
    this.name = 'MailDeliveryError';
    this.code = input.code;
    this.retryable = input.retryable;
    this.requestId = input.requestId;
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function assertFrom(from: string): void {
  if (
    !/^[^<>\r\n]+ <message@notify\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}>$/iu.test(
      from,
    )
  ) {
    throw new Error('自动事务邮件 From 必须使用 message@notify.<身份域名>');
  }
}

export interface MailSender {
  send(input: SendMailInput): Promise<AcceptedMailResponse>;
  close(): void;
  /** Non-null indicates sink mode: emails are only placed in a bounded queue within the process and never leave the local machine. */
  readonly sink: readonly CapturedMail[] | null;
}

export function createMailSender(
  config: MailSenderConfig,
  dependencies: {
    readonly idempotency?: MailIdempotencyStore;
    readonly deliver?: DeliverMail;
    readonly fallbackDeliver?: DeliverMail;
    readonly now?: () => number;
  } = {},
): MailSender {
  assertFrom(config.from);
  if (config.credential.provider === 'sink' && isProductionRuntime()) {
    throw new Error('生产运行时不得使用 sink provider');
  }
  const binding: MailBinding = {
    from: config.from,
    replyTo: MAIL_REPLY_TO,
    provider: config.credential.provider,
  };
  if (config.fallbackCredential && config.credential.provider !== 'resend') {
    throw new Error('Mail fallback 仅支持 resend → directmail');
  }
  const fallbackDeliver = config.fallbackCredential
    ? (dependencies.fallbackDeliver ??
      createProviderDelivery({
        credential: config.fallbackCredential,
        providerTimeoutMs: config.providerTimeoutMs ?? 10_000,
      }))
    : null;
  const sinkDelivery =
    config.credential.provider === 'sink' && !dependencies.deliver ? createSinkDelivery() : null;
  const store =
    dependencies.idempotency ??
    (config.idempotencyDatabaseUrl
      ? new PostgresIdempotencyStore(config.idempotencyDatabaseUrl)
      : new IdempotencyStore(config.idempotencyDatabase ?? ':memory:'));
  const deliver =
    dependencies.deliver ??
    sinkDelivery?.deliver ??
    createProviderDelivery({
      credential: config.credential,
      providerTimeoutMs: config.providerTimeoutMs ?? 10_000,
    });
  // Default automatic retry: Retries only those security failures that can be confirmed to be not accepted by the vendor. This is a pure benefit for all products.
  const maxAttempts = config.maxAttempts ?? 2;
  const retryDelayMs = config.retryDelayMs ?? 200;
  const rateLimitPerMinute = config.rateLimitPerMinute ?? 120;
  const now = dependencies.now ?? Date.now;
  let rateWindowStartedAt = now();
  let rateWindowCount = 0;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3) {
    throw new Error('Mail maxAttempts 必须是 1–3 的整数');
  }
  if (!Number.isInteger(rateLimitPerMinute) || rateLimitPerMinute < 1 || rateLimitPerMinute > 120) {
    throw new Error('Mail rateLimitPerMinute 必须是 1–120 的整数');
  }

  const consumeRateLimit = (): boolean => {
    const current = now();
    if (current - rateWindowStartedAt >= 60_000) {
      rateWindowStartedAt = current;
      rateWindowCount = 0;
    }
    if (rateWindowCount >= rateLimitPerMinute) return false;
    rateWindowCount += 1;
    return true;
  };

  return {
    async send(input) {
      uuidSchema.parse(input.idempotencyKey);
      const requestId = input.requestId ?? randomUUID();
      uuidSchema.parse(requestId);
      const { idempotencyKey, requestId: _requestId, ...rawMessage } = input;
      // Input constraints are only applicable to the original input of the product; the prefix is appended after validation and idempotent hashing.
      // Avoid different verification results or payload hashes in the same email due to different operating environments.
      const message = sendMailBodySchema.parse(rawMessage);
      const identityScope = config.from;
      const payloadHash = sha256(JSON.stringify(message));
      const outbound = config.subjectPrefix
        ? { ...message, subject: `${config.subjectPrefix}${message.subject}` }
        : message;
      const reservation = await store.reserve(identityScope, idempotencyKey, payloadHash);
      if (reservation.kind === 'conflict') {
        throw new MailDeliveryError({
          code: 'idempotency_conflict',
          message: '幂等键已用于其他邮件',
          retryable: false,
          requestId,
        });
      }
      if (reservation.kind === 'inflight' || reservation.kind === 'uncertain') {
        throw new MailDeliveryError({
          code: 'unavailable',
          message:
            reservation.kind === 'uncertain'
              ? '邮件投递结果不确定，请勿重复发送'
              : '相同邮件正在处理',
          retryable: reservation.kind === 'inflight',
          requestId,
        });
      }
      if (reservation.kind === 'accepted') {
        return acceptedMailResponseSchema.parse({
          messageId: reservation.messageId,
          status: 'accepted',
          requestId: reservation.requestId,
        });
      }
      if (!consumeRateLimit()) {
        await store.release(identityScope, idempotencyKey);
        throw new MailDeliveryError({
          code: 'rate_limited',
          message: '邮件发送速率超限',
          retryable: true,
          requestId,
        });
      }

      let activeDeliver = deliver;
      let activeBinding = binding;
      let fallbackUsed = false;
      let attempt = 0;
      while (true) {
        attempt += 1;
        try {
          await activeDeliver(
            activeBinding,
            outbound,
            sha256(`${identityScope}:${idempotencyKey}`),
          );
          const response = acceptedMailResponseSchema.parse({
            messageId: `dfmail_${randomUUID().replaceAll('-', '')}`,
            status: 'accepted',
            requestId,
          });
          await store.accept(identityScope, idempotencyKey, response.messageId, requestId);
          return response;
        } catch (error) {
          const failure =
            error instanceof ProviderFailure
              ? error
              : new ProviderFailure('unavailable', '邮件供应商暂时不可用', false);
          if (!fallbackUsed && fallbackDeliver && failure.retrySafe && failure.fallbackSafe) {
            fallbackUsed = true;
            try {
              config.onFallback?.();
            } catch {
              // The delivery result cannot be changed after the observation callback fails.
            }
            activeDeliver = fallbackDeliver;
            activeBinding = { ...binding, provider: 'directmail' };
            attempt = 0;
            continue;
          }
          const code =
            failure.kind === 'timeout'
              ? 'timeout'
              : failure.kind === 'rate_limited'
                ? 'rate_limited'
                : 'unavailable';
          if (
            failure.retrySafe &&
            attempt < maxAttempts &&
            ['timeout', 'unavailable'].includes(code)
          ) {
            if (retryDelayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
            }
            continue;
          }
          if (failure.retrySafe) await store.release(identityScope, idempotencyKey);
          else await store.markUncertain(identityScope, idempotencyKey);
          throw new MailDeliveryError({
            code,
            message: failure.message,
            retryable: failure.retrySafe,
            requestId,
          });
        }
      }
    },
    close() {
      // The closure of PostgreSQL storage is asynchronous; the caller's semantics are 'no longer in use', and failures only consume resources.
      void Promise.resolve(store.close()).catch(() => {});
    },
    sink: sinkDelivery?.captured ?? null,
  };
}
