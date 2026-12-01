import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const smtp = vi.hoisted(() => ({ sendMail: vi.fn(), close: vi.fn() }));
vi.mock('nodemailer', () => ({ createTransport: () => smtp }));
import { createMailSenderFromEnv } from '../src/env.js';

const input = {
  to: 'recipient@example.com',
  subject: 'Code',
  text: '123456',
  idempotencyKey: '61603f5f-49e4-45ed-832a-0f8d6ee420b0',
};
const directories: string[] = [];
const onFallback = vi.fn();
const create = () => {
  const directory = mkdtempSync(join(tmpdir(), 'df-mail-failover-'));
  directories.push(directory);
  const env = {
    NODE_ENV: 'production',
    DF_MAIL_FROM: 'ExampleProduct <message@notify.example.org>',
    DF_MAIL_PROVIDER: 'resend',
    DF_MAIL_FALLBACK_PROVIDER: 'directmail',
    DF_MAIL_RESEND_API_KEY: 'test',
    DF_MAIL_DIRECTMAIL_SMTP_HOST: 'smtpdm.aliyun.com',
    DF_MAIL_DIRECTMAIL_SMTP_PORT: '465',
    DF_MAIL_DIRECTMAIL_SMTP_USER: 'message@notify.example.org',
    DF_MAIL_DIRECTMAIL_SMTP_PASSWORD: 'test',
    DF_MAIL_IDEMPOTENCY_DATABASE_FILE: join(directory, 'mail.sqlite'),
  };
  return { env, sender: createMailSenderFromEnv({ env, onFallback }) };
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('真实组装与供应商协议的离线主备验证', () => {
  it.each([401, 503])('Resend %s 后 SMTP 受理；重建 sender 也不重复投递', async (status) => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ name: status === 503 ? 'service_unavailable' : 'validation_error' }),
          { status },
        ),
      );
    vi.stubGlobal('fetch', fetch);
    smtp.sendMail.mockResolvedValue({ messageId: 'test-id' });
    const { sender, env } = create();
    const accepted = await sender.send(input);
    expect(smtp.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ text: input.text, from: env.DF_MAIL_FROM }),
    );
    sender.close();
    const restarted = createMailSenderFromEnv({ env });
    expect(await restarted.send(input)).toEqual(accepted);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(smtp.sendMail).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
    restarted.close();
  });

  it.each([400, 403, 409, 422, 429, 500, 502, 504])('Resend %s 不跨供应商补发', async (status) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => Promise.resolve(new Response('{}', { status }))),
    );
    const { sender } = create();
    await expect(sender.send(input)).rejects.toThrow();
    expect(smtp.sendMail).not.toHaveBeenCalled();
    expect(onFallback).not.toHaveBeenCalled();
    sender.close();
  });

  it('主发成功不调用 SMTP', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"id":"test-id"}')));
    const { sender } = create();
    await expect(sender.send(input)).resolves.toMatchObject({ status: 'accepted' });
    expect(smtp.sendMail).not.toHaveBeenCalled();
    expect(onFallback).not.toHaveBeenCalled();
    sender.close();
  });

  it('切备用回调抛错不改变投递结果', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{"name":"service_unavailable"}', { status: 503 })),
    );
    smtp.sendMail.mockResolvedValue({ messageId: 'test-id' });
    onFallback.mockImplementationOnce(() => {
      throw new Error('metrics down');
    });
    const { sender } = create();
    await expect(sender.send(input)).resolves.toMatchObject({ status: 'accepted' });
    expect(onFallback).toHaveBeenCalledTimes(1);
    sender.close();
  });

  it.each(['timeout', 'reset', 'missing-id'])('%s 结果未知，重建后仍禁止补发', async (kind) => {
    const fetch = vi.fn();
    if (kind === 'missing-id') fetch.mockResolvedValue(new Response('{}'));
    else
      fetch.mockRejectedValue(
        kind === 'timeout'
          ? new DOMException('timeout', 'TimeoutError')
          : new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }),
      );
    vi.stubGlobal('fetch', fetch);
    const { sender, env } = create();
    await expect(sender.send(input)).rejects.toMatchObject({ retryable: false });
    sender.close();
    const restarted = createMailSenderFromEnv({ env });
    await expect(restarted.send(input)).rejects.toMatchObject({ retryable: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(smtp.sendMail).not.toHaveBeenCalled();
    restarted.close();
  });

  it('发送前 DNS 失败允许备用；备用 DATA 断线则保留未知结果', async () => {
    const fetch = vi
      .fn()
      .mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }));
    vi.stubGlobal('fetch', fetch);
    smtp.sendMail.mockRejectedValue(Object.assign(new Error('timeout'), { command: 'DATA' }));
    const { sender } = create();
    await expect(sender.send(input)).rejects.toMatchObject({ retryable: false });
    await expect(sender.send(input)).rejects.toMatchObject({ retryable: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(smtp.sendMail).toHaveBeenCalledTimes(1);
    sender.close();
  });
});
