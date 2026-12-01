import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { darkColors, lightColors } from './discord-colors.generated.ts';

const pressayRoot = fileURLToPath(new URL('../../', import.meta.url));
const sourcePath = join(pressayRoot, 'packages/assets/brand/icon/app-icon.svg');
// The brand logo and the App icon are two separate assets: the icon is the rounded square image with a blue background that appears after installation.
// Logo is a monochromatic symbol that can be placed in the navigation bar, menu bar, and keyboard header. The latter is used for the header.
const logoMarkPath = join(pressayRoot, 'packages/assets/brand/logo/mark.svg');
const logoWordmarkPath = join(pressayRoot, 'packages/assets/brand/logo/wordmark.svg');
const launchMarkPath = join(
  pressayRoot,
  'apps/mobile/ios/PressayMobile/Images.xcassets/LaunchMark.imageset/LaunchMark.svg',
);
// iOS Start Screen and Keyboard Transition Page Text: The same outline of the combined logo layer, not spelled using system fonts like Pressay.
const launchWordmarkPath = join(
  pressayRoot,
  'apps/mobile/ios/PressayMobile/Images.xcassets/LaunchWordmark.imageset/LaunchWordmark.svg',
);
// The startup screen follows the App's Discord background and text font color.
const launchDarkWordmarkPath = join(dirname(launchWordmarkPath), 'LaunchWordmarkDark.svg');
const launchBackgroundPath = join(dirname(launchWordmarkPath), '../LaunchBackground.colorset');
// Bounding box of the text label layer on the 251×56 canvas (including the quadratic Bezier control points): x 64.61–247.18, y 7–52.01. The baseline 41 remains unchanged within this box.
const LAUNCH_WORDMARK_BOX = { x: 64.61, y: 7, width: 182.57, height: 45.01 };
const sourceSvg = readFileSync(sourcePath, 'utf8');
const logoMarkSvg = readFileSync(logoMarkPath, 'utf8');
const logoWordmarkSvg = readFileSync(logoWordmarkPath, 'utf8');
if (process.argv.includes('--check-sources')) process.exit(0);

const workDir = mkdtempSync(join(tmpdir(), 'pressay-app-icons-'));
const profilesOnly = process.argv.includes('--desktop-profiles');
let graphicsBackend = 'full-toolchain';

// Discord's accent, dark surface, and public white primary colors.
const ICON_GROUND = lightColors.accent.toUpperCase();
const TINTED_GROUND = darkColors.surface.toUpperCase();
// The three arrangements of the symbols on a 48-grid within a 1024-panels canvas all maintain the same composition of "symbols filling the visible panel".
// The desktop is filled with 824 panels within 100 safe margins; the panels for old-style iOS and Android icons are part of the entire canvas.
// The Android adaptive foreground is a 108dp canvas. After applying the system mask, only 72dp in the center is visible, thus filling 72/108 of the central area.
const DESKTOP_FIGURE = 'transform="translate(100 100) scale(17.16666667)"';
const FULL_BLEED_FIGURE = 'transform="translate(0 0) scale(21.33333333)"';
const ADAPTIVE_FIGURE = 'transform="translate(170.66666667 170.66666667) scale(14.22222222)"';
const DESKTOP_PLATE = /<rect x="100" y="100" width="824" height="824" rx="185"/g;

function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit' });
}

function replaceRequired(source, searchValue, replacement, label) {
  const result = source.replace(searchValue, replacement);
  if (result === source) {
    throw new Error(`无法从品牌源图生成 ${label}：找不到预期结构`);
  }
  return result;
}

function copyGenerated(source, destination) {
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
}

function rasterizeSvgToSize(svgPath, width, height, destination, alpha) {
  mkdirSync(dirname(destination), { recursive: true });
  if (graphicsBackend === 'macos-native') {
    run('/usr/bin/sips', [
      '-s',
      'format',
      'png',
      '-z',
      String(height),
      String(width),
      svgPath,
      '--out',
      destination,
    ]);
    return;
  }
  const rendered = join(workDir, `render-${width}x${height}-${alpha ? 'alpha' : 'opaque'}.png`);
  run('rsvg-convert', ['-w', String(width), '-h', String(height), svgPath, '-o', rendered]);
  run('magick', [
    rendered,
    '-strip',
    '-depth',
    '8',
    ...(alpha ? [] : ['-alpha', 'off']),
    `${alpha ? 'PNG32' : 'PNG24'}:${destination}`,
  ]);
}

function rasterizeSvg(svgPath, size, destination, alpha) {
  rasterizeSvgToSize(svgPath, size, size, destination, alpha);
}

function resizePng(source, size, destination, alpha) {
  mkdirSync(dirname(destination), { recursive: true });
  if (graphicsBackend === 'macos-native') {
    run('/usr/bin/sips', ['-z', String(size), String(size), source, '--out', destination]);
    return;
  }
  run('magick', [
    source,
    '-filter',
    'Lanczos',
    '-resize',
    `${size}x${size}`,
    '-strip',
    '-depth',
    '8',
    ...(alpha ? [] : ['-alpha', 'off']),
    `${alpha ? 'PNG32' : 'PNG24'}:${destination}`,
  ]);
}

function mobileVariant(source, radius) {
  // Render variant strips comments first: Color value literals (deduction notes) appear in design comments.
  // String replacement will silently fail if it hits a comment instead of an attribute—this has actually happened in the sips chain.
  const variant = replaceRequired(
    source.replace(/<!--[\s\S]*?-->/g, ''),
    DESKTOP_PLATE,
    `<rect x="0" y="0" width="1024" height="1024" rx="${radius}"`,
    '移动端背景画布',
  );
  return replaceRequired(variant, DESKTOP_FIGURE, FULL_BLEED_FIGURE, '移动端品牌标记');
}

// Logo for the iOS startup screen and keyboard transition page: A vector graphic with the same design as the application icon, with rounded corners following the iOS icon proportions.
// Written as SVG for the resource directory to retain a vector representation, instead of hand-drawing a similar graphic.
function launchMarkVariant(source) {
  return replaceRequired(
    mobileVariant(source, 230),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"',
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"',
    'iOS 启动标',
  ).replace(/\n\s*\n/g, '\n');
}

// Variant color changes only recognize attribute formats (stop-color= / fill= / stroke=), not bare color values.
function recolor(source, from, to, label) {
  const pattern = new RegExp(`(stop-color|fill|stroke)="${from}"`, 'g');
  if (!pattern.test(source)) {
    throw new Error(`无法生成 ${label}：找不到属性形态的 ${from}`);
  }
  return source.replace(pattern, `$1="${to}"`);
}

// iOS Tinted: The interface is rendered by the system, with a dark preset background and white icons.
function tintedVariant(source) {
  return recolor(source, ICON_GROUND, TINTED_GROUND, 'Tinted 底');
}

// Android Adaptive Foreground (also used for 13+ monochrome layers): Remove the base layer, and the central area of 72dp will be visible after the symbol is laid over the mask.
function adaptiveForeground(source) {
  const variant = replaceRequired(
    source.replace(/<!--[\s\S]*?-->/g, ''),
    /\s*<rect x="100" y="100" width="824" height="824" rx="185" fill="#5865F2" \/>/g,
    '',
    'Android 自适应图标前景',
  );
  return replaceRequired(variant, DESKTOP_FIGURE, ADAPTIVE_FIGURE, 'Android 自适应图标前景');
}

// The menu bar template icons and Android notification icons only recognize alpha: directly use the brand-specific symbols, rendered in pure black.
function monochromeMark() {
  const source = logoMarkSvg.replace(/<!--[\s\S]*?-->/g, '');
  if (!source.includes('currentColor')) {
    throw new Error('品牌符号源图必须使用 currentColor');
  }
  return source.replaceAll('currentColor', '#000000');
}

function environmentVariant(source, label) {
  // The identification of the informal Profile only features an amber mark in the lower right corner, without any inner frame.
  // The thin line degrades into a burr under Dock size, weakening the impression of the vermilion base without causing confusion.
  // The unique identifier must be readable up to the Dock size.
  // The image is enlarged by a factor of 1.26 in its original proportion, while the reduction in the lower right corner remains unchanged to maintain the safe border of the graphic.
  const badgeHeight = 171;
  const badgeWidth = Math.round((label === 'DEV' ? 306 : 282) * (badgeHeight / 136));
  const badgeX = 868 - badgeWidth;
  const badgeY = 860 - badgeHeight;
  const badge = `
  <rect x="${badgeX}" y="${badgeY}" width="${badgeWidth}" height="${badgeHeight}" rx="63" fill="#FEE75C" />
  <text x="${badgeX + badgeWidth / 2}" y="${badgeY + 117}" text-anchor="middle" fill="#100B00" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="98" font-weight="800" letter-spacing="6">${label}</text>
`;
  return replaceRequired(source, '</svg>', `${badge}</svg>`, `${label} 桌面图标`);
}

function generateMacIcns(master, name, destination) {
  const iconset = join(workDir, `${name}.iconset`);
  mkdirSync(iconset, { recursive: true });
  for (const [fileName, size] of [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024],
  ]) {
    resizePng(master, size, join(iconset, fileName), true);
  }
  const icns = join(workDir, `${name}.icns`);
  run('iconutil', ['-c', 'icns', iconset, '-o', icns]);
  copyGenerated(icns, destination);
}

// Windows ICO: Since Vista, it supports embedded PNG entries. The container consists of ICONDIR plus a directory header of 16 bytes for each entry.
// Manual packaging allows both graphic backends to generate ICO files, eliminating the need for Magick and reducing the manual maintenance of ICO files.
function generateWindowsIco(master, destination) {
  const sizes = [256, 128, 64, 48, 32, 16];
  const pngs = sizes.map((size) => {
    const out = join(workDir, `ico-${size}.png`);
    resizePng(master, size, out, true);
    return { size, data: readFileSync(out) };
  });
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + pngs.length * 16;
  for (const { size, data } of pngs) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size === 256 ? 0 : size, 0);
    entry.writeUInt8(size === 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]));
}

function generateDesktopProfileIcons(source) {
  for (const [label, pngName, resourceDirectory] of [
    ['DEV', 'appIconDev.png', 'dev'],
    ['E2E', 'appIconE2E.png', 'e2e'],
  ]) {
    const svgPath = join(workDir, `desktop-${label.toLowerCase()}.svg`);
    const master = join(workDir, `desktop-${label.toLowerCase()}-1024.png`);
    writeFileSync(svgPath, environmentVariant(source, label));
    rasterizeSvg(svgPath, 1024, master, true);
    copyGenerated(master, join(pressayRoot, 'apps/desktop/src/main/assets', pngName));
    if (process.platform === 'darwin') {
      generateMacIcns(
        master,
        `Pressay-${label}`,
        join(pressayRoot, 'apps/desktop/build-resources', resourceDirectory, 'icon.icns'),
      );
    }
  }
}

function generateDesktop(markMaster) {
  const master = join(workDir, 'desktop-1024.png');
  rasterizeSvg(sourcePath, 1024, master, true);

  for (const [name, size] of [
    ['trayTemplate.png', 18],
    ['trayTemplate@2x.png', 36],
  ]) {
    resizePng(markMaster, size, join(pressayRoot, 'apps/desktop/src/main/assets', name), true);
  }

  generateWindowsIco(master, join(pressayRoot, 'apps/desktop/build-resources/icon.ico'));

  if (process.platform !== 'darwin') {
    console.warn('非 macOS 环境：已跳过 icon.icns，只更新托盘 PNG、ico 与移动端图标。');
    return;
  }

  generateMacIcns(master, 'Pressay', join(pressayRoot, 'apps/desktop/build-resources/icon.icns'));
}

// The composite symbol is split into a symbol layer and a character layer, each occupying a 251×56 canvas. When stacked, they form the original composite symbol.
// RN does not support SVG rendering. The two layers are tinted with accent and foreground colors respectively (graphics「consumption»), without duplicating the second geometry.
function wordmarkLayer(keep) {
  const drop = keep === 'symbol' ? 'logotype' : 'symbol';
  const source = logoWordmarkSvg.replace(/<!--[\s\S]*?-->/g, '');
  return replaceRequired(
    source,
    new RegExp(`\\s*<g id="${drop}"[^>]*>[\\s\\S]*?</g>`),
    '',
    `组合标的${keep}层`,
  ).replaceAll('currentColor', '#000000');
}

// Keep only the wordmark layer and crop to its bounding box. Preserve its vector outlines and use the foreground color for the active appearance.
function launchWordmarkVariant(ink) {
  const { x, y, width, height } = LAUNCH_WORDMARK_BOX;
  return replaceRequired(
    wordmarkLayer('logotype').replaceAll('#000000', ink.toUpperCase()),
    'viewBox="0 0 251 56"',
    `width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}"`,
    'iOS 启动字标',
  ).replace(/\n\s*\n/g, '\n');
}

function generateMobileBrandAssets(markSvgPath) {
  // The React Native brand uses only the source brand logo, without borrowing the emphasized blue-background App Icon that is installed later.
  // It is also not allowed to spell Pressay using the system font. Multiple magnification files are selected by Metro based on screen density.
  const assets = join(pressayRoot, 'apps/mobile/src/assets');
  const layers = ['symbol', 'logotype'].map((part) => {
    const path = join(workDir, `pressay-wordmark-${part}.svg`);
    writeFileSync(path, wordmarkLayer(part));
    return [part, path];
  });
  for (const [suffix, scale] of [
    ['', 1],
    ['@2x', 2],
    ['@3x', 3],
  ]) {
    rasterizeSvg(markSvgPath, 48 * scale, join(assets, `pressay-mark${suffix}.png`), true);
    for (const [part, path] of layers) {
      rasterizeSvgToSize(
        path,
        251 * scale,
        56 * scale,
        join(assets, `pressay-wordmark-${part}${suffix}.png`),
        true,
      );
    }
  }
}

async function generateIos(master, tintedMaster, launchSvg) {
  const iconset = join(
    pressayRoot,
    'apps/mobile/ios/PressayMobile/Images.xcassets/AppIcon.appiconset',
  );
  const standardSizes = [40, 58, 60, 80, 87, 120, 180, 1024];
  const regularIcons = standardSizes.map((size) => join(iconset, `PressayIcon-${size}.png`));
  const dark = join(iconset, 'PressayIcon-Dark-1024.png');
  const tinted = join(iconset, 'PressayIcon-Tinted-1024.png');
  for (const [index, size] of standardSizes.entries()) {
    resizePng(master, size, regularIcons[index], false);
  }
  copyGenerated(master, dark);
  copyGenerated(tintedMaster, tinted);
  if (graphicsBackend === 'macos-native') {
    // SIPS will retain the alpha channel of the opaque image. App Store icons require RGB values.
    const require = createRequire(join(pressayRoot, 'apps/web/package.json'));
    const sharp = createRequire(require.resolve('astro/package.json'))('sharp');
    for (const file of [...regularIcons, dark, tinted]) {
      const rgb = await sharp(readFileSync(file)).removeAlpha().png().toBuffer();
      writeFileSync(file, rgb);
    }
  }
  writeFileSync(launchMarkPath, launchSvg);
  writeFileSync(launchWordmarkPath, launchWordmarkVariant(lightColors.foreground));
  writeFileSync(launchDarkWordmarkPath, launchWordmarkVariant(darkColors.foreground));
  mkdirSync(launchBackgroundPath, { recursive: true });
  const standard = { idiom: 'universal' };
  const darkAppearance = {
    ...standard,
    appearances: [{ appearance: 'luminosity', value: 'dark' }],
  };
  const color = (hex) => ({
    'color-space': 'srgb',
    components: Object.fromEntries(
      [
        ['red', hex.slice(1, 3)],
        ['green', hex.slice(3, 5)],
        ['blue', hex.slice(5, 7)],
        ['alpha', 'ff'],
      ].map(([channel, value]) => [channel, (Number.parseInt(value, 16) / 255).toFixed(6)]),
    ),
  });
  const colors = [
    { ...standard, color: color(lightColors.background) },
    { ...darkAppearance, color: color(darkColors.background) },
  ];
  writeFileSync(
    join(launchBackgroundPath, 'Contents.json'),
    JSON.stringify({ colors, info: { author: 'xcode', version: 1 } }, null, 2) + '\n',
  );
}

function generateAndroid(legacyMaster, roundMaster, foregroundMaster, markMaster) {
  const res = join(pressayRoot, 'apps/mobile/android/app/src/main/res');
  for (const [density, legacySize, foregroundSize] of [
    ['mdpi', 48, 108],
    ['hdpi', 72, 162],
    ['xhdpi', 96, 216],
    ['xxhdpi', 144, 324],
    ['xxxhdpi', 192, 432],
  ]) {
    resizePng(legacyMaster, legacySize, join(res, `mipmap-${density}/ic_launcher.png`), true);
    resizePng(roundMaster, legacySize, join(res, `mipmap-${density}/ic_launcher_round.png`), true);
    resizePng(
      foregroundMaster,
      foregroundSize,
      join(res, `drawable-${density}/ic_launcher_foreground.png`),
      true,
    );
    resizePng(
      markMaster,
      Math.round(legacySize / 2),
      join(res, `drawable-${density}/ic_stat_pressay.png`),
      true,
    );
  }
}

try {
  // Graphical Backend Optimization: Utilizing rsvg-convert + magick with a complete chain (controllable PNG24/32 and resampling cores);
  // Otherwise, downgrade to the native chain of sips + iconutil on macOS, and run the full version.
  const hasFullToolchain = ['rsvg-convert', 'magick'].every((binary) => {
    try {
      execFileSync(binary, ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  });
  if (!hasFullToolchain) {
    if (
      process.platform !== 'darwin' ||
      !existsSync('/usr/bin/sips') ||
      !existsSync('/usr/bin/iconutil')
    ) {
      throw new Error('缺少图标生成依赖：rsvg-convert + magick，或 macOS 的 sips + iconutil');
    }
    graphicsBackend = 'macos-native';
    if (!profilesOnly) {
      console.warn('未装 rsvg-convert/magick：走 sips + iconutil 原生链，全量生成。');
    }
  }

  if (profilesOnly) {
    generateDesktopProfileIcons(sourceSvg);
    console.log(`已从 ${sourcePath} 生成 Dev 与 E2E 桌面 Profile 图标。`);
  } else {
    const iosSvg = mobileVariant(sourceSvg, 0);
    const legacySvg = mobileVariant(sourceSvg, 224);
    const roundSvg = mobileVariant(sourceSvg, 512);
    const foregroundSvg = adaptiveForeground(sourceSvg);
    const markSvg = monochromeMark();
    const tintedSvg = tintedVariant(iosSvg);
    const iosSvgPath = join(workDir, 'ios.svg');
    const legacySvgPath = join(workDir, 'android-legacy.svg');
    const roundSvgPath = join(workDir, 'android-round.svg');
    const foregroundSvgPath = join(workDir, 'android-foreground.svg');
    const markSvgPath = join(workDir, 'pressay-mark.svg');
    const tintedSvgPath = join(workDir, 'ios-tinted.svg');
    writeFileSync(iosSvgPath, iosSvg);
    writeFileSync(legacySvgPath, legacySvg);
    writeFileSync(roundSvgPath, roundSvg);
    writeFileSync(foregroundSvgPath, foregroundSvg);
    writeFileSync(markSvgPath, markSvg);
    writeFileSync(tintedSvgPath, tintedSvg);

    const iosMaster = join(workDir, 'ios-1024.png');
    const legacyMaster = join(workDir, 'android-legacy-1024.png');
    const roundMaster = join(workDir, 'android-round-1024.png');
    const foregroundMaster = join(workDir, 'android-foreground-1024.png');
    const markMaster = join(workDir, 'pressay-mark-192.png');
    const tintedMaster = join(workDir, 'ios-tinted-1024.png');
    rasterizeSvg(iosSvgPath, 1024, iosMaster, false);
    rasterizeSvg(legacySvgPath, 1024, legacyMaster, true);
    rasterizeSvg(roundSvgPath, 1024, roundMaster, true);
    rasterizeSvg(foregroundSvgPath, 1024, foregroundMaster, true);
    rasterizeSvg(markSvgPath, 192, markMaster, true);
    rasterizeSvg(tintedSvgPath, 1024, tintedMaster, false);

    generateDesktop(markMaster);
    generateDesktopProfileIcons(sourceSvg);
    generateMobileBrandAssets(markSvgPath);
    await generateIos(iosMaster, tintedMaster, launchMarkVariant(sourceSvg));
    generateAndroid(legacyMaster, roundMaster, foregroundMaster, markMaster);
    console.log(`已从 ${sourcePath} 统一生成 macOS、iOS 与 Android App Logo。`);
  }
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
