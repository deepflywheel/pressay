import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { SEO_ENTITY, entityLocale } from '../../src/lib/seo';
import { LOCALES, pageHtml } from '../support/site';

describe('页脚', () => {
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

  it('照 heroui.pro 只有一行居中链接与一行版权：不分列、不放品牌与口号，旧定位句也不回来', () => {
    for (const { locale, prefix } of LOCALES) {
      const document = new JSDOM(pageHtml(prefix, 'help')).window.document;
      const footer = document.querySelector('footer')!;
      expect(footer.querySelectorAll('ul'), `${prefix} 页脚应只有一行链接`).toHaveLength(1);
      expect(footer.querySelectorAll('svg, img'), `${prefix} 页脚不应再放品牌`).toHaveLength(0);
      expect(footer.textContent, `${prefix} 页脚不应再放口号`).not.toContain(
        SEO_ENTITY.tagline[entityLocale(locale)],
      );
      expect(footer.textContent, `${prefix} 页脚仍有旧定位句`).not.toMatch(
        /写遍每个|寫遍每個|in every app\./u,
      );
      expect(footer.querySelector('p')?.textContent, `${prefix} 版权行`).toMatch(
        /^© \d{4} Pressay$/u,
      );
      for (const link of footer.querySelectorAll('a')) {
        expect(link.className, `${prefix} 页脚链接取 12px foreground 的 HeroUI Link`).toMatch(
          /\blink\b.*\btext-xs\b.*\btext-foreground\b/u,
        );
      }
    }
  });

  it('安全与隐私四项排在最前，Cookie 政策是第四项，页脚没有设置按钮', () => {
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
