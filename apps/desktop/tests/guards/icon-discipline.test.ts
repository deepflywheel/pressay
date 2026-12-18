import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rendererRoot = path.join(appRoot, 'src/renderer');

function rendererSources(dir: string = rendererRoot): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return rendererSources(full);
    return /\.tsx?$/u.test(entry.name) ? [full] : [];
  });
}

const relative = (file: string): string => path.relative(appRoot, file).split(path.sep).join('/');

/**
 * Icon Discipline: All function icons shall use Gravity UI.
 * Exceptions are registered item by item in icon; here, the sections where exceptions are only registered are locked down.
 */
describe('桌面端图标集', () => {
  const files = rendererSources();

  it('不引入 Gravity UI 之外的图标库', () => {
    const manifest = readFileSync(path.join(appRoot, 'package.json'), 'utf8');

    expect(manifest).not.toMatch(/lucide|heroicons|react-icons|phosphor|tabler/u);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source, relative(file)).not.toMatch(
        /from '(?:lucide-react|react-icons|@heroicons)[^']*'/u,
      );
      // Use only offline access: Icon data is included with the package, rendering is synchronized, and no data is retrieved from the Iconify API.
      expect(source, relative(file)).not.toMatch(/from '@iconify\/react'/u);
      for (const match of source.matchAll(/from '@iconify-icons\/([^/']+)/gu)) {
        expect(match[1], relative(file)).toBe('gravity-ui');
      }
    }
  });

  it('只允许登录页内联第三方身份图标，品牌组件直接使用共享图形', () => {
    const inline = files
      .filter((file) => /<svg\b/u.test(readFileSync(file, 'utf8')))
      .map(relative)
      .sort();

    expect(inline).toEqual(['src/renderer/shared/sign-in.tsx']);
    const brand = readFileSync(path.join(rendererRoot, 'shared/brand.tsx'), 'utf8');
    for (const name of ['mark', 'wordmark-compact']) {
      expect(brand).toContain(`@pressay/assets/brand/logo/${name}.svg?inline`);
    }
  });

  it('不拿文字符号充当图标：外链箭头、勾、叉、展开箭头一律用图标', () => {
    const sources = [...files, path.join(appRoot, 'src/shared/i18n.ts')];
    for (const file of sources) {
      expect(readFileSync(file, 'utf8'), relative(file)).not.toMatch(/[↗↘✓✔✕✖✗▾▸▴◂]/u);
    }
  });

  it('Gravity UI 图标数据只在统一入口与问卷图标表登记', () => {
    const importers = files
      .filter((file) => readFileSync(file, 'utf8').includes("'@iconify-icons/gravity-ui/"))
      .map(relative)
      .sort();

    expect(importers).toEqual([
      'src/renderer/onboarding/survey-icons.tsx',
      'src/renderer/shared/icons.tsx',
    ]);
  });
});
