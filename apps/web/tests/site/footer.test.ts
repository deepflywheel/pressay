import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { FOOTER_GROUPS, SOURCE_CODE_URL } from '../../src/content/chrome';
import { HOME_FOOTER } from '../../src/content/home-footer';
import { SEO_ENTITY, entityLocale } from '../../src/lib/seo';
import { LOCALE_NATIVE_NAMES } from '../../src/lib/site-locale';
import { LOCALES, pageHtml } from '../support/site';

describe('页脚', () => {
  it('三语首页页脚展示完整字标和定位，四组链接、版权与语言选择均独立可用', () => {
    for (const { prefix, locale } of LOCALES) {
      const home = new JSDOM(pageHtml(prefix, '')).window.document;
      const footer = home.querySelector('footer')!;
      expect(footer.querySelector('.footer-brand svg[aria-label="Pressay"]')).not.toBeNull();
      expect(footer.querySelector('.footer-brand p')?.textContent).toBe(
        HOME_FOOTER.description[locale],
      );
      expect(footer.querySelector('.footer-baseline p')?.textContent).toMatch(/^© \d{4} Pressay$/u);
      expect(
        home.querySelector('header [data-language-trigger], footer a[href="#top"]'),
      ).toBeNull();
      expect(footer.querySelectorAll('button')).toHaveLength(1);
      expect(footer.querySelectorAll('astro-island')).toHaveLength(1);
      expect(footer.querySelector('.footer-baseline [data-language-trigger]')?.textContent).toBe(
        LOCALE_NATIVE_NAMES[locale],
      );
      const groups = [...footer.querySelectorAll('section')];
      expect(groups.map((group) => group.querySelector('h2')?.textContent)).toEqual(
        [FOOTER_GROUPS.product, HOME_FOOTER.open, FOOTER_GROUPS.support, FOOTER_GROUPS.legal].map(
          (heading) => heading[locale],
        ),
      );
      const paths = (slugs: string[]) => slugs.map((slug) => `/${prefix}/${slug}/`);
      const destinations = groups.map((group) =>
        [...group.querySelectorAll('li a')].map((link) => link.getAttribute('href')),
      );
      expect(destinations).toEqual([
        paths(['download', 'pricing', 'updates']),
        [
          SOURCE_CODE_URL,
          `${SOURCE_CODE_URL}/blob/main/docs/architecture.md#voice-and-data-flow`,
          `${SOURCE_CODE_URL}/blob/main/apps/docs/src/content/docs/${prefix}/self-hosting.md`,
        ],
        paths(['help', 'trust', 'contact']),
        paths(['privacy', 'terms', 'cookies', 'refund']),
      ]);
      const external = [...footer.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]')];
      expect(external.map((link) => link.href)).toEqual(destinations[1]);
      for (const link of external) {
        expect(link.relList.contains('noopener')).toBe(true);
        expect(link.relList.contains('noreferrer')).toBe(true);
        expect(link.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      }
    }
  });

  it('英文页脚使用句首大写，政策入口与目标页标题一致', () => {
    const document = new JSDOM(pageHtml('en', 'help')).window.document;

    expect(
      [...document.querySelectorAll('footer a')].map((link) => link.textContent?.trim()),
    ).toEqual([
      'Data security',
      'Privacy policy',
      'Terms',
      'Cookie policy',
      'Refund policy',
      'Download',
      'Pricing',
      'Help center',
      "What's new",
      'Contact us',
    ]);
    for (const [slug, title] of [
      ['cookies', 'Cookie policy'],
      ['refund', 'Refund policy'],
    ]) {
      const page = new JSDOM(pageHtml('en', slug)).window.document;
      expect(page.querySelector('h1')?.textContent?.trim()).toBe(title);
      expect(page.title).toBe(`${title} — Pressay`);
    }
  });

  it('三语内页页脚仍显示完整字标、四组导航与版权，不重复首页口号', () => {
    for (const { locale, prefix } of LOCALES) {
      const document = new JSDOM(pageHtml(prefix, 'help')).window.document;
      const footer = document.querySelector('footer')!;
      const groups = [...footer.querySelectorAll('section')];
      expect(groups.map((group) => group.querySelector('h2')?.textContent)).toEqual(
        [
          FOOTER_GROUPS.privacy,
          FOOTER_GROUPS.legal,
          FOOTER_GROUPS.product,
          FOOTER_GROUPS.support,
        ].map((heading) => heading[locale]),
      );
      expect(footer.querySelectorAll('ul')).toHaveLength(4);
      expect(groups.map((group) => group.querySelectorAll('ul li a').length)).toEqual([2, 3, 2, 3]);
      expect(
        footer.querySelectorAll('svg[aria-label="Pressay"]'),
        `${prefix} 页脚品牌`,
      ).toHaveLength(1);
      expect(footer.textContent, `${prefix} 页脚不应再放口号`).not.toContain(
        SEO_ENTITY.tagline[entityLocale(locale)],
      );
      expect(footer.textContent, `${prefix} 页脚仍有旧定位句`).not.toMatch(
        /写遍每个|寫遍每個|in every app\./u,
      );
      expect(footer.querySelector('.footer-baseline [data-language-trigger]')?.textContent).toBe(
        LOCALE_NATIVE_NAMES[locale],
      );
      expect(footer.querySelector('.footer-baseline p')?.textContent, `${prefix} 版权行`).toMatch(
        /^© \d{4} Pressay$/u,
      );
      for (const link of footer.querySelectorAll('a')) {
        expect(link.className, `${prefix} 页脚链接取 14px foreground 的 HeroUI Link`).toMatch(
          /\blink\b.*\btext-sm\b.*\btext-foreground\b/u,
        );
      }
    }
  });

  it('安全与隐私四项排在最前，Cookie 政策是第四项，页脚没有分析偏好入口', () => {
    for (const { prefix } of LOCALES) {
      const document = new JSDOM(pageHtml(prefix, 'help')).window.document;
      expect(document.querySelector('footer li a')?.textContent?.trim()).toBe(
        { 'zh-hans': '数据安全', en: 'Data security', 'zh-hant': '資料安全' }[prefix],
      );
      const hrefs = [...document.querySelectorAll('footer li a')].map((link) =>
        link.getAttribute('href'),
      );
      expect(hrefs.slice(0, 4), `${prefix} 安全与隐私不在最前`).toEqual([
        `/${prefix}/trust/`,
        `/${prefix}/privacy/`,
        `/${prefix}/terms/`,
        `/${prefix}/cookies/`,
      ]);
      expect(
        [...document.querySelectorAll('footer li')]
          .slice(0, 4)
          .every((item) => item.hasAttribute('data-footer-security')),
      ).toBe(true);
      expect(hrefs.slice(4), `${prefix} 其余链接`).toEqual([
        `/${prefix}/refund/`,
        `/${prefix}/download/`,
        `/${prefix}/pricing/`,
        `/${prefix}/help/`,
        `/${prefix}/updates/`,
        `/${prefix}/contact/`,
      ]);
      expect(
        document.querySelectorAll('footer [data-analytics-manage]'),
        `${prefix} 页脚不应有分析偏好入口`,
      ).toHaveLength(0);
    }
  });
});
