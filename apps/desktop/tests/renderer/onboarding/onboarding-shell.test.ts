import { expectSourceToContain } from '../../../../../tests/support/source-matching';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PRACTICE_EXAMPLES } from '../../../src/renderer/onboarding/practice-examples.js';
import { OnboardingShell, OnboardingSplit } from '../../../src/renderer/shared/onboarding-shell.js';

const desktopIcons = new URL('../../../public/app-icons/', import.meta.url);
const sharedIcons = new URL('../../../../../packages/assets/app-illustrations/', import.meta.url);
const practiceIconFiles = [...new Set(PRACTICE_EXAMPLES.map(({ icon }) => `${icon}.webp`))];
const sharedIconFiles = new Map(readdirSync(sharedIcons).map((file) => [file.toLowerCase(), file]));

describe('首次设置共用窗口骨架', () => {
  it('登录窗口为辅助技术保留三阶段进度，不能跳过登录进入设置或体验', () => {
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
    expect(html).toContain('class="sr-only"');
    expect(html).toContain('onboarding-mist pressay-ridge');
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

  it('引导与登录的动作按钮取 HeroUI 默认中号，登录卡采用独立居中排版', () => {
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
      '<Card className="sign-in-card mx-auto w-full max-w-[412px] gap-0 text-center">',
    );
    expect(signIn).toContain('text-3xl font-semibold tracking-tight');
    expect(signIn).toContain('aria-label={t(label)}');
    expect(signIn).toContain("placeholder={t('auth.email_address')}");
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

    expect(read('onboarding/practice-guide.tsx')).toContain('text-base leading-7 text-muted');
    expect(read('onboarding/practice-guide.tsx')).toContain('text-xl font-medium leading-[1.75]');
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

  it.each(['ridge', 'shore'])('引导使用随包 %s 背景，离线不依赖官网', (name) => {
    const css = readFileSync(
      new URL('../../../src/renderer/shared/landscapes.css', import.meta.url),
      'utf8',
    );
    expect(css).toContain(`url('@pressay/assets/backdrops/${name}.webp')`);
    expect(css).not.toMatch(/https?:\/\//u);
    const html = renderToStaticMarkup(
      createElement(OnboardingSplit, {
        children: '任务',
        shore: name === 'shore',
        visual: '预览',
      }),
    );
    expect(html).toContain(`onboarding-image pressay-${name}`);
    expect(html).toContain('预览');
  });

  it('深色下保留背景并单独调节遮罩，前景内容不随之变暗', () => {
    const css = readFileSync(
      new URL('../../../src/renderer/shared/onboarding-shell.css', import.meta.url),
      'utf8',
    );
    for (const selector of ['.dark .onboarding-image::after', '.dark .onboarding-mist']) {
      expect(css).toContain(selector);
      const dark = css.slice(css.indexOf(selector));
      const rule = dark.slice(0, dark.indexOf('}'));
      expect(rule).toMatch(/opacity: 0\.\d+/u);
      expect(rule).not.toMatch(/display:\s*none|filter/u);
    }
    expect(css).not.toMatch(/prefers-color-scheme|https?:\/\//u);
  });

  it.each(practiceIconFiles)('练习场景引用的 %s 图标存在于桌面静态资源中', (file) => {
    expect(readFileSync(new URL(file, desktopIcons)).length).toBeGreaterThan(0);
  });

  it.each(practiceIconFiles)('练习场景的 %s 图标与同名共享素材字节一致', (file) => {
    const sharedFile = sharedIconFiles.get(file.toLowerCase());
    if (!sharedFile) throw new Error(`Missing shared icon for ${file}`);
    const desktop = readFileSync(new URL(file, desktopIcons));
    expect(desktop.equals(readFileSync(new URL(sharedFile, sharedIcons)))).toBe(true);
  });

  it('不同应用使用各自的图标', () => {
    const icons = practiceIconFiles.map((file) =>
      readFileSync(new URL(file, desktopIcons), 'base64'),
    );
    expect(new Set(icons).size).toBe(icons.length);
  });
});
