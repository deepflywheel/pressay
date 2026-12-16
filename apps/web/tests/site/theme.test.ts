import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

import { webRoot as appRoot } from '../support/site';
const read = (path: string): string => readFileSync(join(appRoot, path), 'utf8');
const herouiDist = join(
  dirname(createRequire(import.meta.url).resolve('@heroui/styles/package.json')),
  'dist',
);
const herouiReactComponents = join(
  dirname(createRequire(import.meta.url).resolve('@heroui/react/package.json')),
  'dist/components',
);
const sources = (dir: string, extensions: readonly string[]): string[] =>
  readdirSync(join(appRoot, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => extensions.some((extension) => file.endsWith(extension)))
    .map((file) => relative(appRoot, join(appRoot, dir, file)));

/**
 * Direct consumption of HeroUI Discord theme from the website:
 * The theme variables are projected from the shared package, and the depth is only determined by the `dark` class of HeroUI. The product only adds its own tokens such as the floating surface.
 */
describe('官网 HeroUI Discord 主题', () => {
  it('不覆盖按钮配色变量；眉题直接使用默认 accent', () => {
    const files = sources('src', ['.css', '.astro', '.tsx', '.ts']);

    expect(
      files.filter((file) => /--button-(?:bg(?:-hover|-pressed)?|fg)\s*:/u.test(read(file))),
    ).toEqual([]);
    expect(read('src/styles/global.css')).toContain('text-accent md:text-[16px]');
  });

  it('全站样式入口按 HeroUI 包自身的层序按需引入，按需引入 HeroUI 组件与共享 Discord 主题', () => {
    const globalCss = read('src/styles/global.css');
    const imports = [...globalCss.matchAll(/^@import '([^']+)'(?: layer\((\w+)\))?;$/gmu)].map(
      (match) => [match[1], match[2] ?? null],
    );
    const components = imports.filter(([path]) => path!.startsWith('@heroui/styles/components/'));
    // Levels, themes, tools, and variants are arranged according to the dist/index.css package; the relative order between components is determined by their components/index.css.
    expect(globalCss).toContain('@layer theme, base, components, utilities;');
    expect(imports).toEqual([
      ['tailwindcss', null],
      ['tw-animate-css', null],
      ['@heroui/styles/base', 'base'],
      ['@heroui/styles/base/scrollbar.css', 'base'],
      ...components,
      ['@heroui/styles/themes/default', 'theme'],
      ['@heroui/styles/utilities', null],
      ['@heroui/styles/variants', null],
      ['../../../../theme/discord.css', null],
      ['./discord-overlay.generated.css', null],
    ]);
    expect(components.every(([, layer]) => layer === 'components')).toBe(true);
    const packageOrder = [
      ...readFileSync(join(herouiDist, 'components/index.css'), 'utf8').matchAll(
        /@import "\.\/([\w-]+)\.css";/gu,
      ),
    ].map((match) => match[1]);
    const imported = components.map(([path]) => /components\/([\w-]+)\.css$/u.exec(path!)![1]!);

    expect(imported).toEqual(packageOrder.filter((name) => imported.includes(name!)));
    // No package import; tw-animate-css is required for the entry and exit animations of HeroUI's dropdowns, alerts, and accordions. Follow the index.css file of this package directly with tailwindcss.
    expect(imports.map(([path]) => path)).not.toContain('@heroui/styles');
    expect(globalCss).not.toMatch(/@theme\b/u);
    expect(globalCss).not.toMatch(
      /^\s*--(?:background|foreground|surface|overlay|muted|default|accent|border|separator|focus|link|font-sans|radius)\s*:/mu,
    );
    expect(globalCss).not.toContain('color-scheme');
  });

  it('按需引入的组件样式恰好是源码里 @heroui/react 用法所需：用到的都已引入，引入的都在用', () => {
    // Names imported from @heroui/react in the source code (Type imports are not included).
    const imported = new Set<string>();
    for (const file of [...sources('src', ['.astro', '.ts', '.tsx'])]) {
      for (const match of read(file).matchAll(/import\s*\{([^}]*)\}\s*from\s*'@heroui\/react'/gu)) {
        for (const name of match[1]!
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item && !item.startsWith('type ')))
          imported.add(name);
      }
    }
    // 2. Name → @heroui/react component directory (read the index.js files in each directory).
    const componentDirs = readdirSync(herouiReactComponents, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    const owner = new Map<string, string>();
    for (const dir of componentDirs) {
      const index = readFileSync(join(herouiReactComponents, dir, 'index.js'), 'utf8');
      for (const match of index.matchAll(/export\s*\{([^}]*)\}/gu))
        for (const name of match[1]!.split(','))
          owner.set(
            name
              .trim()
              .split(/\s+as\s+/u)
              .at(-1)!,
            dir,
          );
      for (const match of index.matchAll(/export const (\w+)/gu)) owner.set(match[1]!, dir);
    }
    const missing = [...imported].filter((name) => !owner.has(name));

    expect(missing, '源码导入了 @heroui/react 里找不到的名字').toEqual([]);
    // 3. Other components that will be rendered (jsx(X) and X comes from sibling directories; Context only provides values, does not render styles) are included.
    const used = new Set([...imported].map((name) => owner.get(name)!));
    const files = (dir: string) =>
      readdirSync(join(herouiReactComponents, dir))
        .filter((name) => name.endsWith('.js'))
        .map((name) => readFileSync(join(herouiReactComponents, dir, name), 'utf8'));
    for (const queue = [...used]; queue.length > 0; ) {
      for (const source of files(queue.pop()!)) {
        const siblings = new Map(
          [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/([\w-]+)\//gu)].flatMap(
            (match) => match[1]!.split(',').map((name) => [name.trim(), match[2]!] as const),
          ),
        );
        for (const match of source.matchAll(/\bjsxs?\(\s*(\w+)/gu)) {
          const dir = siblings.get(match[1]!);
          if (dir && !match[1]!.endsWith('Context') && !used.has(dir)) {
            used.add(dir);
            queue.push(dir);
          }
        }
      }
    }
    // 4. The style variants actually called by these components → The component style files of @heroui/styles.
    const variantOwner = new Map<string, string>();
    for (const dir of readdirSync(join(herouiDist, 'components'), { withFileTypes: true }).filter(
      (entry) => entry.isDirectory(),
    )) {
      for (const match of readFileSync(
        join(herouiDist, 'components', dir.name, 'index.js'),
        'utf8',
      ).matchAll(/export\s*\{([^}]*)\}/gu)) {
        for (const name of match[1]!.split(',')) variantOwner.set(name.trim(), dir.name);
      }
    }
    const needed = new Set<string>();
    for (const dir of used) {
      for (const source of files(dir))
        for (const match of source.matchAll(/\b(\w+Variants)\(/gu))
          needed.add(variantOwner.get(match[1]!)!);
    }
    for (const name of imported) if (/Variants$/u.test(name)) needed.add(variantOwner.get(name)!);
    const expected = [...needed]
      .filter((dir) => dir && existsSync(join(herouiDist, 'components', `${dir}.css`)))
      .sort();
    const cssImports = [
      ...read('src/styles/global.css').matchAll(
        /^@import '@heroui\/styles\/components\/([\w-]+)\.css'/gmu,
      ),
    ].map((match) => match[1]);

    expect([...cssImports].sort()).toEqual(expected);
  });

  it('页面与组件不再手写 HeroUI 样式类、不保留原生控件：控件一律经 @heroui/react 组件渲染', () => {
    const blocks = readdirSync(join(herouiDist, 'components'))
      .filter((name) => name.endsWith('.css') && name !== 'index.css')
      .map((name) => name.replace(/\.css$/u, ''));
    // Only whole class names are recognized: classes like `login-card` and `shadow-surface`, which are self-owned classes or utility classes, are not considered part of the HeroUI block.
    const handWritten = new RegExp(
      `class(?:Name)?=["'](?:[^"']*\\s)?(?:${blocks.join('|')})(?:--[\\w-]+|__[\\w-]+)?(?=["'\\s])`,
      'u',
    );
    const native = /<(?:button|input|select|textarea|details|summary|dialog)\b|<a\s/u;
    const files = [
      ...sources('src/components', ['.astro']),
      ...sources('src/layouts', ['.astro']),
      ...sources('src/pages', ['.astro']),
      ...sources('src/react', ['.tsx']),
    ];

    expect(
      files.filter((file) => handWritten.test(read(file))),
      '手写了 HeroUI 样式类',
    ).toEqual([]);
    expect(
      files.filter((file) => native.test(read(file))),
      '保留了原生控件',
    ).toEqual([]);
  });

  it('首页、定价与下载页主按钮使用 lg，页头与 Hero 下载 CTA 同取 primary 且无前置图标', () => {
    const files = [
      ...sources('src/components', ['.astro']),
      ...sources('src/layouts', ['.astro']),
      ...sources('src/pages', ['.astro']),
      ...sources('src/react', ['.tsx']),
    ];
    const largeButtons = files.flatMap((file) =>
      [...read(file).matchAll(/<(?:Button|\w+Button)\b[^>]*\bsize=["{']*lg[^>]*>/gu)].map(
        ([tag]) => ({ file, tag }),
      ),
    );

    expect(largeButtons).toHaveLength(4);
    const download = largeButtons.find((button) => button.file === 'src/react/download-button.tsx');

    expect(download?.tag).toContain('className="download-platform-button"');
    expect(download?.tag).toContain('fullWidth');
    const enterprise = largeButtons.find(
      (button) => button.file === 'src/react/enterprise-contact.tsx',
    );

    expect(enterprise?.tag).toContain('data-plan-cta="enterprise"');
    for (const button of largeButtons.filter(
      (button) => button !== enterprise && button !== download,
    )) {
      expect(button.file).toBe('src/components/home-page.astro');
      expect(button.tag).toMatch(/className="hero-download(?: cta-download)?"/u);
    }

    expect(read('src/components/header.astro')).toMatch(
      /<LinkButton\s+[^>]*data-mac-download\s+variant="primary"/u,
    );
  });

  it('Browser chrome matches the site canvas across system themes', () => {
    for (const source of [
      read('src/layouts/base.astro'),
      read('src/pages/get.astro'),
      read('src/components/locale-gateway.astro'),
    ]) {
      expect(source).toMatch(
        /media="\(prefers-color-scheme: light\)"\s+content=\{lightColors\.surface\}/u,
      );
      expect(source).toContain('media="(prefers-color-scheme: dark)"');
      expect(source).toContain('darkColors.background');
      // HeroUI only recognizes `dark` classes: it adds or removes elements according to the system's appearance before the first frame, and listens for system switching.
      expect(source).toMatch(/matchMedia(?:\?\.)?\('\(prefers-color-scheme: dark\)'\)/u);
      expect(source).toContain("classList.toggle('dark'");
    }
    // Home and download installation paths are no longer fixed in light color: There are no mandatory light-colored exits in the layout.
    const base = read('src/layouts/base.astro');

    expect(base).toContain('content={darkColors.background}');
    expect(base).not.toMatch(/forcedLight|lightSurface|class=\{[^}]*'light'/u);
    expect(
      sources('src/components', ['.astro']).filter((file) => /\blightSurface\b/u.test(read(file))),
    ).toEqual([]);
  });

  it('语言网关只消费 HeroUI 主题变量与按钮形制，不保留硬编码色值', () => {
    const gateway = read('src/components/locale-gateway.astro');

    expect(gateway).toContain("import '../styles/global.css'");
    expect(gateway).not.toMatch(/body\s*\{[^}]*background/u);
    // The language entry is the tertiary button from the default md file of HeroUI (lg is only used for the homepage Hero).
    expect(gateway).toMatch(/<LinkButton\s+[^>]*variant="tertiary"/u);
    expect(gateway).not.toContain('size="lg"');
    expect(gateway).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
  });

  it('登录输入框是 HeroUI 字段与验证码组件：卡片上取 secondary 变体，聚焦只出 HeroUI 焦点环', () => {
    const login = read('src/react/login-flow.tsx');

    expect(login).toMatch(/<TextField\s+[^>]*type="email"[^>]*variant="secondary"/u);
    expect(login).toMatch(/<InputOTP[\s\S]*?variant="secondary"/u);
    expect(login).not.toMatch(/focus:(?:border|ring|outline)-/u);
  });

  it('页面、组件与样式不再出现旧纸墨体系的类名、token、衬线与暖纸背景', () => {
    const files = [
      ...sources('src/components', ['.astro']),
      ...sources('src/layouts', ['.astro']),
      ...sources('src/pages', ['.astro']),
      ...sources('src/react', ['.tsx', '.ts']),
      ...sources('src/styles', ['.css']),
    ];
    const legacy =
      /\b(?:btn-primary|btn-secondary|btn-current|badge-ink|panel-selected|brand-dialog|login-title)\b|\b(?:text|bg|border|divide|ring|fill|stroke)-(?:ink|line|surface-raised|surface-sunken|brand|signal|positive|on-ink|chip)(?:-[a-z]+)?\b|--color-(?:ink|line|surface|brand|signal|positive|on-|overlay-surface|chip|focus|shadow|stroke)|--overlay-alpha-|font-serif|Songti|Georgia|warm-paper/u;
    const offenders = files.filter((file) => legacy.test(read(file)));

    expect(offenders).toEqual([]);
  });

  it('颜色只靠 HeroUI 变量随 `dark` 类切换：样式不写 dark 变体，也不按系统媒体查询改色', () => {
    const files = [
      ...sources('src/components', ['.astro']),
      ...sources('src/layouts', ['.astro']),
      ...sources('src/react', ['.tsx']),
      ...sources('src/styles', ['.css']),
    ];

    expect(files.filter((file) => /\bdark:/u.test(read(file)))).toEqual([]);
    expect(
      sources('src/styles', ['.css']).filter((file) => read(file).includes('prefers-color-scheme')),
    ).toEqual([]);
  });
});
