import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BACKDROP_VARIANTS, renderBackdrop } from '../../packages/assets/backdrops/render.mjs';

const pressayRoot = fileURLToPath(new URL('../../', import.meta.url));
const webRoot = join(pressayRoot, 'apps/web');
const require = createRequire(join(webRoot, 'package.json'));
const sharp = createRequire(require.resolve('astro/package.json'))('sharp');

const directories = [
  join(pressayRoot, 'packages/assets/backdrops'),
  join(pressayRoot, 'apps/desktop/public/artwork'),
  join(pressayRoot, 'apps/mobile/src/assets'),
];
for (const directory of directories) mkdirSync(directory, { recursive: true });
for (const { file, background } of BACKDROP_VARIANTS) {
  const image = await renderBackdrop(sharp, background);
  for (const directory of directories) writeFileSync(join(directory, file), image);
}
