import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const POLYFILL = readFileSync(path.join(__dirname, '../../harmony/js-polyfills/intl.js'), 'utf8');

interface IntlSubset {
  DateTimeFormat: new (
    locale?: string | string[],
    options?: Record<string, unknown>,
  ) => { format(date?: Date): string; resolvedOptions(): { locale: string } };
  NumberFormat: new (
    locale?: string,
    options?: Record<string, unknown>,
  ) => { format(value: number): string };
  getCanonicalLocales(locales?: string | string[]): string[];
  Segmenter?: unknown;
  ListFormat?: unknown;
}

/**
 * Loads the polyfill in an isolated context without Intl; optionally simulates the system locale reported by the
 * HarmonyOS native runtime.
 */
function loadIntl(systemLocale?: string): IntlSubset {
  const sandbox: Record<string, unknown> = { Intl: undefined };
  sandbox.globalThis = sandbox;
  if (systemLocale)
    sandbox.__turboModuleProxy = (name: string) =>
      name === 'PressayMobileRuntime' ? { getConstants: () => ({ systemLocale }) } : null;
  runInNewContext(`delete globalThis.Intl;\n${POLYFILL}`, sandbox);
  return sandbox.Intl as IntlSubset;
}

describe('鸿蒙 Intl 补齐', () => {
  it('默认语言取原生运行时给出的系统语言，并规范大小写', () => {
    expect(new (loadIntl('zh-hans-cn').DateTimeFormat)().resolvedOptions().locale).toBe(
      'zh-Hans-CN',
    );
  });

  it('原生运行时不可用时默认语言为 en-US', () => {
    expect(new (loadIntl().DateTimeFormat)().resolvedOptions().locale).toBe('en-US');
  });

  it('中文按「年月日 时:分」格式化额度恢复时刻', () => {
    const intl = loadIntl();
    const text = new intl.DateTimeFormat('zh-CN', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(2026, 11, 2, 9, 5));
    expect(text).toBe('2026年12月2日 09:05');
  });

  it('英文按「Mon D, YYYY, h:mm AM」格式化额度恢复时刻', () => {
    const intl = loadIntl();
    const text = new intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(2026, 11, 2, 21, 5));
    expect(text).toBe('Dec 2, 2026, 9:05 PM');
  });

  it('getCanonicalLocales 接受合法语言提示、拒绝非法标签（语音语言提示校验依赖它抛错）', () => {
    const intl = loadIntl();
    expect(intl.getCanonicalLocales(['ZH', 'en-us', 'zh'])).toEqual(['zh', 'en-US']);
    // The polyfill runs in a separate vm context whose RangeError constructor differs from this file's: assert
    // on the error name.
    expect(() => intl.getCanonicalLocales('not a tag')).toThrow(
      expect.objectContaining({ name: 'RangeError' }),
    );
  });

  it('NumberFormat 按最大小数位截断并加千分位', () => {
    const intl = loadIntl();
    expect(new intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(12345.67)).toBe(
      '12,345.7',
    );
    expect(
      new intl.NumberFormat(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(3),
    ).toBe('3.00');
  });

  it('不提供 Segmenter 与 ListFormat，调用方走各自已有的回退路径', () => {
    const intl = loadIntl();
    expect(intl.Segmenter).toBeUndefined();
    expect(intl.ListFormat).toBeUndefined();
  });
});
