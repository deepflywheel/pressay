import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { LOCALES, distHtmlFiles, pageHtml, readAbs, relToSrc } from '../support/site';

describe('链接下划线', () => {
  it('常驻下划线只属于 Typography.Prose 长正文；登录同意、下载说明、帮助脚注、就绪页重试等句中链接取 HeroUI Link 默认', () => {
    let inline = 0;
    let prose = 0;
    for (const file of distHtmlFiles()) {
      const document = new JSDOM(readAbs(file)).window.document;
      prose += document.querySelectorAll('.typography-prose a').length;
      for (const link of document.querySelectorAll<HTMLAnchorElement>('a.link')) {
        if (link.closest('.typography-prose')) continue;
        inline += 1;
        expect(
          link.classList.contains('underline'),
          `${relToSrc(file)} ${link.getAttribute('href')} 常驻下划线`,
        ).toBe(false);
      }
    }
    // Both types of links exist in reality: the criterion does not hold for an empty set.
    expect(inline).toBeGreaterThan(0);
    expect(prose).toBeGreaterThan(0);
    for (const { prefix } of LOCALES) {
      for (const [slug, selector] of [
        ['login', '[data-methods] p a'],
        ['help', 'main a[href$="/data-controls/"]'],
        ['download/ready', '.install-ready-retry a'],
      ] as const) {
        const document = new JSDOM(pageHtml(prefix, slug as never)).window.document;
        const links = [...document.querySelectorAll<HTMLAnchorElement>(selector)];
        expect(links.length, `${prefix}/${slug} 缺 ${selector}`).toBeGreaterThan(0);
        for (const link of links)
          expect(link.className, `${prefix}/${slug}`).toMatch(/^link\b(?!.*\bunderline\b)/u);
      }
    }
  });
});
