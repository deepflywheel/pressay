import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PREFIXES,
  SITE_LOCALES,
  type SiteLocale,
  type SitePrefix,
} from '../../src/lib/site-locale';
import { webDist } from '../../scripts/artifact-paths.mjs';
import { PAGE_SLUGS, type PageSlug } from '../../src/lib/site-pages';

/**
 * Common basis for guard cases.
 *
 * Before the three-language refactoring, all these guards were `readFileSync('src/pages/zh-hans/*.astro')`:
 * The assertion refers to the simplified handwritten version. The English and traditional Chinese versions are in a no-man's-land in testing—the help center has 24 questions in simplified Chinese.
 * This is how ten questions each in English and Traditional Chinese went unnoticed for so long.
 *
 * So here are two rules to be followed:
 * The list of languages and slugs is taken from `lib/site-locale` and `lib/site-pages`, and does not need to be copied separately during testing.
 *    If the routing is changed but the testing is not updated accordingly, it will result in a visible failure during the compilation or value retrieval phase, rather than just a subtle lack of testing for one language.
 * 2. The assertion that "the page is indeed rendered this way" should be read as `dist/**` output and interpreted in a three-way loop.
 *    Because a single `pick(locale, X)` in the source code only proves that the template references the text, but does not prove that the three languages can actually be produced.
 */

export const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const srcDir = path.join(webRoot, 'src');
export const distDir = path.resolve(webRoot, webDist);

export function read(relative: string): string {
  return readFileSync(path.join(webRoot, relative), 'utf8');
}

export function readBuild(relative: string): string {
  return readFileSync(path.join(distDir, relative), 'utf8');
}

/** Absolute path direct read; `srcFiles()` / `distHtmlFiles()` returns the absolute path. */
export function readAbs(absolute: string): string {
  return readFileSync(absolute, 'utf8');
}

/** Tri-lingual × URL prefix. Guards are cycled through, no single language is tested anymore. */
export const LOCALES: readonly { locale: SiteLocale; prefix: SitePrefix }[] = SITE_LOCALES.map(
  (locale) => ({
    locale,
    prefix: PREFIXES[locale],
  }),
);

/** Home page uses an empty slug; the rest are represented by `PAGE_SLUGS`—the full set of slugs is only available in `site-pages.ts` for reference. */
export type SitePage = '' | PageSlug;
export const ALL_PAGES: readonly SitePage[] = ['', ...PAGE_SLUGS];

export function pagePath(prefix: SitePrefix, slug: SitePage): string {
  return slug ? `${prefix}/${slug}/index.html` : `${prefix}/index.html`;
}

export function pageHtml(prefix: SitePrefix, slug: SitePage): string {
  return readBuild(pagePath(prefix, slug));
}

export function pageExists(prefix: SitePrefix, slug: SitePage): boolean {
  return existsSync(path.join(distDir, pagePath(prefix, slug)));
}

function walkDir(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) return walkDir(target, keep);
    return keep(entry.name) ? [target] : [];
  });
}

/**
 * All HTML pages in the build output, including the language gateway and all four 404 pages.
 *
 * The freshness of the prior product is now restored. The `test` command will first build from the current source code; an independent defense line is still retained here.
 * Prevent the old-style `dist` failures when directly invoking Vitest or modifying scripts incorrectly.
 */
export function distHtmlFiles(): string[] {
  const files = walkDir(distDir, (name) => name.endsWith('.html')).sort();
  if (files.length === 0) {
    throw new Error(`dist 里没有任何 HTML：先运行 \`pnpm run build\` 再跑用例（${distDir}）`);
  }
  const newestSource = Math.max(
    ...srcFiles(['.astro', '.ts', '.md', '.mdx']).map((file) => statSync(file).mtimeMs),
  );
  const oldestOutput = Math.min(...files.map((file) => statSync(file).mtimeMs));
  if (newestSource > oldestOutput) {
    throw new Error('dist 比 src 旧：这套用例读的是构建产物，先运行 `pnpm run build` 再跑');
  }
  return files;
}

/**
 * Source code files. By default, both `.astro` and `.ts` are included: The text content has been fully moved into `src/content/*.ts`.
 * Only scanning the blacklist guard of `.astro` (brand name, old screenshots, hidden mode) will scan on air.
 */
export function srcFiles(extensions: readonly string[] = ['.astro', '.ts']): string[] {
  return walkDir(srcDir, (name) => extensions.some((ext) => name.endsWith(ext))).sort();
}

export function relToSrc(file: string): string {
  return path.relative(srcDir, file).replaceAll(path.sep, '/');
}

/**
 * Marked text should be converted into plain text for comparison.
 *
 * Two differences that must be smoothed out:
 * - Astro escapes regular expressions (`'` → `&#39;`, `&` → `&amp;`), but the legal page outputs them as `set:html` unchanged.
 *   The same text may have different bytes under two different paths. Directly `toContain` may result in false negatives.
 * Astro will insert spaces between adjacent expressions, so all spaces are unified and collapsed into a single space.
 * Replace the tag with U+0001 instead of deleting it, so that `<br />` does not merge two unrelated paragraphs into one sentence.
 */
export function plainText(markup: string): string {
  return markup
    .replace(/<[^>]+>/gu, '')
    .replace(/&#39;/gu, "'")
    .replace(/&quot;/gu, '"')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&amp;/gu, '&')
    .replace(/\s+/gu, ' ');
}

/** Has the page actually rendered this text (compare plain text, not byte comparison). */
export function renders(html: string, copy: string): boolean {
  return plainText(html).includes(plainText(copy).trim());
}

/**
 * Only the text within `<main>` is included.
 * The language menu at the header itself is a `<details>`, and the footer also contains a list of links;
 * Page-level assertions like "no details allowed" and "number of h3s" must be excluded first, otherwise the review will focus on the layout rather than the content.
 */
export function mainOf(html: string): string {
  const start = html.indexOf('<main');
  const end = html.indexOf('</main>');
  return start >= 0 && end > start ? html.slice(start, end) : html;
}

export interface HeadingSkeleton {
  h2: number;
  h3: number;
  ids: string[];
}

/**
 * Text Skeleton: The number of h2/h3 tags within `<main>` and the set of anchor point IDs.
 * Only `<main>` is used to exclude headers and footers—they are trilingual isomorphic, and mixing them in would dilute the signal.
 */
export function headingSkeleton(html: string): HeadingSkeleton {
  const main = mainOf(html);
  return {
    h2: (main.match(/<h2[\s>]/gu) ?? []).length,
    h3: (main.match(/<h3[\s>]/gu) ?? []).length,
    ids: [
      ...new Set([...main.matchAll(/\sid="([^"]+)"/gu)].map((match) => match[1] as string)),
    ].sort(),
  };
}

const ENTITIES: Record<string, string> = {
  '&quot;': '"',
  '&#34;': '"',
  '&#39;': "'",
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
};

/** Astro Serialization Interaction Island Props Encoding: Each value is `[type, value]`, where 0 represents a regular value (recursive object by key), and 1 represents an array. */
function decodeIslandValue(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const [type, inner] = value as [number, unknown];
  if (type === 1 && Array.isArray(inner)) return inner.map(decodeIslandValue);
  if (type === 0 && inner && typeof inner === 'object') {
    return Object.fromEntries(
      Object.entries(inner as Record<string, unknown>).map(([key, item]) => [
        key,
        decodeIslandValue(item),
      ]),
    );
  }
  return inner;
}

/**
 * A prop sent to the browser by an interactive island in the build output (search by component name `astro-island`).
 * Menu items and login text, which are only loaded into the DOM during interaction, should be accounted for at the product level.
 */
export function islandProps(html: string, component: string): Record<string, unknown> {
  const island = new RegExp(
    `<astro-island[^>]*component-url="[^"]*/${component}\\.[^"]*"[^>]*>`,
    'u',
  ).exec(html)?.[0];
  if (!island) throw new Error(`产物里没有 ${component} 交互岛`);
  const raw = /\sprops="([^"]*)"/u.exec(island)?.[1] ?? '{}';
  const json = raw.replace(/&quot;|&#34;|&#39;|&amp;|&lt;|&gt;/gu, (entity) => ENTITIES[entity]!);
  return Object.fromEntries(
    Object.entries(JSON.parse(json) as Record<string, unknown>).map(([key, value]) => [
      key,
      decodeIslandValue(value),
    ]),
  );
}
