import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';

import {
  compareScreens,
  formatScreenReport,
  listCaptures,
} from '../../scripts/store/compare-screens.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const workspace = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-screens-'));
  roots.push(root);
  return root;
};

/** A solid capture with an optional block painted in another colour. */
async function capture(file: string, { width = 100, height = 200, block = 0, shade = 0 } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const base = sharp({
    create: { width, height, channels: 3, background: { r: 240, g: 240, b: 250 } },
  });
  const layers = block
    ? [
        {
          input: {
            create: {
              width: block,
              height: block,
              channels: 3 as const,
              background: { r: 20, g: 20, b: 200 },
            },
          },
          left: 0,
          top: 0,
        },
      ]
    : [];
  const image = base.composite(layers);
  if (shade) image.modulate({ brightness: 1 - shade / 255 });
  await image.png().toFile(file);
}

describe('界面截图比对', () => {
  it('列出每种语言下的场景截图', async () => {
    const root = workspace();
    await capture(path.join(root, 'en-US/speed.png'));
    await capture(path.join(root, 'zh-Hans/speed.png'));
    expect(Object.keys(listCaptures(root)).sort()).toEqual(['en-US/speed', 'zh-Hans/speed']);
    expect(listCaptures(path.join(root, 'missing'))).toEqual({});
  });

  it('相同或仅有编码噪声的场景不需人看；界面变化、新增、缺失与尺寸变化逐个列出', async () => {
    const root = workspace();
    const baseline = path.join(root, 'baseline');
    const candidate = path.join(root, 'candidate');
    const output = path.join(root, 'out');
    await capture(path.join(baseline, 'en-US/speed.png'));
    await capture(path.join(candidate, 'en-US/speed.png'), { shade: 4 });
    await capture(path.join(baseline, 'en-US/write.png'));
    await capture(path.join(candidate, 'en-US/write.png'), { block: 20 });
    await capture(path.join(baseline, 'en-US/privacy.png'));
    await capture(path.join(candidate, 'en-US/translate.png'));
    await capture(path.join(baseline, 'zh-Hans/format.png'));
    await capture(path.join(candidate, 'zh-Hans/format.png'), { height: 210 });

    const report = await compareScreens({ baseline, candidate, output });
    const by = Object.fromEntries(report.scenes.map((s) => [s.key, s]));
    expect(by['en-US/speed'].status).toBe('same');
    expect(by['en-US/write']).toMatchObject({ status: 'changed', ratio: 0.02 });
    expect(existsSync(by['en-US/write'].diff!)).toBe(true);
    expect(by['en-US/privacy'].status).toBe('removed');
    expect(by['en-US/translate'].status).toBe('added');
    expect(by['zh-Hans/format']).toMatchObject({ status: 'changed', size: '100×200 → 100×210' });
    expect(report.review).toEqual([
      'en-US/privacy',
      'en-US/translate',
      'en-US/write',
      'zh-Hans/format',
    ]);
    const markdown = formatScreenReport(report, { baseline, candidate });
    expect(markdown).toContain('共 5 个场景，4 个需人确认');
    expect(markdown).toContain('| en-US/write | 有变化 | 2.00% |');
  });

  it('候选没有任何截图时拒绝比对', async () => {
    const root = workspace();
    await expect(
      compareScreens({ baseline: root, candidate: path.join(root, 'none'), output: root }),
    ).rejects.toThrow(/候选没有任何界面截图/u);
  });
});
