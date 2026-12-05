#!/usr/bin/env node
/**
 * Company-level SEO access control (the SEO checks).
 *
 * Checking the build output of the product's website: The machine entry is complete and accurate, fully crawled by the crawler, and the page signals are intact.
 * The entity tables are consistent in five places, and the structured facts are not advanced. The SEO criteria are referenced from the SEO checks.
 * The product location is registered in config/seo/gate.json, and the entity table is shared with the website.
 * It also serves as the criteria for determining the language used in the public pages associated with the file the localization rules.
 *
 * Usage: node scripts/toolchain/scripts/seo-gate.mjs <product>
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(import.meta.dirname, '../../..');
const entityPath = 'apps/web/src/data/seo/entity.json';
const gateConfigPath = 'config/seo/gate.json';

/** Training crawler: Not allowed in the Disallow group (the crawler policy). */
export const TRAINING_CRAWLERS = [
  'GPTBot',
  'ClaudeBot',
  'CCBot',
  'Google-Extended',
  'Applebot-Extended',
];

/** Structured Data Prohibited Fields (the structured data schema). */
export const FORBIDDEN_JSONLD_KEYS = ['offers', 'aggregateRating', 'reviewCount', 'price'];

const ENTITY_LOCALES = ['en', 'zh-hans', 'zh-hant'];
const REQUIRED_ENTITY_FIELDS = [
  'id',
  'kind',
  'origin',
  'live',
  'names',
  'tagline',
  'homepages',
  'operatingSystems',
  'stores',
  'sameAs',
];

export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function loadEntities(root = repoRoot) {
  const entities = { pressay: readJson(path.join(root, entityPath)) };
  entities.deepflywheel = readJson(
    path.join(root, 'config/company-identity/1.0.0/organization.json'),
  );
  return entities;
}

/** `<html lang>` → Entity table locale key. */
export function entityLocaleFromLang(lang) {
  const value = (lang ?? '').toLowerCase();
  if (value.startsWith('zh')) {
    if (
      value.includes('hant') ||
      value.includes('tw') ||
      value.includes('hk') ||
      value.includes('mo')
    ) {
      return 'zh-hant';
    }
    return 'zh-hans';
  }
  return 'en';
}

/** Parse meta, link, title, h1, and JSON-LD in HTML; only perform the minimum required parsing for access control. */
export function parseHead(html) {
  const attrs = (tag) => {
    const map = {};
    for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      map[m[1].toLowerCase()] = m[2] ?? m[3];
    }
    return map;
  };
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => attrs(m[0]));
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => attrs(m[0]));
  const meta = (key) => metas.find((m) => m.property === key || m.name === key)?.content;
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
  const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) =>
    m[1]
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  const lang = html.match(/<html\b[^>]*\blang\s*=\s*"([^"]+)"/i)?.[1];
  const jsonLd = [];
  const jsonLdErrors = [];
  for (const m of html.matchAll(
    /<script\b[^>]*type\s*=\s*"application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      jsonLd.push(JSON.parse(m[1]));
    } catch (error) {
      jsonLdErrors.push(String(error.message));
    }
  }
  return {
    lang,
    title,
    h1s,
    description: meta('description'),
    robots: meta('robots'),
    refresh: metas.find((m) => (m['http-equiv'] ?? '').toLowerCase() === 'refresh'),
    canonical: links.find((l) => (l.rel ?? '').toLowerCase() === 'canonical')?.href,
    og: {
      type: meta('og:type'),
      siteName: meta('og:site_name'),
      title: meta('og:title'),
      description: meta('og:description'),
      url: meta('og:url'),
      image: meta('og:image'),
    },
    twitterCard: meta('twitter:card'),
    jsonLd,
    jsonLdErrors,
  };
}

/** Expand the JSON-LD top-level (including @graph) into an array of nodes. */
export function flattenJsonLd(documents) {
  const nodes = [];
  for (const doc of documents) {
    if (Array.isArray(doc)) nodes.push(...doc);
    else if (doc && Array.isArray(doc['@graph'])) nodes.push(...doc['@graph']);
    else if (doc) nodes.push(doc);
  }
  return nodes;
}

function collectKeys(value, out = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => collectKeys(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      collectKeys(v, out);
    }
  }
  return out;
}

/** All names and aliases appearing in the entity tables. */
export function entityNames(entity) {
  const names = new Set();
  for (const locale of ENTITY_LOCALES) {
    const item = entity.names?.[locale];
    if (!item) continue;
    names.add(item.name);
    for (const alias of item.aliases ?? []) names.add(alias);
  }
  return [...names].filter(Boolean);
}

/**
 * Off-table spelling: ASCII names are written with split words, hyphens, or case changes (Magic Gourd, DEEPFLYWHEEL).
 * List of non-text spelling corrections found in the software development notes; URLs, emails, and code namespaces are not considered text.
 */
export function offTableSpellings(text, names) {
  const findings = [];
  const stripped = text.replace(
    /https?:\/\/\S+|[\w.+-]+@[\w.-]+|@[\w-]+\/\S*|[\w-]+(?:\.[\w-]+)+(?:\/\S*)?/g,
    ' ',
  );
  for (const name of names) {
    if (!/^[A-Za-z][A-Za-z0-9]+$/.test(name)) continue;
    const loose = name.split('').join('[\\s-]?');
    for (const m of stripped.matchAll(
      new RegExp(`(?<![A-Za-z0-9])${loose}(?![A-Za-z0-9])`, 'gi'),
    )) {
      if (m[0] !== name) findings.push(m[0]);
    }
  }
  return findings;
}

/** Find the file in the product directory by URL path; supports both static sites and Next.js app directory formats. */
export function resolveOutput(urlPath, outputDirs) {
  const trimmed = urlPath.replace(/^\/+|\/+$/g, '');
  const base = trimmed === '' ? 'index' : trimmed;
  const candidates = [
    `${base}/index.html`,
    `${base}.html`,
    base,
    `server/app/${base}.html`,
    `server/app/${base}.body`,
    `server/app/${base}`,
  ];
  for (const dir of outputDirs) {
    for (const candidate of candidates) {
      const filePath = path.join(dir, candidate);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) return filePath;
    }
  }
  return null;
}

function parseRobots(text) {
  const groups = [];
  let current = null;
  const sitemaps = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [key, ...rest] = line.split(':');
    const value = rest.join(':').trim();
    const field = key.trim().toLowerCase();
    if (field === 'user-agent') {
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value);
    } else if ((field === 'allow' || field === 'disallow') && current) {
      current.rules.push({ type: field, value });
    } else if (field === 'sitemap') {
      sitemaps.push(value);
    }
  }
  return { groups, sitemaps };
}

function sitemapLocs(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1]);
}

/**
 * Perform reconciliation on a build output. Return the findings array; an empty array indicates success.
 * Output roots and mounted site sections come from gate.json.
 */
export function auditBuild({ entity, publisher, outputDirs, mounts = {} }) {
  const findings = [];
  const fail = (item, message) => findings.push({ item, message });
  const origin = entity.origin;
  const names = entityNames(entity);
  const publisherNames = publisher ? entityNames(publisher) : [];

  // Complete entity table
  for (const field of REQUIRED_ENTITY_FIELDS) {
    if (entity[field] === undefined || entity[field] === null)
      fail('实体表完整', `entity.json 缺字段 ${field}`);
  }
  if (entity.kind === 'SoftwareApplication' && !entity.category)
    fail('实体表完整', 'entity.json 缺 category');
  for (const locale of ENTITY_LOCALES) {
    if (!entity.names?.[locale]?.name) fail('实体表完整', `names.${locale}.name 为空`);
    if (!entity.tagline?.[locale]) fail('实体表完整', `tagline.${locale} 为空`);
    const homepage = entity.homepages?.[locale];
    if (!homepage) fail('实体表完整', `homepages.${locale} 为空`);
    else if (!homepage.startsWith(origin))
      fail('实体表完整', `homepages.${locale} 不在 origin 之下：${homepage}`);
  }
  if (findings.length > 0) return findings;

  const readAt = (urlPath) => {
    const mount = Object.entries(mounts).find(([prefix]) => urlPath.startsWith(prefix));
    const file = mount
      ? resolveOutput(urlPath.slice(mount[0].length), [mount[1]])
      : resolveOutput(urlPath, outputDirs);
    return file ? fs.readFileSync(file, 'utf8') : null;
  };

  // Complete Entrance
  const robotsText = readAt('/robots.txt');
  if (!robotsText) fail('入口齐全', '缺 robots.txt');
  const llmsText = readAt('/llms.txt');
  if (!llmsText) fail('入口齐全', '缺 llms.txt');
  const keyFiles = outputDirs.flatMap((dir) => {
    const roots = [dir, path.join(dir, 'server', 'app')];
    return roots
      .filter((r) => fs.existsSync(r))
      .flatMap((r) =>
        fs
          .readdirSync(r)
          .filter((f) => /^[0-9a-f]{32}\.txt$/.test(f))
          .map((f) => path.join(r, f)),
      );
  });
  const validKey = keyFiles.find(
    (file) => fs.readFileSync(file, 'utf8').trim() === path.basename(file, '.txt'),
  );
  if (!validKey) fail('入口齐全', '缺 IndexNow key 文件（<key>.txt，内容等于文件名）');
  for (const locale of ENTITY_LOCALES) {
    const homepage = entity.homepages[locale];
    if (!readAt(new URL(homepage).pathname))
      fail('入口齐全', `缺 ${locale} 首页 HTML：${homepage}`);
  }

  // Release
  let sitemapUrls = [];
  if (robotsText) {
    const robots = parseRobots(robotsText);
    const star = robots.groups.find((g) => g.agents.includes('*'));
    if (!star || !star.rules.some((r) => r.type === 'allow' && r.value === '/')) {
      fail('放行', 'robots.txt 缺 `User-agent: *` 的 `Allow: /`');
    }
    for (const group of robots.groups) {
      const blocked = group.rules.some((r) => r.type === 'disallow' && r.value === '/');
      if (!blocked) continue;
      for (const agent of group.agents) {
        if (TRAINING_CRAWLERS.some((c) => c.toLowerCase() === agent.toLowerCase())) {
          fail('放行', `robots.txt 对训练型 crawler ${agent} 写了 Disallow: /`);
        }
      }
    }
    if (robots.sitemaps.length === 0) fail('入口真实', 'robots.txt 未声明 sitemap');
    // Entrance authenticity: The sitemap exists and can be recursively expanded.
    const visit = (sitemapUrl, depth = 0) => {
      if (depth > 3) return;
      if (!sitemapUrl.startsWith(origin)) {
        fail('入口真实', `sitemap 不在 origin 之下：${sitemapUrl}`);
        return;
      }
      const xml = readAt(new URL(sitemapUrl).pathname);
      if (!xml) {
        fail('入口真实', `robots.txt 声明的 sitemap 不存在：${sitemapUrl}`);
        return;
      }
      if (/<sitemapindex\b/.test(xml)) sitemapLocs(xml).forEach((child) => visit(child, depth + 1));
      else sitemapUrls.push(...sitemapLocs(xml));
    };
    robots.sitemaps.forEach((url) => visit(url));
  }
  sitemapUrls = [...new Set(sitemapUrls)];
  if (robotsText && sitemapUrls.length === 0) fail('入口真实', 'sitemap 没有任何 URL');

  // Page signal / Entity consistency / Structured in advance
  const homepages = new Set(Object.values(entity.homepages).map((u) => u.replace(/\/$/, '')));
  let sawOwnEntity = false;
  for (const url of sitemapUrls) {
    if (!url.startsWith(origin)) {
      fail('入口真实', `sitemap URL 不在 origin 之下：${url}`);
      continue;
    }
    const html = readAt(new URL(url).pathname);
    if (!html) {
      fail('入口真实', `sitemap URL 在产物中不存在：${url}`);
      continue;
    }
    const head = parseHead(html);
    const at = (msg) => `${url}: ${msg}`;
    // The filing display language is not a market operating domain; only pages with explicitly marked simplified Chinese content are allowed to be displayed by the gateway.
    const filingAllowed =
      /^zh-(?:hans(?:-|$)|cn$)/i.test(head.lang ?? '') && new URL(url).pathname !== '/';
    if (!filingAllowed && /ICP\s*[备備]\s*\d|beian\.miit\.gov\.cn/iu.test(html)) {
      fail('网页备案语言', at('非简体中文内容页不得输出备案号或备案查询链接'));
    }
    if (head.refresh) fail('入口真实', at('是 meta-refresh 重定向页，不得进 sitemap'));
    if (/noindex/i.test(head.robots ?? '')) fail('边界', at('noindex 页进了 sitemap'));
    if (!head.title) fail('页面信号', at('缺 title'));
    if (!head.description) fail('页面信号', at('缺 description'));
    if (!head.canonical) fail('页面信号', at('缺 canonical'));
    else if (head.canonical !== url) fail('页面信号', at(`canonical 不自指：${head.canonical}`));
    for (const [key, value] of Object.entries(head.og)) {
      if (!value) fail('页面信号', at(`缺 og:${key === 'siteName' ? 'site_name' : key}`));
    }
    if (head.og.url && head.og.url !== url)
      fail('页面信号', at(`og:url 与 canonical 不同：${head.og.url}`));
    if (!head.twitterCard) fail('页面信号', at('缺 twitter:card'));
    if (!head.lang) fail('页面信号', at('缺 <html lang>'));
    for (const error of head.jsonLdErrors) fail('结构化不超前', at(`JSON-LD 不可解析：${error}`));
    if (head.jsonLd.length === 0) fail('页面信号', at('缺 JSON-LD'));

    // Entity consistency: The title contains entity names, and the title/H1/JSON-LD names do not have out-of-table spellings.
    const allNames = [...names, ...publisherNames];
    if (head.title && !names.some((n) => head.title.includes(n))) {
      fail('实体一致', at(`title 未使用实体表名称：${head.title}`));
    }
    for (const text of [head.title ?? '', ...head.h1s]) {
      for (const bad of offTableSpellings(text, allNames))
        fail('实体一致', at(`表外拼写「${bad}」`));
    }
    const nodes = flattenJsonLd(head.jsonLd);
    const keys = collectKeys(nodes);
    for (const key of FORBIDDEN_JSONLD_KEYS) {
      if (keys.has(key)) fail('结构化不超前', at(`JSON-LD 含禁止字段 ${key}`));
    }
    for (const node of nodes) {
      for (const bad of offTableSpellings(String(node.name ?? ''), allNames)) {
        fail('实体一致', at(`JSON-LD name 表外拼写「${bad}」`));
      }
    }
    const locale = entityLocaleFromLang(head.lang);
    const own = nodes.filter((node) => node['@type'] === entity.kind && names.includes(node.name));
    if (homepages.has(url.replace(/\/$/, ''))) {
      if (own.length === 0) {
        fail('实体一致', at(`首页 JSON-LD 缺 ${entity.kind} 节点（name 取实体表）`));
      }
      for (const node of own) {
        sawOwnEntity = true;
        const expectedName = entity.names[locale].name;
        if (node.name !== expectedName && node.name !== entity.names.en.name) {
          fail('实体一致', at(`${entity.kind}.name 与实体表不同：${node.name}`));
        }
        if (entity.kind === 'SoftwareApplication' && node.applicationCategory !== entity.category) {
          fail('实体一致', at(`applicationCategory 与实体表不同：${node.applicationCategory}`));
        }
        const tagline = entity.tagline[locale];
        if (!String(node.description ?? '').includes(tagline)) {
          fail('实体一致', at(`${entity.kind}.description 未包含实体表 ${locale} 定位句`));
        }
      }
      if (publisher && entity.kind === 'SoftwareApplication') {
        const org = nodes.find((node) => node['@type'] === 'Organization');
        if (!org) fail('实体一致', at('首页 JSON-LD 缺 publisher Organization 节点'));
        else if (!publisherNames.includes(org.name)) {
          fail('实体一致', at(`Organization.name 不是发布者实体名：${org.name}`));
        }
      }
    }
  }
  if (sitemapUrls.length > 0 && !sawOwnEntity)
    fail('实体一致', '没有任何首页输出实体表对应的 JSON-LD 节点');

  // llms.txt is consistent with the entity table.
  if (llmsText) {
    for (const locale of ENTITY_LOCALES) {
      if (!llmsText.includes(entity.names[locale].name))
        fail('实体一致', `llms.txt 缺 ${locale} 名称`);
      if (!llmsText.includes(entity.homepages[locale]))
        fail('实体一致', `llms.txt 缺 ${locale} 首页 URL`);
    }
    for (const bad of offTableSpellings(llmsText, [...names, ...publisherNames])) {
      fail('实体一致', `llms.txt 表外拼写「${bad}」`);
    }
  }

  return findings;
}

export function runSeoGate(product, root = repoRoot) {
  const entities = loadEntities(root);
  const entity = entities[product];
  if (!entity) throw new Error(`未登记 SEO 实体：${product}`);
  const gatePath = path.join(root, gateConfigPath);
  if (!fs.existsSync(gatePath)) throw new Error(`${gateConfigPath} 不存在：产品未登记产物位置`);
  const gate = readJson(gatePath);
  if (entity.live !== true) {
    return { skipped: `entity.live 为 ${entity.live}，门禁不生效`, findings: [] };
  }
  const outputDirs = [gate.output, ...(gate.staticDirs ?? [])].map((dir) =>
    path.resolve(root, dir),
  );
  const mounts = Object.fromEntries(
    Object.entries(gate.mounts ?? {}).map(([prefix, dir]) => [prefix, path.resolve(root, dir)]),
  );
  for (const dir of [...outputDirs, ...Object.values(mounts)]) {
    if (!fs.existsSync(dir)) throw new Error(`产物目录不存在，先构建：${path.relative(root, dir)}`);
  }
  const publisher = entity.publisher ? entities[entity.publisher] : null;
  return { skipped: null, findings: auditBuild({ entity, publisher, outputDirs, mounts }) };
}

function main() {
  const product = process.argv[2];
  if (!product) {
    console.error('用法：seo-gate.mjs <product>');
    process.exit(2);
  }
  const result = runSeoGate(product);
  if (result.skipped) {
    console.log(`[seo-gate] ${product} 跳过：${result.skipped}`);
    return;
  }
  if (result.findings.length === 0) {
    console.log(`[seo-gate] ${product} PASS`);
    return;
  }
  console.error(`[seo-gate] ${product} FAIL（${result.findings.length} 项）`);
  for (const finding of result.findings) console.error(`- [${finding.item}] ${finding.message}`);
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
