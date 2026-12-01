import { createRequire } from 'node:module';
import { copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lightColors } from './discord-colors.generated.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
// Share the sharp installed with Astro with the existing artwork pipeline of the product, without creating a separate dependency for the second image.
const require = createRequire(join(root, 'apps/web/package.json'));
const sharp = createRequire(require.resolve('astro/package.json'))('sharp');

/** Draw the background of HeroUI, installation prompts, and drag directions. The app, directories, and file names are presented by Finder. */
export async function generateDmgArtwork(output = join(root, 'apps/desktop/build-resources')) {
  const backdrop = join(root, 'packages/assets/backdrops/backdrop.webp');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420">
    <g fill="${lightColors.foreground}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="24" font-weight="700" text-anchor="middle">
      <text x="320" y="76">Drag the Pressay icon to the</text>
      <text x="320" y="106">applications folder</text>
    </g>
    <rect x="40" y="144" width="560" height="204" rx="24" fill="${lightColors.surface}" stroke="${lightColors.border}"/>
    <path d="M284 240h72m-14-14 14 14-14 14" fill="none" stroke="${lightColors.muted}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  await mkdir(output, { recursive: true });
  const paths = [];
  for (const scale of [1, 2]) {
    const target = join(output, `dmg-background${scale === 2 ? '@2x' : ''}.png`);
    const foreground = await sharp(Buffer.from(svg), { density: 72 * scale })
      .png()
      .toBuffer();
    await sharp(backdrop)
      .resize(640 * scale, 420 * scale, { fit: 'cover' })
      .composite([{ input: foreground }])
      .png()
      .toFile(target);
    paths.push(target);
  }
  return paths;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = await generateDmgArtwork();
  await copyFile(files[0], join(root, 'packages/assets/dmg/dmg-background.png'));
  for (const file of files) process.stdout.write(`${file}\n`);
}
