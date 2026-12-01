import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as MailPackage from '@deepflywheel/mail';

const mail = vi.hoisted(() => ({
  getSender: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@deepflywheel/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof MailPackage>()),
  getMailSenderFromEnv: mail.getSender,
}));

const { captureAlarmMetrics } = await import('../../helpers/alarm-metrics.js');
const { MailDeliveryError } = await import('@deepflywheel/mail');
const {
  sendUserVisibleMail,
  UserVisibleOutboundDeliveryError,
  validateUserVisibleOutboundEnvironment,
} = await import('../../../src/platform/user-visible-outbound.js');

const configuration = {
  mailIdempotencyDatabaseUrl: 'postgres://mail-store',
  env: { DF_MAIL_PROVIDER: 'sink' },
};
const input = {
  idempotencyKey: 'stable-job-id',
  to: 'user@example.com',
  subject: 'subject',
  html: '<p>body</p>',
  text: 'body',
  locale: 'en-US' as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  mail.getSender.mockReturnValue({
    send: mail.send,
    close: vi.fn(),
    sink: [],
  });
  mail.send.mockResolvedValue({ requestId: 'mail-request' });
});

describe('用户可见出境 adapter', () => {
  it('只向 raw sender 传稳定邮件 payload，并把幂等库配置交给 Mail Package', async () => {
    await expect(sendUserVisibleMail('auth.email-otp', input, configuration)).resolves.toEqual({
      sink: true,
    });

    expect(mail.send).toHaveBeenCalledWith({
      idempotencyKey: input.idempotencyKey,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });
    expect(mail.getSender).toHaveBeenCalledWith({
      onFallback: expect.any(Function),
      env: {
        DF_MAIL_PROVIDER: 'sink',
        DF_MAIL_IDEMPOTENCY_DATABASE_URL: 'postgres://mail-store',
      },
    });
  });

  it('启动校验与投递复用同一个 sender factory，空幂等配置不伪造 env', () => {
    validateUserVisibleOutboundEnvironment({
      mailIdempotencyDatabaseUrl: null,
      env: { DF_MAIL_PROVIDER: 'sink' },
    });

    expect(mail.getSender).toHaveBeenCalledWith({
      onFallback: expect.any(Function),
      env: { DF_MAIL_PROVIDER: 'sink' },
    });
  });

  it('运行时拒绝未登记通道或通道未声明的 locale', async () => {
    await expect(
      sendUserVisibleMail('unknown-channel' as never, input, configuration),
    ).rejects.toThrow('未登记的用户可见邮件通道');
    await expect(
      sendUserVisibleMail('auth.email-otp', { ...input, locale: 'fr-FR' as never }, configuration),
    ).rejects.toThrow('未声明 locale');
    expect(mail.send).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'provider 明确可安全重试',
      error: new MailDeliveryError({
        code: 'timeout',
        message: 'not accepted',
        retryable: true,
        requestId: 'retryable',
      }),
      disposition: 'retryable',
    },
    {
      name: '同幂等键异 payload',
      error: new MailDeliveryError({
        code: 'idempotency_conflict',
        message: 'conflict',
        retryable: false,
        requestId: 'conflict',
      }),
      disposition: 'permanent',
    },
    {
      name: 'provider 接受结果不确定',
      error: new MailDeliveryError({
        code: 'unavailable',
        message: 'acceptance unknown',
        retryable: false,
        requestId: 'uncertain',
      }),
      disposition: 'uncertain',
    },
    {
      name: '本地验证或幂等存储原始异常',
      error: new Error('local store unavailable'),
      disposition: 'permanent',
    },
  ] as const)('$name 被映射为 $disposition', async ({ error, disposition }) => {
    mail.send.mockRejectedValueOnce(error);

    const delivery = sendUserVisibleMail('auth.email-otp', input, configuration);

    await expect(delivery).rejects.toBeInstanceOf(UserVisibleOutboundDeliveryError);
    await expect(delivery).rejects.toMatchObject({ disposition, cause: error });
  });
});

describe('投递告警指标', () => {
  const metrics = captureAlarmMetrics();
  const realSender = () =>
    mail.getSender.mockReturnValue({ send: mail.send, close: vi.fn(), sink: null });

  it('真实供应商每次投递计 attempted，成功不计 failed', async () => {
    realSender();
    await sendUserVisibleMail('auth.email-otp', input, configuration);

    expect(metrics.counts()).toEqual([['MailDelivery', { Outcome: 'attempted' }]]);
  });

  it.each([
    [
      '可重试',
      new MailDeliveryError({ code: 'timeout', message: 'x', retryable: true, requestId: 'r' }),
      true,
    ],
    [
      '结果不确定',
      new MailDeliveryError({
        code: 'unavailable',
        message: 'x',
        retryable: false,
        requestId: 'u',
      }),
      true,
    ],
    [
      '幂等冲突',
      new MailDeliveryError({
        code: 'idempotency_conflict',
        message: 'x',
        retryable: false,
        requestId: 'c',
      }),
      false,
    ],
    ['本地异常', new Error('local'), false],
  ] as const)('%s失败是否计入供应商失败：%s', async (_name, error, counted) => {
    realSender();
    mail.send.mockRejectedValueOnce(error);

    await expect(
      sendUserVisibleMail('auth.email-otp', input, configuration),
    ).rejects.toBeInstanceOf(UserVisibleOutboundDeliveryError);
    expect(metrics.counts()).toEqual([
      ['MailDelivery', { Outcome: 'attempted' }],
      ...(counted ? [['MailDelivery', { Outcome: 'failed' }] as const] : []),
    ]);
  });

  it('切到 DirectMail 备用时计 fallback，且回调在进程内是同一个引用', async () => {
    realSender();
    await sendUserVisibleMail('auth.email-otp', input, configuration);
    await sendUserVisibleMail('auth.email-otp', input, configuration);
    const callbacks = mail.getSender.mock.calls.map(
      ([options]) => (options as { onFallback: () => void }).onFallback,
    );

    expect(new Set(callbacks).size).toBe(1);
    callbacks[0]!();

    expect(metrics.counts()).toContainEqual(['MailDelivery', { Outcome: 'fallback' }]);
  });

  it('进程内 sink 不计任何投递指标', async () => {
    await sendUserVisibleMail('auth.email-otp', input, configuration);

    expect(metrics.counts()).toEqual([]);
  });
});
