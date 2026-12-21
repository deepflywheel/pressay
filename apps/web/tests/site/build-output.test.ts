import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, it } from 'vitest';
import * as homeContent from '../../src/content/home';
import { pick } from '../../src/content/locale-copy';
import { SEO_ENTITY, entityLocale, socialImageMetadata } from '../../src/lib/seo';
import { UNPREFIXED_PAGE_PATHS } from '../../src/lib/site-pages';
import {
  ALL_PAGES,
  LOCALES,
  distDir,
  distHtmlFiles,
  pageExists,
  pageHtml,
  pagePath,
  readBuild,
  readAbs,
  relToSrc,
  srcFiles,
  webRoot,
} from '../support/site';

// Read build outputs only in beforeAll. Collection, including vitest list and the test-collection preflight,
// Running on a cold checkout, the dist does not exist yet; the execution is first performed by the test script before the astro build.
const docsDist = path.resolve(webRoot, '../../artifacts/docs/build/dist');
const require = createRequire(import.meta.url);
const sharp = createRequire(require.resolve('astro/package.json'))('sharp');
let homeHtmlByPrefix: Record<string, string>;
beforeAll(() => {
  homeHtmlByPrefix = Object.fromEntries(
    LOCALES.map(({ prefix }) => [prefix, pageHtml(prefix, '')]),
  );
});

describe('构建产物覆盖', () => {
  it('三语 × 全部 slug 都构建出页面，语言网关与根 404 也在', () => {
    const missing = LOCALES.flatMap(({ prefix }) =>
      ALL_PAGES.filter((slug) => !pageExists(prefix, slug)).map((slug) => pagePath(prefix, slug)),
    );

    expect(missing).toEqual([]);
    // The root path serves as the language gateway and does not carry any actual content. For paths that cannot be identified due to lack of a prefix, the root 404 response is used as a fallback solution.
    expect(existsSync(path.join(distDir, 'index.html'))).toBe(true);
    expect(existsSync(path.join(distDir, '404.html'))).toBe(true);
    // `/releases/` is a machine path. The distribution is provided by CloudFront and should not be built into a public page.
    expect(existsSync(path.join(distDir, 'releases'))).toBe(false);
  });

  it('每个内容页都有无前缀同页网关，网关都不进 sitemap', () => {
    // Links without language prefixes redirect to the same page in the visitor's language, instead of showing a 404 error.
    const missing = UNPREFIXED_PAGE_PATHS.filter(
      (page) => !existsSync(path.join(distDir, page, 'index.html')),
    );

    expect(missing).toEqual([]);
    const sitemap = readBuild('sitemap-0.xml');
    const listed = UNPREFIXED_PAGE_PATHS.filter((page) =>
      sitemap.includes(`<loc>https://pressay.ai/${page}/</loc>`),
    );

    expect(listed).toEqual([]);
    expect(sitemap).toContain('<loc>https://pressay.ai/en/privacy/</loc>');
  });

  it('每个站内链接都指向一个真实存在的页面', () => {
    // The most common mistake in static websites is changing the page path without updating the corresponding entry.
    // This type of error does not fail during the build process; it only becomes apparent when a visitor encounters a 404 error.
    const routes = new Set(
      distHtmlFiles().map((file) => {
        const relative = path.relative(distDir, file).replaceAll(path.sep, '/');
        if (relative === 'index.html') return '/';
        if (!relative.endsWith('/index.html')) return `/${relative}`;
        return `/${relative.replace(/index\.html$/u, '')}`;
      }),
    );

    const broken: string[] = [];
    for (const file of distHtmlFiles()) {
      const html = readAbs(file);
      for (const match of html.matchAll(/href="(\/[^"]*)"/gu)) {
        // The internal links can include query strings (such as ?next= on the login page) and anchors; the page is only determined by the path.
        const href = ((match[1] as string).split('#')[0] as string).split('?')[0] as string;
        // The release product and static resources are not part of the page routing.
        if (
          href.startsWith('/releases/') ||
          href.startsWith('/downloads/') ||
          /\.[a-z0-9]+$/iu.test(href)
        )
          continue;
        if (
          href.startsWith('/docs/') &&
          existsSync(path.join(docsDist, href.slice('/docs/'.length), 'index.html'))
        )
          continue;
        if (!routes.has(href)) broken.push(`${path.relative(distDir, file)} → ${href}`);
      }
    }

    expect([...new Set(broken)]).toEqual([]);
  });

  it('includes the stylesheets linked by each localized iOS guide', () => {
    for (const { prefix } of LOCALES) {
      const html = readAbs(path.join(docsDist, prefix, 'ios', 'index.html'));
      const document = new JSDOM(html).window.document;
      const stylesheets = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];

      expect(stylesheets.length, prefix).toBeGreaterThan(0);
      expect(document.querySelector('main pre code'), prefix).not.toBeNull();
      for (const { href } of stylesheets) {
        expect(href.startsWith('/docs/'), prefix).toBe(true);
        expect(existsSync(path.join(docsDist, href.slice('/docs/'.length))), href).toBe(true);
      }
    }
  });

  it('首屏及功能演示背景、场景本地图片与帮助目录锚点可达', () => {
    for (const { prefix } of LOCALES) {
      const home = new JSDOM(homeHtmlByPrefix[prefix]).window.document;
      expect(home.querySelector('.reply-landscape')?.getAttribute('src')).toBe(
        '/images/ridge.webp',
      );
      expect(existsSync(path.join(distDir, 'images/shore.webp'))).toBe(true);
      for (const image of home.querySelectorAll<HTMLImageElement>('main img')) {
        const source = image.getAttribute('src')!;
        expect(source.startsWith('/')).toBe(true);
        expect(existsSync(path.join(distDir, source)), source).toBe(true);
      }
      const help = new JSDOM(pageHtml(prefix, 'help')).window.document;
      for (const link of help.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
        expect(help.getElementById(link.hash.slice(1)), link.hash).not.toBeNull();
      }
      expect(help.getElementById('hotkey')).not.toBeNull();
    }
  });

  it('每个页面都声明了非空 title 与 description', () => {
    const missing: string[] = [];
    for (const file of distHtmlFiles()) {
      const html = readAbs(file);
      const title = /<title>([^<]*)<\/title>/u.exec(html)?.[1]?.trim() ?? '';
      const description =
        /<meta name="description" content="([^"]*)"/u.exec(html)?.[1]?.trim() ?? '';
      if (!title) missing.push(`${path.relative(distDir, file)}：缺 title`);
      if (!description) missing.push(`${path.relative(distDir, file)}：缺 description`);
    }

    expect(missing).toEqual([]);
  });

  it('官网发布的第三方应用图标可解码，不同应用不共用同一张占位图', async () => {
    const iconFiles = (root: string) =>
      readdirSync(path.join(root, 'app-icons'))
        .filter((file) => file.endsWith('.webp'))
        .sort();
    const files = iconFiles(distDir);
    expect(files).toEqual(iconFiles(path.join(webRoot, 'public')));
    expect(files).toEqual(
      expect.arrayContaining(['Slack.webp', 'WhatsApp.webp', 'gmail.webp', 'notion.webp']),
    );
    const icons = new Map<string, string>();
    for (const file of files) {
      const icon = sharp(path.join(distDir, 'app-icons', file));
      const { format, width, height } = await icon.metadata();
      expect(format, file).toBe('webp');
      expect(width, file).toBe(height);
      // Compare rendered pixels so that metadata changes cannot disguise a repeated icon.
      const pixels = await icon.resize(64, 64).ensureAlpha().raw().toBuffer();
      const id = createHash('sha256').update(pixels).digest('hex');
      expect(icons.get(id), file).toBeUndefined();
      icons.set(id, file);
    }
  });

  it('首页搜索标题说明用途，三语分享元信息对应真实的品牌图片', async () => {
    for (const { locale, prefix } of LOCALES) {
      const dom = new JSDOM(homeHtmlByPrefix[prefix]);
      const document = dom.window.document;
      const meta = (key: string) =>
        document
          .querySelector(`meta[property="${key}"], meta[name="${key}"]`)
          ?.getAttribute('content');
      const key = entityLocale(locale);
      const social = socialImageMetadata(locale);
      const category = {
        'en-US': 'AI Voice Dictation',
        'zh-CN': 'AI 语音输入',
        'zh-TW': 'AI 語音輸入',
      }[locale];
      expect(document.title).toContain(SEO_ENTITY.names[key].name);
      expect(document.title).toContain(SEO_ENTITY.tagline[key]);
      expect(document.title).toContain(category);
      expect(meta('description')).toBe(pick(locale, homeContent.HOME_META.description));
      expect(meta('og:title')).toBe(document.title);
      expect(meta('twitter:title')).toBe(document.title);
      expect(meta('og:description')).toBe(meta('description'));
      expect(meta('twitter:description')).toBe(meta('description'));
      expect(meta('og:locale')).toBe(locale.replace('-', '_'));
      expect(
        [...document.querySelectorAll('meta[property="og:locale:alternate"]')]
          .map((tag) => tag.getAttribute('content'))
          .sort(),
      ).toEqual(
        LOCALES.filter((item) => item.locale !== locale)
          .map((item) => item.locale.replace('-', '_'))
          .sort(),
      );
      const imageUrl = new URL(meta('og:image') ?? '');
      expect(imageUrl.origin).toBe(SEO_ENTITY.origin);
      expect(imageUrl.pathname).toBe(social.path);
      expect(meta('twitter:image')).toBe(imageUrl.href);
      expect(meta('og:image:alt')).toBe(
        `${SEO_ENTITY.names[key].name} — ${SEO_ENTITY.tagline[key]}`,
      );
      expect(meta('twitter:image:alt')).toBe(meta('og:image:alt'));
      expect(meta('og:image:type')).toBe('image/png');
      const metadata = await sharp(path.join(distDir, imageUrl.pathname)).metadata();
      expect(metadata).toMatchObject({ format: 'png', width: 1200, height: 630 });
      expect(meta('og:image:width')).toBe(String(metadata.width));
      expect(meta('og:image:height')).toBe(String(metadata.height));
      dom.window.close();
    }
  });

  it('内联脚本作为可执行 JavaScript 输出，不把模板字符串原样写进页面', () => {
    const offenders = srcFiles(['.astro']).filter((file) => /is:inline>\{`/u.test(readAbs(file)));

    expect(offenders.map(relToSrc)).toEqual([]);
  });
});
