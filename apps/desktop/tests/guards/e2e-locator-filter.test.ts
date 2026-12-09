import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Playwright `locator.filter({ has, hasNot })` evaluates the inner locator relative to every
 * candidate element. An inner locator that was itself chained from another locator (for example
 * `section.getByRole(...)`) therefore searches for the whole chain inside the candidate and can
 * never match, so the assertion times out only when the E2E suite finally runs. Inner locators must
 * be written inline and rooted at the page (`page.getByRole(...)`), never passed as a variable.
 */
const e2eRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../e2e');

function variableFilterLocators(source: string): string[] {
  return [...source.matchAll(/\b(has|hasNot)\s*:\s*([A-Za-z_$][\w$]*)\s*[,}]/gu)].map(
    (match) => `${match[1]}: ${match[2]}`,
  );
}

describe('桌面 E2E 定位器过滤写法', () => {
  it('filter 的 has/hasNot 传入变量时被识别为违规，内联页面定位器不算违规', () => {
    expect(variableFilterLocators('.filter({ has: autoMute })')).toEqual(['has: autoMute']);
    expect(variableFilterLocators(".filter({ hasNot: row, hasText: 'x' })")).toEqual([
      'hasNot: row',
    ]);
    expect(
      variableFilterLocators(".filter({ has: hub.getByRole('switch', { name: '静音' }) })"),
    ).toEqual([]);
  });

  it('全部桌面 E2E 用例的 filter 内层定位器都从页面内联起算', () => {
    const offenders = readdirSync(e2eRoot)
      .filter((name) => name.endsWith('.ts'))
      .flatMap((name) =>
        variableFilterLocators(readFileSync(path.join(e2eRoot, name), 'utf8')).map(
          (hit) => `${name} → ${hit}`,
        ),
      );
    expect(offenders).toEqual([]);
  });
});
