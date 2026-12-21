import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { BACKDROP_VARIANTS, renderBackdrop } from './backdrops/render.mjs';

const root = import.meta.dirname;
const formats = new Map([
  ['.png', 'png'],
  ['.svg', 'svg'],
  ['.webp', 'webp'],
]);
const required = new Set([
  'brand/icon/app-icon.svg',
  'brand/icon/favicon.svg',
  'brand/logo/tray.svg',
  'brand/logo/mark.svg',
  'brand/logo/wordmark.svg',
  'brand/logo/wordmark-compact.svg',
  'dmg/dmg-background.png',
  'backdrops/ridge.webp',
  'backdrops/shore.webp',
  ...['applenotes', 'gmail', 'notion', 'Slack', 'WhatsApp', 'x'].map(
    (name) => `app-illustrations/${name}.webp`,
  ),
  ...BACKDROP_VARIANTS.map(({ file }) => `backdrops/${file}`),
]);

for (const directory of ['app-illustrations', 'backdrops', 'brand', 'dmg']) {
  for (const entry of await readdir(path.join(root, directory), {
    recursive: true,
    withFileTypes: true,
  })) {
    const format = formats.get(path.extname(entry.name));
    if (!format || entry.isDirectory()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(root, file).split(path.sep).join('/');
    assert.ok(entry.isFile(), `${relative} 必须是包内文件`);
    const image = sharp(file, { failOn: 'warning' });
    const metadata = await image.metadata();
    assert.equal(metadata.format, format, `${relative} 格式错误`);
    assert.ok(metadata.width && metadata.height, `${relative} 缺少尺寸`);
    await image.raw().toBuffer();
    required.delete(relative);
  }
}
assert.equal(required.size, 0, `缺少资产：${[...required].join('、')}`);

for (const { file, background } of BACKDROP_VARIANTS) {
  const actual = await readFile(path.join(root, 'backdrops', file));
  const expected = await renderBackdrop(sharp, background);
  const pixels = await sharp(actual).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual(
    pixels,
    await sharp(expected).raw().toBuffer({ resolveWithObject: true }),
    `${file} 与设计主题不一致`,
  );
}
