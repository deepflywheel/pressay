import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { LOCALES, pageHtml, read } from '../support/site';

describe('产品更新', () => {
  it('本地默认构建的三语更新页置顶 1.8、保留 1.7 且每个版本展示三条变化', () => {
    const footer = read('src/components/footer.astro');

    expect(footer).toContain("localizedPath('/updates/', locale)");

    const currentTitles = {
      'zh-CN': '全新 Pressay，从开口到写入更顺手',
      'zh-TW': '全新 Pressay，從開口到輸入更順手',
      'en-US': 'A fresh look for Pressay, from speech to text',
    };
    const previousTitles = {
      'zh-CN': '说得更自然，写得更贴切',
      'zh-TW': '說得更自然，寫得更貼切',
      'en-US': 'Speak naturally. Write in your own voice.',
    };
    for (const { prefix, locale } of LOCALES) {
      const html = pageHtml(prefix, 'updates');
      expect(html, `${prefix} 缺 1.8 当前版本`).toContain('v1.8<');
      expect(html, `${prefix} 缺下载入口`).toContain(`href="/${prefix}/download/"`);
      const main = new JSDOM(html).window.document.querySelector('main')!;
      expect(main.querySelector('h1')?.textContent?.trim()).toBe(
        main.ownerDocument.title.split(' — ')[0],
      );
      expect(main.querySelector('.scene-backdrop')).toBeNull();
      expect(main.querySelector('h1')?.classList.contains('sr-only')).toBe(false);
      const articles = [...main.querySelectorAll('section ol > li > article')];
      expect(articles).toHaveLength(18);
      expect(main.querySelectorAll('.card')).toHaveLength(1);
      expect(articles[0]?.querySelector('.card time')?.getAttribute('datetime')).toBe('2026-12-21');
      expect(articles[0]?.getAttribute('data-release-version')).toBe('1.8');
      expect(articles[0]?.querySelector('h3')?.textContent?.trim()).toBe(currentTitles[locale]);
      expect(articles[1]?.getAttribute('data-release-version')).toBe('1.7');
      expect(articles[1]?.querySelector('time')?.dateTime).toBe('2026-12-17');
      expect(articles[1]?.querySelector('h3')?.textContent?.trim()).toBe(previousTitles[locale]);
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
