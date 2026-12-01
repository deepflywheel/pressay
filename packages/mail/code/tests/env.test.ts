import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMailSenderFromEnv } from '../src/env.js';
import { getMailSenderFromEnv } from '../src/index.js';

const RESEND_FROM = 'OtherProduct <message@notify.example.org>';
/** Non-production real deliveries are only allowed for the dev mailing domain. */
const DEV_FROM = 'OtherProduct <message@notify.dev.example.org>';
const DIRECTMAIL_FROM = 'ExampleProduct <message@notify.example.org>';

describe('createMailSenderFromEnv', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('非生产 provider/from/凭据未齐备时自动降级为 sink', () => {
    for (const env of [
      { NODE_ENV: 'development' },
      { NODE_ENV: 'development', DF_MAIL_PROVIDER: 'resend' },
      {
        NODE_ENV: 'development',
        DF_MAIL_PROVIDER: 'resend',
        DF_MAIL_FROM: RESEND_FROM,
      },
      {
        NODE_ENV: 'development',
        DF_MAIL_PROVIDER: 'resend',
        DF_MAIL_RESEND_API_KEY: 're_test',
      },
    ]) {
      const sender = createMailSenderFromEnv({ env });
      expect(sender.sink).not.toBeNull();
      sender.close();
    }
  });

  it('生产缺 DF_MAIL_PROVIDER / DF_MAIL_FROM 时 fail-fast', () => {
    expect(() => createMailSenderFromEnv({ env: { NODE_ENV: 'production' } })).toThrow(
      'DF_MAIL_PROVIDER',
    );
    expect(() =>
      createMailSenderFromEnv({
        env: { NODE_ENV: 'production', DF_MAIL_PROVIDER: 'resend' },
      }),
    ).toThrow('DF_MAIL_FROM');
  });

  it('DF_MAIL_PROVIDER 非法值任何环境都 fail-fast', () => {
    expect(() =>
      createMailSenderFromEnv({
        env: { NODE_ENV: 'development', DF_MAIL_PROVIDER: 'sendgrid' },
      }),
    ).toThrow('DF_MAIL_PROVIDER 必须是 resend 或 directmail');
  });

  it('生产缺 Resend Key 时 fail-fast', () => {
    expect(() =>
      createMailSenderFromEnv({
        env: {
          NODE_ENV: 'production',
          DF_MAIL_PROVIDER: 'resend',
          DF_MAIL_FROM: RESEND_FROM,
        },
      }),
    ).toThrow('DF_MAIL_RESEND_API_KEY');
  });

  it('生产缺 DirectMail bundle 时 fail-fast', () => {
    expect(() =>
      createMailSenderFromEnv({
        env: {
          NODE_ENV: 'production',
          DF_MAIL_PROVIDER: 'directmail',
          DF_MAIL_FROM: DIRECTMAIL_FROM,
        },
      }),
    ).toThrow('DF_MAIL_DIRECTMAIL_SMTP_*');
  });

  it('凭据齐全时按 env 声明组装真实 sender', () => {
    const sender = createMailSenderFromEnv({
      env: {
        NODE_ENV: 'development',
        DF_MAIL_PROVIDER: 'resend',
        DF_MAIL_FROM: DEV_FROM,
        DF_MAIL_RESEND_API_KEY: 're_test',
      },
    });
    expect(sender.sink).toBeNull();
    sender.close();
  });

  it('生产 DirectMail 发件账号必须与 DF_MAIL_FROM 发件身份一致', () => {
    expect(() =>
      createMailSenderFromEnv({
        env: {
          NODE_ENV: 'production',
          DF_MAIL_PROVIDER: 'directmail',
          DF_MAIL_FROM: DIRECTMAIL_FROM,
          DF_MAIL_DIRECTMAIL_SMTP_HOST: 'smtpdm.aliyun.com',
          DF_MAIL_DIRECTMAIL_SMTP_USER: 'message@notify.other.com',
          DF_MAIL_DIRECTMAIL_SMTP_PASSWORD: 'secret',
        },
      }),
    ).toThrow('发件身份不一致');
  });

  it('生产 DirectMail Host 必须钉扎 smtpdm.aliyun.com', () => {
    expect(() =>
      createMailSenderFromEnv({
        env: {
          NODE_ENV: 'production',
          DF_MAIL_PROVIDER: 'directmail',
          DF_MAIL_FROM: DIRECTMAIL_FROM,
          DF_MAIL_DIRECTMAIL_SMTP_HOST: 'smtp.evil.example.com',
          DF_MAIL_DIRECTMAIL_SMTP_USER: 'message@notify.example.org',
          DF_MAIL_DIRECTMAIL_SMTP_PASSWORD: 'secret',
        },
      }),
    ).toThrow('smtpdm.aliyun.com');
  });

  it('生产 DirectMail Host 接受新加坡地域入口', () => {
    // Credential pinning occurs before idempotency library verification: The report indicates an absence of an idempotency library, indicating that the Singapore entry has been verified through host pinning.
    expect(() =>
      createMailSenderFromEnv({
        env: {
          NODE_ENV: 'production',
          DF_MAIL_PROVIDER: 'directmail',
          DF_MAIL_FROM: DIRECTMAIL_FROM,
          DF_MAIL_DIRECTMAIL_SMTP_HOST: 'smtpdm-ap-southeast-1.aliyun.com',
          DF_MAIL_DIRECTMAIL_SMTP_USER: 'message@notify.example.org',
          DF_MAIL_DIRECTMAIL_SMTP_PASSWORD: 'secret',
        },
      }),
    ).toThrow('DF_MAIL_IDEMPOTENCY_DATABASE_URL');
  });

  it('DF_MAIL_FROM 不符合 message@notify.<域名> 公约时 fail-fast', () => {
    expect(() =>
      createMailSenderFromEnv({
        env: {
          NODE_ENV: 'development',
          DF_MAIL_PROVIDER: 'resend',
          DF_MAIL_FROM: 'OtherProduct <hello@example.org>',
          DF_MAIL_RESEND_API_KEY: 're_test',
        },
      }),
    ).toThrow('message@notify');
  });

  it('记忆化组装：同一 env 复用实例，env 变化后重建', () => {
    const devEnv = { NODE_ENV: 'development' };
    const first = getMailSenderFromEnv({ env: devEnv });
    const second = getMailSenderFromEnv({ env: devEnv });
    expect(second).toBe(first);
    expect(first.sink).not.toBeNull();

    const third = getMailSenderFromEnv({
      env: {
        NODE_ENV: 'development',
        DF_MAIL_PROVIDER: 'resend',
        DF_MAIL_FROM: DEV_FROM,
        DF_MAIL_RESEND_API_KEY: 're_test',
      },
    });
    expect(third).not.toBe(first);
    expect(third.sink).toBeNull();

    const fourth = getMailSenderFromEnv({ env: devEnv });
    expect(fourth).not.toBe(third);
    expect(fourth.sink).not.toBeNull();
    fourth.close();
  });

  it('非生产真实投递自动添加 [DF DEV][<From 显示名>] 主题前缀', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: 'resend-id' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const sender = createMailSenderFromEnv({
      env: {
        NODE_ENV: 'development',
        DF_MAIL_PROVIDER: 'resend',
        DF_MAIL_FROM: DEV_FROM,
        DF_MAIL_RESEND_API_KEY: 're_test',
      },
    });
    await sender.send({
      to: 'user@example.com',
      subject: 'Code',
      text: '123456',
      idempotencyKey: '61603f5f-49e4-45ed-832a-0f8d6ee420b0',
    });
    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
      subject: string;
    };
    expect(body.subject).toBe('[DF DEV][OtherProduct] Code');
    sender.close();
  });

  it('非生产带真实凭据却用生产发件身份时 fail-fast', () => {
    // This is a case of incorrect configuration in the development environment: provider=resend.
    // From=Production notify domain, just one Key away before sending messages to real users as production.
    expect(() =>
      createMailSenderFromEnv({
        env: {
          NODE_ENV: 'development',
          DF_MAIL_PROVIDER: 'resend',
          DF_MAIL_FROM: RESEND_FROM,
          DF_MAIL_RESEND_API_KEY: 're_test',
        },
      }),
    ).toThrow('dev 发件域');
  });

  it('非生产缺凭据时不校验发件域：sink 模式邮件从未离开本机', () => {
    const sender = createMailSenderFromEnv({
      env: {
        NODE_ENV: 'development',
        DF_MAIL_PROVIDER: 'resend',
        DF_MAIL_FROM: RESEND_FROM,
      },
    });
    expect(sender).toBeDefined();
    sender.close();
  });

  it('生产幂等库缺持久文件时 fail-fast', () => {
    expect(() =>
      createMailSenderFromEnv({
        env: {
          NODE_ENV: 'production',
          DF_MAIL_PROVIDER: 'resend',
          DF_MAIL_FROM: RESEND_FROM,
          DF_MAIL_RESEND_API_KEY: 're_test',
        },
      }),
    ).toThrow('DF_MAIL_IDEMPOTENCY_DATABASE_FILE');
  });

  it('DF_MAIL_TIMEOUT_MS 非法时 fail-fast', () => {
    expect(() =>
      createMailSenderFromEnv({
        env: { NODE_ENV: 'development', DF_MAIL_TIMEOUT_MS: '0' },
      }),
    ).toThrow('DF_MAIL_TIMEOUT_MS');
  });
});

describe('主备环境组装', () => {
  const env = {
    NODE_ENV: 'production',
    DF_MAIL_FROM: DIRECTMAIL_FROM,
    DF_MAIL_PROVIDER: 'resend',
    DF_MAIL_FALLBACK_PROVIDER: 'directmail',
    DF_MAIL_RESEND_API_KEY: 're_test',
    DF_MAIL_DIRECTMAIL_SMTP_HOST: 'smtpdm.aliyun.com',
    DF_MAIL_DIRECTMAIL_SMTP_PORT: '465',
    DF_MAIL_DIRECTMAIL_SMTP_USER: 'message@notify.example.org',
    DF_MAIL_DIRECTMAIL_SMTP_PASSWORD: 'test',
    DF_MAIL_IDEMPOTENCY_DATABASE_URL: 'postgresql://test@localhost/test',
  };
  it('生产主备凭据齐全可以组装', () => {
    const sender = createMailSenderFromEnv({ env });
    expect(sender.sink).toBeNull();
    sender.close();
  });
  it.each(['DF_MAIL_RESEND_API_KEY', 'DF_MAIL_DIRECTMAIL_SMTP_PASSWORD'])(
    '缺 %s 启动失败',
    (key) => {
      expect(() => createMailSenderFromEnv({ env: { ...env, [key]: '' } })).toThrow();
    },
  );
  it.each(['resend', 'other'])('拒绝非法备用 %s', (fallback) => {
    expect(() =>
      createMailSenderFromEnv({ env: { ...env, DF_MAIL_FALLBACK_PROVIDER: fallback } }),
    ).toThrow('DF_MAIL_FALLBACK_PROVIDER');
  });
  it('不允许反向主备；备用也必须校验 SMTP 身份', () => {
    expect(() =>
      createMailSenderFromEnv({ env: { ...env, DF_MAIL_PROVIDER: 'directmail' } }),
    ).toThrow('DF_MAIL_FALLBACK_PROVIDER');
    expect(() =>
      createMailSenderFromEnv({
        env: { ...env, DF_MAIL_DIRECTMAIL_SMTP_USER: 'other@notify.example.org' },
      }),
    ).toThrow('发件身份不一致');
  });
  it('开发环境缺备用凭据时整体使用 sink，不偷偷使用主发', () => {
    const sender = createMailSenderFromEnv({
      env: {
        ...env,
        NODE_ENV: 'development',
        DF_MAIL_FROM: DEV_FROM,
        DF_MAIL_DIRECTMAIL_SMTP_PASSWORD: '',
      },
    });
    expect(sender.sink).not.toBeNull();
    sender.close();
  });
});
