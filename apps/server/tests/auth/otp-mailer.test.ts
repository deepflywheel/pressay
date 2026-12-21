import { createHash } from 'node:crypto';
import { lightColors } from '../../src/integrations/email/discord-colors.generated.js';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { DISPLAY_LOCALE_SCHEMA } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

import {
  OTP_EMAIL_COLORS,
  otpEmailTemplate,
  renderOtpEmailContent,
} from '../../src/integrations/email/otp-mailer.js';

/**
 * Use the criterion shared by the entire product for reconciling simplicity and placeholders (scripts/localization/chinese-script.mjs).
 * Not inline word list: The inline blacklist only checks in one direction and may misreport common words like "need" and "first" as traditional Chinese characters.
 */
const chineseScript = (await import(
  pathToFileURL(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../../scripts/localization/chinese-script.mjs',
    ),
  ).href
)) as {
  auditCatalogs(catalogs: Record<string, Record<string, string>>): string[];
  placeholdersIn(text: string): string[];
};

const LOCALES = DISPLAY_LOCALE_SCHEMA.options;
const FIELDS = ['subject', 'heading', 'body', 'security', 'help'] as const;

describe('验证码邮件文案目录', () => {
  describe.each(['login', 'delete_account', undefined] as const)('邮件用途 %s', (purpose) => {
    it('三语目录 key、占位符与字形纯度对齐', () => {
      // The table is composed of three identical forms, which are checked item by item: missing fields, empty text content, different forms for placeholders, mixed simplified and traditional Chinese characters.
      // Fail explicitly if Traditional Chinese contains simplified characters or English contains Chinese characters.
      expect(
        chineseScript.auditCatalogs(
          Object.fromEntries(LOCALES.map((locale) => [locale, otpEmailTemplate(locale, purpose)])),
        ),
      ).toEqual([]);
    });

    it.each(LOCALES)('%s 渲染出的五个字段全非空且插值已落位', (locale) => {
      const content = renderOtpEmailContent('123456', locale, 10, purpose);
      const template = otpEmailTemplate(locale, purpose);

      for (const field of FIELDS) {
        expect(template[field].trim(), field).not.toBe('');
        // The placeholders declared in the template must be filled in completely; any omission will only result in the user receiving the literal {ttlMinutes}.
        const filled = field === 'subject' ? content.subject : content.text;
        for (const placeholder of chineseScript.placeholdersIn(template[field])) {
          expect(filled, `${field}:${placeholder}`).not.toContain(`{${placeholder}}`);
        }
      }

      expect(content.subject).toContain('123456');
      expect(content.text).toContain('123456');
      expect(content.html).toContain('123456');
      expect(content.text).toContain('10');
      // All five fields must be included in both the text and HTML; missing one means "the copy was written but not rendered," which is harder to detect than a lack of copy.
      for (const field of ['heading', 'body', 'security', 'help'] as const) {
        const expected = renderedField(template[field]);
        expect(content.text, field).toContain(expected);
        expect(content.html, field).toContain(expected);
      }
      // Brand boundary: Product emails should not include the company name or support email address.
      expect(content.text).not.toContain('DeepFlywheel');
      expect(content.text).not.toMatch(/[\w.+-]+@deepflywheel\.com/iu);
    });
  });

  it.each([
    ['en-US', 'en-US'],
    ['zh-CN', 'zh-CN'],
    ['zh-TW', 'zh-Hant-TW'],
  ] as const)('%s 的 <html lang> 声明为 %s', (locale, tag) => {
    // For traditional Chinese text, it is necessary to include the character encoding "Hant". When only "zh-TW" is used, some email clients may render the traditional Chinese text in simplified font styles.
    expect(renderOtpEmailContent('123456', locale, 10).html).toContain(`<html lang="${tag}">`);
  });

  it.each(LOCALES)(
    '%s 验证码邮件内嵌 W1.6 且不远程加载图片，禁图和纯文本时保留产品名',
    (locale) => {
      const { html, text } = renderOtpEmailContent('123456', locale, 10);
      const images = [...html.matchAll(/<img\b[^>]*>/gu)];

      expect(images).toHaveLength(1);
      const tag = images[0]![0];
      expect(tag).toContain('alt="Pressay"');
      expect(tag).toContain('width="123" height="27"');
      const encoded = tag.match(/src="data:image\/png;base64,([A-Za-z0-9+/=]+)"/u)?.[1];
      const png = Buffer.from(encoded ?? '', 'base64');
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([328, 72]);
      expect(tag).not.toMatch(/https?:\/\/|srcset=/iu);
      expect(text).toContain('Pressay');
      expect(text).not.toContain('data:image');
    },
  );

  it('邮件内联色值与 HeroUI Discord 浅色预设一致', () => {
    const html = renderOtpEmailContent('123456', 'zh-CN', 10).html;

    for (const name of Object.keys(OTP_EMAIL_COLORS) as Array<keyof typeof OTP_EMAIL_COLORS>) {
      expect(OTP_EMAIL_COLORS[name]).toBe(lightColors[name]);
    }
    expect(html).toContain(`background:${lightColors.background}`);
    expect(html).toContain(`background:${lightColors.surface}`);
    expect(html).toContain(`background:${lightColors.default}`);
    expect(html).toContain(`color:${lightColors.foreground}`);
    expect(html).toContain(`color:${lightColors.muted}`);
    expect(html).toContain(`border-top:1px solid ${lightColors.border}`);
    // Only the values registered above should be used: the old paper ink red color value, the translucent ink color, and the color values of words not in the registration form shall not remain.
    const literals = new Set(
      [...html.matchAll(/#[0-9a-f]{6}\b/giu)].map((match) => match[0].toLowerCase()),
    );

    expect([...literals].sort()).toEqual(Object.values(OTP_EMAIL_COLORS).sort());
    expect(html).not.toMatch(/rgba?\(/iu);
    expect(html).not.toMatch(/#(?:F6F4EE|FDFCF8|EDEAE2|17161C|B7332B)/iu);
  });

  /** The placeholders in the template are replaced with the values of the test cases, making it easier to render the assertion results word for word. */
  function renderedField(template: string): string {
    return template.replace('{code}', '123456').replace('{ttlMinutes}', '10');
  }
});

// Captured from the 1.6.0 renderer. The mail service compares the complete payload on retry.
it.each([
  ['en-US', '99cb3fb2bfa4203e7b70f9092b96546bb6252d112adeed7f3f4059931744e9dc'],
  ['zh-CN', '4cf6e3453506c81717d18162513bd0940dfee09b9643f2f3327abe3220a60803'],
  ['zh-TW', '0f2f8bae30dca839c54ac7732184ea7fd0405b046bc13a12960a7471f194dfd2'],
] as const)('接管 1.6.0 在途验证码任务保持 %s 全部邮件内容不变', (locale, expected) => {
  const content = renderOtpEmailContent('123456', locale, 10, 'legacy');
  expect(createHash('sha256').update(JSON.stringify(content)).digest('hex')).toBe(expected);
});
