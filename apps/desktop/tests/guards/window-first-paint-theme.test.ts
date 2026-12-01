/**
 * The static window reads the background color preset by Discord before React rendering.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { darkColors, lightColors } from '../../src/shared/discord-colors.generated.js';

const RENDERER_DIR = join(__dirname, '../..', 'src', 'renderer');
const FLASH_GUARDED_PAGES = ['hub.html', 'login.html', 'onboarding.html'];

it.each(FLASH_GUARDED_PAGES)('%s 的首帧浅色和深色底色与 HeroUI background 一致', (page) => {
  const html = readFileSync(join(RENDERER_DIR, page), 'utf8');

  const rule = readFileSync(join(RENDERER_DIR, 'shared/discord-first-paint.generated.css'), 'utf8');
  const placeholder = html.search(/<style>\s*\/\* pressay-discord-first-paint \*\/\s*<\/style>/u);

  expect(placeholder).toBeGreaterThan(-1);
  expect(placeholder).toBeLessThan(html.indexOf('<script'));
  expect(html).toContain('data-design-theme="discord"');
  const config = readFileSync(join(RENDERER_DIR, '../../vite.config.ts'), 'utf8');
  expect(config).toContain("'./src/renderer/shared/discord-first-paint.generated.css'");
  expect(rule).toContain(`background: ${lightColors.background}`);
  expect(rule).toContain(`background: ${darkColors.background}`);
  expect(html).not.toMatch(/#fff\b|#ffffff\b|#000\b|#000000\b/i);
});

describe('窗口底色与 renderer 首帧同源', () => {
  it('主进程给非透明窗口的底色是 HeroUI background', () => {
    const primaryWindows = readFileSync(
      join(__dirname, '../..', 'src', 'main', 'windows', 'primary-windows.ts'),
      'utf8',
    );

    expect(primaryWindows).toContain(
      'nativeTheme.shouldUseDarkColors ? darkColors.background : lightColors.background',
    );
  });

  it('跟随系统的窗口在入口模块里于首次 render 前接管 HeroUI 的 dark 类', () => {
    for (const entry of ['hub', 'login', 'onboarding', 'capsule', 'alert']) {
      const source = readFileSync(join(RENDERER_DIR, entry, 'main.tsx'), 'utf8');
      const follow = source.indexOf('followSystemColorScheme();');
      expect(follow, entry).toBeGreaterThan(-1);
      expect(follow, entry).toBeLessThan(source.indexOf('createRoot('));
    }
  });
});
