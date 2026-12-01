#!/usr/bin/env node
/**
 * Website language redirection check.
 *
 * Verify each item on a running site (local `astro preview` or production): root gateway, prefix-free page gateway for each content page.
 * Root 404 and pages with prefixes. The language redirection is an inline script before rendering, and looking at the HTTP status doesn't tell us where it redirects to.
 * So, here we retrieve the actual HTML, execute its inline scripts in a isolated context, simulate different visitors, and then retrieve the target for the redirection for verification.
 * The page list is taken from the same build artifact `dist`. `--server` Also verified the Nginx layer (enabled by default in production, disabled by default locally).
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { runInNewContext } from 'node:vm';
import { webDist } from './artifact-paths.mjs';

export const PREFIXES = ['en', 'zh-hans', 'zh-hant'];
const HTML_LANG = { en: 'en-US', 'zh-hans': 'zh-CN', 'zh-hant': 'zh-Hant-TW' };

/** Simulated visitor: Browser default language and locally saved preferences → Expected prefix to be applied. */
export const VISITORS = [
  { name: '英文浏览器', languages: ['en-US'], saved: null, expect: 'en' },
  { name: '简体浏览器', languages: ['zh-CN'], saved: null, expect: 'zh-hans' },
  { name: '繁体浏览器（台湾）', languages: ['zh-TW'], saved: null, expect: 'zh-hant' },
  { name: '繁体浏览器（香港）', languages: ['zh-HK'], saved: null, expect: 'zh-hant' },
  { name: '日文浏览器', languages: ['ja-JP'], saved: null, expect: 'en' },
  { name: '英文浏览器 + 保存了繁体', languages: ['en-US'], saved: 'zh-hant', expect: 'zh-hant' },
  { name: '简体浏览器 + 保存了英文', languages: ['zh-CN'], saved: 'en', expect: 'en' },
];

/** Root 404: Unreachable path. Files with prefixes, machine paths, iOS universal links, and extensions are included. */
export const NOT_REDIRECTED = [
  '/zh-hans/pressay-routing-probe/',
  '/en',
  '/api/v1/pressay-routing-probe',
  '/releases/desktop/macos/pressay-routing-probe.dmg',
  '/downloads/pressay-routing-probe',
  '/keyboard/resume',
  '/.well-known/pressay-routing-probe',
  '/pressay-routing-probe.png',
];

const MISSING = 'pressay-routing-probe-missing';

/** Classic inline scripts in HTML (excluding JSON-LD, module, and external link scripts). */
export function inlineScripts(html) {
  return [...html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gu)]
    .filter((match) => !/type="application\/ld\+json"|type="module"|\ssrc=/u.test(match[1] ?? ''))
    .map((match) => match[2] ?? '');
}

/** Root 404 only takes language determination and three jumps; headers, analysis, and other scripts are not included. */
export function rootNotFoundScripts(html) {
  const scripts = inlineScripts(html);
  const pick = (marker) => {
    const found = scripts.find((script) => script.includes(marker));
    if (!found) throw new Error(`根 404 缺脚本：${marker}`);
    return found;
  };
  return [
    pick('globalThis["__pressaySitePrefixFromLanguageTag"]='),
    pick('globalThis["__pressayVisitorSitePrefix"]='),
    pick('releases|downloads|keyboard'),
  ];
}

/** Run a set of scripts as a visitor in an isolated context, and return the address received by `location.replace`; no null pointer dereferencing occurred. */
export function runAsVisitor(scripts, url, { languages, saved = null, referrer = '' }) {
  const target = new URL(url);
  let replaced = null;
  const context = {
    URL,
    URLSearchParams,
    location: {
      href: target.href,
      origin: target.origin,
      pathname: target.pathname,
      search: target.search,
      hash: target.hash,
      replace: (next) => {
        replaced = next;
      },
    },
    localStorage: { getItem: (key) => (key === 'pressay.site-locale' ? saved : null) },
    navigator: { languages, language: languages[0] },
    document: { referrer },
  };
  for (const script of scripts) runInNewContext(script, context);
  return replaced;
}

/** The constructed output includes non-prefixed gateway paths on the same page, such as `privacy/`, `download/ready/`. It does not contain the root gateway, nor the mobile device-specific scanning landing pages like `get/`. */
export function unprefixedPagePaths(distDir) {
  const skip = new Set([...PREFIXES, '_astro', '.well-known', '404', 'get']);
  const found = [];
  const walk = (dir, relative) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || (relative === '' && skip.has(entry.name))) continue;
      const next = `${relative}${entry.name}/`;
      if (existsSync(path.join(dir, entry.name, 'index.html'))) found.push(next);
      walk(path.join(dir, entry.name), next);
    }
  };
  walk(distDir, '');
  return found.sort();
}

const htmlLang = (html) => /<html[^>]*\slang="([^"]+)"/u.exec(html)?.[1] ?? null;

/**
 * Perform all checks and return individual results; no errors will be thrown, and the exit code is up to the caller.
 * `fetchImpl` Facilitates case replacement; `server` Decides whether to verify the Nginx layer.
 */
export async function checkLocaleRouting({ base, distDir, server, fetchImpl = fetch }) {
  const origin = new URL(base).origin;
  const results = [];
  const record = (group, name, ok, detail = '') => results.push({ group, name, ok, detail });
  const cache = new Map();
  const get = async (pathname, options = {}) => {
    const key = `${options.redirect ?? 'follow'} ${pathname}`;
    if (!cache.has(key)) {
      cache.set(
        key,
        (async () => {
          const response = await fetchImpl(new URL(pathname, origin), {
            redirect: options.redirect ?? 'follow',
          });
          return {
            status: response.status,
            headers: response.headers,
            html: await response.text(),
          };
        })(),
      );
    }
    return cache.get(key);
  };
  // When the page is not the expected gateway (such as an old site before deployment), its inline scripts may rely on the actual DOM: record the failure and do not interrupt the entire check.
  const attempt = (group, name, run) => {
    try {
      return { target: run() };
    } catch (error) {
      record(
        group,
        name,
        false,
        `脚本执行失败：${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  };
  const isGatewayPage = (page) =>
    page.status === 200 &&
    page.html.includes('content="noindex"') &&
    page.html.includes('__pressayVisitorSitePrefix');
  const landsOn = async (group, name, target, prefix, expectStatus = 200) => {
    const page = await get(target.split('#')[0]);
    const lang = htmlLang(page.html);
    const ok = page.status === expectStatus && (expectStatus !== 200 || lang === HTML_LANG[prefix]);
    record(group, name, ok, ok ? target : `${target} → ${page.status}，lang=${lang}`);
  };

  // Root Gateway: The homepage in the visitor's language.
  const root = await get('/');
  record('根网关', '/ 返回 200', root.status === 200, String(root.status));
  for (const visitor of VISITORS) {
    const run = attempt('根网关', visitor.name, () =>
      runAsVisitor(inlineScripts(root.html), `${origin}/`, visitor),
    );
    if (!run) continue;
    if (run.target !== `/${visitor.expect}/`)
      record('根网关', visitor.name, false, `跳到 ${run.target}，应为 /${visitor.expect}/`);
    else await landsOn('根网关', visitor.name, run.target, visitor.expect);
  }

  // Prefix-free same-page gateway: Each content page × each visitor, retaining the original query string and anchor.
  for (const page of unprefixedPagePaths(distDir)) {
    const gateway = await get(`/${page}`);
    const isGateway = isGatewayPage(gateway);
    record('无前缀同页网关', `/${page} 是 noindex 网关`, isGateway, `${gateway.status}`);
    if (!isGateway) continue;
    for (const visitor of VISITORS) {
      const query = '?pressay_probe=1#probe';
      const name = `/${page} · ${visitor.name}`;
      const run = attempt('无前缀同页网关', name, () =>
        runAsVisitor(inlineScripts(gateway.html), `${origin}/${page}${query}`, visitor),
      );
      if (!run) continue;
      const expected = `/${visitor.expect}/${page}${query}`;
      if (run.target !== expected)
        record('无前缀同页网关', name, false, `跳到 ${run.target}，应为 ${expected}`);
      else await landsOn('无前缀同页网关', name, run.target, visitor.expect);
    }
  }

  // The login back-trip parameter is passed unchanged (used for both OAuth and the redemption page).
  const login = await get('/login/');
  for (const prefix of PREFIXES) {
    const visitor = VISITORS.find((item) => item.expect === prefix && item.saved === null);
    const next = `?next=%2F${prefix}%2Fclaim-pro%2F#oauth_flow=probe`;
    const name = `/login/${next} · ${visitor.name}`;
    if (!isGatewayPage(login)) {
      record('登录参数', name, false, `/login/ 不是同页网关（${login.status}）`);
      continue;
    }
    const run = attempt('登录参数', name, () =>
      runAsVisitor(inlineScripts(login.html), `${origin}/login/${next}`, visitor),
    );
    if (run)
      record('登录参数', name, run.target === `/${prefix}/login/${next}`, String(run.target));
  }

  // Root 404: Unknown prefixless path redirected to the same path in the visitor language; paths that should not be redirected remain unchanged.
  const missing = await get(`/${MISSING}/`);
  record('根 404', `/${MISSING}/ 返回 404`, missing.status === 404, String(missing.status));
  let notFoundScripts = null;
  try {
    notFoundScripts = rootNotFoundScripts(missing.html);
  } catch (error) {
    record(
      '根 404',
      '根 404 带语言跳转脚本',
      false,
      error instanceof Error ? error.message : String(error),
    );
  }
  for (const visitor of notFoundScripts ? VISITORS : []) {
    const run = attempt('根 404', visitor.name, () =>
      runAsVisitor(notFoundScripts, `${origin}/${MISSING}/?x=1`, visitor),
    );
    if (!run) continue;
    const expected = `/${visitor.expect}/${MISSING}/?x=1`;
    if (run.target !== expected)
      record('根 404', visitor.name, false, `跳到 ${run.target}，应为 ${expected}`);
    else {
      const page = await get(run.target);
      const ok =
        page.status === 404 && (!server || htmlLang(page.html) === HTML_LANG[visitor.expect]);
      record(
        '根 404',
        visitor.name,
        ok,
        ok ? run.target : `${run.target} → ${page.status}，lang=${htmlLang(page.html)}`,
      );
    }
  }
  for (const pathname of notFoundScripts ? NOT_REDIRECTED : []) {
    const run = attempt('根 404 不改道', pathname, () =>
      runAsVisitor(notFoundScripts, `${origin}${pathname}`, VISITORS[1]),
    );
    if (run)
      record(
        '根 404 不改道',
        pathname,
        run.target === null,
        run.target ? `被改道到 ${run.target}` : '',
      );
  }

  // Prefixed pages are unaffected: as usual, 200, correct language, no further redirection by the gateway.
  for (const prefix of PREFIXES) {
    for (const page of ['', ...unprefixedPagePaths(distDir)]) {
      await landsOn('带前缀页面', `/${prefix}/${page}`, `/${prefix}/${page}`, prefix);
    }
  }

  if (server) {
    // Nginx Layer: Only applicable in actual deployment (these rules are not present in the local astro preview).
    for (const prefix of PREFIXES) {
      const bare = await get(`/${prefix}/privacy?x=1`, { redirect: 'manual' });
      const location = bare.headers.get('location') ?? '';
      record(
        'Nginx',
        `/${prefix}/privacy 301 到带 / 地址`,
        bare.status === 301 && location.endsWith(`/${prefix}/privacy/?x=1`),
        `${bare.status} ${location}`,
      );
      const loginPage = await get(`/${prefix}/login/`);
      record(
        'Nginx',
        `/${prefix}/login/ 仍 no-store`,
        /no-store/u.test(loginPage.headers.get('cache-control') ?? ''),
        loginPage.headers.get('cache-control') ?? '',
      );
      const notFound = await get(`/${prefix}/${MISSING}/`);
      record(
        'Nginx',
        `/${prefix}/ 未知路径用本语言 404`,
        notFound.status === 404 && htmlLang(notFound.html) === HTML_LANG[prefix],
        `${notFound.status} lang=${htmlLang(notFound.html)}`,
      );
    }
    for (const pathname of ['/cookies', '/privacy']) {
      const bare = await get(pathname);
      record(
        'Nginx',
        `${pathname} 落到同页网关而非固定语言`,
        isGatewayPage(bare),
        `${bare.status} ${bare.html.includes('<html') ? htmlLang(bare.html) : ''}`,
      );
    }
    const sitemap = await get('/sitemap-0.xml');
    const unprefixed = [...sitemap.html.matchAll(/<loc>([^<]+)<\/loc>/gu)]
      .map((match) => new URL(match[1]).pathname)
      .filter((pathname) => !PREFIXES.some((prefix) => pathname.startsWith(`/${prefix}/`)));
    record(
      'Nginx',
      'sitemap 只收带前缀地址',
      sitemap.status === 200 && unprefixed.length === 0,
      unprefixed.join(' '),
    );
  }
  return results;
}

/** Grouped Markdown list and summary, with reasons for failed items listed. */
export function formatResults(results) {
  const lines = [];
  for (const group of [...new Set(results.map((item) => item.group))]) {
    const items = results.filter((item) => item.group === group);
    const failed = items.filter((item) => !item.ok);
    lines.push(`## ${group}：${items.length - failed.length}/${items.length} 通过`);
    for (const item of failed)
      lines.push(`- ✗ ${item.name}${item.detail ? `：${item.detail}` : ''}`);
  }
  const failed = results.filter((item) => !item.ok).length;
  lines.push(
    '',
    failed === 0 ? `全部 ${results.length} 项通过。` : `${failed} / ${results.length} 项失败。`,
  );
  return lines.join('\n');
}

async function main() {
  // `pnpm run check:locale-routing -- --base …` will pass `--` in as is; removing it allows both versions to be used.
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    options: {
      base: { type: 'string' },
      dist: { type: 'string' },
      server: { type: 'boolean' },
      'no-server': { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help || !values.base) {
    console.log(
      '用法：node scripts/check-locale-routing.mjs --base <站点地址> [--dist dist] [--server | --no-server] [--json]',
    );
    console.log(
      '页面清单取自 --dist（默认 artifacts/web/build/dist，先构建）；生产地址默认加验 Nginx 层，本地地址默认不验。',
    );
    process.exitCode = values.help ? 0 : 1;
    return;
  }
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const distDir =
    values.dist === undefined ? path.resolve(webRoot, webDist) : path.resolve(values.dist);
  if (!existsSync(path.join(distDir, 'index.html'))) {
    console.error(`找不到构建产物：${distDir}。先在本包运行 astro build。`);
    process.exitCode = 1;
    return;
  }
  const { hostname } = new URL(values.base);
  const local = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  const server = values['no-server'] ? false : (values.server ?? !local);
  const results = await checkLocaleRouting({ base: values.base, distDir, server });
  console.log(values.json ? JSON.stringify(results, null, 2) : formatResults(results));
  if (results.some((item) => !item.ok)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`检查未完成：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
