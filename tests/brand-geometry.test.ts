/** Brand SVG, favicon, and application icons must maintain consistency in geometry, color, and security structure. */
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

const wordmark = readFileSync(join(brandRoot, 'wordmark.svg'), 'utf8');
const mark = readFileSync(join(brandRoot, 'mark.svg'), 'utf8');
const favicon = readFileSync(join(codeRoot, 'apps', 'web', 'public', 'favicon.svg'), 'utf8');
const appIcon = readFileSync(
  join(codeRoot, 'packages', 'assets', 'brand', 'icon', 'app-icon.svg'),
  'utf8',
);
const ACCENT = lightColors.accent.toUpperCase();

/** Three original paths for "Transparent P": four files share the same path, and each path must be updated simultaneously to synchronize brand assets and geometric baselines. */
const BOWL = 'M14 10 A12.85 9 0 0 1 14 28';
const ARC =
  'M29.41862607 6.53584893 C32.89362014 9.43639601 35.55 14.01495181 35.55 19 ' +
  'C35.55 23.98504819 32.89362014 28.56360399 29.41862607 31.46415107';
/** Optical transformation for standalone use: Reduce the number of strokes to 76% of the 48 grid height, and position the center of the bounding box at the optical center. */
const OPTICAL_TRANSFORM = 'translate(-0.00382865 2.24592851) scale(0.99497735)';
const SYMBOL_FILES = [
  ['mark.svg', mark],
  ['wordmark.svg', wordmark],
  ['favicon.svg', favicon],
  ['app-icon.svg', appIcon],
] as const;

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

interface SymbolGeometry {
  readonly group: Element;
  readonly stem: Element;
  readonly bowl: Element;
  readonly arc: Element;
}

/** The vertical bar is the only rect with a height of 34; the group it belongs to is the symbol group, which contains exactly two stroke paths: the bowl and the outer arc. */
function symbolGeometry(svg: string): SymbolGeometry {
  const document = new JSDOM(svg, { contentType: 'image/svg+xml' }).window.document;
  const stems = [...document.querySelectorAll('rect')].filter(
    (rect) => rect.getAttribute('height') === '34',
  );
  expect(stems).toHaveLength(1);
  const stem = stems[0]!;
  const group = stem.parentElement!;
  const strokes = [...group.children].filter((child) => child.localName === 'path');
  expect(strokes).toHaveLength(2);
  return { group, stem, bowl: strokes[0]!, arc: strokes[1]! };
}

interface Transform {
  readonly tx: number;
  readonly ty: number;
  readonly s: number;
}

function parseTransform(value: string | null): Transform {
  const match = value?.match(/^translate\((-?[\d.]+) (-?[\d.]+)\) scale\((-?[\d.]+)\)$/u);
  if (!match) throw new Error(`不认识的 transform：${value}`);
  return { tx: Number(match[1]), ty: Number(match[2]), s: Number(match[3]) };
}

interface Box {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function boxOf(points: readonly (readonly [number, number])[], inflate = 0): Box {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return {
    minX: Math.min(...xs) - inflate,
    minY: Math.min(...ys) - inflate,
    maxX: Math.max(...xs) + inflate,
    maxY: Math.max(...ys) + inflate,
  };
}

function union(boxes: readonly Box[]): Box {
  return {
    minX: Math.min(...boxes.map((box) => box.minX)),
    minY: Math.min(...boxes.map((box) => box.minY)),
    maxX: Math.max(...boxes.map((box) => box.maxX)),
    maxY: Math.max(...boxes.map((box) => box.maxY)),
  };
}

const SAMPLES = 4000;
const ARITY: Readonly<Record<string, number>> = { M: 2, A: 7, C: 6 };

/** SVG elliptical arc sampled after being converted from endpoint parameterization to center parameterization according to specification F.6.5 (the arc of this symbol does not rotate). */
function arcPoints(
  [x1, y1]: readonly [number, number],
  [rx, ry, , largeArc, sweep, x2, y2]: readonly number[],
): [number, number][] {
  const x1p = (x1 - x2!) / 2;
  const y1p = (y1 - y2!) / 2;
  const numerator = rx! ** 2 * ry! ** 2 - rx! ** 2 * y1p ** 2 - ry! ** 2 * x1p ** 2;
  const denominator = rx! ** 2 * y1p ** 2 + ry! ** 2 * x1p ** 2;
  const coefficient =
    (largeArc === sweep ? -1 : 1) * Math.sqrt(Math.max(0, numerator / denominator));
  const cxp = (coefficient * rx! * y1p) / ry!;
  const cyp = (-coefficient * ry! * x1p) / rx!;
  const cx = cxp + (x1 + x2!) / 2;
  const cy = cyp + (y1 + y2!) / 2;
  const start = Math.atan2((y1p - cyp) / ry!, (x1p - cxp) / rx!);
  let delta = Math.atan2((-y1p - cyp) / ry!, (-x1p - cxp) / rx!) - start;
  if (sweep === 1 && delta < 0) delta += 2 * Math.PI;
  if (sweep === 0 && delta > 0) delta -= 2 * Math.PI;
  return Array.from({ length: SAMPLES + 1 }, (_, index) => {
    const angle = start + (delta * index) / SAMPLES;
    return [cx + rx! * Math.cos(angle), cy + ry! * Math.sin(angle)];
  });
}

function cubicPoints(
  p0: readonly [number, number],
  [x1, y1, x2, y2, x3, y3]: readonly number[],
): [number, number][] {
  return Array.from({ length: SAMPLES + 1 }, (_, index) => {
    const t = index / SAMPLES;
    const u = 1 - t;
    return [
      u ** 3 * p0[0] + 3 * u ** 2 * t * x1! + 3 * u * t ** 2 * x2! + t ** 3 * x3!,
      u ** 3 * p0[1] + 3 * u ** 2 * t * y1! + 3 * u * t ** 2 * y2! + t ** 3 * y3!,
    ];
  });
}

/** Only absolute M / A / C used for parsing this symbol; the bounding box of the round-hat stroke = the center line bounding box expanded outward by half the stroke width. */
function strokedPathBox(path: Element): Box {
  const tokens = path.getAttribute('d')!.match(/[MAC]|-?\d*\.?\d+/gu)!;
  const points: [number, number][] = [];
  let current: [number, number] = [0, 0];
  let command = '';
  for (let index = 0; index < tokens.length; ) {
    if (/[MAC]/u.test(tokens[index]!)) command = tokens[index++]!;
    const arity = ARITY[command]!;
    const args = tokens.slice(index, index + arity).map(Number);
    index += arity;
    if (command === 'M') points.push((current = [args[0]!, args[1]!]));
    else if (command === 'A') points.push(...arcPoints(current, args));
    else points.push(...cubicPoints(current, args));
    current = points.at(-1)!;
  }
  expect(path.getAttribute('stroke-linecap')).toBe('round');
  return boxOf(points, Number(path.getAttribute('stroke-width')) / 2);
}

describe('品牌几何：brand/logo、favicon 与应用图标', () => {
  it('组合标画布符合品牌几何基线', () => {
    expect(wordmark).toContain('viewBox="0 0 251 56"');
  });

  it('大写高与基线符合品牌几何基线，组合标里的竖干不经任何变换', () => {
    // Vertical bar y=7, height 34 ⇒ Capital top 7, baseline 41, symbols and characters share this baseline.
    expect(wordmark).toContain('y="7" width="7" height="34"');
    expect(mark).toContain('y="7" width="7" height="34"');
    // Combined original three strokes: the symbol group is directly attached to the root, without any transform, and the vertical stroke is at the same height as the uppercase character.
    const { group } = symbolGeometry(wordmark);

    expect(group.getAttribute('id')).toBe('symbol');
    expect(group.hasAttribute('transform')).toBe(false);
    expect(group.parentElement?.localName).toBe('svg');
    expect(wordmark).not.toContain(OPTICAL_TRANSFORM);
  });

  it('锁定间距与字标位移一致', () => {
    const m = wordmark.match(/translate\(([\d.]+) 0\)/u);

    expect(m).not.toBeNull();
    // Symbol box width: 48, starting point of text labels: 48 + lock spacing.
    expect(Number(m?.[1])).toBeCloseTo(48 + 14.28, 2);
  });

  it('笔画梯度符合品牌几何基线，符号、组合标、favicon 与应用图标共用同一份三笔路径', () => {
    const gradient = ['7', '6', '4.4'];
    const [stemWidth, bowlWidth, arcWidth] = gradient;
    for (const [name, svg] of SYMBOL_FILES) {
      const { stem, bowl, arc } = symbolGeometry(svg);
      expect(
        ['x', 'y', 'width', 'height', 'rx'].map((key) => stem.getAttribute(key)),
        name,
      ).toEqual(['10.5', '7', stemWidth, '34', '3.5']);
      expect(bowl.getAttribute('d'), name).toBe(BOWL);
      expect(bowl.getAttribute('stroke-width'), name).toBe(bowlWidth);
      expect(arc.getAttribute('d'), name).toBe(ARC);
      expect(arc.getAttribute('stroke-width'), name).toBe(arcWidth);
      // Three round heads, full opacity: Hierarchical structure depends only on the gradient of pen width.
      for (const stroke of [bowl, arc])
        expect(stroke.getAttribute('stroke-linecap'), name).toBe('round');
      expect(svg, name).not.toMatch(/opacity\s*[=:]/u);
    }
  });

  it('单独使用的符号带同一个光学变换，复算占高与光学中心符合品牌几何基线', () => {
    for (const [name, svg] of SYMBOL_FILES.filter(([file]) => file !== 'wordmark.svg')) {
      expect(symbolGeometry(svg).group.getAttribute('transform'), name).toBe(OPTICAL_TRANSFORM);
    }
    const [heightPercent, centerX, centerY] = [76, 24, 24.8];
    const { group, stem, bowl, arc } = symbolGeometry(mark);

    expect(group.parentElement?.localName).toBe('svg');
    const { tx, ty, s } = parseTransform(group.getAttribute('transform'));
    const stemBox = boxOf([
      [Number(stem.getAttribute('x')), Number(stem.getAttribute('y'))],
      [
        Number(stem.getAttribute('x')) + Number(stem.getAttribute('width')),
        Number(stem.getAttribute('y')) + Number(stem.getAttribute('height')),
      ],
    ]);
    const box = union([stemBox, strokedPathBox(bowl), strokedPathBox(arc)]);

    expect(((box.maxY - box.minY) * s) / 48).toBeCloseTo(heightPercent! / 100, 4);
    expect(tx + (s * (box.minX + box.maxX)) / 2).toBeCloseTo(centerX!, 3);
    expect(ty + (s * (box.minY + box.maxY)) / 2).toBeCloseTo(centerY!, 3);
  });

  it('字标是轮廓路径，不声明任何字体', () => {
    // Only Recognized by Attribute Form: When this rule is explained in the annotation, the word "font-family" will appear, but that does not count as a declaration.
    const markup = wordmark.replaceAll(/<!--[\s\S]*?-->/gu, '');

    expect(markup).not.toMatch(/font-family\s*=/u);
    expect(markup).not.toMatch(/<text[\s>]/u);
    // Three symbols + seven-letter outline.
    expect(markup.match(/<path\s/gu)?.length).toBe(9);
  });

  it('符号与字标全程 currentColor，不落任何字面色值', () => {
    for (const svg of [mark, wordmark]) {
      expectOnlyPaint(svg, 'currentColor');
    }
  });

  it('favicon 只用强调蓝而非另造品牌色', () => {
    // The favicon is an independent file, and cannot use currentColor; it must be a literal value. Therefore, it must be set to the emphasized blue color of HeroUI. The geometry has been checked word by word for the above test cases.
    expectOnlyPaint(favicon, ACCENT);
  });

  it('应用图标是 accent 底板上的纯白符号，符号构图铺满可见底板', () => {
    const document = new JSDOM(appIcon, { contentType: 'image/svg+xml' }).window.document;
    const plate = [...document.documentElement.children].find(
      (child) => child.localName === 'rect',
    )!;
    const placement = parseTransform(
      symbolGeometry(appIcon).group.parentElement!.getAttribute('transform'),
    );
    // The outer transformation fills the base plate with 48 grids, and the inner optical transformation uses the same symbols as the standalone version.
    expect(placement.s * 48).toBeCloseTo(Number(plate.getAttribute('width')), 4);
    expect(placement.tx).toBeCloseTo(Number(plate.getAttribute('x')), 4);
    expect(placement.ty).toBeCloseTo(Number(plate.getAttribute('y')), 4);
    const paints = renderedGeometry(appIcon).map((geometry) =>
      [geometry.fill, geometry.stroke]
        .filter((value) => value.toLowerCase() !== 'none')
        .map((value) => value.toUpperCase()),
    );

    expect(paints).toEqual([[ACCENT], ['#FFFFFF'], ['#FFFFFF'], ['#FFFFFF']]);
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
