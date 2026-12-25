import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLocalizationMessages } from '../../scripts/localization/localization-prompt.mjs';
import baseline from '../fixtures/localization-prompt-baseline.json';

describe('本地化 Prompt', () => {
  it('模型调用入口没有绕过已登记 Prompt', () => {
    const scripts = join(import.meta.dirname, '../../scripts');
    const callSites = readdirSync(scripts, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(?:[cm]?[jt]s|tsx)$/u.test(file))
      .filter((file) => {
        const source = readFileSync(join(scripts, file), 'utf8');
        return /(?:\/chat\/completions|\.generate\(|completeRefinePrompt\()/u.test(source);
      })
      .sort();

    expect(callSites).toEqual([join('localization', 'generate-localizations.mjs')]);
  });

  it('本地化实际发送消息与本地化固定回归基线逐字一致', () => {
    const batch = ['开始录音', '翻译目标'];

    expect(buildLocalizationMessages(batch)).toEqual([
      { role: 'system', content: baseline.system },
      { role: 'user', content: JSON.stringify(batch) },
    ]);
    expect(baseline.userPayload).toBe('JSON.stringify(batch)');
  });
});
