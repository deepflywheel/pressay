import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { privateEnvironmentFile } from '../../../../scripts/runtime/private-inputs.mjs';

const turboConfigPath = new URL('../../turbo.json', import.meta.url);
const guide = readFileSync(new URL('../../../../docs/deployment.md', import.meta.url), 'utf8');
const publicEnvironment = (stage: string) =>
  parseEnv(
    readFileSync(new URL(`../../../../env/server/${stage}.env.example`, import.meta.url), 'utf8'),
  );
const privateRoot = process.env.DF_PRESSAY_PRIVATE_ROOT;
const privateEnvironment = (stage: string) => {
  const file = privateEnvironmentFile('server', stage);
  if (!file) throw new Error('Missing server environment input');
  return parseEnv(readFileSync(file, 'utf8'));
};

const officialModelKeys = [
  'PRESSAY_LLM_1_PROVIDER',
  'PRESSAY_LLM_1_MODEL',
  'PRESSAY_LLM_1_REASONING_EFFORT',
  'PRESSAY_LLM_2_PROVIDER',
  'PRESSAY_LLM_2_MODEL',
  'PRESSAY_LLM_2_REASONING_EFFORT',
  'PRESSAY_LLM_3_PROVIDER',
  'PRESSAY_LLM_3_MODEL',
  'PRESSAY_LLM_3_BASE_URL',
  'PRESSAY_LLM_3_API_KEY',
];
const inheritedModelKeys = [
  'PRESSAY_LLM_BOUNDED_MODEL',
  'PRESSAY_LLM_BOUNDED_REASONING_EFFORT',
  'PRESSAY_LLM_FULL_RACE_REASONING_EFFORT',
];
const deprecatedKeys = [
  'DF_LLM_US_API_KEY',
  'DF_LLM_US_BASE_URL',
  'PRESSAY_LLM_US_API_KEY',
  'PRESSAY_LLM_US_BASE_URL',
  'PRESSAY_LLM_FULL_RACE_BAILIAN_PROVIDER',
  'DF_LLM_FULL_RACE_BAILIAN_PROVIDER',
  'PRESSAY_SPEECH_FILE_PROVIDER',
  'DF_SPEECH_FILE_PROVIDER',
  'PRESSAY_SPEECH_FILE_MODEL',
  'DF_SPEECH_FILE_MODEL',
  'PRESSAY_SPEECH_FILE_REGION',
  'DF_SPEECH_FILE_REGION',
];
const reviewKeys = [
  'PRESSAY_STORE_REVIEW_IOS_EMAIL',
  'PRESSAY_STORE_REVIEW_IOS_OTP',
  'PRESSAY_STORE_REVIEW_GOOGLE_PLAY_EMAIL',
  'PRESSAY_STORE_REVIEW_GOOGLE_PLAY_OTP',
  'PRESSAY_STORE_REVIEW_HARMONYOS_EMAIL',
  'PRESSAY_STORE_REVIEW_HARMONYOS_OTP',
];

describe('Pressay Server environment wiring', () => {
  it('keeps local development to defaults and includes current production requirements', () => {
    expect(publicEnvironment('dev')).toEqual({ NODE_ENV: 'development' });
    const production = publicEnvironment('prod');
    expect(production.NODE_ENV).toBe('production');
    expect(Object.keys(production).sort()).toEqual(
      [
        'DATABASE_URL',
        'NODE_ENV',
        'PRESSAY_AUTH_SESSION_SIGNING_KEY',
        'PRESSAY_ASR_1_PROVIDER',
        'PRESSAY_ASR_1_MODEL',
        'PRESSAY_ASR_1_API_KEY',
        'PRESSAY_LLM_1_PROVIDER',
        'PRESSAY_LLM_1_MODEL',
        'PRESSAY_LLM_1_REGION',
        'PRESSAY_MAIL_FROM',
        'PRESSAY_MAIL_PROVIDER',
        'PRESSAY_MAIL_RESEND_API_KEY',
        'PRESSAY_MAIL_DIRECTMAIL_SMTP_HOST',
        'PRESSAY_MAIL_DIRECTMAIL_SMTP_USER',
        'PRESSAY_MAIL_DIRECTMAIL_SMTP_PASSWORD',
      ].sort(),
    );
    const reviewSection = guide.split('## Store review accounts')[1]?.split('\n## ')[0] ?? '';
    for (const key of reviewKeys) expect(reviewSection).toContain(`\`${key}\``);
  });

  it('documents the optional model configuration and omits retired keys from the guide', () => {
    for (const key of [
      'PRESSAY_LLM_1_PROVIDER',
      'PRESSAY_LLM_1_MODEL',
      'PRESSAY_LLM_1_REASONING_EFFORT',
      ...inheritedModelKeys,
    ]) {
      expect(guide).toContain(`\`${key}`);
    }
    for (const key of deprecatedKeys) expect(guide).not.toContain(key);
  });

  if (privateRoot) {
    it.each(['dev', 'prod'])(
      '%s private configuration retains the official model settings',
      (stage) => {
        const keys = Object.keys(privateEnvironment(stage));
        expect(keys).toEqual(expect.arrayContaining(officialModelKeys));
        if (stage === 'dev') {
          expect(keys).toEqual(
            expect.arrayContaining(['PRESSAY_LLM_1_REGION', 'PRESSAY_LLM_2_REGION']),
          );
        }
        for (const key of [...inheritedModelKeys, ...deprecatedKeys])
          expect(keys).not.toContain(key);
      },
    );
  }

  it('passes template and documented optional settings through Turbo without hashing secrets', () => {
    const turboConfig = JSON.parse(readFileSync(turboConfigPath, 'utf8')) as {
      tasks: Record<string, { env?: string[]; passThroughEnv?: string[] } | undefined>;
    };
    const task = turboConfig.tasks.dev;
    const productionKeys = Object.keys(publicEnvironment('prod'));
    const optionalSection = guide.split('## Optional configuration')[1]?.split('\n## ')[0] ?? '';
    const optionalKeys = new Set(optionalSection.match(/\b(?:PRESSAY_[A-Z0-9_]+|HOST|PORT)\b/gu));
    expect(optionalKeys.has('PRESSAY_LLM_FULL_RACE_BAILIAN_API_KEY')).toBe(true);
    expect(optionalKeys.has('PRESSAY_SPEECH_FILE_API_KEY')).toBe(true);

    const privateKeys = privateRoot
      ? Object.keys(privateEnvironment('dev')).filter((key) => !key.startsWith('sops_'))
      : [];
    const patterns = task?.passThroughEnv ?? [];
    const matches = (key: string, negative: boolean) =>
      patterns.some(
        (pattern) =>
          pattern.startsWith('!') === negative &&
          path.matchesGlob(key, negative ? pattern.slice(1) : pattern),
      );
    const forwarded = (key: string) => matches(key, false) && !matches(key, true);
    for (const key of [
      ...productionKeys,
      ...optionalKeys,
      ...privateKeys,
      ...reviewKeys,
      'PRESSAY_LLM_37_API_KEY',
      'DF_LLM_137_MODEL',
    ]) {
      expect(forwarded(key), key).toBe(true);
    }
    expect(task?.env).toBeUndefined();
    for (const key of deprecatedKeys) expect(forwarded(key), key).toBe(false);
  });
});
