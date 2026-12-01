import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  checkLocaleRouting,
  formatResults,
  unprefixedPagePaths,
} from '../../scripts/check-locale-routing.mjs';
import { UNPREFIXED_PAGE_PATHS } from '../../src/lib/site-pages';
import { distDir } from '../support/site';

/**
 * Jump to check script itself:
 * Simulate a `astro preview` site using the build output, ensuring that the script passes all tests on the correct outputs and reports errors accurately on failed outputs.
 */

function staticSite(broken: ReadonlySet<string> = new Set()) {
  return async (input: URL | RequestInfo): Promise<Response> => {
    const { pathname } = new URL(String(input));
    const html = (file: string, status: number) =>
      new Response(readFileSync(file, 'utf8'), {
        status,
        headers: { 'content-type': 'text/html' },
      });
    const notFound = () => html(path.join(distDir, '404.html'), 404);
    if (broken.has(pathname)) return notFound();
    const exact = path.join(distDir, pathname);
    if (existsSync(exact) && statSync(exact).isFile()) return html(exact, 200);
    const index = path.join(distDir, pathname, 'index.html');
    return existsSync(index) ? html(index, 200) : notFound();
  };
}

describe('官网语言跳转检查脚本', () => {
  it('页面清单与构建期同页网关一致', () => {
    expect(unprefixedPagePaths(distDir)).toEqual(
      [...UNPREFIXED_PAGE_PATHS].map((page) => `${page}/`).sort(),
    );
  });

  it('正确的产物上全部通过', async () => {
    const results = await checkLocaleRouting({
      base: 'http://127.0.0.1:14321',
      distDir,
      server: false,
      fetchImpl: staticSite(),
    });

    expect(
      results.filter((item) => !item.ok),
      formatResults(results),
    ).toEqual([]);
    // Three languages × Seven visitors × Each content page has been tested and runs, not just simulated.
    expect(results.filter((item) => item.group === '无前缀同页网关').length).toBe(
      UNPREFIXED_PAGE_PATHS.length * 8,
    );
  });

  it('同页网关缺失或目标页坏掉时如实报错', async () => {
    const results = await checkLocaleRouting({
      base: 'http://127.0.0.1:14321',
      distDir,
      server: false,
      fetchImpl: staticSite(new Set(['/privacy/', '/zh-hant/pricing/'])),
    });
    const failed = results.filter((item) => !item.ok).map((item) => item.name);

    expect(failed).toContain('/privacy/ 是 noindex 网关');
    expect(failed.some((name) => name.startsWith('/pricing/ · 繁体浏览器'))).toBe(true);
    expect(failed).toContain('/zh-hant/pricing/');
    expect(formatResults(results)).toMatch(/项失败。$/u);
  });
});
