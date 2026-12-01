import { createRequire } from 'node:module';
import { readFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lightColors } from '../src/styles/discord-colors.generated.ts';

const webRoot = fileURLToPath(new URL('../', import.meta.url));
const assetsRoot = resolve(webRoot, '../../packages/assets');
const require = createRequire(join(webRoot, 'package.json'));
const sharp = createRequire(require.resolve('astro/package.json'))('sharp');

const escapeXml = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** The formal logo and entity table positioning text are stacked on the same HeroUI background on the website, forming a sharing image; no product screenshots are generated or impersonated. */
export async function generateSocialArtwork(output = join(webRoot, 'public/artwork/social')) {
  const entity = JSON.parse(await readFile(join(webRoot, 'src/data/seo/entity.json'), 'utf8'));
  const wordmark = await readFile(join(assetsRoot, 'brand/logo/wordmark.svg'), 'utf8');
  // Combined bold double color (brand/logo/「consumption」): The set of symbols uses accent, and the text follows the outer color.
  const symbolGroup = '<g id="symbol">';
  if (!wordmark.includes(symbolGroup)) throw new Error('wordmark.svg 缺少 id="symbol" 的符号组');
  const geometry = wordmark
    .slice(wordmark.indexOf('>', wordmark.indexOf('<svg')) + 1, wordmark.lastIndexOf('</svg>'))
    .replace(symbolGroup, `<g id="symbol" color="${lightColors.accent}">`);
  // Background and website illustrations are from the same source, no additional color gradients are included.
  const backdrop = join(assetsRoot, 'backdrops/backdrop.webp');
  await mkdir(output, { recursive: true });
  const paths = [];
  for (const [locale, tagline] of Object.entries(entity.tagline)) {
    // Only break lines at punctuation marks; the complete text comes from the entity table.
    const splitAt = locale === 'en' ? tagline.lastIndexOf('. ') + 2 : tagline.indexOf('，') + 1;
    const lines = [tagline.slice(0, splitAt).trimEnd(), tagline.slice(splitAt)];
    // HeroUI defaults to using the system sans-serif font; when rasterized, it uses the corresponding system font based on the language.
    const font =
      locale === 'en'
        ? 'Helvetica Neue, Arial, sans-serif'
        : locale === 'zh-hans'
          ? 'PingFang SC, sans-serif'
          : 'PingFang TC, sans-serif';
    const host = escapeXml(new URL(entity.origin).hostname);
    const chipWidth = 48 + host.length * 13;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
      <g transform="translate(72 62) scale(1.12)" fill="none" color="${lightColors.foreground}">${geometry}</g>
      <g fill="${lightColors.foreground}" font-family="${font}" font-size="80" font-weight="700" letter-spacing="-1.5">
        <text x="72" y="290">${escapeXml(lines[0])}</text>
        <text x="72" y="398">${escapeXml(lines[1])}</text>
      </g>
      <rect x="72" y="508" width="${chipWidth}" height="52" rx="26" fill="${lightColors['surface-secondary']}"/>
      <text x="${72 + chipWidth / 2}" y="542" text-anchor="middle" fill="${lightColors.foreground}" font-family="Helvetica Neue, Arial, sans-serif" font-size="24" font-weight="600">${host}</text>
    </svg>`;
    const target = join(output, `${locale}.png`);
    const foreground = await sharp(Buffer.from(svg)).png().toBuffer();
    await sharp(backdrop)
      .resize(1200, 630, { fit: 'cover' })
      .composite([{ input: foreground }])
      .png()
      .toFile(target);
    paths.push(target);
  }
  return paths;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const file of await generateSocialArtwork()) process.stdout.write(`${file}\n`);
}
