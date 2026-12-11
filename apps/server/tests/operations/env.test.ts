import { reviewTestCodes, reviewTestEmails } from '../helpers/review-accounts.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readAsrSlots } from '../../src/config/asr.js';
import { loadServerEnv } from '../../src/config/env.js';
import { getRefineRuntime } from '../../src/integrations/llm/refine-provider.js';

// Production test cases require a real, creatable file path, which is nailed by the persistent idempotent library in the mail package.
const MAIL_IDEMPOTENCY_FILE = join(tmpdir(), 'pressay-env-test-mail-idempotency.sqlite');

// Production test cases require a mail convention and independent long-term issuance credentials from two voice providers.
const PRODUCTION_MAIL_ENV = {
  DF_MAIL_PROVIDER: 'resend',
  DF_MAIL_FROM: 'Pressay <message@notify.example.test>',
  DF_MAIL_RESEND_API_KEY: 're_test',
  DF_MAIL_IDEMPOTENCY_DATABASE_FILE: MAIL_IDEMPOTENCY_FILE,
};
const PRODUCTION_SPEECH_ENV = {
  DF_SPEECH_SONIOX_API_KEY: 'soniox-key',
};
// The production test cases must pass the DF_LLM_* env convention verification using the LLM package (text rewriting model).
const PRODUCTION_LLM_ENV = {
  DF_LLM_PROVIDER: 'bailian',
  DF_LLM_MODEL: 'qwen-plus',
  DF_LLM_API_KEY: 'bailian-key',
};

describe('服务端法域配置', () => {
  it('loads canonical settings in production and keeps provider bindings usable', () => {
    const source = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://127.0.0.1/pressay',
      PRESSAY_AUTH_SESSION_SIGNING_KEY: 'x'.repeat(32),
      PRESSAY_AUTH_ADMIN_EMAIL_ALLOWLIST: 'admin@example.test',
      PRESSAY_CORS_ALLOWED_ORIGINS: 'https://example.test',
      PRESSAY_REALM: 'global',
      PRESSAY_SPEECH_SONIOX_API_KEY: 'speech-fixture',
      PRESSAY_LLM_PROVIDER: 'bedrock',
      PRESSAY_LLM_MODEL: 'us.amazon.nova-2-lite-v1:0',
      PRESSAY_LLM_REGION: 'us-west-2',
      PRESSAY_MAIL_PROVIDER: 'resend',
      PRESSAY_MAIL_FROM: 'Example <message@notify.example.test>',
      PRESSAY_MAIL_RESEND_API_KEY: 'mail-fixture',
      PRESSAY_STORE_REVIEW_IOS_EMAIL: 'ios@example.test',
      PRESSAY_STORE_REVIEW_IOS_OTP: '123456',
      PRESSAY_STORE_REVIEW_GOOGLE_PLAY_EMAIL: 'play@example.test',
      PRESSAY_STORE_REVIEW_GOOGLE_PLAY_OTP: '654321',
      PRESSAY_STORE_REVIEW_HARMONYOS_EMAIL: 'harmonyos@example.test',
      PRESSAY_STORE_REVIEW_HARMONYOS_OTP: '246813',
    };
    const config = loadServerEnv({ ...source, DF_LLM_REGION: source.PRESSAY_LLM_REGION });
    expect(config.authSecret).toBe(source.PRESSAY_AUTH_SESSION_SIGNING_KEY);
    expect(config.adminEmails.has('admin@example.test')).toBe(true);
    expect(config.corsAllowedOrigins).toEqual(['https://example.test']);
    expect(config.reviewAccounts.size).toBe(3);
    expect(getRefineRuntime(source)?.identity.model).toBe(source.PRESSAY_LLM_MODEL);
    expect(() => loadServerEnv({ ...source, DF_LLM_REGION: 'us-east-1' })).toThrow(
      /PRESSAY_LLM_REGION and DF_LLM_REGION/,
    );
  });

  it('开发数据库跟随 worktree 端口，显式连接串优先且不改变测试库', () => {
    const local = { NODE_ENV: 'development', PRESSAY_DB_PORT: '31247' };

    expect(new URL(loadServerEnv(local).databaseUrl).port).toBe('31247');
    const explicit = 'postgres://fixture:fixture@127.0.0.1:23456/fixture';

    expect(loadServerEnv({ ...local, DATABASE_URL: explicit }).databaseUrl).toBe(explicit);
    expect(new URL(loadServerEnv({ ...local, NODE_ENV: 'test' }).databaseUrl).port).toBe('5437');
    expect(() => loadServerEnv({ ...local, PRESSAY_DB_PORT: '65536' })).toThrow();
  });

  it('缺失 NODE_ENV 拒绝启动：运行模式不允许静默退到 development', () => {
    // Previously, development was not completed by default. If this variable is omitted in the deployment chain, it will result in six fail-open scenarios occurring simultaneously:
    // Fixed verification code, constant key, development library, no Secure Cookie, OTP in plaintext in console, full admin authority.
    expect(() => loadServerEnv({})).toThrow(/NODE_ENV/);
  });

  it('开发环境默认使用 Pressay 的 Global 身份，但不持有供应商配置', () => {
    const env = loadServerEnv({ NODE_ENV: 'development' });

    expect(env.DF_REALM).toBe('global');
    // The software development annotation 'model env' no longer participates in product analysis; attributed to @deepflywheel/llm.
    expect(env).not.toHaveProperty('REFINE_PROVIDER');
    expect(env).not.toHaveProperty('QWEN_MODEL');
    expect(env).not.toHaveProperty('ALIYUN_BAILIAN_API_KEY');
    expect(env.PRESSAY_FREE_WEEKLY_WORD_LIMIT).toBe(50_000);
    expect(env.adminEmails.size).toBe(0);
    expect(env).not.toHaveProperty('RESEND_API_KEY');
    expect(env).not.toHaveProperty('VERIFICATION_EMAIL_FROM');
    expect(env).not.toHaveProperty('DF_SPEECH_SONIOX_API_KEY');
  });

  it('文件恢复可独立启用', () => {
    expect(loadServerEnv({ NODE_ENV: 'development' }).DF_SPEECH_FILE_ENABLED).toBe(false);
    const env = loadServerEnv({ NODE_ENV: 'development', DF_SPEECH_FILE_ENABLED: 'true' });

    expect(env.DF_SPEECH_FILE_ENABLED).toBe(true);
  });

  it('反馈默认关闭，录音桶缺席或留空都按未配置处理', () => {
    const defaults = loadServerEnv({ NODE_ENV: 'development' });

    expect(defaults.DF_FEEDBACK_ENABLED).toBe(false);
    expect(defaults.DF_FEEDBACK_AUDIO_BUCKET).toBeUndefined();
    expect(
      loadServerEnv({ NODE_ENV: 'development', DF_FEEDBACK_AUDIO_BUCKET: '' })
        .DF_FEEDBACK_AUDIO_BUCKET,
    ).toBeUndefined();
    const env = loadServerEnv({
      NODE_ENV: 'development',
      DF_FEEDBACK_ENABLED: 'true',
      DF_FEEDBACK_AUDIO_BUCKET: 'df-feedback-audio',
    });

    expect(env.DF_FEEDBACK_ENABLED).toBe(true);
    expect(env.DF_FEEDBACK_AUDIO_BUCKET).toBe('df-feedback-audio');
    expect(env.DF_FEEDBACK_AUDIO_REGION).toBe('us-west-2');
  });

  it('Free 周额度必须为正数：0 与负数一律拒绝启动，不静默变成不限量或零额度', () => {
    // "Unlimited" only applies to Pro. Using 0 as a sentinel will cause the semantics of both levels to be squeezed into the same number.
    // Typing the wrong character can completely break the paywall without any error messages—this assertion is the only basis for removing the old 8,000 as a backup.
    expect(() =>
      loadServerEnv({ NODE_ENV: 'development', PRESSAY_FREE_WEEKLY_WORD_LIMIT: '0' }),
    ).toThrow();
    expect(() =>
      loadServerEnv({ NODE_ENV: 'development', PRESSAY_FREE_WEEKLY_WORD_LIMIT: '-1' }),
    ).toThrow();
  });

  it('生产由 LLM 包完成文本改写模型的 DF_LLM_* fail-fast', () => {
    const base = {
      NODE_ENV: 'production',
      ...reviewTestCodes,
      ...reviewTestEmails,
      DATABASE_URL: 'postgres://pressay:secret@127.0.0.1:5432/pressay',
      AUTH_SESSION_SIGNING_KEY: 'a'.repeat(32),
      DF_REALM: 'global',
      ...PRODUCTION_MAIL_ENV,
      ...PRODUCTION_SPEECH_ENV,
      ...PRODUCTION_LLM_ENV,
    };

    expect(loadServerEnv(base).isProduction).toBe(true);
    expect(() => loadServerEnv({ ...base, DF_LLM_API_KEY: undefined })).toThrow(/DF_LLM_API_KEY/);
    expect(() => loadServerEnv({ ...base, DF_LLM_PROVIDER: undefined })).toThrow(/DF_LLM_PROVIDER/);
    // The endpoint host whitelist is enforced by the BaLian adapter within the package.
    expect(() =>
      loadServerEnv({ ...base, DF_LLM_BASE_URL: 'https://evil.example.com/v1' }),
    ).toThrow(/白名单/);
    // Bedrock uses the AWS credential chain for path traversal, requiring only the region.
    expect(
      loadServerEnv({
        ...base,
        DF_LLM_PROVIDER: 'bedrock',
        DF_LLM_MODEL: 'us.openai.gpt-6-sol',
        DF_LLM_BOUNDED_MODEL: 'us.openai.gpt-6-sol',
        DF_LLM_REGION: 'us-west-2',
        DF_LLM_API_KEY: undefined,
      }).isProduction,
    ).toBe(true);
  });

  it('规范化 Admin 白名单，并允许显式调整公测额度', () => {
    const env = loadServerEnv({
      NODE_ENV: 'development',
      AUTH_ADMIN_EMAIL_ALLOWLIST: ' Owner@Pressay.ai,ops@pressay.ai,owner@pressay.ai ',
      PRESSAY_FREE_WEEKLY_WORD_LIMIT: '60000',
    });

    expect([...env.adminEmails]).toEqual(['owner@pressay.ai', 'ops@pressay.ai']);
    expect(env.PRESSAY_FREE_WEEKLY_WORD_LIMIT).toBe(60_000);
  });

  it('生产环境要求 Soniox 签发凭据', () => {
    const base = {
      NODE_ENV: 'production',
      ...reviewTestCodes,
      ...reviewTestEmails,
      DATABASE_URL: 'postgres://pressay:secret@127.0.0.1:5432/pressay',
      AUTH_SESSION_SIGNING_KEY: 'a'.repeat(32),
      DF_REALM: 'global',
      ...PRODUCTION_MAIL_ENV,
      ...PRODUCTION_LLM_ENV,
    };

    expect(() => loadServerEnv(base)).toThrow(/PRESSAY_ASR_1/);
    const env = loadServerEnv({
      ...base,
      ...PRODUCTION_SPEECH_ENV,
    });

    expect(env.asrSlots[0]?.apiKey).toBe('soniox-key');
  });

  it('生产必须显式配置 DATABASE_URL；非生产回退到本地开发 PostgreSQL', () => {
    const base = {
      NODE_ENV: 'production',
      ...reviewTestCodes,
      ...reviewTestEmails,
      AUTH_SESSION_SIGNING_KEY: 'a'.repeat(32),
      DF_REALM: 'global',
      ...PRODUCTION_MAIL_ENV,
      ...PRODUCTION_SPEECH_ENV,
      ...PRODUCTION_LLM_ENV,
    };

    expect(() => loadServerEnv(base)).toThrow(/DATABASE_URL/);

    const production = loadServerEnv({
      ...base,
      DATABASE_URL: 'postgres://pressay:secret@127.0.0.1:5432/pressay',
    });

    expect(production.databaseUrl).toBe('postgres://pressay:secret@127.0.0.1:5432/pressay');
    // Production idempotent library default and product library shared library (@deepflywheel/mail).
    expect(production.mailIdempotencyDatabaseUrl).toBe(production.databaseUrl);

    const development = loadServerEnv({ NODE_ENV: 'development' });

    expect(development.databaseUrl).toBe('postgres://pressay:pressay@127.0.0.1:5437/pressay');
    // When not in production and not explicitly configured, the database is not strongly connected, and the data is stored in the process memory library via the mail packet.
    expect(development.mailIdempotencyDatabaseUrl).toBeNull();
  });
});

describe('Google Server configuration', () => {
  it('保持邮件可用时禁用，拒绝部分或外来的回调', () => {
    expect(
      loadServerEnv({
        NODE_ENV: 'development',
        DF_GOOGLE_CLIENT_ID: '',
        DF_GOOGLE_CLIENT_SECRET: '',
        DF_GOOGLE_REDIRECT_URI: '',
      }).DF_GOOGLE_CLIENT_ID,
    ).toBeUndefined();
    expect(() => loadServerEnv({ NODE_ENV: 'development', DF_GOOGLE_CLIENT_ID: 'client' })).toThrow(
      'DF_GOOGLE',
    );
    const config = {
      NODE_ENV: 'development',
      DF_GOOGLE_CLIENT_ID: 'client',
      DF_GOOGLE_CLIENT_SECRET: 'secret',
      DF_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:10040/api/v1/auth/oauth/google/callback',
    };

    expect(loadServerEnv(config).DF_GOOGLE_CLIENT_ID).toBe('client');
    for (const uri of [
      'https://evil.example/api/v1/auth/oauth/google/callback',
      'http://127.0.0.2:10040/api/v1/auth/oauth/google/callback',
      'http://127.0.0.1:10040//api/v1/auth/oauth/google/callback',
      'http://127.0.0.1:10040/api/v1/auth/oauth/google/callback?next=evil',
    ]) {
      expect(() => loadServerEnv({ ...config, DF_GOOGLE_REDIRECT_URI: uri })).toThrow(
        'DF_GOOGLE_REDIRECT_URI',
      );
    }
  });
});

describe('旧部署版本策略迁移', () => {
  it('空线保持原支持范围，旧 Android 配置导入两个独立渠道', async () => {
    const { parseClientPolicyTable } = await import('../../src/config/client-policy-migration.js');
    const table = parseClientPolicyTable(
      JSON.stringify({ 'pressay-android': { minimumVersion: '1.2.0' } }),
    );

    expect(table['pressay-android-play']).toEqual({
      minimumVersion: '1.2.0',
      recommendedVersion: '1.2.0',
    });
    expect(table['pressay-android-direct']).toEqual(table['pressay-android-play']);
    expect(table['pressay-macos']).toEqual({
      minimumVersion: '0.0.0',
      recommendedVersion: '0.0.0',
    });
    // HarmonyOS postdates the retired configuration; its row comes from migration 0106, not this import.
    expect(table).not.toHaveProperty('pressay-harmony');
    for (const raw of [
      '{',
      '{"unknown":{}}',
      '{"pressay-ios":{"minimumVersion":"1.2.0-beta"}}',
      '{"pressay-ios":{"minimumVersion":"2.0.0","recommendedVersion":"1.0.0"}}',
    ]) {
      expect(() => parseClientPolicyTable(raw)).toThrow();
    }
  });
});

describe('numbered realtime ASR deployment slots', () => {
  const single = {
    PRESSAY_ASR_1_PROVIDER: 'bailian',
    PRESSAY_ASR_1_MODEL: 'beijing',
    PRESSAY_ASR_1_API_KEY: 'test-a',
  };
  it('preserves deployment order and supports a single provider', () => {
    expect(readAsrSlots(single).map((slot) => slot.provider)).toEqual(['bailian']);
    expect(
      readAsrSlots({
        ...single,
        PRESSAY_ASR_2_PROVIDER: 'soniox',
        PRESSAY_ASR_2_MODEL: 'stt',
        PRESSAY_ASR_2_API_KEY: 'test-b',
      }).map((slot) => slot.provider),
    ).toEqual(['bailian', 'soniox']);
  });
  it('rejects incomplete, duplicate, or nonconsecutive slots', () => {
    expect(() => readAsrSlots({ ...single, PRESSAY_ASR_2_PROVIDER: 'soniox' })).toThrow('slot 2');
    expect(() => readAsrSlots({ ...single, PRESSAY_ASR_3_PROVIDER: 'soniox' })).toThrow(
      'consecutive',
    );
    expect(() =>
      readAsrSlots({
        ...single,
        PRESSAY_ASR_2_PROVIDER: 'bailian',
        PRESSAY_ASR_2_MODEL: 'model',
        PRESSAY_ASR_2_API_KEY: 'test-b',
      }),
    ).toThrow('Duplicate');
  });
});
