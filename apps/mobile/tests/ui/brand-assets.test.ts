import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import colors from '../../src/ui/discord-colors.generated.json';
import { describe, expect, it } from 'vitest';
import {
  expectSourceToContain,
  read,
  code,
  keyboardSources,
  surfaceSources,
  mobileRoot,
} from '../support/mobile-source';

const { lightColors } = colors;

describe('移动端品牌资源与启动界面', () => {
  it('冷启动与 JS 状态恢复使用一致品牌占位且不泄露框架默认界面', () => {
    const launchScreen = read('ios/PressayMobile/LaunchScreen.storyboard');
    const launchMark = read('ios/PressayMobile/Images.xcassets/LaunchMark.imageset/LaunchMark.svg');
    const router = read('src/app/App.tsx');

    expect(launchScreen).toContain('image="LaunchMark"');
    expect(launchScreen).toContain('image="LaunchWordmark"');
    expect(launchScreen).not.toContain('text="Pressay"');
    // The startup font is the same outline as the composite font layer: each stroke appears as it is, without any symbol layers, and no font is declared.
    const wordmark = readFileSync(
      path.join(mobileRoot, '../../packages/assets/brand/logo/wordmark.svg'),
      'utf8',
    );
    const logotype = /<g id="logotype"[^>]*>([\s\S]*?)<\/g>/u.exec(wordmark)?.[1] ?? '';
    const strokes = [...logotype.matchAll(/ d="([^"]+)"/gu)].map((match) => match[1]);

    expect(strokes.length).toBeGreaterThan(0);
    const launchWordmark = read(
      'ios/PressayMobile/Images.xcassets/LaunchWordmark.imageset/LaunchWordmark.svg',
    );
    for (const stroke of strokes) expect(launchWordmark).toContain(` d="${stroke}"`);

    expect(launchWordmark).toContain('<g id="logotype" transform="translate(62.28 0)"');
    expect(launchWordmark).toContain('viewBox="64.61 7 182.57 45.01"');
    expect(launchWordmark).not.toMatch(/id="symbol"|font-family|<text\b/u);
    expect(read('../../scripts/artwork/generate-app-icons.mjs')).toContain(
      'LaunchWordmark.imageset/LaunchWordmark.svg',
    );
    expect(launchScreen).not.toContain('PressayMobile');
    expect(launchScreen).not.toContain('Powered by React Native');
    expect(router).toContain('<Wordmark height={42} />');
    expect(router).not.toContain('style={styles.loadingWordmark}>Pressay');
    expect(router).not.toContain('<ActivityIndicator');
    // The startup logo generates a chain derived from the application icon: The same emphasis on a pure blue background, the same three-pixel pure white design, and optical transformation.
    // No more hand-drawn approximations; Android Adaptive Base generates handwritten resources that cannot be reached by chain pipes, and also accounts for this background color.
    const appIcon = readFileSync(
      path.join(mobileRoot, '../../packages/assets/brand/icon/app-icon.svg'),
      'utf8',
    );
    const iconGround = lightColors.accent.toUpperCase();

    expect(read('../../scripts/artwork/generate-app-icons.mjs')).toContain(
      'LaunchMark.imageset/LaunchMark.svg',
    );
    for (const svg of [appIcon, launchMark]) {
      expect(svg).toContain(`fill="${iconGround}"`);
      expect(svg).toContain('transform="translate(-0.00382865 2.24592851) scale(0.99497735)"');
      expect(svg).toContain('d="M14 10 A12.85 9 0 0 1 14 28"');
      expect(svg).toContain('stroke="#FFFFFF" stroke-width="4.4"');
      expect(svg).not.toMatch(/Gradient|stop-color|opacity=/u);
    }

    expect(launchMark).toContain('rx="230"');
    expect(launchMark).not.toMatch(
      /#(?:B7332B|BB372F|B32F28|F6F4EE|9286ff|5545f7|3727ed|0F89FB|0081F2|FCFCFC)/i,
    );
    const adaptiveGround = read('android/app/src/main/res/drawable/ic_launcher_background.xml');

    expect(adaptiveGround).toContain(`<solid android:color="${iconGround}" />`);
    expect(adaptiveGround).not.toMatch(/<gradient/u);
  });

  it('应用内品牌标记直接使用统一设计源生成的转曲组合标', () => {
    const primitives = read('src/ui/primitives.tsx');
    const generator = read('../../scripts/artwork/generate-app-icons.mjs');

    expect(primitives).toContain("import pressayMark from '../assets/pressay-mark.png'");
    expect(primitives).toContain(
      "import pressayWordmarkSymbol from '../assets/pressay-wordmark-symbol.png'",
    );
    expect(primitives).toContain(
      "import pressayWordmarkLogotype from '../assets/pressay-wordmark-logotype.png'",
    );
    expect(primitives).toContain('source={pressayMark}');
    expect(primitives).not.toContain('pressay-app-icon.png');
    expect(primitives).not.toMatch(/>Pressay<\/Text>/u);
    execFileSync(process.execPath, [
      path.join(mobileRoot, '../../scripts/artwork/generate-app-icons.mjs'),
      '--check-sources',
    ]);

    expect(generator).toContain('`pressay-mark${suffix}.png`');
    expect(generator).toContain('`pressay-wordmark-${part}${suffix}.png`');
    // Brand dual color on the page surface: The symbol is set to accent, and the combined label layer is set to foreground.
    const brandMark = code(primitives).split('export function BrandMark')[1]!.split('\n}\n')[0]!;

    expect(brandMark).toContain('tintColor: theme.accent');
    const wordmark = code(primitives).split('export function Wordmark')[1]!.split('\n}\n')[0]!;

    expectSourceToContain(
      wordmark,
      'source={pressayWordmarkSymbol} style={[layer, {tintColor: theme.accent}]}',
    );
    expectSourceToContain(
      wordmark,
      'source={pressayWordmarkLogotype} style={[layer, {tintColor: theme.foreground}]}',
    );
    for (const part of ['symbol', 'logotype']) {
      for (const suffix of ['', '@2x', '@3x']) {
        expect(
          existsSync(path.join(mobileRoot, `src/assets/pressay-wordmark-${part}${suffix}.png`)),
          `${part}${suffix}`,
        ).toBe(true);
      }
    }

    // The brand horizontal combination label is placed at the top of the keyboard: The shared RN surfaces at both ends are rasterized from the same wordmark.svg file and colored with a single ink color.
    // Neither Unicode characters nor a custom font is required for reproduction.
    const keyboardIcons = read('scripts/generate-icons.mjs');

    expect(keyboardIcons).toContain(
      "new URL('../../../packages/assets/brand/logo/wordmark.svg', import.meta.url)",
    );
    expect(code(surfaceSources())).toContain("source={require('./icons/wordmark.png')}");
    expectSourceToContain(code(surfaceSources()), 'tintColor: color }}');
    expect(code(keyboardSources())).not.toContain('◖');
  });
});
