import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { darkColors, lightColors } from './discord-colors.generated.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const brand = join(root, 'packages/assets/brand');
const desktop = join(root, 'apps/desktop');
const mobile = join(root, 'apps/mobile');
const ios = join(mobile, 'ios/PressayMobile/Images.xcassets');
const harmony = join(mobile, 'harmony');
const source = (name) => readFileSync(join(brand, 'logo', name + '.svg'), 'utf8');
const mark = source('mark');
const tray = source('tray');
const wordmark = source('wordmark');
// The header artwork reserves trailing space. Trim only that margin for centered placements.
const compact = wordmark.replace('viewBox="0 0 164 36"', 'viewBox="0 0 144 36"');
if (compact === wordmark) throw new Error('Unexpected W1.6 header canvas.');
const path = mark.match(/<path [^>]+\/>/u)?.[0];
if (!path || !wordmark.includes(path)) throw new Error('W1.6 must start with the A2 outline.');
if (process.argv.includes('--check-sources')) process.exit(0);

// Use the same SVG renderer for the source package and every platform.
const sharp = createRequire(join(root, 'packages/assets/package.json'))('sharp');
const ink = lightColors.foreground.toUpperCase();
const paper = lightColors.surface.toUpperCase();
const paint = (svg, color) => svg.replaceAll('currentColor', color);
const rounded = (n) => Number(n.toFixed(6));
function save(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file) && readFileSync(file).equals(Buffer.from(content))) return;
  writeFileSync(file, content);
}

async function raster(svg, width, file, height = width, opaque = false) {
  // Render the outlines at high resolution, then resample once at the target density.
  const image = sharp(Buffer.from(svg), { density: 288 }).resize(width, height, { fit: 'fill' });
  if (opaque) image.removeAlpha();
  const bytes = await image.png().toBuffer();
  if (file) save(file, bytes);
  return bytes;
}

// A2 uses the same optical offset and 80.6% scale as the original 1024 pt artwork.
// Android/Harmony may mask the outer third of the foreground. Keep the mark inside the safe area.
function icon({ inset = 0, radius = 0, background = paper, foreground = ink, badge = '' } = {}) {
  const size = 1024 - inset * 2;
  const plate = background
    ? `  <rect x="${inset}" y="${inset}" width="${size}" height="${size}" rx="${radius}" fill="${background}" />`
    : '';
  const x = rounded(inset + size * 0.104);
  const y = rounded(inset + size * 0.1182);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-label="Pressay">
${plate}
  <g transform="translate(${x} ${y}) scale(${rounded(size * 0.00806)})" fill="${foreground}">
    ${path}
  </g>${badge}
</svg>
`;
}

function profileBadge(label) {
  const width = label === 'DEV' ? 385 : 355;
  const x = 868 - width;
  return `
  <rect x="${x}" y="689" width="${width}" height="171" rx="63" fill="#FEE75C" />
  <text x="${x + width / 2}" y="806" text-anchor="middle" fill="#100B00" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="98" font-weight="800" letter-spacing="6">${label}</text>`;
}

async function generateMacIcns(svg, file) {
  if (process.platform !== 'darwin') return;
  const workDir = mkdtempSync(join(tmpdir(), 'pressay-app-icons-'));
  try {
    const iconset = join(workDir, 'Pressay.iconset');
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
        await raster(svg, size * scale, join(iconset, name));
      }
    }
    mkdirSync(dirname(file), { recursive: true });
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', file]);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

// Windows Vista and newer accept PNG images in the ICO directory.
async function generateWindowsIco(svg, destination) {
  const sizes = [256, 128, 64, 48, 32, 16];
  const pngs = await Promise.all(
    sizes.map(async (size) => ({ size, data: await raster(svg, size) })),
  );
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

async function generateDesktop() {
  const assets = join(desktop, 'src/main/assets');
  const resources = join(desktop, 'build-resources');
  const plate = { inset: 100, radius: 185 };
  for (const label of ['DEV', 'E2E']) {
    const svg = icon({ ...plate, badge: profileBadge(label) });
    await raster(svg, 1024, join(assets, label === 'DEV' ? 'appIconDev.png' : 'appIconE2E.png'));
    await generateMacIcns(svg, join(resources, label.toLowerCase(), 'icon.icns'));
  }
  if (process.argv.includes('--desktop-profiles')) return;
  const appIcon = icon(plate);
  save(join(brand, 'icon/app-icon.svg'), appIcon);
  await generateMacIcns(appIcon, join(resources, 'icon.icns'));
  await generateWindowsIco(appIcon, join(resources, 'icon.ico'));
  await raster(appIcon, 32, join(assets, 'trayWindows.png'));
  for (const scale of [1, 2]) {
    const pixels = scale * 16;
    const image = await raster(paint(tray, '#000000'), pixels);
    const file = scale === 1 ? 'trayTemplate.png' : 'trayTemplate@2x.png';
    save(
      join(assets, file),
      await sharp(image)
        .extend({
          top: scale,
          bottom: scale,
          left: scale,
          right: scale,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .png()
        .toBuffer(),
    );
  }
}

async function generateIos() {
  const iconset = join(ios, 'AppIcon.appiconset');
  // Xcode generates all device sizes from the three universal entries in Contents.json.
  await raster(icon(), 1024, join(iconset, 'PressayIcon-1024.png'), 1024, true);
  for (const [appearance, background] of [
    ['Dark', darkColors.surface],
    ['Tinted', '#000000'],
  ]) {
    const svg = icon({
      background,
      foreground: appearance === 'Dark' ? darkColors.foreground : '#FFFFFF',
    });
    await raster(svg, 1024, join(iconset, `PressayIcon-${appearance}-1024.png`), 1024, true);
  }

  for (const [suffix, colors] of [
    ['', lightColors],
    ['Dark', darkColors],
  ]) {
    const launchMark = icon({
      radius: 230,
      background: colors.surface.toUpperCase(),
      foreground: colors.foreground.toUpperCase(),
    }).replace('<svg ', '<svg width="1024" height="1024" ');
    save(join(ios, `LaunchMark.imageset/LaunchMark${suffix}.svg`), launchMark);
    const svg = paint(compact, colors.foreground.toUpperCase()).replace(
      '<svg ',
      '<svg width="144" height="36" ',
    );
    save(join(ios, `LaunchWordmark.imageset/LaunchWordmark${suffix}.svg`), svg);
  }
  const launchBackgroundPath = join(ios, 'LaunchBackground.colorset');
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

const adaptive = icon({ background: null, inset: 1024 / 6 });
async function generateAndroid() {
  const res = join(mobile, 'android/app/src/main/res');
  for (const [density, size, fg] of [
    ['mdpi', 48, 108],
    ['hdpi', 72, 162],
    ['xhdpi', 96, 216],
    ['xxhdpi', 144, 324],
    ['xxxhdpi', 192, 432],
  ]) {
    await raster(icon({ radius: 224 }), size, join(res, `mipmap-${density}/ic_launcher.png`));
    await raster(icon({ radius: 512 }), size, join(res, `mipmap-${density}/ic_launcher_round.png`));
    await raster(adaptive, fg, join(res, `drawable-${density}/ic_launcher_foreground.png`));
    await raster(
      paint(mark, '#000000'),
      size / 2,
      join(res, `drawable-${density}/ic_stat_pressay.png`),
    );
  }
}

async function generateHarmony() {
  const media = join(harmony, 'entry/src/main/resources/base/media');
  await raster(icon(), 216, join(harmony, 'AppScope/resources/base/media/app_icon.png'));
  await raster(icon(), 114, join(harmony, 'entry/src/ohosTest/resources/base/media/icon.png'));
  await raster(icon({ radius: 230 }), 192, join(media, 'startIcon.png'));
  await raster(
    icon({ radius: 230, foreground: darkColors.foreground, background: darkColors.surface }),
    192,
    join(harmony, 'entry/src/main/resources/dark/media/startIcon.png'),
  );
  await raster(adaptive, 1024, join(media, 'foreground.png'));
  save(
    join(media, 'background.png'),
    await sharp({ create: { width: 1024, height: 1024, channels: 3, background: paper } })
      .png()
      .toBuffer(),
  );
}

async function generateMobileBrandAssets() {
  const assets = join(mobile, 'src/assets');
  for (const scale of [1, 2, 3]) {
    const suffix = scale === 1 ? '' : `@${scale}x`;
    const height = 20 * scale;
    await raster(
      paint(compact, '#000000'),
      Math.round((144 / 36) * height),
      join(mobile, `src/keyboard/icons/wordmark${suffix}.png`),
      height,
    );
    await raster(paint(mark, '#000000'), 48 * scale, join(assets, `pressay-mark${suffix}.png`));
    await raster(
      paint(compact, '#000000'),
      144 * scale,
      join(assets, `pressay-wordmark${suffix}.png`),
      36 * scale,
    );
  }
}

async function generateWebAssets() {
  const favicon = icon({ radius: 230 });
  save(join(brand, 'icon/favicon.svg'), favicon);
  save(join(root, 'apps/web/public/favicon.svg'), favicon);
  const email = await raster(paint(wordmark, ink), 328, null, 72);
  save(
    join(root, 'apps/server/src/integrations/email/wordmark.generated.ts'),
    `// Generated by scripts/artwork/generate-app-icons.mjs.
export const OTP_WORDMARK_PNG = 'data:image/png;base64,${email.toString('base64')}';
`,
  );
}

if (!process.argv.includes('--desktop-profiles')) {
  save(join(brand, 'logo/wordmark-compact.svg'), compact);
  await generateWebAssets();
  await generateMobileBrandAssets();
  await generateIos();
  await generateAndroid();
  await generateHarmony();
}
await generateDesktop();
