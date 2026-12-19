import { existsSync } from 'node:fs';
import path from 'node:path';

import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { HEADER } from '../../src/content/chrome';
import {
  LOCALE_MENU_ORDER,
  LOCALE_NATIVE_NAMES,
  PREFIXES,
  SITE_LOCALES,
} from '../../src/lib/site-locale';
import { PAGE_SLUGS, localizedHomePaths, localizedPagePaths } from '../../src/lib/site-pages';
import {
  ALL_PAGES,
  LOCALES,
  headingSkeleton,
  islandProps,
  pageHtml,
  pagePath,
  read,
  readBuild,
  distDir,
  webRoot,
} from '../support/site';

/**
 * Three-language routing, metadata, and structure reconciliation.
 *
 * The missing pages in the static site language won't cause the build to fail: generating `/zh-hant/help/` fewer times just means one folder is missing.
 * Therefore, for the fact that "three languages are required," assert statements should be read as `dist/**` and looped through `SITE_LOCALES`.
 */
describe('三语路由与元信息', () => {
  it('三语 × 全部 slug 的静态路径由 site-pages 派生', () => {
    // The list of paths is only available in `lib/site-pages.ts` (both `getStaticPaths` and this test are derived from it).
    // The test no longer requires copying a copy of the slug array—copying one just provides a way to avoid triggering an alert without actually causing a page failure.
    const pagePaths = localizedPagePaths();

    expect(pagePaths).toHaveLength(SITE_LOCALES.length * PAGE_SLUGS.length);
    expect(localizedHomePaths()).toHaveLength(SITE_LOCALES.length);
    for (const locale of SITE_LOCALES) {
      const slugs = pagePaths
        .filter((entry) => entry.props.locale === locale)
        .map((entry) => entry.params.slug);
      expect(slugs, `${locale} 的 slug 集合与全集不符`).toEqual([...PAGE_SLUGS]);
      expect(
        pagePaths
          .filter((entry) => entry.props.locale === locale)
          .every((entry) => entry.params.locale === PREFIXES[locale]),
      ).toBe(true);
    }
  });

  it('三语构建产物声明当前语言、canonical 与完整 hreflang 集合', () => {
    const langTag = { 'zh-CN': 'zh-CN', 'en-US': 'en-US', 'zh-TW': 'zh-Hant-TW' } as const;
    for (const { locale, prefix } of LOCALES) {
      for (const slug of ALL_PAGES) {
        const html = pageHtml(prefix, slug);
        const where = pagePath(prefix, slug);
        const { window } = new JSDOM(html);
        try {
          const { document } = window;
          const suffix = slug ? `${slug}/` : '';
          expect(document.documentElement.lang, `${where}: html lang`).toBe(langTag[locale]);
          const canonicals = Array.from(
            document.head.querySelectorAll('link[rel="canonical"]'),
            (link) => link.getAttribute('href'),
          );
          expect(canonicals, `${where}: canonical`).toEqual([
            `https://pressay.ai/${prefix}/${suffix}`,
          ]);
          const alternates = Array.from(
            document.head.querySelectorAll('link[rel="alternate"][hreflang]'),
            (link) => `${link.getAttribute('hreflang')} ${link.getAttribute('href')}`,
          );
          expect(alternates.sort(), `${where}: hreflang 及对应页面`).toEqual([
            `en https://pressay.ai/en/${suffix}`,
            'x-default https://pressay.ai/',
            `zh-Hans https://pressay.ai/zh-hans/${suffix}`,
            `zh-Hant https://pressay.ai/zh-hant/${suffix}`,
          ]);
        } finally {
          window.close();
        }
      }
    }
  });

  /**
   * Structural reconciliation: The text skeleton of the same slug in three languages must be completely identical.
   *
   * This is designed to prevent the recurrence of the "Help Center Simplified 24 Questions, English-French 10 Questions" scenario.
   * The reason why that split remained stable for so long is that nothing was comparing the amount of content in the three languages.
   * Three pages have been successfully built, each with 200 items. The two missing categories of problems can only be identified by manual comparison of individual items.
   * h2/h3 quantities correspond to the amount of content, and the set of anchor ids corresponds to the linked structure. Only when both are equal can it be considered a trilinguistic isomorphism.
   */
  it('三语同一 slug 的 h2/h3 数量与锚点 id 集合完全相等', () => {
    const mismatches: string[] = [];
    for (const slug of ALL_PAGES) {
      const skeletons = LOCALES.map(({ prefix }) => ({
        prefix,
        ...headingSkeleton(pageHtml(prefix, slug)),
      }));
      const shapes = new Set(
        skeletons.map(
          (item) => `h2=${String(item.h2)} h3=${String(item.h3)} ids=[${item.ids.join(',')}]`,
        ),
      );
      if (shapes.size > 1) {
        mismatches.push(
          `${slug || '(首页)'}：${skeletons.map((item) => `${item.prefix} h2=${String(item.h2)} h3=${String(item.h3)} ids=[${item.ids.join(',')}]`).join(' | ')}`,
        );
      }
      // If the skeleton is all zero, it indicates that the method of taking `<main>` has failed. The reconciliation will degenerate into a false green light where "three zeros are equal".
      if (
        slug === 'login' ||
        slug === 'login-complete' ||
        slug === 'desktop-login' ||
        slug === 'claim-pro' ||
        slug === 'subscribe' ||
        slug === 'billing-subscription' ||
        slug === 'refund'
      ) {
        for (const { prefix } of LOCALES) {
          const html = pageHtml(prefix, slug);
          expect(html.match(/<h1\b/gu)).toHaveLength(1);
          expect(html).toContain(
            slug === 'login'
              ? 'data-email-form'
              : slug === 'login-complete'
                ? 'data-completion-open'
                : slug === 'desktop-login'
                  ? 'data-desktop-login'
                  : slug === 'claim-pro'
                    ? 'data-claim-message'
                    : slug === 'refund'
                      ? 'pressay@deepflywheel.com'
                      : 'data-billing-page',
          );
        }
        continue; // The static initial state of the single-screen page or account page contains only the main title, with the account content displayed after session verification.
      }
      if (skeletons.every((item) => item.h2 === 0 && item.h3 === 0))
        mismatches.push(`${slug || '(首页)'}：三语都没有 h2/h3，骨架提取可能已失效`);
    }

    expect(mismatches).toEqual([]);
  });

  // The site is a pure static build, and 404 errors cannot be resolved at runtime by changing the language path.
  // Only product-level assertions can prove that the 404 languages have indeed been built and that the languages are correct.
  // Root 404: No prefix for the unknown path; the simplified version only serves as a fallback, without establishing historical text semantics.
  it('构建产物包含三种语言各自的 404 页面与根 404', () => {
    const cases: readonly [string, string, string][] = [
      ['404.html', 'zh-CN', '未找到此页面'],
      ['zh-hans/404/index.html', 'zh-CN', '未找到此页面'],
      ['en/404/index.html', 'en-US', 'Page not found'],
      ['zh-hant/404/index.html', 'zh-Hant-TW', '找不到此頁面'],
    ];
    for (const [file, lang, heading] of cases) {
      const html = readBuild(file);
      const { window } = new JSDOM(html);
      try {
        expect(window.document.documentElement.lang, file).toBe(lang);
        expect(
          window.document.querySelector('meta[name="robots"]')?.getAttribute('content'),
          file,
        ).toContain('noindex');
        expect(window.document.body.hasAttribute('data-count-website-view'), file).toBe(false);
        const homeLinks = window.document.querySelectorAll('main noscript nav a');
        expect(
          Array.from(homeLinks, (link) => link.getAttribute('href')),
          file,
        ).toEqual(['/en/', '/zh-hans/', '/zh-hant/']);
      } finally {
        window.close();
      }
      expect(html, file).toContain(heading);
    }
  });

  // Company-level web-routing: treats all languages equally, with the root path as the single language gateway.
  it('语言网关在绘制前按偏好与浏览器语言跳转，x-default 指向网关', () => {
    expect(read('src/pages/index.astro')).toContain('<LocaleGateway />');
    const gateway = read('src/components/locale-gateway.astro');
    // "Preference → Browser Language" exists only once: The root gateway, the same-page gateway, and the root 404 share visitorSitePrefix with site-locale.
    const lib = read('src/lib/site-locale.ts');

    expect(lib).toContain('localStorage.getItem(storageKey)');
    expect(lib).toContain('navigator.languages');
    expect(gateway).toContain('VISITOR_PREFIX_RUNTIME_SOURCE');
    expect(gateway).toContain('location.replace');
    expect(gateway).toContain('hreflang="x-default" href="https://pressay.ai/"');
    const base = read('src/layouts/base.astro');

    expect(base).toContain("new URL('/', site)");
  });

  // The preference value is the URL prefix: the gateway directly concatenates the path, without maintaining the BCP 47 → prefix mapping table; PREFIXES is the only fact.
  it('网关偏好键值为 URL 前缀，直接拼路径而无映射表', () => {
    const gateway = read('src/components/locale-gateway.astro');

    expect(gateway).toContain('LOCALE_STORAGE_KEY');
    expect(gateway).toContain('SITE_PREFIXES');
    expect(gateway).toContain('SITE_PREFIX_RUNTIME_SOURCE');
    expect(gateway).toContain('location.replace(`/${target}/${path}${search}`)');
    expect(gateway).not.toContain("'zh-CN': '/zh-hans/'");
    expect(gateway).not.toContain("'pressay.site-locale'");
    const lib = read('src/lib/site-locale.ts');

    expect(lib).toContain('prefixes.includes(saved)');
    expect(lib).toContain("export const LOCALE_STORAGE_KEY = 'pressay.site-locale'");
    expect(PREFIXES).toEqual({ 'zh-CN': 'zh-hans', 'en-US': 'en', 'zh-TW': 'zh-hant' });
    expect(readBuild('index.html')).toContain('const storageKey = "pressay.site-locale";');
    expect(readBuild('index.html')).toContain('const prefixes = ["zh-hans","en","zh-hant"];');
  });

  // Prefer to write the file name after reaching the language page, without clicking on the page itself; only write the arrival mark with a menu when arriving.
  // The gateway normalization function is not written, resulting in the 'follow system' state persisting.
  it('语言页到达后按页面前缀落盘，点击不写', () => {
    const picker = read('src/components/language-picker.astro');

    expect(picker).not.toContain('localStorage.setItem');
    expect(picker).not.toContain('data-set-locale');
    const base = read('src/layouts/base.astro');

    expect(base).toContain('localStorage.setItem(storageKey, prefix)');
    expect(base).toContain('location.hash === choiceHash');
    expect(base).toContain('prefix: PREFIXES[locale]');
    // Each page in each language must have its own prefix, rather than inheriting from a common prefix for all languages.
    for (const { prefix } of LOCALES) {
      for (const slug of ALL_PAGES) {
        const html = pageHtml(prefix, slug);
        const where = pagePath(prefix, slug);
        expect(html, `${where}: 落盘前缀`).toContain(`const prefix = "${prefix}";`);
        expect(html, `${where}: 偏好键`).toContain('const storageKey = "pressay.site-locale";');
        expect(html, `${where}: 到达标记`).toContain('const choiceHash = "#lang";');
      }
    }
  });

  // Menu first item "Follow System": The three language strings are formatted according to the interface language format. Selecting it will delete the key and return to the gateway; explicit items are written in that language itself and in a fixed order.
  it('语言菜单首位是「跟随系统」，选它删除偏好键并回到网关', () => {
    const picker = read('src/components/language-picker.astro');
    expect(HEADER.followSystem).toEqual({
      'en-US': 'Follow system ({value})',
      'zh-CN': '跟随系统（{value}）',
      'zh-TW': '跟隨系統（{value}）',
    });
    expect(picker).toContain('HEADER.followSystem');
    expect(picker).toContain('LOCALE_MENU_ORDER.map');
    // The menu itself is the HeroUI Dropdown interactive island: the first "follow system" returns to the gateway and deletes the preference key (behavior is covered by the language-menu.dom test case per component).
    const menuSource = read('src/react/language-menu.tsx');

    expect(menuSource).toMatch(/id="follow-system"\s+href="\/"/u);
    expect(menuSource).toContain('data-follow-system');
    expect(menuSource).toContain('localStorage.removeItem(storageKey)');
    expect(read('src/lib/site-locale.ts')).toContain(
      "LOCALE_MENU_ORDER: readonly SiteLocale[] = ['en-US', 'zh-CN', 'zh-TW']",
    );

    // The three-language products all send the "follow system" copy, page language placeholders, and explicit items with arrival markers in a fixed order to the menu.
    for (const { locale, prefix } of LOCALES) {
      const props = islandProps(pageHtml(prefix, ''), 'language-menu');
      expect(props.followSystemTemplate, `${prefix} 跟随系统文案`).toBe(
        HEADER.followSystem[locale],
      );
      // During the build phase, the browser language is unknown, so the page language is used as a placeholder (replaced by the browser language after the menu is loaded).
      expect(props.pageLanguageName, `${prefix} 跟随系统占位不是本页语言`).toBe(
        LOCALE_NATIVE_NAMES[locale],
      );
      const items = props.items as { href: string; lang: string; name: string }[];
      expect(
        items.map((item) => item.name),
        `${prefix} 菜单顺序不是 English → 简体中文 → 繁體中文`,
      ).toEqual(LOCALE_MENU_ORDER.map((item) => LOCALE_NATIVE_NAMES[item]));
      // Explicit items are always marked with a arrival marker; otherwise, clicking will not result in a persistence.
      expect(
        items.map((item) => item.href),
        `${prefix} 菜单缺到达标记`,
      ).toEqual(LOCALE_MENU_ORDER.map((item) => `/${PREFIXES[item]}/#lang`));
    }
  });

  // First log-in: The locale for the challenge only determines the email language; the website does not have a Bearer option, so the account locale is not specified (see localized-login-page.astro note).
  it('登录不把页面语言写进账户偏好，但把页面语言带进验证码邮件', () => {
    const login = [
      read('src/components/localized-login-page.astro'),
      read('src/react/login-flow.tsx'),
    ].join('\n');

    expect(login).not.toContain("/v1/me/preferences'");
    expect(login).not.toContain('UPDATE_MY_PREFERENCES');
    expect(login).not.toContain('localStorage');
    expect(login).toContain('const address = normalizeEmail(email);');
    expect(login).toContain('JSON.stringify({ email: address, locale })');
    // The three language login pages each pass their own locale to the login process (which then passes it to the challenge), rather than a fixed value for the entire site.
    for (const { locale, prefix } of LOCALES) {
      expect(
        islandProps(pageHtml(prefix, 'login'), 'login-flow').locale,
        `${prefix} 登录页 locale 不对`,
      ).toBe(locale);
    }
  });

  it('iOS 商店可用性死脚本已删除且产物无引用', () => {
    expect(existsSync(path.join(webRoot, 'public/scripts/ios-store-availability.js'))).toBe(false);
    expect(existsSync(path.join(distDir, 'scripts'))).toBe(false);
    for (const { prefix } of LOCALES) {
      expect(pageHtml(prefix, 'download'), prefix).not.toContain('ios-store-availability');
    }
  });

  it('语言切换保持当前未加前缀的页面路径', () => {
    const picker = read('src/components/language-picker.astro');

    expect(picker).toContain('localizedPath(pathname, item)');
    // On any content page in any language, all three toggle links must be activated on the same slug.
    for (const { prefix } of LOCALES) {
      for (const slug of PAGE_SLUGS) {
        const hrefs = (
          islandProps(pageHtml(prefix, slug), 'language-menu').items as { href: string }[]
        ).map((item) => item.href);
        for (const target of SITE_LOCALES) {
          expect(hrefs, `${prefix}/${slug} 切到 ${target} 时丢了路径`).toContain(
            `/${PREFIXES[target]}/${slug}/#lang`,
          );
        }
      }
    }
  });
});
