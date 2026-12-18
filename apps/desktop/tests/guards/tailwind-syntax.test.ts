import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Tailwind v4 syntax guards.
 *
 * In v3, `bg-[--color-float]` is a shorthand for `bg-[var(--color-float)]`.
 * v4 has been changed to `bg-(--color-float)`. The old version **does not report errors, but it silently does not generate any CSS**.
 * We have encountered it once: the accent colors for the entire application (selected state, error red, success green, separator line)
 * Several interfaces have failed, but the build, type checking, and lint all passed with flying colors.
 *
 * The variables defined in `@theme` will inherently derive named utility classes (`bg-accent-soft`, `text-danger`).
 * So the correct way to write it is to directly use the class names, instead of using CSS variable interpolation.
 */
const rendererRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../src/renderer',
);

function collectSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(target);
    return /\.(tsx?|css)$/.test(entry.name) ? [target] : [];
  });
}

describe('Tailwind 类名语法', () => {
  it('不使用 v3 的 CSS 变量简写——它在 v4 下会静默失效', () => {
    const offenders: string[] = [];

    for (const file of collectSourceFiles(rendererRoot)) {
      const source = readFileSync(file, 'utf8');
      // Only check the `[--foo]` in the utility class; the declarations in `var(--foo)` and `@theme` are not affected.
      for (const match of source.matchAll(/[a-z-]+-\[--[a-z-]+\]/g)) {
        offenders.push(`${path.relative(rendererRoot, file)} → ${match[0]}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('HeroUI 主题与 Pressay 自有 token 都能作为具名工具类使用', () => {
    // Theme: HeroUI Default Theme: Semantic colors (background, foreground, accent, etc.) registered by @heroui/styles;
    // Pressay only adds a series of floating surfaces, with colors from the official Discord preset.
    // The theme.css file must be imported in this order, otherwise it will be misinterpreted as variable interpolation without anyone realizing it.
    const theme = readFileSync(path.join(rendererRoot, 'shared/theme.css'), 'utf8');
    const imports = [
      `@import 'tailwindcss'`,
      `@import '@heroui/styles'`,
      `@import '../../../../../theme/discord.css'`,
      `@import './discord-overlay.generated.css'`,
    ].map((line) => theme.indexOf(line));

    expect(imports.every((index) => index > -1)).toBe(true);
    expect([...imports].sort((left, right) => left - right)).toEqual(imports);

    const floatColors = [
      'float',
      'float-foreground',
      'float-success',
      'float-warning',
      'float-danger',
      'float-shadow',
    ];
    const generated = readFileSync(
      path.join(rendererRoot, 'shared/discord-overlay.generated.css'),
      'utf8',
    );
    const missing = floatColors.filter((color) => !generated.includes(`--color-${color}:`));

    expect(missing).toEqual([]);
  });

  it('renderer 不再引用已从 token 包删除的旧语义名', () => {
    // The names from the paper-marker era will not cause errors in v4; they will simply be silently ignored, and no CSS will be generated—the entire color scheme will disappear silently.
    const retired =
      /\b(?:bg|text|border|from|to|ring|divide|outline|fill|stroke)-(?:ink|ink-muted|ink-subtle|ink-faint|line|line-strong|surface-sunken|surface-raised|brand|brand-soft|brand-border|signal|positive|overlay-surface|on-overlay|on-ink)\b|--color-(?:ink|line|brand|signal|positive|shadow|surface-sunken|surface-raised|overlay-surface|on-overlay|on-ink)\b|--overlay-alpha-/u;
    const offenders = collectSourceFiles(rendererRoot)
      .filter((file) => {
        // An icon import such as arrow-down-to-line is a module path, not a gradient stop.
        const source = readFileSync(file, 'utf8').replace(
          /from ['"]@iconify-icons\/gravity-ui\/[a-z0-9-]+['"]/gu,
          '',
        );
        return retired.test(source);
      })
      .map((file) => path.relative(rendererRoot, file));

    expect(offenders).toEqual([]);
  });

  it('production 共享主题不携带非正式 Profile token', () => {
    const theme = readFileSync(path.join(rendererRoot, 'shared/theme.css'), 'utf8');

    expect(theme).not.toContain('environment-dev');
    expect(theme).not.toContain('environment-e2e');
  });
});
