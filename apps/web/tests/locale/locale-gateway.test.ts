import { describe, expect, it } from 'vitest';

import {
  inlineScripts,
  rootNotFoundScripts,
  runAsVisitor,
} from '../../scripts/check-locale-routing.mjs';
import { UNPREFIXED_PAGE_PATHS } from '../../src/lib/site-pages';
import { readBuild } from '../support/site';

/**
 * Visible behavior of the language gateway:
 * Execute the inline script of the build product in a isolated context, and assert where it actually goes, rather than just checking if the string exists.
 * The executor and jump check scripts share one copy (scripts/check-locale-routing.mjs).
 */

interface Visit {
  readonly url: string;
  readonly saved?: string | null;
  readonly languages?: readonly string[];
  readonly referrer?: string;
}

function visit(
  scripts: readonly string[],
  { url, saved = null, languages = ['en-US'], referrer = '' }: Visit,
): string | null {
  return runAsVisitor(scripts, url, { languages, saved, referrer });
}

const gateway = (path: string) =>
  inlineScripts(readBuild(path === '' ? 'index.html' : `${path}index.html`));

describe('根网关', () => {
  it('偏好优先，其次浏览器语言；不转交查询串与锚点', () => {
    const scripts = gateway('');

    expect(
      visit(scripts, { url: 'https://pressay.ai/', saved: 'zh-hant', languages: ['en-US'] }),
    ).toBe('/zh-hant/');
    expect(visit(scripts, { url: 'https://pressay.ai/', languages: ['zh-CN'] })).toBe('/zh-hans/');
    expect(visit(scripts, { url: 'https://pressay.ai/', languages: ['zh-HK'] })).toBe('/zh-hant/');
    expect(visit(scripts, { url: 'https://pressay.ai/', saved: 'fr', languages: ['en-GB'] })).toBe(
      '/en/',
    );
    expect(
      visit(scripts, {
        url: 'https://pressay.ai/?utm_source=x&token=secret#top',
        languages: ['zh-CN'],
      }),
    ).toBe('/zh-hans/');
  });
});

describe('无前缀同页网关', () => {
  it('每个内容页的无前缀地址都按访客语言跳到本语言的同一页', () => {
    for (const path of UNPREFIXED_PAGE_PATHS) {
      const scripts = gateway(`${path}/`);
      expect(
        visit(scripts, { url: `https://pressay.ai/${path}/`, languages: ['zh-CN'] }),
        path,
      ).toBe(`/zh-hans/${path}/`);
      expect(
        visit(scripts, { url: `https://pressay.ai/${path}/`, languages: ['en-US'] }),
        path,
      ).toBe(`/en/${path}/`);
      expect(
        visit(scripts, {
          url: `https://pressay.ai/${path}/`,
          saved: 'zh-hant',
          languages: ['zh-CN'],
        }),
        path,
      ).toBe(`/zh-hant/${path}/`);
    }
  });

  it('原查询串与锚点整串保留，移除旧来源传递字段', () => {
    const login = gateway('login/');

    expect(
      visit(login, {
        url: 'https://pressay.ai/login/?next=%2Fzh-hans%2Fclaim-pro%2F',
        languages: ['zh-CN'],
      }),
    ).toBe('/zh-hans/login/?next=%2Fzh-hans%2Fclaim-pro%2F');
    const privacy = gateway('privacy/');

    expect(
      visit(privacy, {
        url: 'https://pressay.ai/privacy/?utm_source=mail#retention',
        languages: ['zh-TW'],
      }),
    ).toBe('/zh-hant/privacy/?utm_source=mail#retention');
    expect(
      visit(privacy, {
        url: 'https://pressay.ai/privacy/',
        languages: ['zh-CN'],
        referrer: 'https://news.example/a?b=1',
      }),
    ).toBe('/zh-hans/privacy/');
    expect(
      visit(login, {
        url: 'https://pressay.ai/login/?next=%2Fen%2F&__pressay_referrer=external#data',
        languages: ['en-US'],
      }),
    ).toBe('/en/login/?next=%2Fen%2F#data');
    expect(
      visit(privacy, {
        url: 'https://pressay.ai/privacy/',
        languages: ['zh-CN'],
        referrer: 'https://pressay.ai/en/',
      }),
    ).toBe('/zh-hans/privacy/');
  });

  it('没有脚本时列出这一页的三语入口，并声明 noindex', () => {
    const html = readBuild('privacy/index.html');
    for (const prefix of ['en', 'zh-hans', 'zh-hant'])
      expect(html).toContain(`href="/${prefix}/privacy/"`);

    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toContain('rel="canonical"');
  });
});

describe('根 404', () => {
  it('无前缀未知路径按访客语言换到本语言的同一路径', () => {
    const scripts = rootNotFoundScripts(readBuild('404.html'));

    expect(
      visit(scripts, { url: 'https://pressay.ai/no-such-page?x=1#y', languages: ['zh-CN'] }),
    ).toBe('/zh-hans/no-such-page?x=1#y');
    expect(
      visit(scripts, {
        url: 'https://pressay.ai/help/old-article/',
        saved: 'en',
        languages: ['zh-CN'],
      }),
    ).toBe('/en/help/old-article/');
  });

  it('已带前缀、机器路径、iOS 通用链接与带扩展名的文件不跳，不会自己绕圈', () => {
    const scripts = rootNotFoundScripts(readBuild('404.html'));
    for (const url of [
      'https://pressay.ai/zh-hans/no-such-page/',
      'https://pressay.ai/en',
      'https://pressay.ai/api/v1/unknown',
      'https://pressay.ai/releases/desktop/macos/missing.dmg',
      'https://pressay.ai/downloads/nothing',
      'https://pressay.ai/keyboard/resume',
      'https://pressay.ai/.well-known/unknown',
      'https://pressay.ai/missing-image.png',
    ]) {
      expect(visit(scripts, { url, languages: ['zh-CN'] }), url).toBeNull();
    }
  });
});
