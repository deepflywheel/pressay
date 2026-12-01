import { describe, expect, it } from 'vitest';

import { dominantScript } from '../../src/modules/writing/language-integrity.js';

const SCRIPT_SAMPLES = [
  ['han', '中文内容完整表达'],
  ['hiragana', 'あいうえおかきくけこ'],
  ['katakana', 'アイウエオカキクケコ'],
  ['hangul', '가나다라마바사아'],
  ['arabic', 'العربيةلغةواضحة'],
  ['cyrillic', 'русскийтекст'],
  ['devanagari', 'हिन्दीभाषापाठ'],
  ['bengali', 'বাংলাভাষারপাঠ'],
  ['gurmukhi', 'ਪੰਜਾਬੀਭਾਸ਼ਾਪਾਠ'],
  ['gujarati', 'ગુજરાતીભાષાલખાણ'],
  ['kannada', 'ಕನ್ನಡಭಾಷಾಪಠ್ಯ'],
  ['malayalam', 'മലയാളഭാഷാപാഠം'],
  ['tamil', 'தமிழ்மொழிஉரை'],
  ['telugu', 'తెలుగుభాషపాఠం'],
  ['thai', 'ภาษาไทยข้อความ'],
  ['hebrew', 'עבריתטקסטברור'],
  ['greek', 'ελληνικόκείμενο'],
  ['latin', 'EnglishLatinText'],
] as const;

describe('指令模式主文字系统识别', () => {
  it.each(SCRIPT_SAMPLES)('识别 %s 文字系统', (script, sample) => {
    const source = sample.repeat(3);

    expect(dominantScript(source)).toBe(script);
  });

  it('少于四个脚本字符不武断判定主文字系统', () => {
    expect(dominantScript('中文啊')).toBeNull();
    expect(dominantScript('中文内容')).toBe('han');
  });

  it('主导判定精确守住 45% 份额与 1.25 倍领先边界', () => {
    expect(dominantScript(`${'中'.repeat(9)}${'a'.repeat(7)}${'α'.repeat(4)}`)).toBe('han');
    expect(dominantScript(`${'中'.repeat(8)}${'a'.repeat(6)}${'α'.repeat(4)}`)).toBeNull();
    expect(dominantScript(`${'中'.repeat(5)}${'a'.repeat(4)}`)).toBe('han');
    expect(dominantScript(`${'中'.repeat(4)}${'a'.repeat(4)}`)).toBeNull();
  });
});
