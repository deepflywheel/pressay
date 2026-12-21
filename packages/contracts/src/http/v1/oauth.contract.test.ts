import { expect, it } from 'vitest';
import { SESSION_GRANT_BODY_SCHEMA } from './auth.contract.js';
import {
  LEGAL_ACCEPTANCE_SCHEMA,
  GOOGLE_CALLBACK_QUERY_SCHEMA,
  GOOGLE_START_BODY_SCHEMA,
  LEGAL_VERSION,
  PRIVACY_VERSION,
} from './oauth.contract.js';
it('保留旧的邮箱授权，拒绝不完整的 Google 证明', () => {
  expect(
    SESSION_GRANT_BODY_SCHEMA.safeParse({
      grantType: 'email_otp',
      challengeToken: 'old',
      emailOtpCode: '123456',
    }).success,
  ).toBe(true);
  expect(
    SESSION_GRANT_BODY_SCHEMA.safeParse({ grantType: 'google_oauth', ticket: 't'.repeat(43) })
      .success,
  ).toBe(false);
  expect(
    GOOGLE_START_BODY_SCHEMA.safeParse({
      client: 'mobile',
      returnUrl: 'https://pressay.ai/en/login/',
      codeChallenge: 'c'.repeat(43),
      flowId: 'f'.repeat(43),
      legalAcceptance: {
        termsVersion: LEGAL_VERSION,
        privacyVersion: LEGAL_VERSION,
        locale: 'en-US',
      },
    }).success,
  ).toBe(false);
});

it('接受 Google 授权响应发行者，拒绝非官方发行者', () => {
  const query = {
    state: 's'.repeat(43),
    code: '4/test-code',
    scope: 'email https://www.googleapis.com/auth/userinfo.email openid',
    authuser: '0',
    prompt: 'consent',
  };

  expect(GOOGLE_CALLBACK_QUERY_SCHEMA.safeParse(query).success).toBe(true);
  expect(
    GOOGLE_CALLBACK_QUERY_SCHEMA.safeParse({ ...query, iss: 'https://accounts.google.com' })
      .success,
  ).toBe(true);
  for (const iss of ['https://evil.example', 'https://accounts.google.com.evil.example', '']) {
    expect(GOOGLE_CALLBACK_QUERY_SCHEMA.safeParse({ ...query, iss }).success).toBe(false);
  }

  expect(GOOGLE_CALLBACK_QUERY_SCHEMA.safeParse({ ...query, unexpected: 'value' }).success).toBe(
    false,
  );
});

it('法律版本接受当前和已支持的遗留证据，但拒绝未知版本', () => {
  expect(LEGAL_VERSION).toBe('2026-11-05');
  expect(PRIVACY_VERSION).toBe('2026-12-22');
  for (const version of ['2026-11-05', '2026-11-02', '2026-09-17']) {
    const input = { termsVersion: version, privacyVersion: version, locale: 'en-US' };
    expect(LEGAL_ACCEPTANCE_SCHEMA.parse(input)).toEqual(input);
    expect(
      SESSION_GRANT_BODY_SCHEMA.safeParse({
        grantType: 'email_otp',
        challengeToken: 'fixture',
        emailOtpCode: '123456',
        legalAcceptance: input,
      }).success,
    ).toBe(true);
  }
  const current = { termsVersion: LEGAL_VERSION, privacyVersion: PRIVACY_VERSION, locale: 'en-US' };

  expect(LEGAL_ACCEPTANCE_SCHEMA.parse(current)).toEqual(current);
  expect(
    LEGAL_ACCEPTANCE_SCHEMA.safeParse({ ...current, privacyVersion: '2026-11-17' }).success,
  ).toBe(true);
  expect(
    LEGAL_ACCEPTANCE_SCHEMA.safeParse({ ...current, termsVersion: PRIVACY_VERSION }).success,
  ).toBe(false);
  for (const version of ['2026-01-01', '2099-01-01', '']) {
    expect(
      LEGAL_ACCEPTANCE_SCHEMA.safeParse({
        termsVersion: version,
        privacyVersion: version,
        locale: 'en-US',
      }).success,
    ).toBe(false);
  }
});

it('更新写后学词披露后，旧客户端仍能提交原版同意记录且版本保持不变', () => {
  const previous = {
    termsVersion: LEGAL_VERSION,
    privacyVersion: '2026-12-16',
    locale: 'zh-TW',
  };
  expect(LEGAL_ACCEPTANCE_SCHEMA.parse(previous)).toEqual(previous);
});

it('保留已发布的 2026-11-09 隐私同意版本', () => {
  expect(
    LEGAL_ACCEPTANCE_SCHEMA.safeParse({
      termsVersion: LEGAL_VERSION,
      privacyVersion: '2026-11-09',
      locale: 'en-US',
    }).success,
  ).toBe(true);
});
