import { CONTACT } from '../../src/content/contact';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { pick } from '../../src/content/locale-copy';
import { LOCALES, pageHtml, readBuild } from '../support/site';

describe('pressay-rf-2026-11-05-contact：独立联系页', () => {
  it('三语页脚进入联系页，产品与公司介绍、邮件入口和搜索元信息均可直接读取', () => {
    for (const { locale, prefix } of LOCALES) {
      const doc = new JSDOM(pageHtml(prefix, 'contact')).window.document;
      const main = doc.querySelector('main')!;
      expect(main.querySelector('h1')?.textContent).toBe(pick(locale, CONTACT.heading));
      expect(main.textContent).toContain(pick(locale, CONTACT.body));
      expect(main.querySelector('a[href="mailto:support@deepflywheel.com"]')?.textContent).toBe(
        'support@deepflywheel.com',
      );
      expect(
        main.querySelector('a[href="https://deepflywheel.com"]')?.getAttribute('rel'),
      ).toContain('noreferrer');
      expect(main.querySelectorAll('form, input, textarea')).toHaveLength(0);
      expect(doc.querySelector('footer a[href="/' + prefix + '/contact/"]')?.textContent).toBe(
        pick(locale, CONTACT.heading),
      );
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
        `https://pressay.ai/${prefix}/contact/`,
      );
      expect(doc.querySelectorAll('link[rel="alternate"][hreflang]')).toHaveLength(4);
      expect(readBuild('sitemap-0.xml')).toContain(`https://pressay.ai/${prefix}/contact/`);
    }
    const gateway = new JSDOM(readBuild('contact/index.html')).window.document;

    expect(gateway.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain(
      'noindex',
    );
    expect(readBuild('llms.txt')).toContain('https://pressay.ai/en/contact/');
  });
});
