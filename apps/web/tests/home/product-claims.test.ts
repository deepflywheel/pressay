import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as downloadContent from '../../src/content/download';
import * as homeContent from '../../src/content/home';
import * as pricingContent from '../../src/content/pricing';
import { DOWNLOAD_PAGE } from '../../src/content/download';
import { HELP_CATEGORIES } from '../../src/content/help';
import { HOME_CLAIMS } from '../../src/content/home';
import { pick } from '../../src/content/locale-copy';
import { LOCALES, distDir, distHtmlFiles, pageHtml, readAbs, renders } from '../support/site';

// Read build outputs only in beforeAll. Collection, including vitest list and the test-collection preflight,
// Running on a cold checkout, the dist does not exist yet; the execution is first performed by the test script before the astro build.
let homeHtmlByPrefix: Record<string, string>;
beforeAll(() => {
  homeHtmlByPrefix = Object.fromEntries(
    LOCALES.map(({ prefix }) => [prefix, pageHtml(prefix, '')]),
  );
});

describe('真实性约束', () => {
  it('应用场景图只展示应用用途，边界说明保留在帮助中心', () => {
    for (const { prefix } of LOCALES) {
      const html = homeHtmlByPrefix[prefix] as string;
      expect(html).toContain('data-app-marquee');
      expect(html).not.toContain('app-grid');
      expect(html).not.toContain('compatibility-note');
      expect(html).not.toContain('scene-note');
      expect(html).toContain(`href="/${prefix}/help/"`);
    }
  });

  it('不承诺所有应用绝对兼容，并在帮助中心说明安全输入边界', () => {
    // Negative phrasing is only available in simplified Chinese version: The English slogan determined by the product strategy originally reads "in every app".
    // Adding a blacklist of "no any/every app" will only conflict with the control panel.
    // Change the description to "Positive check: The security input boundary must actually appear on the three-language help page (stated below)."
    const homeText = JSON.stringify(homeContent);

    expect(homeText).not.toContain('写进你正在用的任何应用');
    expect(homeText).not.toContain('通向所有应用');
    expect(homeText).not.toContain('电脑的任何应用中都能用');
    expect(JSON.stringify(downloadContent)).not.toContain('上屏到任何应用');

    const entry = HELP_CATEGORIES.find((category) => category.id === 'troubleshoot')?.entries.find(
      (item) => item.id === 'unsupported-fields',
    );

    expect(entry, '帮助中心缺安全输入边界条目').toBeDefined();
    expect(entry!.answer['zh-CN']).toContain('密码、验证码等安全输入框时，Pressay 不启动语音');
    expect(entry!.answer['zh-CN']).toContain('内容复制到剪贴板并留在历史');
    for (const { locale, prefix } of LOCALES) {
      expect(
        renders(pageHtml(prefix, 'help'), pick(locale, entry!.answer)),
        `${prefix} 帮助页缺安全输入边界`,
      ).toBe(true);
    }
  });

  it('速度与语言只表达有边界的示意，不写死倍数或未绑定证据的语言数量', () => {
    const homeText = JSON.stringify(homeContent);

    expect(homeText).not.toContain('识别覆盖 60 种语言');
    expect(homeText).not.toContain('写出来就是九点半');
    expect(homeText).not.toContain('不会再被写成同音字');
    // The pricing page should not contain fixed quantities of languages (the old simplified page once stated "60 recognized languages").
    expect(JSON.stringify(pricingContent)).not.toContain('60 种识别语言');

    // honesty: Do not use fixed speed multipliers or language counts. The three-language product is scanned together, and negative phrasing does not need to be written out for each language individually.
    // Only the original text in honesty and the corresponding page are exempted from the ban; similar content found elsewhere will still be blocked.
    const numericClaims = /\d+\s*(?:倍|种语言|種語言|languages|x faster)/iu;
    const homePages = new Set(LOCALES.map(({ prefix }) => path.join(prefix, 'index.html')));
    const registered = Object.values(HOME_CLAIMS.speed);
    const downloadPages = new Set(
      LOCALES.map(({ prefix }) => path.join(prefix, 'download/index.html')),
    );
    const offenders = distHtmlFiles()
      .filter((file) => {
        const relative = path.relative(distDir, file);
        let html = readAbs(file);
        if (homePages.has(relative))
          for (const claim of registered) html = html.replaceAll(claim, '');
        if (downloadPages.has(relative))
          for (const claim of Object.values(DOWNLOAD_PAGE.mobileDescription))
            html = html.replaceAll(claim, '');
        return numericClaims.test(html);
      })
      .map((file) => path.relative(distDir, file));

    expect(offenders).toEqual([]);
    for (const { locale, prefix } of LOCALES) {
      expect(pageHtml(prefix, ''), `${prefix} 首页缺登记的宣传数字`).toContain(
        HOME_CLAIMS.speed[locale],
      );
      expect(pageHtml(prefix, 'download'), `${prefix} 下载页缺登记的手机端简介`).toContain(
        pick(locale, DOWNLOAD_PAGE.mobileDescription),
      );
    }
  });
});
