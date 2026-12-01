#!/usr/bin/env node
/**
 * Function icons: Each icon directory's *.svg files will be converted to 1x/2x/3x PNG formats.
 *
 * - `src/keyboard/icons`: Keyboard surface, identical on both ends
 *   No longer using SF Symbols and Android vector graphics separately.
 * - `src/ui/icons`: Host app page, identical in shape to the linear icon of the desktop Hub.
 *
 * Both places use RN `Image` to color by theme `tintColor`. SVG is the only source; PNG is the output. The icon is modified only in SVG and then re-run with this script.
 * Using macOS's built-in sips rasterization, it's on the same chain as the native backend for generating brand icons, without introducing native dependencies like react-native-svg.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const iconDirs = ['../src/keyboard/icons', '../src/ui/icons'].map((dir) =>
  fileURLToPath(new URL(dir, import.meta.url)),
);
const BASE = 24;
const SCALES = [
  ['', 1],
  ['@2x', 2],
  ['@3x', 3],
];
/** Render icons larger than 24 separately: The voice interface is ready to use the microphone, which is rendered at 41. The 24th level of downplay will cause a false impression. */
const BASE_OVERRIDES = { mic: 41, 'mic-outline': 41 };

function rasterize(source, out, width, height) {
  execFileSync(
    '/usr/bin/sips',
    ['-s', 'format', 'png', '-z', String(height), String(width), source, '--out', out],
    { stdio: 'ignore' },
  );
}

for (const iconDir of iconDirs) {
  for (const name of readdirSync(iconDir)
    .filter((file) => file.endsWith('.svg'))
    .sort()) {
    const stem = name.slice(0, -'.svg'.length);
    const base = iconDir === iconDirs[0] ? (BASE_OVERRIDES[stem] ?? BASE) : BASE;
    for (const [suffix, scale] of SCALES) {
      rasterize(
        join(iconDir, name),
        join(iconDir, `${stem}${suffix}.png`),
        base * scale,
        base * scale,
      );
    }
  }
}

// Login homepage's Google entry "G" icon: Brand color four, uncolored, same 20-level opacity as the button's icon.
const assetDir = fileURLToPath(new URL('../src/assets', import.meta.url));
const GOOGLE_MARK = 20;
for (const [suffix, scale] of SCALES) {
  rasterize(
    join(assetDir, 'google-g.svg'),
    join(assetDir, `google-g${suffix}.png`),
    GOOGLE_MARK * scale,
    GOOGLE_MARK * scale,
  );
}

// The top bar logo directly takes the brand horizontal combination logo (graphics as the only source), scaled to 20 height; no additional approximate logos are drawn.
const keyboardIconDir = iconDirs[0];
const wordmark = fileURLToPath(
  new URL('../../../packages/assets/brand/logo/wordmark.svg', import.meta.url),
);
const WORDMARK_HEIGHT = 20;
const WORDMARK_ASPECT = 251 / 56;
for (const [suffix, scale] of SCALES) {
  const height = WORDMARK_HEIGHT * scale;
  rasterize(
    wordmark,
    join(keyboardIconDir, `wordmark${suffix}.png`),
    Math.round(height * WORDMARK_ASPECT),
    height,
  );
}
