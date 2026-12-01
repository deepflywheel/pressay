import {
  ADMIN_TIMING_CALL_SCHEMA,
  ADMIN_TIMING_QUERY_SCHEMA,
  CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA,
  LANGUAGE_TAG_SCHEMA,
  MY_PREFERENCES_SCHEMA,
  TRANSLATION_LANGUAGE_SCHEMA,
  TRANSLATION_LANGUAGES_SCHEMA,
  DEFAULT_MY_PREFERENCES,
  UPDATE_MY_PREFERENCES_REQUEST_SCHEMA,
  SPEECH_RUN_CONFIG_SCHEMA,
  REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA,
  COMMAND_REQUEST_SCHEMA,
  SESSION_GRANT_BODY_SCHEMA,
  SPEECH_FLOW_REFINED_SCHEMA,
  SPEECH_PROVIDER_DIRECTORY_ITEM_SCHEMA,
  SPEECH_PROVIDER_ID_SCHEMA,
  SPOKEN_LANGUAGES_SCHEMA,
} from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

describe('契约字段的运行时校验语义', () => {
  it('日期范围接受月年选项并限制为 1 至 365 个 UTC 日', () => {
    for (const timingDays of [1, 7, 30, 60, 365]) {
      expect(ADMIN_TIMING_QUERY_SCHEMA.parse({ timingDays: String(timingDays) }).timingDays).toBe(
        timingDays,
      );
    }
    for (const timingDays of [0, 366, 1.5]) {
      expect(ADMIN_TIMING_QUERY_SCHEMA.safeParse({ timingDays }).success).toBe(false);
    }
  });

  it('邮箱先 trim/lowercase 再校验；非法邮箱仍拒绝', () => {
    expect(
      CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA.parse({
        body: { email: '  User@Example.COM  ' },
      }).body.email,
    ).toBe('user@example.com');
    expect(
      CREATE_EMAIL_OTP_CHALLENGE_REQUEST_SCHEMA.safeParse({ body: { email: 'not-an-email' } })
        .success,
    ).toBe(false);
  });

  it('OTP 必须恰为六位十进制数字', () => {
    const base = { grantType: 'email_otp', challengeToken: 'challenge' } as const;

    expect(SESSION_GRANT_BODY_SCHEMA.safeParse({ ...base, emailOtpCode: '012345' }).success).toBe(
      true,
    );
    for (const emailOtpCode of ['12345', '1234567', '１２３４５６', '12345a']) {
      expect(SESSION_GRANT_BODY_SCHEMA.safeParse({ ...base, emailOtpCode }).success).toBe(false);
    }
  });

  it('供应商策略操作原因按 trim 后长度校验', () => {
    const body = { enabledProviderIds: ['soniox'], expectedRevision: 0 };

    expect(
      REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA.parse({
        body: { ...body, reason: '  完整理由  ' },
      }).body.reason,
    ).toBe('完整理由');
    expect(
      REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA.safeParse({ body: { ...body, reason: '  一  ' } })
        .success,
    ).toBe(false);
  });

  it('[admin.provider-ids-unique] 供应商启用集合拒绝重复值', () => {
    const valid = {
      body: { enabledProviderIds: ['soniox'], reason: '策略更新', expectedRevision: 0 },
    };

    expect(REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA.safeParse(valid).success).toBe(true);
    expect(
      REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA.safeParse({
        body: { ...valid.body, enabledProviderIds: ['soniox', 'soniox'] },
      }).success,
    ).toBe(false);
  });

  it('revision 只接受非负整数', () => {
    const valid = {
      body: { enabledProviderIds: ['soniox'], reason: '策略更新', expectedRevision: 0 },
    };

    expect(
      REPLACE_ADMIN_SPEECH_POLICY_REQUEST_SCHEMA.safeParse({
        body: { ...valid.body, expectedRevision: 0.5 },
      }).success,
    ).toBe(false);
  });

  it('[language.legacy-output-regions] 旧客户端偏好与 run 输入归并为地区值，回执保持一致', () => {
    for (const [legacy, region] of [
      ['en', 'en-US'],
      ['es', 'es-ES'],
      ['fr', 'fr-FR'],
      ['zh', 'zh-CN'],
    ]) {
      const request = UPDATE_MY_PREFERENCES_REQUEST_SCHEMA.parse({
        body: { outputLanguage: legacy },
      });
      expect(request.body.outputLanguage).toBe(region);
      expect(
        MY_PREFERENCES_SCHEMA.parse({ ...DEFAULT_MY_PREFERENCES, outputLanguage: legacy })
          .outputLanguage,
      ).toBe(region);
      expect(
        SPEECH_RUN_CONFIG_SCHEMA.parse({
          outputLanguage: legacy,
          spokenLanguages: ['en', 'zh'],
          vocabulary: [],
        }),
      ).toMatchObject({ outputLanguage: region, spokenLanguages: ['en', 'zh'] });
    }
    for (const code of ['auto', 'en-GB', 'zh-TW', 'zh-HK', 'fr-CH']) {
      expect(
        MY_PREFERENCES_SCHEMA.parse({ ...DEFAULT_MY_PREFERENCES, outputLanguage: code })
          .outputLanguage,
      ).toBe(code);
    }
  });

  it('[speech.provider-id-excludes-auto] provider id 拒绝保留字 auto', () => {
    expect(SPEECH_PROVIDER_ID_SCHEMA.safeParse('soniox').success).toBe(true);
    expect(SPEECH_PROVIDER_ID_SCHEMA.safeParse('auto').success).toBe(false);
  });

  it('[preferences.spoken-languages-deduplicated] 说话语言保留首次顺序并去重', () => {
    expect(SPOKEN_LANGUAGES_SCHEMA.parse(['ja', 'en', 'ja'])).toEqual(['ja', 'en']);
  });

  it('指令按 trim 后校验并输出 trim 值', () => {
    const parsed = COMMAND_REQUEST_SCHEMA.parse({
      body: {
        requestId: 'semantic-probe',
        text: '正文',
        instruction: '  更简洁  ',
        vocabulary: [],
      },
    });

    expect(parsed.body.instruction).toBe('更简洁');
  });

  it('语言标签、隐私 URL 与非空终稿的 regex/URL/refine 语义都执行', () => {
    for (const tag of ['en', 'zh-CN', 'zh-Hant']) {
      expect(LANGUAGE_TAG_SCHEMA.safeParse(tag).success, tag).toBe(true);
    }
    for (const tag of ['auto', 'e', 'zh-Hant-TW', 'ZH-cn', 'zh_CN']) {
      expect(LANGUAGE_TAG_SCHEMA.safeParse(tag).success, tag).toBe(false);
    }

    const provider = {
      id: 'soniox',
      displayName: 'Soniox',
      processingRegion: '美国',
      dataRegion: 'us',
      audioRetention: '根据策略',
      trainingUse: '不用于训练',
      privacyPolicyUrl: 'https://example.com/privacy',
      autoEligible: true,
    } as const;

    expect(SPEECH_PROVIDER_DIRECTORY_ITEM_SCHEMA.safeParse(provider).success).toBe(true);
    expect(
      SPEECH_PROVIDER_DIRECTORY_ITEM_SCHEMA.safeParse({
        ...provider,
        privacyPolicyUrl: 'not a url',
      }).success,
    ).toBe(false);

    const refined = {
      type: 'refined',
      detectedLanguage: 'zh',
      wordCount: 1,
      quality: 'formatted',
    } as const;

    expect(SPEECH_FLOW_REFINED_SCHEMA.safeParse({ ...refined, refinedText: '正文' }).success).toBe(
      true,
    );
    expect(SPEECH_FLOW_REFINED_SCHEMA.safeParse({ ...refined, refinedText: '  \n ' }).success).toBe(
      false,
    );
  });
});

it('[admin.timing-finite] 调用诊断只接受有限非负耗时，兼容没有诊断的旧样本', () => {
  const call = {
    phase: 'tail',
    revision: 2,
    tier: 'full',
    attempt: 1,
    model: 'test',
    startMs: 0,
    endMs: 600,
    inputTokens: null,
    outputTokens: null,
    cacheReadInputTokens: null,
    cacheWriteInputTokens: null,
    outcome: 'completed',
  };

  expect(ADMIN_TIMING_CALL_SCHEMA.parse(call)).toEqual(call);
  expect(ADMIN_TIMING_CALL_SCHEMA.parse({ ...call, outcome: 'cancelled' }).outcome).toBe(
    'cancelled',
  );
  expect(ADMIN_TIMING_CALL_SCHEMA.parse({ ...call, outcome: 'timeout' }).outcome).toBe('timeout');
  const diagnostics = { durationMs: 600, providerLatencyMs: 500, sdkRetryDelayMs: 0 };

  expect(ADMIN_TIMING_CALL_SCHEMA.parse({ ...call, diagnostics }).diagnostics).toEqual(diagnostics);
  for (const field of ['durationMs', 'providerLatencyMs', 'sdkRetryDelayMs']) {
    for (const value of [NaN, Infinity, -Infinity, -1]) {
      expect(
        ADMIN_TIMING_CALL_SCHEMA.safeParse({
          ...call,
          diagnostics: { ...diagnostics, [field]: value },
        }).success,
      ).toBe(false);
    }
  }
});

it('[command.writing-empty-source] 只有显式 writing 接受空素材', () => {
  const body = { requestId: 'writing-test', text: '', instruction: '写一条消息', vocabulary: [] };

  expect(COMMAND_REQUEST_SCHEMA.safeParse({ body }).success).toBe(false);
  expect(
    COMMAND_REQUEST_SCHEMA.safeParse({ body: { ...body, semantics: 'writing' } }).success,
  ).toBe(true);
});

it('[preferences.translation-target-explicit] 翻译目标拒绝 auto，旧通用码转地区', () => {
  expect(TRANSLATION_LANGUAGE_SCHEMA.safeParse('auto').success).toBe(false);
  expect(TRANSLATION_LANGUAGE_SCHEMA.parse('en')).toBe('en-US');
});
it('[preferences.translation-targets-deduplicated] 常用目标去重并保留首次顺序，超过三项拒绝', () => {
  expect(TRANSLATION_LANGUAGES_SCHEMA.parse(['ja', 'en-US', 'ja'])).toEqual(['ja', 'en-US']);
  expect(TRANSLATION_LANGUAGES_SCHEMA.safeParse(['ja', 'de', 'zh-CN', 'en-US']).success).toBe(
    false,
  );
});
