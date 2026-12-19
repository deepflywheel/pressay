// Bake only the alpha masks. The live Discord surface supplies the background in both themes.
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const targets = [
  [
    'ridge',
    'ridge-footer',
    1179,
    900,
    'y',
    [
      [0, 0],
      [0.38, 0.16],
      [0.82, 1],
      [1, 1],
    ],
  ],
  [
    'ridge',
    'ridge-hero',
    1179,
    600,
    'y',
    [
      [0, 0],
      [0.34, 0.05],
      [0.65, 1],
      [0.8, 0.8],
      [1, 0],
    ],
  ],
  [
    'shore',
    'shore-card',
    1080,
    402,
    'x',
    [
      [0, 0],
      [0.36, 0],
      [0.7, 0.48],
      [1, 1],
    ],
  ],
];

for (const [scene, name, width, height, axis, stops] of targets) {
  const source = fileURLToPath(
    new URL(`../../../packages/assets/backdrops/${scene}.webp`, import.meta.url),
  );
  const output = fileURLToPath(new URL(`../src/assets/${name}.png`, import.meta.url));
  const pixels = await sharp(source).resize(width, height).ensureAlpha().raw().toBuffer();
  for (let i = 0; i < width * height; i++) {
    const t = axis === 'x' ? (i % width) / (width - 1) : Math.floor(i / width) / (height - 1);
    const index = stops.findLastIndex(([position]) => position < t);
    const [start, from] = stops[Math.max(0, index)];
    const [end, to] = stops[Math.max(0, index) + 1];
    pixels[i * 4 + 3] = Math.round(255 * (from + ((t - start) / (end - start)) * (to - from)));
  }
  await sharp(pixels, { raw: { width, height, channels: 4 } })
    .png({ palette: true, quality: 95, effort: 8 })
    .toFile(output);
}
