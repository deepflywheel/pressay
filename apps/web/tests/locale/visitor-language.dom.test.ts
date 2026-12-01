// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { visitorSitePrefix } from '../../src/lib/site-locale';

describe('访客语言前缀', () => {
  // The gateway injects the same function with source code strings, and the coverage does not show that execution. Here, we directly test the production function.
  const prefixes = ['en', 'zh-hans', 'zh-hant'];
  const fromTag = (tag: string) => `tag:${tag}`;
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('本地保存的有效偏好优先，无效偏好落到浏览器首选语言', () => {
    localStorage.setItem('pressay.site-locale', 'zh-hant');

    expect(visitorSitePrefix('pressay.site-locale', prefixes, fromTag)).toBe('zh-hant');
    localStorage.setItem('pressay.site-locale', 'fr');
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW', 'en']);

    expect(visitorSitePrefix('pressay.site-locale', prefixes, fromTag)).toBe('tag:zh-TW');
  });

  it('存储不可用时按浏览器语言，连浏览器语言都没有时按英文', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([]);
    const language = vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN');

    expect(visitorSitePrefix('pressay.site-locale', prefixes, fromTag)).toBe('tag:zh-CN');
    language.mockReturnValue('');

    expect(visitorSitePrefix('pressay.site-locale', prefixes, fromTag)).toBe('tag:en');
  });
});
