import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { generateDmgArtwork } from './generate-dmg-artwork.mjs';

describe('DMG 安装窗口', () => {
  it('Retina 背景与真实图标位置对齐，Applications 是安装目标', async () => {
    const config = parse(
      readFileSync(new URL('../../apps/desktop/electron-builder.yml', import.meta.url), 'utf8'),
    ).dmg;

    expect(config.window).toMatchObject({ width: 640, height: 420 });
    expect(config.iconSize).toBe(96);
    expect(config.iconTextSize).toBe(14);
    expect(config.contents).toEqual([
      { x: 170, y: 240, type: 'file' },
      { x: 470, y: 240, type: 'link', path: '/Applications' },
    ]);
    expect(config.background).toBe('build-resources/dmg-background.png');
    const dir = mkdtempSync(path.join(tmpdir(), 'pressay-dmg-artwork-'));
    try {
      const files = await generateDmgArtwork(dir);
      for (const [index, file] of files.entries()) {
        const data = readFileSync(file);
        expect(data.subarray(1, 4).toString()).toBe('PNG');
        expect(data.readUInt32BE(16)).toBe(640 * (index + 1));
        expect(data.readUInt32BE(20)).toBe(420 * (index + 1));
        expect(
          data.equals(
            readFileSync(
              new URL(`../../apps/desktop/build-resources/${path.basename(file)}`, import.meta.url),
            ),
          ),
        ).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
