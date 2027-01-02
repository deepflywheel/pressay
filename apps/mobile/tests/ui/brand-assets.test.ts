import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { WORDMARK_ASPECT } from '../../src/assets/brand';
import { WORDMARK_HEIGHT, WORDMARK_WIDTH } from '../../src/keyboard/geometry';
import colors from '../../src/ui/discord-colors.generated.json';
import {
  expectSourceToContain,
  read,
  code,
  keyboardSources,
  surfaceSources,
  mobileRoot,
} from '../support/mobile-source';

const { lightColors, darkColors } = colors;
const assetRoot = 'ios/PressayMobile/Images.xcassets';
const mark = read('../../packages/assets/brand/logo/mark.svg');
const wordmark = read('../../packages/assets/brand/logo/wordmark-compact.svg');
const paths = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/gu)].map((match) => match[1]);

/** Compare actual transparency with the source outline, including ink at the edge of each glyph. */
async function assertMask(file: string, source: string, width: number, height = width) {
  const raster = sharp(path.join(mobileRoot, file));
  expect(await raster.metadata(), file).toMatchObject({ width, height, hasAlpha: true });
  const mask = await raster.extractChannel('alpha').raw().toBuffer();
  const reference = await sharp(Buffer.from(source), { density: 288 })
    .resize(width, height, { fit: 'fill' })
    .extractChannel('alpha')
    .raw()
    .toBuffer();
  // Allow minor antialiasing variation when the rendering engine differs between platforms.
  const error = mask.reduce((sum, value, i) => sum + Math.abs(value - reference[i]!), 0);
  expect(error / mask.length, file).toBeLessThan(3);
}

describe('移动端品牌资源与启动界面', () => {
  it('启动与状态恢复均使用完整品牌轮廓且无框架占位或系统字体替代', () => {
    const launchScreen = read('ios/PressayMobile/LaunchScreen.storyboard');
    const router = read('src/app/App.tsx');
    expect(launchScreen).toContain('image="LaunchMark"');
    expect(launchScreen).toContain('image="LaunchWordmark"');
    expect(launchScreen).not.toMatch(/text="Pressay"|PressayMobile|Powered by React Native/u);
    expect(router).toContain('if (!ready) return <KeyboardHandoffScreen />');
    expect(router).toContain('if (!preferencesSettled) return <KeyboardHandoffScreen />');
    const handoff = read('src/app/features/onboarding/KeyboardHandoffScreen.tsx');
    expect(handoff).toContain('<BrandMark size={MARK_SIZE} />');
    expect(handoff).toContain('<Wordmark height={NAME_HEIGHT} />');
    expect(router).not.toContain('style={styles.loadingWordmark}>Pressay');
    expect(router).not.toContain('<ActivityIndicator');

    expect(paths(mark)).toHaveLength(1);
    expect(paths(wordmark)).toHaveLength(7);
    expect(paths(wordmark)[0]).toBe(paths(mark)[0]);
    const appIcon = read('../../packages/assets/brand/icon/app-icon.svg');
    expect(paths(appIcon)).toEqual(paths(mark));
    expect(appIcon).toContain(`fill="${lightColors.surface.toUpperCase()}"`);
    expect(appIcon).toContain(`fill="${lightColors.foreground.toUpperCase()}"`);
    expect(appIcon).not.toMatch(/Gradient|stop-color|opacity=/u);
    const adaptiveGround = read('android/app/src/main/res/drawable/ic_launcher_background.xml');
    expect(adaptiveGround).toContain(
      `<solid android:color="${lightColors.surface.toUpperCase()}" />`,
    );
    expect(adaptiveGround).not.toMatch(/<gradient/u);
  });

  it('iOS 图标目录只包含 Xcode 生成各设备图标所需的三种通用外观', async () => {
    const icons = `${assetRoot}/AppIcon.appiconset`;
    const catalogue = JSON.parse(read(`${icons}/Contents.json`));
    const files = catalogue.images.map((image: { filename: string }) => image.filename);
    expect(files).toHaveLength(3);
    expect(
      readdirSync(path.join(mobileRoot, icons))
        .filter((file) => file.endsWith('.png'))
        .sort(),
    ).toEqual(files.sort());
    for (const file of files) {
      const metadata = await sharp(path.join(mobileRoot, icons, file)).metadata();
      expect(metadata).toMatchObject({ width: 1024, height: 1024, hasAlpha: false });
    }
  });

  it('iOS 浅深色启动屏按系统外观显示 A2 图标和包含首字母的 W1.6 字标', () => {
    const catalogue = JSON.parse(read(`${assetRoot}/LaunchMark.imageset/Contents.json`));
    expect(catalogue.images).toMatchObject([
      { filename: 'LaunchMark.svg' },
      {
        filename: 'LaunchMarkDark.svg',
        appearances: [{ appearance: 'luminosity', value: 'dark' }],
      },
    ]);
    for (const [suffix, palette] of [
      ['', lightColors],
      ['Dark', darkColors],
    ] as const) {
      const tile = read(`${assetRoot}/LaunchMark.imageset/LaunchMark${suffix}.svg`);
      expect(paths(tile)).toEqual(paths(mark));
      expect(tile).toContain(`fill="${palette.surface.toUpperCase()}"`);
      expect(tile).toContain(`fill="${palette.foreground.toUpperCase()}"`);
      expect(tile).toContain('rx="230"');
      expect(tile).not.toMatch(/Gradient|stop-color|opacity=/u);
      const name = read(`${assetRoot}/LaunchWordmark.imageset/LaunchWordmark${suffix}.svg`);
      expect(name).toContain('viewBox="0 0 144 36"');
      expect(name).not.toMatch(/id="symbol"|font-family|<text\b/u);
      expect(paths(name)).toEqual(paths(wordmark));
      expect(name.match(/transform="[^"]+"/gu)).toEqual(wordmark.match(/transform="[^"]+"/gu));
    }
  });

  it('应用与键盘使用单色前景和完整字标，所有倍率的图片与母版轮廓吻合', async () => {
    const primitives = read('src/ui/primitives.tsx');
    expect(primitives).toContain("import pressayMark from '../assets/pressay-mark.png'");
    expect(primitives).toContain("import pressayWordmark from '../assets/pressay-wordmark.png'");
    expect(primitives).not.toMatch(/pressay-app-icon|pressay-wordmark-|>Pressay<\/Text>/u);
    execFileSync(process.execPath, [
      path.join(mobileRoot, '../../scripts/artwork/generate-app-icons.mjs'),
      '--check-sources',
    ]);
    for (const [component, image] of [
      ['BrandMark', 'pressayMark'],
      ['Wordmark', 'pressayWordmark'],
    ]) {
      const body = code(primitives).split(`export function ${component}`)[1]!.split('\n}\n')[0]!;
      expect(body).toContain(`source={${image}}`);
      expect(body).toContain('tintColor: theme.foreground');
    }
    expect(WORDMARK_ASPECT).toBe(144 / 36);
    expect(WORDMARK_WIDTH).toBe(Math.round(WORDMARK_HEIGHT * WORDMARK_ASPECT));
    for (const scale of [1, 2, 3]) {
      const suffix = scale === 1 ? '' : `@${scale}x`;
      await assertMask(`src/assets/pressay-mark${suffix}.png`, mark, 48 * scale);
      await assertMask(
        `src/assets/pressay-wordmark${suffix}.png`,
        wordmark,
        144 * scale,
        36 * scale,
      );
      const height = WORDMARK_HEIGHT * scale;
      await assertMask(
        `src/keyboard/icons/wordmark${suffix}.png`,
        wordmark,
        Math.round(height * WORDMARK_ASPECT),
        height,
      );
    }
    expect(code(surfaceSources())).toContain("source={require('./icons/wordmark.png')}");
    expectSourceToContain(code(surfaceSources()), 'tintColor: color }}');
    expect(code(keyboardSources())).not.toContain('◖');
  });

  it('鸿蒙启动屏与 iOS 启动屏的背景和 A2 底板均随系统深浅色一致切换', async () => {
    for (const [mode, suffix, palette] of [
      ['base', '', lightColors],
      ['dark', 'Dark', darkColors],
    ] as const) {
      const root = `harmony/entry/src/main/resources/${mode}`;
      const launchColors = JSON.parse(read(`${root}/element/color.json`)).color;
      expect(launchColors).toContainEqual({
        name: 'start_window_background',
        value: palette.background.toUpperCase(),
      });
      const svg = read(`${assetRoot}/LaunchMark.imageset/LaunchMark${suffix}.svg`);
      const pixels = await sharp(path.join(mobileRoot, root, 'media/startIcon.png'))
        .raw()
        .toBuffer();
      const expected = await sharp(Buffer.from(svg), { density: 288 }).resize(192).raw().toBuffer();
      expect(pixels.length).toBe(expected.length);
      const error = pixels.reduce((sum, value, i) => sum + Math.abs(value - expected[i]!), 0);
      expect(error / pixels.length).toBeLessThan(3);
    }
  });

  it('Android 五档通知图标沿用 A2，鸿蒙和 Android 自适应前景形状一致', async () => {
    const android = 'android/app/src/main/res';
    for (const [density, size] of [
      ['mdpi', 24],
      ['hdpi', 36],
      ['xhdpi', 48],
      ['xxhdpi', 72],
      ['xxxhdpi', 96],
    ] as const) {
      await assertMask(`${android}/drawable-${density}/ic_stat_pressay.png`, mark, size);
    }
    const foreground = path.join(
      mobileRoot,
      'harmony/entry/src/main/resources/base/media/foreground.png',
    );
    const sameMask = await sharp(foreground).resize(432).extractChannel('alpha').raw().toBuffer();
    const androidMask = await sharp(
      path.join(mobileRoot, android, 'drawable-xxxhdpi/ic_launcher_foreground.png'),
    )
      .extractChannel('alpha')
      .raw()
      .toBuffer();
    const error = androidMask.reduce((sum, value, i) => sum + Math.abs(value - sameMask[i]!), 0);
    expect(error / androidMask.length).toBeLessThan(3);
  });
});
