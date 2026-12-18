import { ensurePlaywrightBrowsers } from '../../../../scripts/development/cache/playwright-cache.mjs';
ensurePlaywrightBrowsers(import.meta.url, ['chromium']);
/**
 * Generator for the demonstration diagram in the right column of the boot permission page.
 *
 * Both are looped animated images: `accessibility.html` and `microphone.html` expose `render(t)` respectively. Screenshots are taken frame by frame and then combined into a GIF using ffmpeg.
 * The same 800×600 stage, the same pointer. Both are presented in light and dark versions, switching according to the system's depth.
 * Usage: `pnpm run artwork:permissions` (requires native ffmpeg).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const output = path.resolve(here, '../../public/artwork/permissions');
const FPS = 20;
const SCHEMES = ['light', 'dark'];
const VISUALS = [
  { name: 'accessibility', durationMs: 8_400 },
  { name: 'microphone', durationMs: 3_600 },
];

mkdirSync(output, { recursive: true });
const browser = await chromium.launch();
const work = mkdtempSync(path.join(tmpdir(), 'pressay-permission-visuals-'));
try {
  for (const scheme of SCHEMES) {
    for (const visual of VISUALS) {
      const frames = path.join(work, `${visual.name}-${scheme}`);
      mkdirSync(frames, { recursive: true });
      const page = await browser.newPage({
        viewport: { width: 800, height: 600 },
        deviceScaleFactor: 1.25,
        colorScheme: scheme,
      });
      await page.goto(`file://${path.join(here, `${visual.name}.html`)}?seek=1`);
      await page.locator('img').evaluate((image) => image.decode());
      const count = Math.round((visual.durationMs / 1000) * FPS);
      for (let index = 0; index < count; index += 1) {
        await page.evaluate((t) => window.render(t), (index * 1000) / FPS);
        await page.screenshot({
          path: path.join(frames, `f${String(index).padStart(4, '0')}.png`),
        });
      }
      await page.close();
      execFileSync('ffmpeg', [
        '-y',
        '-loglevel',
        'error',
        '-framerate',
        String(FPS),
        '-i',
        path.join(frames, 'f%04d.png'),
        '-vf',
        `fps=${FPS},split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=3`,
        '-loop',
        '0',
        path.join(output, `${visual.name}-${scheme}.gif`),
      ]);
      console.log(`${visual.name}-${scheme}.gif`, count, 'frames');
    }
  }
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
