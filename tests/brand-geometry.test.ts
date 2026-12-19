/** Brand SVG, favicon, and application icons must maintain consistency in geometry, color, and security structure. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

import { lightColors } from '../scripts/artwork/discord-colors.generated.js';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');

const codeRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const brandRoot = join(codeRoot, 'packages', 'assets', 'brand', 'logo');

it.each(['ridge', 'shore'])('随包 %s 背景与官网品牌素材逐字节一致', (name) => {
  const web = readFileSync(join(codeRoot, 'apps/web/public/images', `${name}.webp`));
  const shared = readFileSync(join(codeRoot, 'packages/assets/backdrops', `${name}.webp`));
  expect(web.equals(shared)).toBe(true);
});

const wordmark = readFileSync(join(brandRoot, 'wordmark.svg'), 'utf8');
const mark = readFileSync(join(brandRoot, 'mark.svg'), 'utf8');
const favicon = readFileSync(join(codeRoot, 'apps', 'web', 'public', 'favicon.svg'), 'utf8');
const appIcon = readFileSync(
  join(codeRoot, 'packages', 'assets', 'brand', 'icon', 'app-icon.svg'),
  'utf8',
);
const tray = readFileSync(join(brandRoot, 'tray.svg'), 'utf8');
const sharedFavicon = readFileSync(join(brandRoot, '../icon/favicon.svg'), 'utf8');

interface RenderedGeometry {
  readonly name: string;
  readonly fill: string;
  readonly stroke: string;
}

const RENDERED_ELEMENTS = new Set([
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
]);
const CONTAINER_ELEMENTS = new Set(['svg', 'g']);
const DEFINITION_ELEMENTS = new Set(['defs', 'symbol']);
const INERT_ELEMENTS = new Set(['title', 'desc']);
const ALLOWED_ELEMENTS = new Set([
  ...RENDERED_ELEMENTS,
  ...CONTAINER_ELEMENTS,
  ...DEFINITION_ELEMENTS,
  ...INERT_ELEMENTS,
  'use',
]);

function declaredProperty(element: Element, name: string): string | undefined {
  const inline = (element as Element & { style?: CSSStyleDeclaration }).style
    ?.getPropertyValue(name)
    .trim();
  if (inline) return inline;
  return element.getAttribute(name)?.trim() || undefined;
}

function hidden(chain: readonly Element[]): boolean {
  return chain.some(
    (element) =>
      declaredProperty(element, 'display') === 'none' ||
      declaredProperty(element, 'visibility') === 'hidden' ||
      Number(declaredProperty(element, 'opacity') ?? '1') === 0,
  );
}

function paint(name: string, fallback: string, chain: readonly Element[]): string {
  for (const current of chain) {
    const value = declaredProperty(current, name);
    if (value !== undefined) return value;
  }
  return fallback;
}

/**
 * Parse SVG using standard XML DOM, no longer using regular expressions to guess tag boundaries.
 *
 * The target of the reference to `<use>\` will be expanded according to the shadow tree semantics, and it inherits paint from `<use>\`. What is not present in `defs\`…
 * The referenced geometry is not visible. JSDOM currently does not count the fill/stroke of SVG stylesheet, so it encounters
 * \`<style>\` Must be fail-closed to prevent unknown paint values from being ignored as the default black color; presentation attribute
 * Both inline style and SVG inheritance are handled through the SVG inheritance chain.
 */
function renderedGeometry(svg: string): RenderedGeometry[] {
  const document = new JSDOM(svg, { contentType: 'image/svg+xml' }).window.document;
  const root = document.documentElement;
  if (root.localName !== 'svg') throw new Error('品牌资产根节点必须是 <svg>');
  for (const element of document.querySelectorAll('*')) {
    if (!ALLOWED_ELEMENTS.has(element.localName)) {
      throw new Error(`品牌 SVG 不允许 <${element.localName}>`);
    }
    for (const attribute of element.getAttributeNames()) {
      if (attribute.toLowerCase().startsWith('on')) {
        throw new Error(`品牌 SVG 不允许事件属性 ${attribute}`);
      }
    }
  }
  const output: RenderedGeometry[] = [];

  const append = (element: Element, chain: readonly Element[]) => {
    if (hidden(chain)) return;
    output.push({
      name: element.localName,
      fill: paint('fill', 'black', chain),
      stroke: paint('stroke', 'none', chain),
    });
  };

  const referencedTarget = (use: Element): Element => {
    const href =
      use.getAttribute('href') ?? use.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (!href?.startsWith('#')) throw new Error('<use> 必须引用当前 SVG 内的 id');
    const target = document.getElementById(href.slice(1));
    if (!target) throw new Error('<use> 引用了不存在的目标：' + href);
    return target;
  };

  const walk = (
    element: Element,
    outerChain: readonly Element[],
    referenced: boolean,
    activeTargets: ReadonlySet<Element>,
  ): void => {
    const chain = [element, ...outerChain];
    if (hidden(chain) || INERT_ELEMENTS.has(element.localName)) return;
    if (RENDERED_ELEMENTS.has(element.localName)) {
      append(element, chain);
      return;
    }
    if (element.localName === 'use') {
      const target = referencedTarget(element);
      if (activeTargets.has(target)) throw new Error('<use> 存在循环引用');
      walk(target, chain, true, new Set([...activeTargets, target]));
      return;
    }
    if (DEFINITION_ELEMENTS.has(element.localName) && !referenced) return;
    for (const child of element.children) {
      walk(child, chain, referenced, activeTargets);
    }
  };

  walk(root, [], false, new Set([root]));

  return output;
}

function expectOnlyPaint(svg: string, expected: string): void {
  const geometries = renderedGeometry(svg);
  expect(geometries.length).toBeGreaterThan(0);
  for (const geometry of geometries) {
    const paints = [geometry.fill, geometry.stroke].filter(
      (value) => value.toLowerCase() !== 'none',
    );
    expect(paints, `${geometry.name} 没有可见 paint`).not.toHaveLength(0);
    expect(paints.map((value) => value.toUpperCase())).toEqual(
      paints.map(() => expected.toUpperCase()),
    );
  }
}

function svgDocument(svg: string): Document {
  return new JSDOM(svg, { contentType: 'image/svg+xml' }).window.document;
}

// Pin both the outlines and their transforms, including W1.6 kerning, while ignoring indentation.
function fingerprint(svg: string) {
  return createHash('sha256').update(svg.replace(/>\s+</gu, '><').trim()).digest('hex');
}

describe('Pressay 定稿的轮廓、排版与品牌色', () => {
  it.each([
    ['A2', mark, '0 0 100 100', '68991013ce6ec668ecec9f1166166e0051ac82f7972ea73b55a929af1f93bf0f'],
    [
      'A2 菜单栏',
      tray,
      '0 0 16 16',
      '154445c6abfc0c7ef1e535ae195853dce8d0e355180f1d44fde61b12c94737b3',
    ],
    [
      'W1.6',
      wordmark,
      '0 0 164 36',
      'd81b99400a8825175058eeeb7ee64812feae529cccbafd7e45dd896ff713259d',
    ],
  ])('%s 的画布、轮廓及相对位置与定稿一致，整图继承前景色', (_, svg, box, digest) => {
    expectOnlyPaint(svg, 'currentColor');
    expect(svgDocument(svg).documentElement.getAttribute('viewBox')).toBe(box);
    expect(fingerprint(svg)).toBe(digest);
    expect(svg).not.toMatch(/opacity\s*[=:]|font-family|<text[\s>]/u);
  });

  it('独立图标与菜单栏小图标都保留两个闭合笔画，W1.6 七个字母只使用一次 A2', () => {
    for (const asset of [mark, tray]) {
      const shapes = svgDocument(asset).querySelectorAll('path');
      expect(shapes).toHaveLength(1);
      expect(shapes[0]!.getAttribute('d')).toMatch(/^M[^MZ]+Z M[^MZ]+Z$/u);
    }
    const initial = svgDocument(mark).querySelector('path')!.getAttribute('d');
    const letters = Array.from(svgDocument(wordmark).querySelectorAll('path'), (node) =>
      node.getAttribute('d'),
    );
    expect(letters).toHaveLength(7);
    expect(letters[0]).toBe(initial);
    expect(letters.slice(1)).not.toContain(initial);
    expect(letters[3]).toBe(letters[4]);
  });

  it('居中版仅裁掉 W1.6 页头画布右侧的留白，字形、尺寸与字距保持一致', () => {
    const compact = readFileSync(join(brandRoot, 'wordmark-compact.svg'), 'utf8');
    expect(compact).toBe(wordmark.replace('0 0 164 36', '0 0 144 36'));
  });

  it('三个站点共用同一份 favicon，官网公开资产与母版逐字一致', () => {
    expect(favicon).toBe(sharedFavicon);
    const siteSource = (file: string) => readFileSync(join(codeRoot, 'apps', file), 'utf8');
    expect(siteSource('docs/src/pages/favicon.svg.ts')).toContain(
      'packages/assets/brand/icon/favicon.svg?raw',
    );
    expect(siteSource('admin/vite.config.ts')).toContain('packages/assets/brand/icon/favicon.svg');
    expect(siteSource('admin/index.html')).toContain('image/svg+xml;base64,%PRESSAY_FAVICON%');
  });

  it.each([
    ['favicon', favicon, 0, 230],
    ['app-icon', appIcon, 100, 185],
  ] as const)('%s 的 Discord 浅色底板、安全边距和 A2 光学校正符合定稿', (_, svg, inset, radius) => {
    const doc = svgDocument(svg);
    expect(doc.documentElement.getAttribute('viewBox')).toBe('0 0 1024 1024');
    const plate = doc.querySelector('svg > rect')!;
    const size = 1024 - 2 * inset;
    expect(['x', 'y', 'width', 'height', 'rx'].map((k) => Number(plate.getAttribute(k)))).toEqual([
      inset,
      inset,
      size,
      size,
      radius,
    ]);
    const group = doc.querySelector('svg > g')!;
    const transform = group
      .getAttribute('transform')!
      .match(/^translate\(([.\d]+) ([.\d]+)\) scale\(([.\d]+)\)$/u)!;
    expect((Number(transform[1]) - inset) / size).toBeCloseTo(0.104, 6);
    expect((Number(transform[2]) - inset) / size).toBeCloseTo(0.1182, 6);
    expect((Number(transform[3]) * 100) / size).toBeCloseTo(0.806, 6);
    expect(group.innerHTML.trim()).toBe(svgDocument(mark).documentElement.innerHTML.trim());
    expect(svg).not.toMatch(/opacity\s*[=:]|currentColor/u);
    expect(renderedGeometry(svg)).toEqual([
      { name: 'rect', fill: lightColors.surface.toUpperCase(), stroke: 'none' },
      { name: 'path', fill: lightColors.foreground.toUpperCase(), stroke: 'none' },
    ]);
  });

  it('颜色门禁忽略 defs 与注释，但会识别继承属性和内联 style', () => {
    expect(
      renderedGeometry(
        '<svg><!-- #f00 --><defs><path fill="#f00"/></defs><g fill="currentColor"><path/></g></svg>',
      ),
    ).toEqual([{ name: 'path', fill: 'currentColor', stroke: 'none' }]);
    expect(() => expectOnlyPaint('<svg><path style="fill: red"/></svg>', 'currentColor')).toThrow();
  });

  it('标准 XML 解析不会被属性里的 > 截断，并展开 use 引用的真实 paint', () => {
    expect(
      renderedGeometry(
        '<svg><defs><path id="voice" data-note="a > b"/></defs><use href="#voice" fill="currentColor"/></svg>',
      ),
    ).toEqual([{ name: 'path', fill: 'currentColor', stroke: 'none' }]);
    expect(() =>
      expectOnlyPaint(
        '<svg><defs><path id="voice" fill="red"/></defs><use href="#voice" fill="currentColor"/></svg>',
        'currentColor',
      ),
    ).toThrow();
  });

  it('递归展开嵌套 use，并拒绝缺失、外部与循环引用', () => {
    expect(
      renderedGeometry(
        '<svg><defs><g id="outer"><use href="#voice"/></g><path id="voice" fill="currentColor"/></defs><use href="#outer"/></svg>',
      ),
    ).toEqual([{ name: 'path', fill: 'currentColor', stroke: 'none' }]);
    expect(() => renderedGeometry('<svg><use href="#missing"/></svg>')).toThrow(/不存在/u);
    expect(() =>
      renderedGeometry('<svg><use href="https://example.com/logo.svg#x"/></svg>'),
    ).toThrow(/当前 SVG/u);
    expect(() =>
      renderedGeometry(
        '<svg><defs><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></defs><use href="#a"/></svg>',
      ),
    ).toThrow(/循环/u);
  });

  it.each(['text', 'image', 'foreignObject', 'script'])('未知或高风险 <%s> fail closed', (name) => {
    expect(() => renderedGeometry(`<svg><path fill="currentColor"/><${name}/></svg>`)).toThrow(
      /不允许/u,
    );
  });

  it('事件属性即使挂在白名单节点也 fail closed', () => {
    expect(() =>
      renderedGeometry('<svg><path fill="currentColor" onload="alert(1)"/></svg>'),
    ).toThrow(/事件属性/u);
  });

  it('stylesheet paint 显性失败，不把无法求值的 CSS 静默当成默认色', () => {
    expect(() => renderedGeometry('<svg><style>path { fill: red }</style><path/></svg>')).toThrow(
      /不允许/u,
    );
  });
});
