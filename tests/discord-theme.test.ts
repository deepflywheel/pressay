import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

it('官方 Discord 预设可复现各端主题产物，移动端保留 HeroUI 自带的组件状态', () => {
  const script = fileURLToPath(new URL('../scripts/theme/generate.mjs', import.meta.url));

  expect(() => execFileSync(process.execPath, [script, '--check'])).not.toThrow();

  const nativeCss = readFileSync(
    new URL('../apps/mobile/src/discord.generated.css', import.meta.url),
    'utf8',
  );
  expect(nativeCss).toContain('@variant light');
  expect(nativeCss).toContain('@variant dark');
  expect(nativeCss).not.toMatch(/--[\w-]+-(?:hover|soft|active):/u);
});

it('Swift 和 Kotlin 提供浅深启动底色，胶囊使用同一个深色底', () => {
  const swift = readFileSync(
    new URL(
      '../apps/mobile/ios/PressayKeyboard/PressayDesignColors.generated.swift',
      import.meta.url,
    ),
    'utf8',
  );
  const kotlin = readFileSync(
    new URL(
      '../apps/mobile/android/app/src/main/java/com/deepflywheel/pressay/PressayDesignColors.generated.kt',
      import.meta.url,
    ),
    'utf8',
  );

  expect(swift).toContain('static let background = UIColor { traits in');
  expect(swift).toContain('static let float = UIColor(red:');
  expect(kotlin).toContain('fun background(dark: Boolean): Int');
  expect(kotlin).toContain('val float: Int =');
});
