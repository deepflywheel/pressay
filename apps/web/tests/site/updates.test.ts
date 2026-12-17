import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { LOCALES, pageHtml, read } from '../support/site';

describe('产品更新', () => {
  it('shows 1.7 first with three changes per release in every locale', () => {
    const footer = read('src/components/footer.astro');

    expect(footer).toContain("localizedPath('/updates/', locale)");

    for (const { prefix } of LOCALES) {
      const html = pageHtml(prefix, 'updates');
      expect(html, `${prefix} missing current release 1.7`).toContain('v1.7<');
      expect(html, `${prefix} 缺下载入口`).toContain(`href="/${prefix}/download/"`);
      const main = new JSDOM(html).window.document.querySelector('main')!;
      expect(main.querySelector('h1')?.textContent?.trim()).toBe(
        main.ownerDocument.title.split(' — ')[0],
      );
      expect(main.querySelector('.scene-backdrop')).toBeNull();
      expect(main.querySelector('h1')?.classList.contains('sr-only')).toBe(false);
      const articles = [...main.querySelectorAll('section ol > li > article')];
      expect(articles).toHaveLength(17);
      expect(main.querySelectorAll('.card')).toHaveLength(1);
      expect(articles[0]?.querySelector('.card time')?.getAttribute('datetime')).toBe('2026-12-17');
      expect(articles[0]?.getAttribute('data-release-version')).toBe('1.7');
      expect(main.querySelectorAll('article a')).toHaveLength(1);
      expect(articles[0]?.querySelector('a')?.getAttribute('href')).toBe(
        '/' + prefix + '/download/',
      );
      expect(main.querySelector('article p, [data-release-check]')).toBeNull();
      const dates = articles.map((article) => {
        const date = article.querySelector('time')!.dateTime;
        expect(article.closest('section')?.querySelector('h2')?.textContent).toBe(date.slice(0, 4));
        expect(article.querySelectorAll('ul > li')).toHaveLength(3);
        expect(article.querySelector('h3')?.id).toBe(article.getAttribute('aria-labelledby'));
        return date;
      });
      expect(dates).toEqual([...dates].sort().reverse());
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
