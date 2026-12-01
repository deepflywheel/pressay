import { describe, expect, it, vi } from 'vitest';

import { deriveMailIdempotencyKey, MailDeliveryError } from '../src/index.js';
import { createMailSender } from '../src/runtime.js';
import { isSmtpFailureRetrySafe, ProviderFailure, type DeliverMail } from '../src/provider.js';

const from = 'Example <message@notify.example.com>';
const credential = { provider: 'resend', apiKey: 're_test' } as const;
const input = {
  to: 'user@example.com',
  subject: 'Code',
  text: '123456',
  idempotencyKey: '61603f5f-49e4-45ed-832a-0f8d6ee420b0',
} as const;

describe('Mail package runtime', () => {
  it('由产品绑定发件身份并直接调用供应商适配器', async () => {
    const deliver = vi.fn<DeliverMail>().mockResolvedValue(undefined);
    const sender = createMailSender({ from, credential }, { deliver });

    await expect(sender.send(input)).resolves.toMatchObject({ status: 'accepted' });
    expect(deliver).toHaveBeenCalledWith(
      { from, replyTo: 'support@deepflywheel.com', provider: 'resend' },
      expect.objectContaining({ to: input.to, subject: input.subject }),
      expect.any(String),
    );
    expect(sender.sink).toBeNull();
    sender.close();
  });

  it('同键同文只投递一次', async () => {
    const deliver = vi.fn<DeliverMail>().mockResolvedValue(undefined);
    const sender = createMailSender({ from, credential }, { deliver });
    const first = await sender.send(input);
    const second = await sender.send(input);
    expect(second).toEqual(first);
    expect(deliver).toHaveBeenCalledTimes(1);
    sender.close();
  });

  it('同键异文失败关闭', async () => {
    const deliver = vi.fn<DeliverMail>().mockResolvedValue(undefined);
    const sender = createMailSender({ from, credential }, { deliver });
    await sender.send(input);
    await expect(sender.send({ ...input, subject: 'Other' })).rejects.toMatchObject<
      Partial<MailDeliveryError>
    >({ code: 'idempotency_conflict', retryable: false });
    sender.close();
  });

  it('安全失败可用原幂等键自动重试', async () => {
    const deliver = vi
      .fn<DeliverMail>()
      .mockRejectedValueOnce(new ProviderFailure('timeout', 'timeout', true))
      .mockResolvedValueOnce(undefined);
    const sender = createMailSender(
      { from, credential, maxAttempts: 2, retryDelayMs: 0 },
      { deliver },
    );
    await expect(sender.send(input)).resolves.toMatchObject({ status: 'accepted' });
    expect(deliver).toHaveBeenCalledTimes(2);
    sender.close();
  });

  it('默认保护可配置得更低，窗口后用原幂等键恢复', async () => {
    let currentTime = 1_000;
    const deliver = vi.fn<DeliverMail>().mockResolvedValue(undefined);
    const sender = createMailSender(
      { from, credential, rateLimitPerMinute: 1 },
      { deliver, now: () => currentTime },
    );
    await sender.send(input);
    const next = {
      ...input,
      idempotencyKey: '6e357cbf-fbb1-4b96-8af7-ebd643f360aa',
    };
    await expect(sender.send(next)).rejects.toMatchObject<Partial<MailDeliveryError>>({
      code: 'rate_limited',
      retryable: true,
    });
    currentTime += 60_000;
    await expect(sender.send(next)).resolves.toMatchObject({ status: 'accepted' });
    expect(deliver).toHaveBeenCalledTimes(2);
    sender.close();
  });

  it('不允许把 package 硬保护配置得高于 120/min', () => {
    expect(() => createMailSender({ from, credential, rateLimitPerMinute: 121 })).toThrow(
      'rateLimitPerMinute',
    );
  });

  it('sink 模式把邮件留在进程内并可读取', async () => {
    const sender = createMailSender({ from, credential: { provider: 'sink' } });
    await expect(sender.send(input)).resolves.toMatchObject({ status: 'accepted' });
    expect(sender.sink).toHaveLength(1);
    expect(sender.sink?.[0]).toMatchObject({
      to: input.to,
      subject: input.subject,
      text: input.text,
    });
    sender.close();
  });

  it('sink 模式在非测试运行时把邮件打印到控制台', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const savedVitest = process.env.VITEST;
    const savedNodeEnv = process.env.NODE_ENV;
    delete process.env.VITEST;
    delete process.env.NODE_ENV;
    try {
      const sender = createMailSender({ from, credential: { provider: 'sink' } });
      await sender.send(input);
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('[DF MAIL SINK] to=user@example.com'),
      );
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('123456'));
      sender.close();
    } finally {
      if (savedVitest !== undefined) process.env.VITEST = savedVitest;
      if (savedNodeEnv !== undefined) process.env.NODE_ENV = savedNodeEnv;
      logSpy.mockRestore();
    }
  });

  it('subjectPrefix 不占用产品输入的主题长度约束', async () => {
    const deliver = vi.fn<DeliverMail>().mockResolvedValue(undefined);
    const sender = createMailSender(
      { from, credential, subjectPrefix: '[DF DEV][OtherProduct] ' },
      { deliver },
    );
    const subject = 'A'.repeat(200);
    await expect(sender.send({ ...input, subject })).resolves.toMatchObject({
      status: 'accepted',
    });
    expect(deliver).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ subject: `[DF DEV][OtherProduct] ${subject}` }),
      expect.any(String),
    );
    sender.close();
  });

  it('派生幂等键稳定、合法且随业务要素变化', () => {
    const key = deriveMailIdempotencyKey('user@example.com', '123456', 'sign-in');
    expect(key).toBe(deriveMailIdempotencyKey('user@example.com', '123456', 'sign-in'));
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(key).not.toBe(deriveMailIdempotencyKey('user@example.com', '654321', 'sign-in'));
    // Length prefix to prevent ambiguity in element concatenation (['ab','c'] must be different from ['a','bc']).
    expect(deriveMailIdempotencyKey('ab', 'c')).not.toBe(deriveMailIdempotencyKey('a', 'bc'));
    expect(() => deriveMailIdempotencyKey('')).toThrow('不得为空');
  });

  it('SMTP 信封阶段失败可安全重试，DATA 阶段失败不可', () => {
    expect(isSmtpFailureRetrySafe({ command: 'CONN' })).toBe(true);
    expect(isSmtpFailureRetrySafe({ command: 'AUTH PLAIN' })).toBe(true);
    expect(isSmtpFailureRetrySafe({ command: 'RCPT TO' })).toBe(true);
    expect(isSmtpFailureRetrySafe({ command: 'DATA' })).toBe(false);
    expect(isSmtpFailureRetrySafe(new Error('socket hang up'))).toBe(false);
    expect(isSmtpFailureRetrySafe(null)).toBe(false);
  });

  it('sink 模式同样执行输入校验与幂等', async () => {
    const sender = createMailSender({ from, credential: { provider: 'sink' } });
    await sender.send(input);
    await sender.send(input);
    expect(sender.sink).toHaveLength(1);
    await expect(sender.send({ ...input, subject: '' })).rejects.toThrow();
    sender.close();
  });
});

describe('Resend 主发、DirectMail 备用', () => {
  const fallbackCredential = {
    provider: 'directmail',
    smtpHost: 'smtpdm.aliyun.com',
    smtpPort: 465,
    smtpUser: 'message@notify.example.com',
    smtpPassword: 'test',
  } as const;
  const config = { from, credential, fallbackCredential, retryDelayMs: 0 };

  it('主发成功不调用备用；明确失败只切一次，重复调用复用结果', async () => {
    const deliver = vi.fn<DeliverMail>().mockResolvedValue(undefined);
    const fallbackDeliver = vi.fn<DeliverMail>().mockResolvedValue(undefined);
    const sender = createMailSender(config, { deliver, fallbackDeliver });
    await sender.send(input);
    expect(fallbackDeliver).not.toHaveBeenCalled();
    sender.close();
    deliver.mockRejectedValue(new ProviderFailure('unavailable', '401', true, true));
    const failover = createMailSender(config, { deliver, fallbackDeliver });
    const accepted = await failover.send(input);
    expect(await failover.send(input)).toEqual(accepted);
    expect(fallbackDeliver).toHaveBeenCalledTimes(1);
    expect(fallbackDeliver).toHaveBeenCalledWith(
      { from, replyTo: 'support@deepflywheel.com', provider: 'directmail' },
      expect.objectContaining({ text: input.text }),
      deliver.mock.calls.at(-1)?.[2],
    );
    failover.close();
  });

  it.each(['timeout', 'unavailable', 'rate_limited'] as const)(
    '%s 未明确允许回退时不能调用备用',
    async (kind) => {
      const deliver = vi
        .fn<DeliverMail>()
        .mockRejectedValue(new ProviderFailure(kind, 'safe error', false));
      const fallbackDeliver = vi.fn<DeliverMail>();
      const sender = createMailSender(config, { deliver, fallbackDeliver });
      await expect(sender.send(input)).rejects.toBeInstanceOf(MailDeliveryError);
      await expect(sender.send(input)).rejects.toMatchObject({ retryable: false });
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(fallbackDeliver).not.toHaveBeenCalled();
      sender.close();
    },
  );

  it('备用结果未知保留占位，不回切主发或再次投递', async () => {
    const deliver = vi
      .fn<DeliverMail>()
      .mockRejectedValue(new ProviderFailure('unavailable', '401', true, true));
    const fallbackDeliver = vi
      .fn<DeliverMail>()
      .mockRejectedValue(new ProviderFailure('timeout', 'unknown', false));
    const sender = createMailSender(config, { deliver, fallbackDeliver });
    await expect(sender.send(input)).rejects.toMatchObject({ code: 'timeout', retryable: false });
    await expect(sender.send(input)).rejects.toMatchObject({ retryable: false });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(fallbackDeliver).toHaveBeenCalledTimes(1);
    sender.close();
  });

  it('备用安全失败按预算重试；全部失败后可以原键重试', async () => {
    const deliver = vi
      .fn<DeliverMail>()
      .mockRejectedValue(new ProviderFailure('unavailable', '401', true, true));
    const fallbackDeliver = vi
      .fn<DeliverMail>()
      .mockRejectedValue(new ProviderFailure('unavailable', 'connect failed', true));
    const sender = createMailSender(config, { deliver, fallbackDeliver });
    await expect(sender.send(input)).rejects.toMatchObject({ retryable: true });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(fallbackDeliver).toHaveBeenCalledTimes(2);
    fallbackDeliver.mockResolvedValue(undefined);
    await expect(sender.send(input)).resolves.toMatchObject({ status: 'accepted' });
    sender.close();
  });

  it('重试和备用期间一直持有占位，并发调用不能发出第二封', async () => {
    let finish!: () => void;
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const deliver = vi
      .fn<DeliverMail>()
      .mockRejectedValue(new ProviderFailure('unavailable', '401', true, true));
    const fallbackDeliver = vi.fn<DeliverMail>().mockImplementation(() => {
      started();
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const sender = createMailSender(config, { deliver, fallbackDeliver });
    const pending = sender.send(input);
    await running;
    await expect(sender.send(input)).rejects.toMatchObject({ code: 'unavailable' });
    finish();
    await pending;
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(fallbackDeliver).toHaveBeenCalledTimes(1);
    sender.close();
  });
});
