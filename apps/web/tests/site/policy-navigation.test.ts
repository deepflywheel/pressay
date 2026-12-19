import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { LEGAL_UPDATED } from '../../src/content/legal';
import { pick } from '../../src/content/locale-copy';
import { REFUND_INTRO, REFUND_SECTIONS } from '../../src/content/refund';
import { LOCALES, pageHtml } from '../support/site';

const policies = ['privacy', 'data-controls', 'terms', 'cookies', 'refund'] as const;

for (const { locale, prefix } of LOCALES) {
  describe(`${prefix} 条款与数据管理`, () => {
    it('政策导航保留当前语言和发布日期，目录逐项指向完整章节', () => {
      const paths = policies.map((slug) => `/${prefix}/${slug}/`);
      for (const slug of policies) {
        const doc = new JSDOM(pageHtml(prefix, slug)).window.document;
        const links = [...doc.querySelectorAll('.policy-switch a')];
        expect(links.map((link) => link.getAttribute('href'))).toEqual(paths);
        expect(
          links
            .filter((link) => link.getAttribute('aria-current') === 'page')
            .map((link) => link.getAttribute('href')),
        ).toEqual([`/${prefix}/${slug}/`]);
        expect(doc.querySelector('.reading-date time')?.getAttribute('datetime')).toBe(
          slug === 'refund' ? '2026-11-02' : LEGAL_UPDATED[slug],
        );
        const chapters = [...doc.querySelectorAll('.reading-body h2')];
        expect(chapters.length).toBeGreaterThan(0);
        expect(
          [...doc.querySelectorAll('.reading-index a')].map((link) => link.getAttribute('href')),
        ).toEqual(chapters.map((chapter) => '#' + chapter.id));
        expect(
          [...doc.querySelectorAll('.policy-support a')].map((link) => link.getAttribute('href')),
        ).toEqual([`/${prefix}/help/`, `/${prefix}/contact/`]);
        if (slug === 'refund') {
          expect(
            doc.querySelector('.reading-body a[href="mailto:pressay@deepflywheel.com"]')
              ?.textContent,
          ).toBe('pressay@deepflywheel.com');
          expect([...doc.querySelectorAll('.reading-body p')].map((el) => el.textContent)).toEqual([
            pick(locale, REFUND_INTRO),
            ...REFUND_SECTIONS.map(({ body }) => pick(locale, body)),
          ]);
        }
      }
    });
    it('数据安全页的三个管理入口分别定位到数据控制中对应的说明', () => {
      const trust = new JSDOM(pageHtml(prefix, 'trust')).window.document;
      const controls = new JSDOM(pageHtml(prefix, 'data-controls')).window.document;
      const ids = ['history-and-dictionary', 'dictionary-learning', 'account-deletion'];
      expect(
        [...trust.querySelectorAll('.trust-controls a')].map((link) => link.getAttribute('href')),
      ).toEqual(ids.map((id) => `/${prefix}/data-controls/#${id}`));
      for (const id of ids) expect(controls.getElementById(id)?.tagName).toBe('H3');
    });
  });
}
