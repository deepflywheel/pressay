import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const artwork = path.join(appRoot, 'public/artwork/permissions');

/**
 * Demonstration diagram in the right column of the permission page distributed with the tableware
 * One for shallow and one for deep, produced by the storage generator, with a maximum volume limit—they are included in the installation package and also in the loading process at each Hub startup.
 */
describe('引导权限页演示图', () => {
  it.each(['light', 'dark'])('辅助功能与麦克风两张动图各有 %s 一张，体积在预算内', (scheme) => {
    for (const [name, budget] of [
      ['accessibility', 4_000_000],
      ['microphone', 1_500_000],
    ] as const) {
      const file = path.join(artwork, `${name}-${scheme}.gif`);
      expect(statSync(file).size).toBeGreaterThan(50_000);
      expect(statSync(file).size).toBeLessThan(budget);
      expect(readFileSync(file).subarray(0, 6).toString('latin1')).toBe('GIF89a');
    }
  });

  it('演示图由仓内生成器产出，图内文字固定英文', () => {
    const generator = readFileSync(
      path.join(appRoot, 'scripts/permission-visuals/render.mjs'),
      'utf8',
    );

    expect(generator).toContain("['light', 'dark']");
    expect(generator).toContain('accessibility.html');
    expect(generator).toContain('microphone.html');
    for (const name of ['microphone', 'accessibility']) {
      const template = path.join(appRoot, 'scripts/permission-visuals', name + '.html');
      const icon = readFileSync(template, 'utf8').match(/<img[^>]+src="([^"]+)"/u)?.[1];
      expect(path.resolve(path.dirname(template), icon!)).toBe(
        path.resolve(appRoot, '../../packages/assets/brand/icon/app-icon.svg'),
      );
    }
    const source = readFileSync(
      path.join(appRoot, 'scripts/permission-visuals/accessibility.html'),
      'utf8',
    );

    expect(source).toContain(
      '“Pressay” would like to control this computer using accessibility features.',
    );
    expect(source).not.toMatch(/[\u4e00-\u9fff]{2,}[^\n]*<\/(?:h1|p|span|div)>/u);
    const step = readFileSync(
      path.join(appRoot, 'src/renderer/onboarding/permissions-step.tsx'),
      'utf8',
    );

    expect(step).toContain('./artwork/permissions/');
    expect(step).toContain('media="(prefers-color-scheme: dark)"');
  });
});
