import { describe, expect, it } from 'vitest';

import { formatList } from './list-format.localized';

/**
 * The language you speak was connected with Chinese commas across all interface languages. English users see it as...
 * 「English, Chinese」. The separator and the connecting word for the last item are language-specific and can only be determined by the locale.
 */
describe('列表连接', () => {
  it('分隔符与末项连接词随界面语言变化', () => {
    const languages = ['English', '中文', '日本語'];

    expect(formatList('en-US', languages)).toBe('English, 中文, and 日本語');
    expect(formatList('zh-CN', languages)).toBe('English、中文和日本語');
    expect(formatList('zh-TW', languages)).toBe('English、中文和日本語');
  });

  it('两项用成对连接词，单项与空列表不加任何标点', () => {
    expect(formatList('en-US', ['English', '中文'])).toBe('English and 中文');
    expect(formatList('zh-CN', ['English', '中文'])).toBe('English和中文');
    expect(formatList('en-US', ['English'])).toBe('English');
    expect(formatList('zh-CN', [])).toBe('');
  });

  it('Hermes 缺 Intl.ListFormat 时回退到同一套 CLDR 取值', () => {
    const { ListFormat } = Intl as unknown as { ListFormat?: unknown };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (Intl as any).ListFormat;
    try {
      expect(formatList('en-US', ['a', 'b', 'c'])).toBe('a, b, and c');
      expect(formatList('zh-TW', ['a', 'b', 'c'])).toBe('a、b和c');
      expect(formatList('zh-CN', ['a', 'b'])).toBe('a和b');
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (Intl as any).ListFormat = ListFormat;
    }
  });
});
