import { describe, expect, it } from 'vitest';

import { localizedLanguageName } from './language-display';

describe('语言名称本地化', () => {
  it('中文界面不混入英文或日文自称', () => {
    expect(localizedLanguageName('zh-CN', 'en')).toMatch(/\u82f1/u);
    expect(localizedLanguageName('zh-CN', 'ja')).toMatch(/\u65e5/u);
  });

  it('英文界面显示英文语言名', () => {
    expect(localizedLanguageName('en-US', 'zh')).toBe('Chinese');
  });

  it('不依赖 Hermes 缺失的 Intl.DisplayNames', () => {
    expect(localizedLanguageName('zh-CN', 'haw')).toContain('夏威夷');
    expect(localizedLanguageName('zh-TW', 'en-US')).toContain('英文');
  });

  it('语言显示保留同一语言的不同地区变体', () => {
    expect(localizedLanguageName('zh-CN', 'zh-TW')).toContain('台湾');
    expect(localizedLanguageName('en-US', 'pt-BR')).toContain('Brazil');
  });
});
