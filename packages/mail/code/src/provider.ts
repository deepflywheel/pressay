import * as nodemailer from 'nodemailer';
import type * as SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';

import type { SendMailBody } from './contract.js';
import type { MailBinding, ProviderCredential } from './runtime.js';

export class ProviderFailure extends Error {
  readonly kind: 'unavailable' | 'timeout' | 'rate_limited';
  readonly retrySafe: boolean;
  readonly fallbackSafe: boolean;

  constructor(
    kind: 'unavailable' | 'timeout' | 'rate_limited',
    message: string,
    retrySafe = true,
    fallbackSafe = false,
  ) {
    super(message);
    this.name = 'ProviderFailure';
    this.kind = kind;
    this.retrySafe = retrySafe;
    this.fallbackSafe = fallbackSafe;
  }
}

function isTimeout(error: unknown): boolean {
  return (
    (error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name)) ||
    (error instanceof Error && /timeout|timed out|ETIMEDOUT/i.test(error.message))
  );
}

// If the CONN/EHLO/AUTH/MAIL/RCPT stages fail, it indicates that the provider has not accepted the email.
// Safe retry possible; failures in the DATA phase or unable to determine the phase may have been delivered. Do not release local idempotence retention.
export function isSmtpFailureRetrySafe(error: unknown): boolean {
  const command = (error as { command?: unknown } | null)?.command;
  return typeof command === 'string' && !command.toUpperCase().startsWith('DATA');
}

async function sendWithResend(
  credential: Extract<ProviderCredential, { provider: 'resend' }>,
  binding: MailBinding,
  body: SendMailBody,
  timeoutMs: number,
  idempotencyKey: string,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${credential.apiKey}`,
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify({
        from: binding.from,
        reply_to: binding.replyTo,
        to: [body.to],
        subject: body.subject,
        text: body.text,
        ...(body.html ? { html: body.html } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    // Failed DNS or TCP connection indicates that no data has been sent yet; other network errors may have been resolved.
    const code = (error as { cause?: { code?: string } } | null)?.cause?.code;
    const notSent = [
      'ENOTFOUND',
      'EAI_AGAIN',
      'ECONNREFUSED',
      'ENETUNREACH',
      'EHOSTUNREACH',
    ].includes(code ?? '');
    throw new ProviderFailure(
      isTimeout(error) ? 'timeout' : 'unavailable',
      'Resend 请求失败',
      notSent,
      notSent,
    );
  }
  if (response.status === 429) throw new ProviderFailure('rate_limited', 'Resend 限流');
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { name?: unknown } | null;
    // Only explicitly unprocessed authentication failures and service unavailability are allowed to switch to backup; no bypass of quotas, bans, or content rejection is allowed.
    const fallbackSafe =
      response.status === 401 ||
      (response.status === 503 && result?.name === 'service_unavailable');
    const retrySafe =
      fallbackSafe || (response.status >= 400 && response.status < 500 && response.status !== 409);
    throw new ProviderFailure(
      'unavailable',
      `Resend 返回 ${response.status}`,
      retrySafe,
      fallbackSafe,
    );
  }
  const result = (await response.json().catch(() => null)) as { id?: unknown } | null;
  if (typeof result?.id !== 'string' || result.id.length === 0) {
    throw new ProviderFailure('unavailable', 'Resend 未返回邮件 ID', false);
  }
}

async function sendWithDirectMail(
  credential: Extract<ProviderCredential, { provider: 'directmail' }>,
  binding: MailBinding,
  body: SendMailBody,
  timeoutMs: number,
): Promise<void> {
  const options: SMTPTransport.Options = {
    host: credential.smtpHost,
    port: credential.smtpPort,
    secure: credential.smtpPort === 465,
    auth: { user: credential.smtpUser, pass: credential.smtpPassword },
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
  };
  const transport = nodemailer.createTransport(options);
  try {
    const result = await transport.sendMail({
      from: binding.from,
      replyTo: binding.replyTo,
      to: body.to,
      subject: body.subject,
      text: body.text,
      ...(body.html ? { html: body.html } : {}),
    });
    if (!result.messageId) {
      throw new ProviderFailure('unavailable', 'DirectMail 未返回邮件 ID', false);
    }
  } catch (error) {
    if (error instanceof ProviderFailure) throw error;
    throw new ProviderFailure(
      isTimeout(error) ? 'timeout' : 'unavailable',
      'DirectMail 请求失败',
      isSmtpFailureRetrySafe(error),
    );
  } finally {
    transport.close();
  }
}

export type DeliverMail = (
  binding: MailBinding,
  body: SendMailBody,
  idempotencyKey: string,
) => Promise<void>;

export function createProviderDelivery(config: {
  readonly credential: ProviderCredential;
  readonly providerTimeoutMs: number;
}): DeliverMail {
  return async (binding, body, idempotencyKey) => {
    const credential = config.credential;
    if (credential.provider !== binding.provider) {
      throw new ProviderFailure('unavailable', '邮件供应商凭据不可用');
    }
    if (credential.provider === 'resend') {
      await sendWithResend(credential, binding, body, config.providerTimeoutMs, idempotencyKey);
      return;
    }
    if (credential.provider === 'directmail') {
      await sendWithDirectMail(credential, binding, body, config.providerTimeoutMs);
      return;
    }
    throw new ProviderFailure('unavailable', '邮件供应商凭据不可用');
  };
}
