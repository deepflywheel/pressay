import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { LOCALES, pageHtml, read } from '../support/site';

describe('产品更新', () => {
  it('三语都把 1.5 放在当前版本且只列三条用户变化', () => {
    const footer = read('src/components/footer.astro');

    expect(footer).toContain("localizedPath('/updates/', locale)");

    for (const { prefix } of LOCALES) {
      const html = pageHtml(prefix, 'updates');
      expect(html, `${prefix} 缺 1.5 当前版本`).toContain('v1.5<');
      expect(html, `${prefix} 缺下载入口`).toContain(`href="/${prefix}/download/"`);
      const main = new JSDOM(html).window.document.querySelector('main')!;
      expect(main.querySelector('.page-hero')).toBeNull();
      expect(main.querySelector('.scene-backdrop')).toBeNull();
      expect(main.querySelector('h1')?.classList.contains('sr-only')).toBe(true);
      // 2026-11-23: All summaries have been removed. The card now only contains a title and three changes; no other text layers are present.
      expect(main.querySelector('article p'), `${prefix} 更新卡不设摘要`).toBeNull();
      expect(main.querySelector('section article')?.getAttribute('data-release-version')).toBe(
        '1.5',
      );
      const current = html.split('<article')[1]?.split('</article>')[0] ?? '';
      expect(current).toContain('data-release-version="1.5"');
      expect(current.match(/<li\b/gu), `${prefix} 1.5 应恰好三条`).toHaveLength(3);
      expect(
        current.match(/data-release-check/gu),
        `${prefix} 每条变化前都是 20px 圆圈勾`,
      ).toHaveLength(3);
      expect(current, `${prefix} 条目符号不用文字勾`).not.toContain('✓');
      // Version number is a line of meta-information, the title no longer repeats the brand name as "Pressay 1.5".
      const headings = [...main.querySelectorAll('article h2, article h3')].map(
        (node) => node.textContent?.trim() ?? '',
      );
      expect(headings.length, `${prefix} 每条更新都要有标题`).toBeGreaterThan(0);
      expect(
        headings.some((text) => /^Pressay\s+v?\d/u.test(text)),
        `${prefix} 版本标题不再带 Pressay 版本前缀`,
      ).toBe(false);
    }
  });
});
