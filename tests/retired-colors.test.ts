import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const PRESSAY_IMPLEMENTATION_ROOT = join(__dirname, '..');
const SOURCE_EXTENSIONS = new Set([
  '.astro',
  '.css',
  '.html',
  '.js',
  '.json',
  '.kt',
  '.kts',
  '.mjs',
  '.svg',
  '.ts',
  '.tsx',
  '.xml',
]);
const IGNORED_DIRECTORIES = new Set([
  '.astro',
  '.cxx',
  '.gradle',
  '.turbo',
  '__screenshots__',
  'build',
  'coverage',
  'dist',
  'node_modules',
]);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      if (directory === PRESSAY_IMPLEMENTATION_ROOT && entry.name === 'artifacts') return [];
      return IGNORED_DIRECTORIES.has(entry.name) || entry.name.startsWith('dist-')
        ? []
        : sourceFiles(join(directory, entry.name));
    }
    return SOURCE_EXTENSIONS.has(extname(entry.name)) ? [join(directory, entry.name)] : [];
  });
}

describe('Pressay 实现不得复活退役品牌紫', () => {
  it('不消费已删除的 wash token 或旧紫字面值', () => {
    const retiredWash = new RegExp(['--color', 'wash', '(?:deep|mid|soft)'].join('-'), 'i');
    const retiredHex = new RegExp(['4b', '3b', 'f5'].join(''), 'i');
    const retiredRgb = new RegExp([0x4b, 0x3b, 0xf5].join('[\\s,]+'));

    for (const file of sourceFiles(PRESSAY_IMPLEMENTATION_ROOT)) {
      const source = readFileSync(file, 'utf8');
      const location = relative(PRESSAY_IMPLEMENTATION_ROOT, file);
      expect(source, location).not.toMatch(retiredWash);
      expect(source, location).not.toMatch(retiredHex);
      expect(source, location).not.toMatch(retiredRgb);
    }
  });
});

/**
 * 2026-10-18 Design language has been changed to the default theme of HeroUI (Product Constitution "Design Language"): The values for paper, ink, red, and printing have been retired, along with the token names.
 * The literal values are segmented and concatenated according to `#RRGGBB`. This file itself will not be hit; only the implementation is scanned, not the historical records in the control plane.
 */
const RETIRED_PAPER_INK_HEX = [
  ['F6', 'F4', 'EE'],
  ['ED', 'EA', 'E2'],
  ['FD', 'FC', 'F8'],
  ['17', '16', '1C'],
  ['F0', 'EE', 'E8'],
  ['1B', '1A', '20'],
  ['14', '13', '18'],
  ['23', '22', '28'],
  ['B7', '33', '2B'],
  ['9C', '1B', '17'],
  ['F9', '8F', '82'],
  ['BB', '37', '2F'],
  ['B3', '2F', '28'],
  ['0B', '0B', '0F'],
].map((parts) => new RegExp(`#${parts.join('')}\\b`, 'i'));
const RETIRED_TOKEN_NAMES = [
  'ink',
  'ink-muted',
  'ink-subtle',
  'ink-faint',
  'on-ink',
  'on-brand',
  'brand',
  'brand-strong',
  'brand-bright',
  'brand-soft',
  'brand-border',
  'surface-sunken',
  'surface-raised',
  'line',
  'line-strong',
  'stroke-ink',
  'signal',
  'signal-soft',
  'positive',
  'overlay-surface',
  'on-overlay',
].map((name) => new RegExp(`--color-${name}(?![a-z-])`));

describe('Pressay 实现不得复活退役的纸墨朱', () => {
  it('不消费纸墨朱的字面色值或旧 token 名', () => {
    for (const file of sourceFiles(PRESSAY_IMPLEMENTATION_ROOT)) {
      const source = readFileSync(file, 'utf8');
      const location = relative(PRESSAY_IMPLEMENTATION_ROOT, file);
      for (const pattern of [...RETIRED_PAPER_INK_HEX, ...RETIRED_TOKEN_NAMES]) {
        expect(source, `${location} 命中 ${pattern}`).not.toMatch(pattern);
      }
    }
  });
});

/**
 * On October 19, 2026, the open P mark replaced Radiating P (brand/logo/). The two ellipse arcs in the old mark
 * With the gradient base of application icons (including Dark variants) retired, inline copies and derived sources must not remain. Literal segment splitting and concatenation; this document itself will not be hit.
 */
const RETIRED_RADIATING_ARCS = [
  ['12\\.85', '9'],
  ['12', '8\\.5'],
  ['21', '15'],
].map(([rx, ry]) => new RegExp(['A\\s*', rx, '[\\s,]+', ry, '\\s+0\\s+0\\s+1'].join('')));
const RETIRED_ICON_GROUND_HEX = [
  ['0F', '89', 'FB'],
  ['00', '81', 'F2'],
  ['00', '68', 'C4'],
  ['00', '61', 'B8'],
].map((parts) => new RegExp(`#${parts.join('')}\\b`, 'i'));

describe('Pressay 实现不得复活旧版声弧和三笔 P', () => {
  it('不残留旧符号的弧几何或渐变图标底', () => {
    for (const file of sourceFiles(PRESSAY_IMPLEMENTATION_ROOT)) {
      const source = readFileSync(file, 'utf8');
      const location = relative(PRESSAY_IMPLEMENTATION_ROOT, file);
      for (const pattern of [...RETIRED_RADIATING_ARCS, ...RETIRED_ICON_GROUND_HEX]) {
        expect(source, `${location} 命中 ${pattern}`).not.toMatch(pattern);
      }
    }
  });
});
