import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { HELP_CATEGORIES, HELP_FOOTNOTE, HELP_META } from '../../src/content/help';
import { pick } from '../../src/content/locale-copy';
import { LOCALES, mainOf, pageHtml, read, renders } from '../support/site';

/**
 * Help Center: Every entry must contain real content.
 *
 * This page is the area where the three-language split is the most severe: before the revision, the simplified version used `pages/zh-hans/help.astro` handwritten documents.
 * In the English-Fanyang dynamic routing, there are `en ? [...] : [...]` items. Therefore, in simplified Chinese, there are 24 questions in 6 categories, and in English-Fanyang, there are 10 questions in 4 categories.
 * The two categories of "Common Issues" and "Contact Support" do not exist at all in the English-Chinese version—and the original guard here only had the simplified version.
 * It was the only one without any missing content, so everything went smoothly.
 *
 * The guard is currently reading the language-independent entry skeleton (`HELP_CATEGORIES`), and will verify the trilingual output once more.
 */
const helpDoc = read('src/components/help-doc.astro');

describe('帮助中心', () => {
  it('帮助是文档式长页：无手风琴、全部内容默认可见、目录锚点直达', () => {
    // Shared styles reserve space for the sticky header, including for links opened directly.
    expect(helpDoc).toContain('<ReadingIndex');
    expect(read('src/styles/reading.css')).toMatch(/\.reading-index\s*\{[^}]*position: sticky/u);
    expect(read('src/styles/global.css')).toContain('scroll-margin-top: var(--site-anchor-offset)');
    expect(helpDoc).not.toContain('<details');
    expect(read('src/components/help-page.astro')).toContain('help-doc.astro');

    for (const { prefix } of LOCALES) {
      const html = pageHtml(prefix, 'help');
      // The language menu at the header is set to 'details', so we will only refer to the main text.
      expect(mainOf(html), `${prefix} 帮助页出现手风琴`).not.toContain('<details');
      // The directory anchor point and partition ID have the same value, so inserting a category will not cause the old anchor point to shift.
      for (const category of HELP_CATEGORIES) {
        expect(html, `${prefix} 帮助页缺目录锚点 #${category.id}`).toContain(
          `href="#${category.id}"`,
        );
        expect(html, `${prefix} 帮助页缺分区 ${category.id}`).toContain(`id="${category.id}"`);
      }
    }
  });

  it('每个分区都带真实问答，不存在只有标题的死区', () => {
    expect(HELP_CATEGORIES.length).toBeGreaterThanOrEqual(5);
    const empty = HELP_CATEGORIES.filter((category) => category.entries.length === 0).map(
      (category) => category.id,
    );

    expect(empty, '存在没有问答的空分类').toEqual([]);
  });

  it('三语的分类与问答条目数完全相同，且逐条真的渲染出来', () => {
    // The entry skeleton is language-independent, so the issue of "English-Foreign Language minority" must be made a product-level verifiable failure.
    const totalEntries = HELP_CATEGORIES.reduce(
      (sum, category) => sum + category.entries.length,
      0,
    );
    for (const { locale, prefix } of LOCALES) {
      const html = pageHtml(prefix, 'help');
      expect(html, `${prefix} 帮助页标题不对`).toContain(pick(locale, HELP_META.heading));

      let rendered = 0;
      for (const category of HELP_CATEGORIES) {
        expect(
          renders(html, pick(locale, category.title)),
          `${prefix} 帮助页缺分类：${category.id}`,
        ).toBe(true);
        expect(
          renders(html, pick(locale, category.description)),
          `${prefix} 帮助页缺分类说明：${category.id}`,
        ).toBe(true);
        for (const entry of category.entries) {
          expect(
            renders(html, pick(locale, entry.question)),
            `${prefix} 帮助页缺问题：${entry.id}`,
          ).toBe(true);
          expect(html, `${prefix} 帮助问题没有可分享的锚点 ${entry.id}`).toContain(
            `id="${entry.id}"`,
          );
          expect(html, `${prefix} 帮助问题标题未链接至 ${entry.id}`).toContain(
            `href="#${entry.id}"`,
          );
          rendered += 1;
        }
      }
      expect(rendered, `${prefix} 帮助页问答条数与骨架不符`).toBe(totalEntries);

      // The title of the Q&A is h3; the quantity must equal the number of entries. Any difference indicates that the content volume of a certain language does not match.
      expect(
        (mainOf(html).match(/<h3[\s>]/gu) ?? []).length,
        `${prefix} 帮助页 h3 数量与条目数不符`,
      ).toBe(totalEntries);
    }
  });

  it('分开解释语音路径和留存，明确恢复与反馈边界并链接当前语言的数据流向', () => {
    for (const { prefix } of LOCALES) {
      const document = new JSDOM(pageHtml(prefix, 'help')).window.document;
      const routing = document.querySelector('#speech-routing + p')?.textContent;
      expect(routing).toMatch(/语音识别服务商|語音辨識服務商|speech recognition provider/u);
      expect(routing).toMatch(/上下文|context/u);
      expect(routing).toMatch(/同时|同時|at the same time/u);
      const storage = document.querySelector('#stored-speech')?.closest('.answer');
      expect(storage?.textContent).toMatch(
        /默认保留|預設保留|keeps full recordings and transcripts by default/u,
      );
      expect(storage?.textContent).toMatch(/反馈|意見回饋|feedback/u);
      expect(storage?.textContent).not.toMatch(/不留存|not retained/u);
      expect(storage?.querySelector('a[href$="/trust/"]')?.getAttribute('href')).toBe(
        `/${prefix}/trust/`,
      );
    }
  });

  it('三语帮助说明短输入框的学词范围、处理条件和服务邮件，并链接具体章节', () => {
    for (const { prefix } of LOCALES) {
      const document = new JSDOM(pageHtml(prefix, 'help')).window.document;
      const dictionary = document.querySelector('#automatic-dictionary + p')?.textContent;
      expect(dictionary).toMatch(
        /输入框较短.*全部文字|欄位較短.*全部文字|short field.*entire text/u,
      );
      expect(dictionary).toMatch(
        /Amazon Bedrock.*(?:只有未能取得有效结果时，阿里云百炼|只有未能取得有效結果時，阿里雲百煉|Alibaba Cloud Model Studio.*only if)/u,
      );
      expect(
        document.querySelector('#automatic-dictionary ~ .answer-action')?.getAttribute('href'),
      ).toBe(`/${prefix}/data-controls/#dictionary-learning`);
      const mail = document.querySelector('#service-emails + p')?.textContent;
      expect(mail).toMatch(
        /Resend.*(?:删除账户.*隐私政策更新|刪除帳戶.*隱私權政策更新|account deletion.*privacy policy updates)/u,
      );
      expect(document.querySelector('#service-emails ~ .answer-action')?.getAttribute('href')).toBe(
        `/${prefix}/privacy/#third-party-services`,
      );
    }
  });

  it('页脚一行的两条内链三语都指向本语言的页面', () => {
    for (const { locale, prefix } of LOCALES) {
      const html = pageHtml(prefix, 'help');
      expect(
        renders(html, pick(locale, HELP_FOOTNOTE.downloadLabel)),
        `${prefix} 帮助页脚缺下载入口`,
      ).toBe(true);
      expect(
        renders(html, pick(locale, HELP_FOOTNOTE.dataControlsLabel)),
        `${prefix} 帮助页脚缺数据控制入口`,
      ).toBe(true);
      // Language switching must maintain the prefix: The two internal links in the help page must not redirect traditional Chinese readers to simplified Chinese pages.
      expect(html, `${prefix} 帮助页脚下载链接跨语言`).toContain(`href="/${prefix}/download/"`);
      expect(html, `${prefix} 帮助页脚数据控制链接跨语言`).toContain(
        `href="/${prefix}/data-controls/"`,
      );
    }
  });

  it('运行期占位符全部被回填，页面上不留 {host} / {price}', () => {
    // The page can be built successfully even when the placeholders are not populated, but visitors will see a literal value of `{host}`.
    for (const { prefix } of LOCALES) {
      expect(pageHtml(prefix, 'help')).not.toMatch(/\{(?:host|price)\}/u);
    }
  });
});
