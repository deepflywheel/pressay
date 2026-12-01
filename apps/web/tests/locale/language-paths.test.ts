import { describe, expect, it } from 'vitest';
import {
  SITE_PREFIX_RUNTIME_GLOBAL,
  SITE_PREFIX_RUNTIME_SOURCE,
  localeFromPath,
  localeTag,
  localizedPath,
  sitePrefixFromLanguageTag,
} from '../../src/lib/site-locale';

describe('语言路径生产函数', () => {
  it.each([
    ['zha', 'en'],
    ['zh-Hans-HK', 'zh-hans'],
    ['zh-Hant-CN', 'zh-hant'],
    ['yue-Hant-HK', 'zh-hant'],
    ['cmn-Hans', 'zh-hans'],
    ['nan-TW', 'zh-hant'],
    ['hak', 'zh-hans'],
    ['not a language tag', 'en'],
  ] as const)('按 BCP 47 解析 %s 为 %s', (tag, prefix) => {
    expect(sitePrefixFromLanguageTag(tag)).toBe(prefix);
  });

  it('绘制前 runtime 直接嵌入同一生产函数，不维护第二份归一化实现', () => {
    expect(SITE_PREFIX_RUNTIME_SOURCE).toContain(
      `globalThis[${JSON.stringify(SITE_PREFIX_RUNTIME_GLOBAL)}]=`,
    );
    expect(SITE_PREFIX_RUNTIME_SOURCE).toContain('new Intl.Locale(languageTag)');
    expect(SITE_PREFIX_RUNTIME_SOURCE).not.toContain('startsWith');
  });

  it('识别无尾斜杠、带尾斜杠与未知前缀', () => {
    expect(localeFromPath('/en')).toBe('en-US');
    expect(localeFromPath('/en/help/')).toBe('en-US');
    expect(localeFromPath('/zh-hant')).toBe('zh-TW');
    expect(localeFromPath('/zh-hant/help/')).toBe('zh-TW');
    expect(localeFromPath('/zh-hans/help/')).toBe('zh-CN');
    expect(localeFromPath('/unknown')).toBe('zh-CN');
  });

  it('语言标签与本地化路径覆盖三语、首页和已带前缀路径', () => {
    expect(localeTag('zh-CN')).toBe('zh-CN');
    expect(localeTag('en-US')).toBe('en-US');
    expect(localeTag('zh-TW')).toBe('zh-Hant-TW');
    expect(localizedPath('/', 'en-US')).toBe('/en/');
    expect(localizedPath('/zh-hans/help/', 'en-US')).toBe('/en/help/');
    expect(localizedPath('/en/help/', 'zh-TW')).toBe('/zh-hant/help/');
    expect(localizedPath('/zh-hant', 'zh-CN')).toBe('/zh-hans/');
  });
});
