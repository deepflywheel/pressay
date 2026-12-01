import { expectSourceToContain } from '../../../../../tests/support/source-matching';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PRACTICE_EXAMPLES } from '../../../src/renderer/onboarding/practice-examples.js';
import { OnboardingShell } from '../../../src/renderer/shared/onboarding-shell.js';

const desktopIcons = new URL('../../../public/app-icons/', import.meta.url);
const sharedIcons = new URL('../../../../../packages/assets/app-illustrations/', import.meta.url);
const practiceIconFiles = [...new Set(PRACTICE_EXAMPLES.map(({ icon }) => `${icon}.webp`))];
const sharedIconFiles = new Map(readdirSync(sharedIcons).map((file) => [file.toLowerCase(), file]));
const sharedPracticeIcons = practiceIconFiles.flatMap((desktopFile) => {
  const sharedFile = sharedIconFiles.get(desktopFile.toLowerCase());
  return sharedFile ? [{ desktopFile, sharedFile }] : [];
});

describe('首次设置共用窗口骨架', () => {
  it('登录页只呈现三个阶段，不能跳过登录进入设置或体验', () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingShell, {
        stage: 'signUp',
        platform: 'darwin',
        children: '邮箱登录',
      }),
    );

    expect(html.match(/data-stage-key=/gu)).toHaveLength(3);
    expect(html).toContain('aria-current="step"');
    expect(html).toContain('账号');
    expect(html).toContain('设置');
    expect(html).toContain('体验一下');
    expect(html).toContain('data-platform="darwin"');
    expect(html).not.toContain('data-testid="onboarding-close"');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('欢迎');
  });

  it.each(['signUp', 'setUp', 'tryIt'] as const)(
    '在 %s 阶段，三个标签均不可点击或聚焦',
    (stage) => {
      const html = renderToStaticMarkup(
        createElement(OnboardingShell, {
          stage,
          platform: 'win32',
          children: '权限',
        }),
      );
      const stages = html.slice(html.indexOf('<ol'), html.indexOf('</ol>'));

      expect(stages.match(/data-stage-key=/gu)).toHaveLength(3);
      expect(stages).not.toMatch(/<(?:button|a)\b|tabindex|role="button"/u);
      expect(html).not.toContain('data-step-key');
    },
  );

  it('引导与登录的动作按钮取 HeroUI 默认中号，登录卡照认证卡尺寸', () => {
    const renderer = new URL('../../../src/renderer/', import.meta.url);
    for (const file of [
      'onboarding/step-pages.tsx',
      'onboarding/shortcut-step.tsx',
      'onboarding/language-step.tsx',
      'onboarding/microphone-check.tsx',
      'onboarding/survey-step.tsx',
      'onboarding/practice-step.tsx',
      'onboarding/practice-edit-step.tsx',
      'onboarding/permissions-step.tsx',
      'shared/sign-in.tsx',
    ]) {
      // Only constraint button positions: The removable tag on the language page is HeroUI Tag, and its LG position is the same as the SM button.
      expect(readFileSync(new URL(file, renderer), 'utf8')).not.toMatch(
        /<Button\b[^>]*\bsize="lg"/u,
      );
    }
    const signIn = readFileSync(new URL('shared/sign-in.tsx', renderer), 'utf8');

    expect(signIn).toContain(
      '<Card className="sign-in-card mx-auto w-full max-w-sm gap-0 p-6 text-center">',
    );
    expect(signIn).toContain('text-xl font-semibold tracking-tight');
    // Permission card placed directly on the background: HeroUI default card, no need for secondary gray card.
    const permissions = readFileSync(new URL('onboarding/permissions-step.tsx', renderer), 'utf8');

    expect(permissions).toContain('<Card data-permission={permission}');
    expect(permissions).not.toContain('variant="secondary"');
  });

  it('引导字号只取 HeroUI 字阶，单句失败提示用 Alert 标题行，语言用可移除标签，品牌只用组合标', () => {
    const renderer = new URL('../../../src/renderer/', import.meta.url);
    const read = (file: string): string => readFileSync(new URL(file, renderer), 'utf8');
    // The practice host uses the input box of a third-party application, which is not included in this list; the text guiding the user does not have additional font sizes such as 15 or 17px.
    for (const file of [
      'onboarding/practice-guide.tsx',
      'onboarding/practice-value.tsx',
      'onboarding/language-step.tsx',
      'onboarding/layout.tsx',
      'onboarding/step-pages.tsx',
      'shared/onboarding-shell.tsx',
    ]) {
      expect(read(file)).not.toMatch(/text-\[(?:11|13|15|17|19)px\]/u);
    }

    expect(read('onboarding/practice-guide.tsx')).toContain('text-sm leading-6 text-muted');
    expect(read('onboarding/practice-guide.tsx')).toContain(
      'text-base font-medium italic leading-7',
    );
    for (const file of [
      'shared/sign-in.tsx',
      'onboarding/permissions-step.tsx',
      'onboarding/microphone-check.tsx',
    ]) {
      const source = read(file);
      expect(source).toContain('<Alert.Title>');
      expect(source).not.toContain('<Alert.Description');
    }
    const language = read('onboarding/language-step.tsx');

    expectSourceToContain(language, '<TagGroup');
    expectSourceToContain(language, '<Tag.RemoveButton data-language-chip');
    expect(language).not.toMatch(/<Button[^>]*data-language-chip/u);
    const shell = read('shared/onboarding-shell.tsx');

    expect(shell).toContain('<PressayWordmark height={20}');
    expect(shell).not.toMatch(/<span>Pressay<\/span>/u);
    expectSourceToContain(
      read('onboarding/permissions-step.tsx'),
      '<Button variant="tertiary" isIconOnly aria-label={t(\'onboarding.permission_help\')}',
    );
  });

  it.each(['backdrop.webp', 'backdrop-dark.webp'])(
    '随包背景 %s 与产品共享素材逐字节一致，离线不依赖官网',
    (file) => {
      // composition「Marketing Background」: The desktop mockup and the website share the same background rendered with the same pair of code, one light and one dark, with each byte identical.
      const desktop = readFileSync(new URL(`../../../public/artwork/${file}`, import.meta.url));
      const shared = readFileSync(
        new URL(`../../../../../packages/assets/backdrops/${file}`, import.meta.url),
      );

      expect(desktop.equals(shared)).toBe(true);
      const css = readFileSync(
        new URL('../../../src/renderer/shared/onboarding-shell.css', import.meta.url),
        'utf8',
      );

      expect(css).toContain(`url('../../../public/artwork/${file}')`);
      expect(css).not.toMatch(/https?:\/\//u);
    },
  );

  it('深色下铺深色那张背景，不隐藏、不对浅色图压暗', () => {
    // onboarding「Window Skeleton」: Choose the light or dark version based on the current topic; the dark version can only be switched by `.dark`.
    const css = readFileSync(
      new URL('../../../src/renderer/shared/onboarding-shell.css', import.meta.url),
      'utf8',
    );
    const dark = css.slice(css.indexOf('.dark .onboarding-artwork::before'));
    const rule = dark.slice(0, dark.indexOf('}'));

    expect(rule).toContain('.dark .onboarding-backdrop::before');
    expect(rule).toContain("background-image: url('../../../public/artwork/backdrop-dark.webp')");
    expect(rule).not.toMatch(/display:\s*none|filter|opacity/u);
    expect(css).not.toMatch(/prefers-color-scheme/u);
  });

  it.each(practiceIconFiles)('练习场景引用的 %s 图标存在于桌面静态资源中', (file) => {
    expect(readFileSync(new URL(file, desktopIcons)).length).toBeGreaterThan(0);
  });

  it.each(sharedPracticeIcons)(
    '练习场景的 $desktopFile 图标与同名共享素材字节一致',
    ({ desktopFile, sharedFile }) => {
      const desktop = readFileSync(new URL(desktopFile, desktopIcons));
      const shared = readFileSync(new URL(sharedFile, sharedIcons));
      expect(desktop.equals(shared)).toBe(true);
    },
  );
});
