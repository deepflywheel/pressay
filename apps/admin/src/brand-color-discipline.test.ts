// @vitest-environment jsdom

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ENTITLEMENT_CHIP_COLORS, PROVIDER_STATUS_CHIP_COLORS, StatusChip } from './ui.js';

/**
 * Admin's Design Language Rules: The control surface is located at the product behavior (HeroUI Discord topic).
 * Only the parts on the Admin side that can be determined by the machine are asserted here; the generated colors are covered by the product theme reconciliation.
 */

const sourceRoot = dirname(fileURLToPath(import.meta.url));
const appRoot = join(sourceRoot, '..');
const read = (relative: string): string => readFileSync(join(sourceRoot, relative), 'utf8');
const sources = readdirSync(sourceRoot)
  .filter((name) => /\.(ts|tsx)$/u.test(name) && !/\.test\./u.test(name))
  .map((name) => ({ name, text: read(name) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Admin 设计语言纪律', () => {
  it('样式入口只消费 HeroUI 样式包与共享 token，按约定顺序导入', () => {
    const imports = [...read('styles.css').matchAll(/^@import\s+'([^']+)';/gmu)].map(
      (match) => match[1],
    );

    expect(imports).toEqual(['tailwindcss', '@heroui/styles', '../../../theme/discord.css']);
  });

  it('样式不写字面色值、渐变、衬线字体，也不用媒体查询改颜色', () => {
    const css = readdirSync(sourceRoot)
      .filter((name) => name.endsWith('.css'))
      .map(read)
      .join('\n')
      .replace(/\/\*[\s\S]*?\*\//gu, '');

    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color-mix)\s*\(/iu);
    expect(css).not.toMatch(/(?:radial|linear|conic)-gradient\s*\(/u);
    expect(css).not.toMatch(/prefers-color-scheme/u);
    expect(css).not.toMatch(/font-family|(?<!sans-)\bserif\b|Georgia/u);
  });

  it('不重定义 HeroUI 的块名，自定义类与 HeroUI 样式不叠加', () => {
    const css = readdirSync(sourceRoot)
      .filter((name) => name.endsWith('.css'))
      .map(read)
      .join('\n')
      .replace(/\/\*[\s\S]*?\*\//gu, '');
    const heroBlocks =
      /\.(?:button|card|chip|link|kbd|label|description|surface|tabs|tag|badge|header|modal|menu|tooltip|input|avatar|toolbar|calendar|alert|alert-dialog|table|select|separator|textfield|textarea|spinner|switch|skeleton|drawer)(?![\w-])/u;
    const selectors = [...css.matchAll(/([^{}@;]+)\{/gu)].map((match) => match[1]!.trim());

    expect(selectors.filter((selector) => heroBlocks.test(selector))).toEqual([]);
  });

  it('有 HeroUI 组件的界面元素一律直接用组件：不写原生控件，也不手拼 HeroUI 样式类', () => {
    // The official render properties of the HeroUI component only handle the container elements (article, h1, small, etc.), and do not include custom code.
    const renderProps = /render=\{\(props\) => <\w+ \{\.\.\.props\} \/>\}/gu;
    const native =
      /<(select|option|table|thead|tbody|tr|td|th|button|a|form|textarea|label|input|h[1-6]|p|small|strong|br)\b/gu;
    const code = (text: string) =>
      text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
    const found = sources.flatMap(({ name, text }) =>
      [...code(text).replace(renderProps, '').matchAll(native)].map(
        (match) => `${name}:<${match[1]}`,
      ),
    );

    expect(found).toEqual([]);
    // Each of the digital, date-time, and slider inputs has its own HeroUI component (NumberField, DatePicker, Slider), and does not rely on changing the input box type.
    const typedInputs = sources.filter(({ text }) =>
      /type=["'](?:range|number|date|time|datetime-local)["']/u.test(code(text)),
    );

    expect(typedInputs.map(({ name }) => name)).toEqual([]);

    const heroBem =
      /^(?:button|card|chip|link|kbd|label|description|separator|textfield|textarea|input|alert|tabs|modal|select|surface|table-root|empty-state|typography|skeleton|spinner|drawer)(?:--[\w-]+)?$|^(?:table|select|tabs|modal|card|chip|alert|link|list-box|number-field|search-field|drawer)__/u;
    const tokens = sources.flatMap(({ name, text }) =>
      [...text.matchAll(/className="([^"]+)"/gu)].flatMap((match) =>
        match[1]!.split(/\s+/u).map((token) => ({ name, token })),
      ),
    );

    expect(
      tokens
        .filter(({ token }) => heroBem.test(token))
        .map(({ name, token }) => `${name}:${token}`),
    ).toEqual([]);
  });

  it('源码不再引用纸墨朱旧 token、内联色变量或 dark: 变体', () => {
    for (const { name, text } of sources) {
      expect(text, name).not.toMatch(
        /--color-(?:ink|brand|surface-raised|surface-sunken|line|signal|positive|on-ink|on-overlay|overlay-surface|shadow|focus)\b/u,
      );
      expect(text, name).not.toMatch(/[\s"'`]dark:[a-z]/u);
      expect(text, name).not.toMatch(/setProperty\(/u);
    }
  });

  it('跟随系统外观只切换 HeroUI 的 dark 类，theme-color 取 HeroUI background 两档', () => {
    const scheme = read('color-scheme.ts');

    expect(scheme).toContain("'(prefers-color-scheme: dark)'");
    expect(scheme).toContain("classList.toggle('dark'");
    expect(scheme).not.toMatch(/lightColors|darkColors/u);

    const html = readFileSync(join(appRoot, 'index.html'), 'utf8');
    expect(html).toContain('data-design-theme="discord"');
    const themeColors = [
      ...html.matchAll(/<meta\s+name="theme-color"\s+media="([^"]+)"\s+content="([^"]+)"\s*\/>/gu),
    ].map((match) => [match[1], match[2]]);

    expect(themeColors).toEqual([
      ['(prefers-color-scheme: light)', '%PRESSAY_DISCORD_LIGHT%'],
      ['(prefers-color-scheme: dark)', '%PRESSAY_DISCORD_DARK%'],
    ]);
  });

  it('Free 用中性色，Pro 用强调蓝，两个归属徽标都用小号柔和样式', () => {
    expect(ENTITLEMENT_CHIP_COLORS).toEqual({ free: 'default', pro: 'accent' });
    const cases = [
      { plan: 'free', label: 'Free', color: 'default' },
      { plan: 'pro', label: 'Pro', color: 'accent' },
    ] as const;

    for (const { plan, label, color } of cases) {
      render(createElement(StatusChip, { color: ENTITLEMENT_CHIP_COLORS[plan], children: label }));
      const chip = screen.getByText(label).closest('.chip')!;
      expect([...chip.classList]).toEqual(
        expect.arrayContaining([`chip--${color}`, 'chip--soft', 'chip--sm']),
      );
      expect(chip.classList.contains('chip--success')).toBe(false);
    }
  });

  it('链接取 HeroUI Link 默认（前景色、悬停才出下划线），不常驻下划线也不改色', () => {
    const links = sources.flatMap(({ name, text }) =>
      [...text.matchAll(/<Link\b[^>]*>/gu)].map((match) => ({ name, tag: match[0] })),
    );

    expect(links.map(({ name }) => name)).toContain('speech.tsx');
    expect(
      links.filter(({ tag }) => /className=/u.test(tag)).map(({ name, tag }) => `${name}:${tag}`),
    ).toEqual([]);
  });

  it('侧栏当前所在取中性 default 底与 500 字重，不着强调蓝；菜单项取 Pro 的 16px 圆角', () => {
    const css = read('styles.css').replace(/\/\*[\s\S]*?\*\//gu, '');
    const current = css.match(/\.admin-nav-item\[aria-current='page'\]\s*\{([^}]*)\}/u)?.[1] ?? '';

    expect(current).toContain('--button-bg: var(--default)');
    expect(current).toContain('font-medium');
    expect(current).not.toMatch(/accent/u);
    // The Pro sidebar menu items are 16px rounded rectangles, unlike the default full capsule style of HeroUI buttons.
    const item = css.match(/\.admin-nav-item\s*\{([^}]*)\}/u)?.[1] ?? '';

    expect(item).toContain('rounded-2xl');
  });

  it('行内破坏性入口取 danger-soft，失败提示条的重试取同状态色 danger（Pro 订单表、HeroUI Alert）', () => {
    const main = read('speech.tsx');

    expect(main).toContain("variant={provider.enabled ? 'danger-soft' : 'tertiary'}");
    for (const name of ['timing-page.tsx', 'timing-details.tsx']) {
      const retries = [
        ...read(name).matchAll(
          /<Button\b((?:=>|[^>])*?)>\s*\{t\('timing\.retry'\)\}\s*<\/Button>/gu,
        ),
      ];
      expect(retries.length, name).toBeGreaterThan(0);
      for (const [, props] of retries) expect(props, name).toContain('variant="danger"');
    }
  });

  it('供应商启用是成功状态而非 Pro 归属，停用为中性', () => {
    expect(PROVIDER_STATUS_CHIP_COLORS).toEqual({ enabled: 'success', disabled: 'default' });
    expect(Object.values(PROVIDER_STATUS_CHIP_COLORS)).not.toContain('accent');
    const main = read('speech.tsx');

    expect(main).toContain(
      "PROVIDER_STATUS_CHIP_COLORS[provider.enabled ? 'enabled' : 'disabled']",
    );
    expect(main).not.toContain("provider.enabled ? 'pro' : 'free'");
  });

  it('等待按 HeroUI 官方用法：提交中取按钮 pending，区块加载取 Skeleton，不再以纯文字或改按钮文字表达等待', () => {
    for (const { name, text } of sources) {
      // Old approach: During submission, change the button text to “Processing…”. Also, only one line of text should be displayed for each page to reduce complexity.
      expect(text, name).not.toMatch(/\? t\('common\.process'\)/u);
      expect(text, name).not.toMatch(/className="admin-loading"/u);
    }
    const main = read('main.tsx');

    expect(main.match(/<PendingButton\b/gu)?.length).toBe(2);
    expect(read('speech.tsx')).toContain('<PendingButton');
    for (const button of main.matchAll(/<PendingButton\b[^>]*>/gu)) {
      expect(button[0]).not.toMatch(/isDisabled=\{busy(?: \|\||\})/u);
    }

    expect(read('ui.tsx')).toContain(
      '<Spinner aria-label={t(\'common.process\')} color="current" size="sm" />',
    );
  });
});
