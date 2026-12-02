import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const turboConfigPath = fileURLToPath(new URL('../../turbo.json', import.meta.url));
const environmentPath = (stage: string) =>
  process.env.DF_PRESSAY_PRIVATE_ROOT
    ? path.join(process.env.DF_PRESSAY_PRIVATE_ROOT, 'env', 'server', `${stage}.private.env`)
    : fileURLToPath(new URL(`../../../../env/server/${stage}.env.example`, import.meta.url));

describe('Pressay Server dev environment wiring', () => {
  it.each(['dev', 'prod'])('%s 主模型推理与 full 竞速配置必须随环境交付', (stage) => {
    const keys = readFileSync(environmentPath(stage), 'utf8')
      .split(/\r?\n/u)
      .map((line) => line.match(/^([A-Z][A-Z0-9_]*)=/u)?.[1]);

    expect(keys).toEqual(
      expect.arrayContaining([
        'PRESSAY_LLM_MODEL',
        'PRESSAY_LLM_BOUNDED_MODEL',
        'PRESSAY_LLM_REASONING_EFFORT',
        'PRESSAY_LLM_BOUNDED_REASONING_EFFORT',
        'PRESSAY_LLM_FULL_RACE_MODEL',
        'PRESSAY_LLM_FULL_RACE_REASONING_EFFORT',
        'PRESSAY_LLM_FULL_RACE_BAILIAN_MODEL',
        'PRESSAY_LLM_FULL_RACE_BAILIAN_PROVIDER',
        'PRESSAY_LLM_FULL_RACE_BAILIAN_BASE_URL',
      ]),
    );
    for (const deprecatedKey of [
      'DF_LLM_US_API_KEY',
      'DF_LLM_US_BASE_URL',
      'PRESSAY_LLM_US_API_KEY',
      'PRESSAY_LLM_US_BASE_URL',
    ]) {
      expect(keys).not.toContain(deprecatedKey);
    }
  });

  it('所有仓库开发环境键通过 Turbo 传递，不哈希秘密', () => {
    const turboConfig = JSON.parse(readFileSync(turboConfigPath, 'utf8')) as {
      tasks: Record<string, { env?: string[]; passThroughEnv?: string[] } | undefined>;
    };
    const task = turboConfig.tasks.dev;
    const environmentKeys = readFileSync(environmentPath('dev'), 'utf8')
      .split(/\r?\n/u)
      .map((line) => line.match(/^([A-Z][A-Z0-9_]*)=/u)?.[1])
      .filter((key): key is string => Boolean(key))
      .sort();

    expect(task?.passThroughEnv).toEqual(expect.arrayContaining(environmentKeys));
    expect(task?.passThroughEnv).toEqual(
      expect.arrayContaining(['PRESSAY_SPEECH_SONIOX_API_KEY', 'PRESSAY_MAIL_RESEND_API_KEY']),
    );
    expect(task?.env).toBeUndefined();
  });
});
