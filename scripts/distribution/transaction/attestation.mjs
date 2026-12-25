#!/usr/bin/env node
/**
 * Manual validation: Full manual regression is performed on the frozen release branch after the release.
 * After fixing or integrating into the main branch, only the test cases and smoke tests affected by the changes need to be rechecked. The registration, documentation, and records of these test cases are all read from the candidate HEAD tree.
 *
 * Usage:
 *   node attestation.mjs check --platforms ios,android,harmony,macos,windows,website [--head <ref>] [--base <ref>] [--report] [--offline]
 *   node attestation.mjs record --platform <platform> (--cases <document key/number, …> | --pending [--doc <document key>])
 *     --commit <ref> --executor <Executor> --build <Built Version> --evidence <Evidence> [--result Pass|Fail] [--offline]
 *   node attestation.mjs bundle-scope --platforms <platforms,…> --inputs <list or directory,…>
 */
import { ATTESTATION_LEDGER } from '../../toolchain/scripts/agent-delivery/app-scope.mjs';
import { privateInputLogicalPath } from '../../runtime/private-inputs.mjs';
import { canonicalHistoricalCodePath } from '../../runtime/historical-paths.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { acceptanceSnapshot } from './acceptance-snapshots.mjs';
import {
  loadWorkspacePackages,
  loadWorkspacePackagesAtRef,
} from '../../../scripts/toolchain/scripts/agent-delivery/config.mjs';

const gitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const BUNDLE_SCOPE_FILE = 'config/bundle-scope.md';
export const CASES_FILE = 'config/manual-cases.md';
export const LEDGER_FILE = ATTESTATION_LEDGER;
export const MIGRATION_FILE = 'config/acceptance-migration.json';
export const DEFAULT_BASE = 'refs/remotes/origin/main';
export const PLATFORMS = {
  iOS: 'ios',
  Android: 'android',
  鸿蒙: 'harmony',
  macOS: 'macos',
  Windows: 'windows',
  官网: 'website',
};
const PLATFORM_NAMES = Object.fromEntries(
  Object.entries(PLATFORMS).map(([name, id]) => [id, name]),
);
const BUNDLE_LABELS = { Website: '官网', HarmonyOS: '鸿蒙' };
const RESULTS = new Set(['通过', '未通过']);
// Launch method: initially only reporting, then switching from reporting to interception.
const BLOCKING_STATES = new Set(['只报告', '拦截']);
const EMPTY_LEDGER = '（尚无记录）';
const KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const CASE_ID = /^(?:[A-Z]\d+|\d+\.\d+)$/u;
// The case title starts with a number, followed by a blank or parentheses description.
const CASE_HEADING = /^#{2,4} ((?:[A-Z]\d+|\d+\.\d+))(?=[\s（(]|$)\s*(.*)$/u;
// The test file does not make it into the release product.
const TEST_FILE = /(^|\/)(tests|__tests__)\/|\.test\.[^/]+$/u;
/** Release regressions that criteria may move to instead of another acceptance case. */
export const SERVER_SUITES = new Set([
  'server:release-content',
  'server:full-regression',
  'server:onboarding',
]);

/** The reason a migration row retires its case on every platform, or null when the row is not retired. */
export function retiredReason(row) {
  return typeof row.retired === 'string' && row.retired.trim() ? row.retired.trim() : null;
}

/**
 * Platforms a migration row moved elsewhere, or null when nothing moved. A move keeps the standard and
 * only relocates the criteria, so it must name the receiving case and a reason, and may only drop
 * platforms the row actually had.
 */
export function movedPlatforms(row) {
  if (row.moved === undefined) return null;
  const { platforms, to, reason } = row.moved ?? {};
  if (
    !Array.isArray(platforms) ||
    !platforms.length ||
    new Set(platforms).size !== platforms.length ||
    platforms.some((platform) => !(row.platforms ?? []).includes(platform)) ||
    typeof to !== 'string' ||
    !(/^[a-z0-9-]+\/[A-Z]\d+$/u.test(to) || SERVER_SUITES.has(to)) ||
    typeof reason !== 'string' ||
    !reason.trim()
  ) {
    throw new Error(`迁移映射的移动登记不合法：${row.key ?? row.oldKey}`);
  }
  if (retiredReason(row))
    throw new Error(`迁移映射不能同时登记退役与移动：${row.key ?? row.oldKey}`);
  return platforms;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** Only modify the diff lines for the registered version field: the field name should be followed by a colon, equal sign, or a space (three formats: JSON, pbxproj, and Gradle). */
const versionLine = (fields) =>
  new RegExp(`^[+-]\\s*(?:${fields.map(escapeRegExp).join('|')})\\s*(?:[:=]|\\s)`, 'u');

function headingSections(text, marker) {
  const sections = [];
  let current = null;
  for (const line of text.split('\n')) {
    if (line.startsWith(marker))
      sections.push((current = { title: line.slice(marker.length).trim(), lines: [] }));
    else current?.lines.push(line);
  }
  return sections;
}

/** '- Field: Value' followed by '- Item' and '    - Sub-item' with hierarchical relationships. */
function fields(lines, separator = '：') {
  const result = new Map();
  const fieldPattern = new RegExp(`^- ([^${separator}]+)${separator}(.*)$`, 'u');
  let field = null;
  let item = null;
  for (const line of lines) {
    let match;
    if ((match = line.match(fieldPattern))) {
      result.set(match[1], (field = { value: match[2].trim(), items: [] }));
      item = null;
    } else if (field && (match = line.match(/^ {2}- (.+)$/u))) {
      field.items.push((item = { value: match[1].trim(), items: [] }));
    } else if (item && (match = line.match(/^ {4}- (.+)$/u))) {
      item.items.push(match[1].trim());
    }
  }
  return result;
}

const code = (value) => value?.match(/^`([^`]+)`。?$/u)?.[1];
const sentence = (value) => value?.replace(/。$/u, '').trim() || undefined;
const platformList = (text, where) => {
  const platforms = (text ?? '').split('、').map((name) => PLATFORMS[name]);
  if (platforms.length === 0 || platforms.some((p) => !p))
    throw new Error(`${where}的平台只能取 ${Object.keys(PLATFORMS).join('、')}`);
  return platforms;
};
const codes = (items, where, { required = true } = {}) => {
  const result = items.map((item) => code(typeof item === 'string' ? item : item.value));
  if ((required && result.length === 0) || result.some((glob) => !glob))
    throw new Error(`${where}必须是逐行的 glob`);
  return result;
};
/** `glob`: Reasons. Line by line: Both exclusion and narrowing require reasons to be written. */
const reasoned = (items, where, separator = '：') =>
  items.map((item) => {
    const match = item.value.match(/^`([^`]+)`([:：])(.*)$/u);
    if (match?.[2] !== separator || !sentence(match[3]))
      throw new Error(`${where}每条都要写理由：${item.value}`);
    return { glob: match[1], reason: sentence(match[3]), items: item.items };
  });

function registrySections(text) {
  return new Map(headingSections(text, '## ').map((section) => [section.title, section.lines]));
}

export function parseBundleScope(text) {
  const sections = registrySections(text);
  const english = sections.has('Dependency resolution');
  const separator = english ? ':' : '：';
  const resolutionSection = sections.get(english ? 'Dependency resolution' : '依赖解析') ?? [];
  const resolution = codes(
    fields(resolutionSection, separator).get(english ? 'Inputs' : '影响范围')?.items ?? [],
    '依赖解析的影响范围',
  );
  const apps = [];
  for (const section of headingSections(
    (sections.get(english ? 'Applications' : '应用') ?? []).join('\n'),
    '### ',
  )) {
    const f = fields(section.lines, separator);
    const where = `应用「${section.title}」`;
    const directory = code(f.get(english ? 'Directory' : '目录')?.value);
    if (!directory) throw new Error(`${where}缺少目录`);
    const names = sentence(f.get(english ? 'Platforms' : '平台')?.value)?.split(
      english ? /,\s*/u : '、',
    );
    const platforms = platformList(
      names?.map((name) => (english ? (BUNDLE_LABELS[name] ?? name) : name)).join('、'),
      where,
    );
    apps.push({
      title: section.title,
      directory,
      platforms,
      extra: codes(f.get(english ? 'Additional inputs' : '附加')?.items ?? [], `${where}的附加`, {
        required: false,
      }),
      excluded: reasoned(
        f.get(english ? 'Excluded from bundles' : '不影响产物')?.items ?? [],
        `${where}的不影响产物`,
        separator,
      ).map((entry) => entry.glob),
      only: Object.fromEntries(
        platforms.map((platform, index) => {
          const name = names[index];
          const key = english ? `${name} only` : `仅 ${name}`;
          return [
            platform,
            codes(f.get(key)?.items ?? [], `${where}的${key}`, { required: false }),
          ];
        }),
      ),
    });
  }
  // Older candidates predate the website and HarmonyOS acceptance scopes.
  for (const platform of Object.values(PLATFORMS)) {
    const owners = apps.filter((app) => app.platforms.includes(platform));
    if (!owners.length && (platform === 'website' || platform === 'harmony')) continue;
    if (owners.length !== 1) {
      throw new Error(`平台范围里 ${PLATFORM_NAMES[platform]} 必须恰好属于一个应用`);
    }
  }
  return { resolution, apps };
}

export function parseRegistry(
  text,
  registryPath = CASES_FILE,
  bundleScope = parseBundleScope(text),
) {
  const sections = registrySections(text);
  const settings = fields(sections.get('阻断') ?? []);
  const state = sentence(settings.get('状态')?.value);
  const execution = sentence(settings.get('执行')?.value);
  if (execution && execution !== '全量') throw new Error('Unknown acceptance execution mode');
  const fullRun = execution === '全量';
  const format = sentence(settings.get('条目')?.value);
  if (format && format !== '行内') throw new Error('Unknown acceptance case format');
  if (!BLOCKING_STATES.has(state))
    throw new Error(`manual-cases.md 的阻断状态只能是 ${[...BLOCKING_STATES].join('或')}`);
  const acceptanceDependencies = codes(
    fields(sections.get('验收依赖') ?? []).get('影响范围')?.items ?? [],
    '验收依赖的影响范围',
    { required: false },
  );
  const versions = (fields(sections.get('版本号') ?? []).get('版本字段')?.items ?? []).map(
    (item) => {
      const match = item.value.match(/^`([^`]+)`：(.+?)。?$/u);
      const names = match?.[2].split('、').map((token) => code(token));
      if (!match || names.some((name) => !name))
        throw new Error(`版本号一节每条写成「\`glob\`：\`字段\`、…」：${item.value}`);
      return { glob: match[1], fields: names };
    },
  );
  const docs = [];
  for (const section of headingSections((sections.get('文档') ?? []).join('\n'), '### ')) {
    const f = fields(section.lines);
    const where = `文档「${section.title}」`;
    const key = code(f.get('键')?.value);
    const link = f.get('文档')?.value.match(/^\[[^\]]+\]\(([^)]+)\)。?$/u)?.[1];
    if (!KEY.test(key ?? '') || !link) throw new Error(`${where}缺少合法的键或文档链接`);
    if (docs.some((doc) => doc.key === key)) throw new Error(`文档键重复：${key}`);
    const platforms = platformList(sentence(f.get('平台')?.value), where);
    for (const platform of platforms) {
      if (!bundleScope.apps.some((app) => app.platforms.includes(platform)))
        throw new Error(`${where}引用了候选未登记的平台：${PLATFORM_NAMES[platform]}`);
    }
    const smoke = new Set(
      (f.get('冒烟')?.value ?? '')
        .split('、')
        .filter(Boolean)
        .map((token) => code(token)),
    );
    const scopes = new Map(
      reasoned(f.get('单条范围')?.items ?? [], `${where}的单条范围`).map((entry) => [
        entry.glob,
        codes(entry.items, `${where}的单条范围 ${entry.glob}`),
      ]),
    );
    const casePlatforms = new Map(
      (f.get('单条平台')?.items ?? []).map((item) => {
        const match = item.value.match(/^`([^`]+)`：(.+?)。?$/u);
        const restricted = platformList(match?.[2], `${where}的单条平台`);
        if (restricted.some((p) => !platforms.includes(p)))
          throw new Error(`${where}的单条平台超出文档平台`);
        return [match?.[1], restricted];
      }),
    );
    // Pure interface criteria of one implementation shared by several platforms (the desktop JS bundles
    // read one input list, checked against each platform by the bundle check): a confirmation on any of
    // them counts for all. Its scope is the union of the group's scopes, so a change on either side,
    // helpers included, sends every platform of the group back to retest.
    const shared = new Map(
      (f.get('共用实现')?.items ?? []).map((item) => {
        const match = item.value.match(/^`([^`]+)`：(.+?)。?$/u);
        const group = platformList(match?.[2], `${where}的共用实现`);
        const id = match?.[1];
        if (group.length < 2) throw new Error(`${where}的共用实现 ${id} 至少要两个平台`);
        if (group.some((p) => !(casePlatforms.get(id) ?? platforms).includes(p)))
          throw new Error(`${where}的共用实现 ${id} 超出用例平台`);
        if (smoke.has(id)) throw new Error(`${where}的共用实现 ${id} 不能是冒烟用例`);
        return [id, group];
      }),
    );
    // A long case that does not have to run on every release: a passing record stays valid across
    // scope changes until the app has shipped this many versions since it, counting the record's own.
    const periods = new Map(
      (f.get('周期')?.items ?? []).map((item) => {
        const match = item.value.match(/^`([^`]+)`：每 (\d+) 个版本。?$/u);
        const versions = Number(match?.[2]);
        if (!match || !Number.isInteger(versions) || versions < 2)
          throw new Error(`${where}的周期写成「\`编号\`：每 N 个版本」，N 至少为 2：${item.value}`);
        if (smoke.has(match[1])) throw new Error(`${where}的周期用例 ${match[1]} 不能是冒烟用例`);
        return [match[1], versions];
      }),
    );
    for (const id of [
      ...smoke,
      ...scopes.keys(),
      ...casePlatforms.keys(),
      ...shared.keys(),
      ...periods.keys(),
    ]) {
      if (!CASE_ID.test(id ?? '')) throw new Error(`${where}引用的用例编号不合法：${id}`);
    }
    const historical = new Map(
      (f.get('历史编号')?.items ?? []).map((item) => {
        const match = item.value.match(
          /^`([a-z0-9]+(?:-[a-z0-9]+)*\/(?:[A-Z]\d+|\d+\.\d+))`：`([^`]+)`。?$/u,
        );
        if (!match || !CASE_ID.test(match[2]))
          throw new Error(`${where}的历史编号格式不合法：${item.value}`);
        return [match[1], match[2]];
      }),
    );
    if (historical.size !== (f.get('历史编号')?.items.length ?? 0))
      throw new Error(`${where}的历史编号重复`);
    const physical = path.posix.join(path.posix.dirname(registryPath), link);
    const doc = privateInputLogicalPath(physical).replace(/^docs\/acceptance\//u, 'acceptance/');
    docs.push({
      key,
      historical,
      title: section.title,
      inline: format === '行内',
      doc,
      platforms,
      smoke,
      scopes,
      casePlatforms,
      shared,
      periods,
    });
  }
  if (docs.length === 0) throw new Error('manual-cases.md 没有登记任何用例文档');
  // Multiple stable ledger keys can own disjoint rows in one physical checklist.
  const owners = new Map();
  for (const entry of docs.filter((item) => item.inline)) {
    if (!owners.has(entry.doc)) owners.set(entry.doc, new Map());
    entry.rowOwners = owners.get(entry.doc);
    for (const id of entry.casePlatforms.keys()) {
      if (entry.rowOwners.has(id)) throw new Error(`${entry.doc}: duplicate registration: ${id}`);
      entry.rowOwners.set(id, entry.key);
    }
  }
  const historicalKeys = docs.flatMap((doc) => [...doc.historical.keys()]);
  if (new Set(historicalKeys).size !== historicalKeys.length)
    throw new Error('文档间的历史编号重复');
  if (fullRun && docs.some((doc) => doc.scopes.size || doc.periods.size || doc.shared.size))
    throw new Error('Full acceptance cannot use selective scopes, periods or shared results');
  return {
    ...bundleScope,
    fullRun,
    blocking: state === '拦截',
    acceptanceDependencies,
    versions,
    docs,
  };
}

/** The directory ranges ending with `/**` are matched by prefix, and files starting with a dot (e.g., ios/.xcode.env) are also included. */
export const matchGlob = (file, glob) =>
  glob.endsWith('/**') ? file.startsWith(glob.slice(0, -2)) : path.posix.matchesGlob(file, glob);
// Git history retains the paths before migration, and cannot be rewritten according to the current directory layout without prefix.
export const canonicalProductPath = canonicalHistoricalCodePath;
export const inScope = (input, scope) => {
  const file = canonicalProductPath(input);
  return (
    scope.include.some((glob) => matchGlob(file, glob)) &&
    !scope.exclude.some((glob) => matchGlob(file, glob))
  );
};

/**
 * Platform Scope = Application Directory + Additional + Workspace Dependency Closures + Dependency Resolution Files, minus files that do not affect the product and are exclusive to other platforms of the same application.
 * Closures are calculated from the candidate package.json dependency graph, not manually listed: new dependencies are automatically included.
 */
/** Impact scope of a single test case on a certain platform: Smoke testing and the unconstrained platform scope; constrained single-test case scope with the use of platform exclusions. */
export function caseScope({ doc, id, platform, scopes }) {
  return !doc.smoke.has(id) && doc.scopes.has(id)
    ? {
        include: [...doc.scopes.get(id), ...(scopes[platform].acceptanceDependencies ?? [])],
        exclude: scopes[platform].exclude,
      }
    : scopes[platform];
}

export function platformScopes({ registry, packages }) {
  const { acceptanceDependencies = [] } = registry;
  const byName = new Map(packages.map((p) => [p.name, p]));
  const scopes = {};
  for (const app of registry.apps) {
    const appPackage = packages.find((p) => p.directory === app.directory);
    if (!appPackage) throw new Error(`${app.directory} 没有 package.json，算不出依赖闭包`);
    const closure = new Set();
    const releases = new Set((appPackage.releases ?? []).map((file) => path.posix.dirname(file)));
    const queue = [...appPackage.dependencies];
    while (queue.length > 0) {
      const dependency = byName.get(queue.shift());
      if (
        !dependency ||
        dependency.directory === app.directory ||
        closure.has(dependency.directory)
      )
        continue;
      closure.add(dependency.directory);
      for (const file of dependency.releases ?? []) releases.add(path.posix.dirname(file));
      queue.push(...dependency.dependencies);
    }
    const dependencies = [...closure, ...releases].sort();
    for (const platform of app.platforms) {
      scopes[platform] = {
        app: app.directory,
        dependencies,
        acceptanceDependencies,
        include: [
          `${app.directory}/**`,
          ...app.extra,
          ...dependencies.map((directory) => `${directory}/**`),
          ...registry.resolution,
          ...acceptanceDependencies,
        ],
        exclude: [
          ...app.excluded,
          ...app.platforms.filter((p) => p !== platform).flatMap((p) => app.only[p]),
        ],
      };
    }
  }
  return scopes;
}

// A shared row keeps the original per-platform IDs. Each platform must resolve
// to exactly one ID, so a common description never grants cross-platform credit.
const hasInlineRows = (text) => /^- \[[ x]\] \*\*[A-Z]\d+ /mu.test(text);
const INLINE_HEADING = /^## (.+) \[([^\]]+)\]$/u;
const INLINE_ROW = /^- \[[ x]\] \*\*([A-Z]\d+(?: \/ [A-Z]\d+)*) ([^*]+)\*\* → (.+) → (.+。)$/u;

function inlineCases(text, doc, registration) {
  const cases = [];
  const seen = new Set();
  const lines = text.split('\n');
  let heading;
  let platforms;
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('## ')) {
      heading = line.slice(3);
      const names = line.match(INLINE_HEADING)?.[2].split(' · ') ?? [];
      platforms = names.map((name) => PLATFORMS[name]);
      if (!names.length || platforms.some((p) => !p) || new Set(platforms).size !== names.length)
        throw new Error(`${doc}: invalid platform heading: ${line}`);
      continue;
    }
    if (!line.startsWith('- [')) continue;
    const match = line.match(INLINE_ROW);
    if (
      !match ||
      !heading ||
      !match[2].trim() ||
      line.split('→').length !== 3 ||
      !match[3].trim() ||
      !match[4].slice(0, -1).trim()
    )
      throw new Error(`${doc}: invalid acceptance row: ${line}`);
    const ids = match[1].split(' / ');
    if (registration?.rowOwners) {
      const owner = registration.rowOwners.get(ids[0]);
      if (!owner || ids.some((id) => registration.rowOwners.get(id) !== owner))
        throw new Error(`${doc}: missing or inconsistent registration: ${match[1]}`);
      if (owner !== registration.key) continue;
    }
    if (registration) {
      const assigned = ids.flatMap((id) => registration.casePlatforms.get(id) ?? []);
      if (
        ids.some((id) => !registration.casePlatforms.has(id)) ||
        assigned.length !== platforms.length ||
        platforms.some((p) => !assigned.includes(p))
      )
        throw new Error(`${doc}: platform mismatch: ${match[1]}`);
    }
    let end = index + 1;
    while (lines[end]?.startsWith('  - ')) end++;
    const section = ['## ' + heading, ...lines.slice(index, end)].join('\n').trimEnd();
    for (const id of ids) {
      if (seen.has(id)) throw new Error(`${doc} 的用例编号重复：${id}`);
      seen.add(id);
      cases.push({ id, title: match[2], heading, platforms, ids, section });
    }
  }
  if (!cases.length) throw new Error(`${doc}: no acceptance rows`);
  return cases;
}

export function parseCases(text, doc, registration) {
  if (registration?.inline || hasInlineRows(text)) return inlineCases(text, doc, registration);
  const cases = [];
  for (const line of text.split('\n')) {
    const match = line.match(CASE_HEADING);
    if (!match) continue;
    if (cases.some((c) => c.id === match[1])) throw new Error(`${doc} 的用例编号重复：${match[1]}`);
    cases.push({ id: match[1], title: match[2] });
  }
  if (cases.length === 0) throw new Error(`${doc} 没有以编号开头的用例标题`);
  return cases;
}

/**
 * Inline cases bind the platform heading, one row and its notes. Archived cases
 * span the numbered title to the next equivalent or higher-level title.
 * Lines starting with # in the code block are not considered headers; blank spaces at the end of lines and empty lines at the end of sections are not considered variations. Returns null if the case is not found.
 */
export function caseSection(text, id) {
  if (hasInlineRows(text))
    return inlineCases(text, id).find((item) => item.id === id)?.section ?? null;
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.match(CASE_HEADING)?.[1] === id);
  if (start < 0) return null;
  const level = lines[start].indexOf(' ');
  let fenced = false;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*```/u.test(lines[i])) fenced = !fenced;
    const heading = !fenced && lines[i].match(/^(#+) /u);
    if (heading && heading[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines
    .slice(start, end)
    .map((line) => line.trimEnd())
    .join('\n')
    .trimEnd();
}

/** Execution time of a record, written as `N 分钟`; null when it is not a positive whole number. */
const minutesOf = (text) => {
  const match = /^([1-9]\d*) 分钟$/u.exec(text ?? '');
  return match ? Number(match[1]) : null;
};

export function parseLedger(text) {
  const [, body] = text.split(/^## 记录[ \t]*$/mu);
  if (body === undefined) throw new Error('确认台账缺少「记录」一节');
  return headingSections(body.split(/^## /mu)[0], '### ').map((section) => {
    const f = fields(section.lines);
    const value = (name) => sentence(f.get(name)?.value);
    const record = {
      title: section.title,
      platform: PLATFORMS[value('平台')],
      cases: (f.get('用例')?.items ?? []).map((item) => code(item.value)),
      commit: code(f.get('源 commit')?.value),
      ...(f.has('内部文档 commit') ? { docsCommit: code(f.get('内部文档 commit')?.value) } : {}),
      result: value('结论'),
      executor: value('执行方'),
      build: value('被测构建'),
      evidence: value('证据'),
      ...(f.has('耗时') ? { minutes: minutesOf(value('耗时')) } : {}),
    };
    const titled = PLATFORMS[section.title.match(/^\d{4}-\d{2}-\d{2} · (\S+)/u)?.[1]];
    if (
      !record.platform ||
      titled !== record.platform ||
      record.cases.length === 0 ||
      record.cases.some((key) => !/^[a-z0-9-]+\/(?:[A-Z]\d+|\d+\.\d+)$/u.test(key ?? '')) ||
      !/^[a-f0-9]{40}$/u.test(record.commit ?? '') ||
      (Object.hasOwn(record, 'docsCommit') && !/^[a-f0-9]{40}$/u.test(record.docsCommit ?? '')) ||
      !RESULTS.has(record.result) ||
      !record.executor ||
      !record.build ||
      !record.evidence ||
      /^测过了?$/u.test(record.evidence) ||
      (Object.hasOwn(record, 'minutes') && !record.minutes)
    ) {
      throw new Error(`确认台账记录「${section.title}」不符合台账格式`);
    }
    return record;
  });
}

function gitRunner(cwd) {
  return (args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.error) throw result.error;
    return result;
  };
}

/**
 * Cutout point = The commit from the first parent chain that leaves base; it will not be moved when merged into main; it leaves the branch point with base and has been merged into main during testing.
 * The file differences caused by merge, similar to those fixed within branches, appear in the "source commit → candidate" diff. They are counted as retests based on the scope of impact.
 */
export function freezePoint({ head, base, git }) {
  const unique = git(['rev-list', '--first-parent', head, `^${base}`]);
  if (unique.status !== 0) throw new Error(`无法比较候选与 ${base}：${unique.stderr.trim()}`);
  const own = unique.stdout.split('\n').filter(Boolean);
  const parent =
    own.length === 0
      ? { status: 0, stdout: head }
      : git(['rev-parse', '--verify', '--quiet', `${own.at(-1)}^1`]);
  if (parent.status !== 0) throw new Error(`候选与 ${base} 没有共同历史`);
  const cutPoint = parent.stdout.trim();
  const mergeBase = git(['merge-base', head, base]).stdout.trim();
  return { cutPoint, mergeBase, mergedMain: mergeBase !== cutPoint };
}

function candidateAcceptance(git, head, snapshot) {
  const showProduct = (file) => {
    const current = git(['show', `${head}:${file}`]);
    return current.status === 0 ? current : git(['show', `${head}:code/${file}`]);
  };
  const readProduct = (file) => {
    const result = showProduct(file);
    if (file === MIGRATION_FILE && result.status !== 0) return '{}';
    if (result.status !== 0) throw new Error(`候选 ${head.slice(0, 9)} 缺少 ${file}`);
    return result.stdout;
  };
  if (snapshot) {
    const bundle = showProduct(BUNDLE_SCOPE_FILE);
    const bundleScope = parseBundleScope(
      bundle.status === 0 ? bundle.stdout : readProduct(CASES_FILE),
    );
    return {
      read: snapshot.read,
      registry: parseRegistry(
        snapshot.read(CASES_FILE),
        snapshot.relativePath(CASES_FILE),
        bundleScope,
      ),
    };
  }
  const registryPath =
    git(['cat-file', '-e', `${head}:${CASES_FILE}`]).status === 0
      ? CASES_FILE
      : `code/${CASES_FILE}`;
  return { read: readProduct, registry: parseRegistry(readProduct(CASES_FILE), registryPath) };
}

export function judgeManualAttestations({
  head,
  platforms,
  base = DEFAULT_BASE,
  cwd = gitRoot,
  docsRef = 'HEAD',
  snapshot = cwd === gitRoot ? acceptanceSnapshot(docsRef) : null,
}) {
  const git = gitRunner(cwd);
  const { read, registry } = candidateAcceptance(git, head, snapshot);
  for (const platform of platforms) {
    if (!registry.apps.some((app) => app.platforms.includes(platform)))
      throw new Error(`候选未登记平台：${platform}`);
  }
  const records = parseLedger(read(LEDGER_FILE));
  const freeze = freezePoint({ head, base, git });
  const scopes = platformScopes({
    registry,
    packages: loadWorkspacePackagesAtRef((args) => {
      const result = git(args);
      if (result.status !== 0) throw new Error(`无法读取候选的工作区包：${result.stderr.trim()}`);
      return result.stdout;
    }, head),
  });

  const known = new Map();
  // A case narrowed to fewer platforms than its document (single-case platforms) withdraws the others: old
  // records there are kept but no longer count, like a retirement. Platforms the document never covered stay invalid.
  const narrowed = new Set();
  for (const doc of registry.docs) {
    const text = read(doc.doc);
    const cases = parseCases(text, doc.doc, doc);
    for (const id of [
      ...doc.smoke,
      ...doc.scopes.keys(),
      ...doc.casePlatforms.keys(),
      ...doc.historical.values(),
      ...(doc.periods?.keys() ?? []),
    ]) {
      if (!cases.some((c) => c.id === id))
        throw new Error(`manual-cases.md 引用了 ${doc.doc} 里不存在的用例：${id}`);
    }
    for (const c of cases) {
      const casePlatforms = doc.casePlatforms.get(c.id) ?? doc.platforms;
      for (const platform of doc.platforms) {
        if (!casePlatforms.includes(platform)) narrowed.add(`${platform} ${doc.key}/${c.id}`);
      }
      for (const platform of casePlatforms) {
        const smoke = doc.smoke.has(c.id);
        const group = doc.shared?.get(c.id)?.includes(platform) ? doc.shared.get(c.id) : [platform];
        known.set(`${platform} ${doc.key}/${c.id}`, {
          platform,
          key: `${doc.key}/${c.id}`,
          docKey: doc.key,
          docTitle: doc.title,
          doc: doc.doc,
          id: c.id,
          title: c.title,
          smoke,
          period: doc.periods?.get(c.id) ?? null,
          sharedWith: group,
          scope: caseScope({ doc, id: c.id, platform, scopes }),
          groupScopes: group.map((p) => caseScope({ doc, id: c.id, platform: p, scopes })),
          section: c.section ?? caseSection(text, c.id),
        });
      }
    }
  }
  // New platforms use the current ID only. Historical IDs retain their original scope.
  const migrations = JSON.parse(read(MIGRATION_FILE)).cases ?? [];
  const sourcePlatforms = new Map(
    migrations.filter((row) => row.oldKey).map((row) => [row.oldKey, row.platforms]),
  );
  const historical = new Map();
  for (const doc of registry.docs) {
    for (const [oldKey, id] of doc.historical) {
      const original = sourcePlatforms.get(oldKey);
      for (const platform of doc.casePlatforms.get(id) ?? doc.platforms) {
        if (known.has(`${platform} ${oldKey}`))
          throw new Error(`历史编号与当前用例冲突：${oldKey}`);
        if (original && !original.includes(platform)) continue;
        historical.set(`${platform} ${oldKey}`, `${doc.key}/${id}`);
      }
    }
  }
  // Retired cases only recognize the reasons stated in the migration mapping. The ledger only appends these records, retaining their old records without counting them towards any current cases.
  // A moved row withdraws only the listed platforms: its criteria now run on another case or platform,
  // so old records on those platforms are kept but no longer count, exactly like a retirement.
  const retired = new Set();
  for (const row of migrations) {
    const moved = movedPlatforms(row);
    if (
      moved &&
      !SERVER_SUITES.has(row.moved.to) &&
      !Object.keys(PLATFORM_NAMES).some((platform) => known.has(`${platform} ${row.moved.to}`))
    )
      throw new Error(`移动目标不是现行用例：${row.moved.to}`);
    const withdrawn = moved ?? (retiredReason(row) ? (row.platforms ?? []) : []);
    for (const platform of withdrawn) {
      for (const key of [row.oldKey, row.key].filter(Boolean)) {
        if (known.has(`${platform} ${key}`) || historical.has(`${platform} ${key}`))
          throw new Error(`退役编号与当前用例冲突：${key}`);
        retired.add(`${platform} ${key}`);
      }
    }
  }
  for (const record of records) {
    for (const key of record.cases) {
      if (retired.has(`${record.platform} ${key}`) || narrowed.has(`${record.platform} ${key}`))
        continue;
      if (!known.has(`${record.platform} ${key}`) && !historical.has(`${record.platform} ${key}`))
        throw new Error(
          `确认台账记录「${record.title}」引用了 ${PLATFORM_NAMES[record.platform]} 上不存在的用例：${key}`,
        );
    }
  }

  const ancestry = new Map();
  const isAncestor = (older, newer) => {
    const id = `${older} ${newer}`;
    if (!ancestry.has(id))
      ancestry.set(id, git(['merge-base', '--is-ancestor', older, newer]).status === 0);
    return ancestry.get(id);
  };
  const names = new Map();
  const changedNames = (commit) => {
    if (!names.has(commit)) {
      const diff = git(['diff', '--name-only', '--no-renames', commit, head]);
      if (diff.status !== 0)
        throw new Error(`无法比较 ${commit.slice(0, 9)} 与候选：${diff.stderr.trim()}`);
      names.set(
        commit,
        diff.stdout.split('\n').filter((file) => file && !TEST_FILE.test(file)),
      );
    }
    return names.get(commit);
  };
  // The version field is exempted only for files registered in the "Version Number" section: the build script in package.json is counted as a separate section as usual.
  const versionOnly = new Map();
  const isVersionOnly = (commit, file) => {
    const id = `${commit} ${file}`;
    if (!versionOnly.has(id)) {
      const registered = registry.versions
        .filter((entry) => matchGlob(file, entry.glob))
        .flatMap((entry) => entry.fields);
      const lines =
        registered.length === 0
          ? []
          : git(['diff', '-U0', '--no-renames', commit, head, '--', file])
              .stdout.split('\n')
              .filter((line) => /^[+-]/u.test(line) && !/^(\+\+\+|---) /u.test(line));
      versionOnly.set(
        id,
        lines.length > 0 && lines.every((line) => versionLine(registered).test(line)),
      );
    }
    return versionOnly.get(id);
  };
  // The text in the test case section in the source commit; if the document or test case does not exist, it is considered a modification.
  const sections = new Map();
  const sectionAt = (record, doc, id) => {
    const suppliedDoc = Boolean(snapshot);
    const commit = suppliedDoc ? record.docsCommit : record.commit;
    if (!commit) return null;
    const key = `${commit} ${doc}`;
    if (!sections.has(key)) {
      if (suppliedDoc) sections.set(key, snapshot.readAt(commit, doc));
      else {
        const result = git(['show', `${commit}:${doc}`]);
        sections.set(key, result.status === 0 ? result.stdout : null);
      }
    }
    const text = sections.get(key);
    return text === null ? null : caseSection(text, id);
  };
  // The subject text is compared by case section, and the common execution manual is compared by file.
  const snapshotChanges = new Map();
  const changedSnapshotDependencies = (commit) => {
    if (!snapshot || !commit || commit === snapshot.commit) return [];
    if (!snapshotChanges.has(commit)) {
      snapshotChanges.set(
        commit,
        snapshot.changedDependencies(commit, registry.acceptanceDependencies, matchGlob),
      );
    }
    return snapshotChanges.get(commit);
  };
  // Version of the platform's app at a commit; unreadable or malformed means unknown, which never inherits.
  const versions = new Map();
  const versionAt = (commit, platform) => {
    const directory = scopes[platform]?.app;
    const id = `${commit} ${directory}`;
    if (!versions.has(id)) {
      const result = directory ? git(['show', `${commit}:${directory}/package.json`]) : null;
      let version = null;
      try {
        if (result?.status === 0) version = JSON.parse(result.stdout).version ?? null;
      } catch {
        version = null;
      }
      versions.set(id, /^\d+\.\d+\.\d+/u.test(version ?? '') ? version : null);
    }
    return versions.get(id);
  };
  const major = (version) => version?.split('.')[0] ?? null;
  // Releases since a record: distinct app versions that entered between it and the candidate, the
  // candidate's own included and the record's own excluded.
  const distances = new Map();
  const versionsSince = (commit, platform) => {
    const directory = scopes[platform]?.app;
    const id = `${commit} ${directory}`;
    if (!distances.has(id)) {
      const own = versionAt(commit, platform);
      const log = git([
        'log',
        '--format=%H',
        `${commit}..${head}`,
        '--',
        `${directory}/package.json`,
      ]);
      const seen = new Set(
        log.status === 0
          ? log.stdout
              .split('\n')
              .filter(Boolean)
              .map((c) => versionAt(c, platform))
              .filter((v) => v && v !== own)
          : [],
      );
      distances.set(id, own ? seen.size : Infinity);
    }
    return distances.get(id);
  };
  // This release's records always count. Earlier releases' records, merged back into main, keep counting
  // while the app stays on the same major version: only what changed in scope since then is retested,
  // and a new major version starts a full regression.
  const inRelease = (r) => isAncestor(freeze.cutPoint, r.commit);
  const counts = (r) => {
    if (!isAncestor(r.commit, head)) return false;
    if (inRelease(r)) return true;
    const then = major(versionAt(r.commit, r.platform));
    return then !== null && then === major(versionAt(head, r.platform));
  };
  // Full runs bind evidence to this exact product revision. The ledger lives in a
  // separate snapshot, so recording evidence does not change the product revision.
  const counted = registry.fullRun
    ? records.filter((record) => record.commit === head)
    : records.filter(counts);

  const cases = [...known.values()]
    .filter((c) => platforms.includes(c.platform))
    .map((c) => {
      const judged = counted
        .filter((r) => c.sharedWith.includes(r.platform) && r.cases.includes(c.key))
        .map((record) => {
          const previousSection = sectionAt(record, c.doc, c.id);
          return {
            record,
            changed: [
              ...changedNames(record.commit).filter(
                (file) =>
                  c.groupScopes.some((scope) => inScope(file, scope)) &&
                  !isVersionOnly(record.commit, file),
              ),
              ...(previousSection === null ? [] : changedSnapshotDependencies(record.docsCommit)),
              ...(previousSection === c.section ? [] : [`${c.doc}（${c.id} 一节）`]),
            ],
          };
        });
      const unchanged = judged.filter((j) => j.changed.length === 0).at(-1)?.record ?? null;
      // A periodic case also keeps a passing record, later than any failure, whose own section is
      // unchanged, while fewer releases than its period have shipped since.
      const periodic =
        unchanged || !c.period
          ? null
          : (judged
              .slice(judged.findLastIndex((j) => j.record.result !== '通过') + 1)
              .filter(
                (j) =>
                  j.record.result === '通过' &&
                  !j.changed.includes(`${c.doc}（${c.id} 一节）`) &&
                  versionsSince(j.record.commit, j.record.platform) < c.period,
              )
              .at(-1)?.record ?? null);
      const record = unchanged ?? periodic;
      const status = record
        ? record.result === '通过'
          ? 'passed'
          : 'failed'
        : judged.length > 0
          ? 'retest'
          : 'pending';
      return {
        ...c,
        status,
        valid: status === 'passed',
        record,
        ...(periodic ? { periodic: true } : {}),
        changed: status === 'retest' ? judged.at(-1).changed : [],
      };
    });
  return {
    head,
    base,
    ...(snapshot ? { docsCommit: snapshot.commit } : {}),
    blocking: registry.blocking,
    ...freeze,
    scopes,
    cases,
  };
}

const STATUS_LABEL = { pending: '首轮未测', retest: '需重测', failed: '未通过', passed: '已通过' };

/** Shared cases are confirmed once for the whole group; the report says so next to the case. */
const sharedNote = (c) =>
  c.sharedWith?.length > 1
    ? `（共用实现，${c.sharedWith.map((p) => PLATFORM_NAMES[p]).join('、')} 任一端确认即可）`
    : '';

export function formatAttestationReport(judgement) {
  const { head, docsCommit, cutPoint, mergeBase, mergedMain, cases } = judgement;
  const lines = [
    `[人工确认] 候选 ${head.slice(0, 9)}，切出点 ${cutPoint.slice(0, 9)}：${cases.length} 条用例，` +
      `${cases.filter((c) => !c.valid).length} 条待测。`,
  ];
  if (docsCommit) lines.push(`[人工确认] 内部验收提交 ${docsCommit}。`);
  if (!judgement.blocking)
    lines.push('ℹ 阻断状态为只报告：无效用例只列出，不拦截发布（manual-cases.md「阻断」）。');
  if (mergedMain) {
    lines.push(
      `ℹ 测试期间合入过 main（与 main 的分叉点 ${cutPoint.slice(0, 9)} → ${mergeBase.slice(0, 9)}）：带入的改动已计入影响范围。`,
    );
  }
  for (const platform of Object.values(PLATFORMS)) {
    const own = cases.filter((c) => c.platform === platform);
    if (own.length === 0) continue;
    lines.push(
      `${PLATFORM_NAMES[platform]}：${own.length} 条，待测 ${own.filter((c) => !c.valid).length} 条`,
    );
    for (const docKey of [...new Set(own.map((c) => c.docKey))]) {
      const ofDoc = own.filter((c) => c.docKey === docKey);
      for (const status of ['pending', 'failed', 'passed']) {
        const ids = ofDoc
          .filter((c) => c.status === status)
          .map((c) =>
            c.smoke
              ? `${c.id}（冒烟）`
              : `${c.id}${c.periodic ? `（每 ${c.period} 个版本，周期内沿用）` : ''}${sharedNote(c)}`,
          );
        if (ids.length > 0)
          lines.push(
            `- ${status === 'passed' ? '✓' : '✗'} ${docKey} ${STATUS_LABEL[status]}：${ids.join('、')}`,
          );
      }
      for (const c of ofDoc.filter((c) => c.status === 'retest')) {
        const files =
          c.changed.slice(0, 3).join('、') +
          (c.changed.length > 3 ? ` 等 ${c.changed.length} 个文件` : '');
        lines.push(
          `- ✗ ${docKey} 需重测：${c.id}${c.smoke ? '（冒烟）' : sharedNote(c)}，变化：${files}`,
        );
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

function fetchBase(cwd, base) {
  if (base !== DEFAULT_BASE) return;
  const result = gitRunner(cwd)([
    'fetch',
    '--no-tags',
    '--quiet',
    'origin',
    `+refs/heads/main:${DEFAULT_BASE}`,
  ]);
  if (result.status !== 0)
    throw new Error(`取不到远端最新的 main，无法判定发布分支是否冻结：${result.stderr.trim()}`);
}

/** Release entry determination: If any case in the interception state is invalid, an error will be thrown. Only cases that are reported will be allowed to proceed; the return value is written into the manifest, and will be used in subsequent stages. */
export function assertManualAttestations({
  head,
  platforms,
  base = DEFAULT_BASE,
  cwd = gitRoot,
  fetch = true,
  log = process.stderr,
}) {
  if (fetch) fetchBase(cwd, base);
  const judgement = judgeManualAttestations({ head, platforms, base, cwd });
  const invalid = judgement.cases.filter((c) => !c.valid);
  if (invalid.length > 0) {
    if (judgement.blocking)
      throw new Error(`人工确认未齐，拒绝继续发布：\n${formatAttestationReport(judgement)}`);
    log.write(formatAttestationReport(judgement));
  }
  return {
    platforms,
    ...(judgement.docsCommit ? { docsCommit: judgement.docsCommit } : {}),
    blocking: judgement.blocking,
    cutPoint: judgement.cutPoint,
    mergedMain: judgement.mergedMain,
    mergeBase: judgement.mergeBase,
    cases: judgement.cases
      .filter((c) => c.valid)
      .map((c) => ({ platform: c.platform, case: c.key, commit: c.record.commit })),
    invalid: invalid.map((c) => ({ platform: c.platform, case: c.key, status: c.status })),
  };
}

/** Recorded test cases: cases not tested in the first round and those requiring retesting; cases already recorded in this build (including those that were not passed and just recorded) will not be overwritten. */
export function pendingCaseKeys(judgement, { platform, doc, alreadyRecorded = new Set() }) {
  return judgement.cases
    .filter(
      (c) =>
        c.platform === platform &&
        (c.status === 'pending' || c.status === 'retest') &&
        (!doc || c.docKey === doc) &&
        !alreadyRecorded.has(c.key),
    )
    .map((c) => c.key);
}

export function formatLedgerRecord({
  date,
  platform,
  cases,
  commit,
  docsCommit,
  result,
  executor,
  build,
  evidence,
  minutes,
}) {
  return [
    `### ${date} · ${PLATFORM_NAMES[platform]} · ${cases.length} 条用例`,
    '',
    `- 平台：${PLATFORM_NAMES[platform]}。`,
    '- 用例：',
    ...cases.map((key) => `  - \`${key}\``),
    `- 源 commit：\`${commit}\`。`,
    ...(docsCommit ? [`- 内部文档 commit：\`${docsCommit}\`。`] : []),
    `- 结论：${result}。`,
    `- 执行方：${executor}。`,
    `- 被测构建：${build}。`,
    `- 证据：${evidence}。`,
    ...(minutes === undefined ? [] : [`- 耗时：${minutes} 分钟。`]),
    '',
  ].join('\n');
}

export function appendLedgerRecord(ledgerText, record) {
  const base = ledgerText.replace(`${EMPTY_LEDGER}\n`, '').replace(/\n*$/u, '\n');
  const next = `${base}\n${formatLedgerRecord(record)}`;
  parseLedger(next);
  return next;
}

/** Resolve shared build artifacts to their owning workspace package. */
const artifactPackage = (file) => {
  const match = /^artifacts\/shared\/packages\/([^/]+)\//u.exec(file);
  return match ? `packages/${match[1]}` : null;
};

/**
 * Package Recheck: The packager categorizes the files read in one by one, returning those that do not belong to any category.
 * Files are relative to the Git root path, and tracked refers to a collection of files that are under version control.
 */
export function bundleScopeViolations({ files, scope, tracked }) {
  const insidePackage = (file) =>
    scope.dependencies.some((directory) => file.startsWith(`${directory}/`));
  const violations = [];
  for (const file of new Set(files)) {
    let reason = null;
    if (file.startsWith('../')) {
      reason = '在仓库之外';
    } else if (file.split('/').includes('node_modules')) {
      continue;
    } else if (file.startsWith('artifacts/')) {
      const owner = artifactPackage(file);
      if (!owner) reason = '不受版本控制的生成文件';
      else if (!scope.dependencies.includes(owner))
        reason = `${owner} 的构建产物，但该包不在依赖闭包内`;
    } else if (!inScope(file, scope)) {
      const exclusion = scope.exclude.find((glob) => matchGlob(file, glob));
      reason = exclusion ? `被「${exclusion}」挡在范围外` : '不在平台范围内';
    } else if (!tracked.has(file) && !insidePackage(file)) {
      reason = '不受版本控制，门禁看不到它的变化';
    }
    if (reason) violations.push({ file, reason });
  }
  return violations.sort((a, b) => (a.file < b.file ? -1 : 1));
}

/**
 * Read the input list of packagers (the sourcemap is identical to the desktop build list, both using JSON for sources; the directory contains all .json files).
 * Check registration by work area on each platform; if any platform has violations, an error will be reported.
 */
export function assertBundleScope({ platforms, inputs, cwd = gitRoot }) {
  const root = realpathSync(cwd);
  const tracked = new Set(gitRunner(cwd)(['ls-files', '-z']).stdout.split('\0').filter(Boolean));
  const registry = parseBundleScope(readFileSync(path.join(cwd, BUNDLE_SCOPE_FILE), 'utf8'));
  const scopes = platformScopes({ registry, packages: loadWorkspacePackages(cwd, [...tracked]) });
  const manifests = inputs.flatMap((input) =>
    statSync(input).isDirectory()
      ? readdirSync(input)
          .filter((name) => name.endsWith('.json'))
          .sort()
          .map((name) => path.join(input, name))
      : [input],
  );
  const files = manifests.flatMap((manifest) => {
    const { sources, sourcesFormat } = JSON.parse(readFileSync(manifest, 'utf8'));
    if (sourcesFormat && sourcesFormat !== 'repository-relative-v1')
      throw new Error('未知包输入清单格式');
    if (!Array.isArray(sources) || sources.length === 0)
      throw new Error(`${manifest} 没有 sources 清单`);
    // The virtual modules of the packager (such as __prelude__) do not have absolute paths and do not correspond to any files.
    if (
      sourcesFormat &&
      sources.some(
        (source) =>
          typeof source !== 'string' ||
          path.isAbsolute(source) ||
          source.split(/[\\/]/u).includes('..'),
      )
    )
      throw new Error('包输入清单越过仓库边界');
    const selected = sourcesFormat
      ? sources.map((source) => path.join(root, source))
      : sources.filter((source) => path.isAbsolute(source));
    return selected.map((source) => {
      let real = source;
      try {
        real = realpathSync(source);
      } catch {}
      return path.relative(root, real).split(path.sep).join('/');
    });
  });
  const failures = platforms
    .map((platform) => ({
      platform,
      violations: bundleScopeViolations({ files, scope: scopes[platform], tracked }),
    }))
    .filter((failure) => failure.violations.length > 0);
  if (failures.length > 0) {
    throw new Error(
      `包反查失败：打进 JS 包的文件必须在平台范围内（${BUNDLE_SCOPE_FILE}）\n${failures
        .map(
          ({ platform, violations }) =>
            `${PLATFORM_NAMES[platform]}：\n${violations.map((v) => `- ${v.file}：${v.reason}`).join('\n')}`,
        )
        .join('\n')}`,
    );
  }
  return { manifests: manifests.length, files: new Set(files).size };
}

function resolveCommit(ref, cwd = gitRoot) {
  const result = gitRunner(cwd)(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (result.status !== 0) throw new Error(`找不到 commit：${ref}`);
  return result.stdout.trim();
}

function parsePlatforms(list) {
  const known = Object.values(PLATFORMS);
  const platforms = (list ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (platforms.length === 0 || platforms.some((p) => !known.includes(p))) {
    throw new Error(`平台取 ${known.join('、')} 的逗号分隔组合`);
  }
  return platforms;
}

function main(argv) {
  // `pnpm run pressay:ops:attest -- check …` will pass `--` as is.
  const [command, ...args] = argv[0] === '--' ? argv.slice(1) : argv;
  if (command === 'check') {
    const { values } = parseArgs({
      args,
      options: {
        platforms: { type: 'string' },
        head: { type: 'string', default: 'HEAD' },
        base: { type: 'string', default: DEFAULT_BASE },
        report: { type: 'boolean', default: false },
        offline: { type: 'boolean', default: false },
      },
    });
    const platforms = parsePlatforms(values.platforms);
    if (!values.offline) {
      try {
        fetchBase(gitRoot, values.base);
      } catch (error) {
        if (!values.report) throw error;
        process.stderr.write(`[人工确认] 警告：${error.message}；按本机已有的 main 判定。\n`);
      }
    }
    const judgement = judgeManualAttestations({
      head: resolveCommit(values.head),
      platforms,
      base: values.base,
    });
    process.stdout.write(formatAttestationReport(judgement));
    if (!values.report && judgement.blocking && judgement.cases.some((c) => !c.valid))
      process.exitCode = 1;
    return;
  }
  if (command === 'record') {
    const { values } = parseArgs({
      args,
      options: {
        platform: { type: 'string' },
        cases: { type: 'string' },
        pending: { type: 'boolean', default: false },
        doc: { type: 'string' },
        commit: { type: 'string' },
        executor: { type: 'string' },
        build: { type: 'string' },
        evidence: { type: 'string' },
        minutes: { type: 'string' },
        result: { type: 'string', default: '通过' },
        base: { type: 'string', default: DEFAULT_BASE },
        offline: { type: 'boolean', default: false },
      },
    });
    const clean = (value) => (value ?? '').trim().replace(/。$/u, '');
    const [platform] = parsePlatforms(values.platform);
    const commit = resolveCommit(values.commit ?? '');
    const result = clean(values.result);
    const snapshot = acceptanceSnapshot('HEAD');
    const ledgerPath = snapshot?.ledgerPath ?? path.join(gitRoot, LEDGER_FILE);
    const docsCommit = snapshot?.commit;
    snapshot?.assertRecordInputsClean();
    const ledgerText = readFileSync(ledgerPath, 'utf8');
    let cases;
    if (values.pending) {
      if (values.cases || result !== '通过')
        throw new Error('--pending 只用于把其余待测用例记为通过；未通过的用例用 --cases 逐条记录');
      if (!values.offline) fetchBase(gitRoot, values.base);
      // The cases recorded for this build in the workspace (such as the failed ones just recorded) are no longer applicable.
      const alreadyRecorded = new Set(
        parseLedger(ledgerText)
          .filter((r) => r.platform === platform && r.commit === commit)
          .flatMap((r) => r.cases),
      );
      cases = pendingCaseKeys(
        judgeManualAttestations({
          head: commit,
          platforms: [platform],
          base: values.base,
          docsRef: docsCommit,
        }),
        { platform, doc: values.doc, alreadyRecorded },
      );
      if (cases.length === 0)
        throw new Error(`${PLATFORM_NAMES[platform]} 在 ${commit.slice(0, 9)} 上没有待测用例`);
    } else {
      cases = (values.cases ?? '')
        .split(',')
        .map((key) => key.trim())
        .filter(Boolean);
      if (cases.length === 0) throw new Error('需要 --cases 或 --pending');
    }
    const record = {
      date: new Date().toLocaleDateString('sv-SE'),
      platform,
      cases,
      commit,
      docsCommit,
      result,
      executor: clean(values.executor),
      build: clean(values.build),
      evidence: clean(values.evidence),
      minutes: minutesOf(`${clean(values.minutes)} 分钟`) ?? 0,
    };
    if (!record.minutes) throw new Error('需要 --minutes：本条记录实际执行的分钟数（正整数）');
    const next = appendLedgerRecord(ledgerText, record);
    // Using the same committed acceptance inputs, the ledger can still be continuously appended and then submitted.
    const { read, registry } = candidateAcceptance(gitRunner(gitRoot), commit, snapshot);
    for (const key of cases) {
      const [docKey, id] = key.split('/');
      const doc = registry.docs.find((d) => d.key === docKey);
      const exists = doc && parseCases(read(doc.doc), doc.doc, doc).some((c) => c.id === id);
      if (!exists || !(doc.casePlatforms.get(id) ?? doc.platforms).includes(platform)) {
        throw new Error(`${PLATFORM_NAMES[platform]} 上没有登记用例：${key}`);
      }
    }
    writeFileSync(ledgerPath, next);
    process.stdout.write(
      `已追加 ${PLATFORM_NAMES[platform]} ${cases.length} 条用例的确认（${result}，源 ${commit.slice(0, 9)}）到 ${LEDGER_FILE}；请提交到发布分支。\n`,
    );
    return;
  }
  if (command === 'bundle-scope') {
    const { values } = parseArgs({
      args,
      options: { platforms: { type: 'string' }, inputs: { type: 'string' } },
    });
    const platforms = parsePlatforms(values.platforms);
    const inputs = (values.inputs ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => path.resolve(item));
    if (inputs.length === 0) throw new Error('需要 --inputs');
    const { manifests, files } = assertBundleScope({ platforms, inputs });
    process.stdout.write(
      `[人工确认] 包反查：${platforms.map((p) => PLATFORM_NAMES[p]).join('、')} ${manifests} 份包读入的 ${files} 个文件都在平台范围内。\n`,
    );
    return;
  }
  throw new Error(
    '用法：attestation.mjs check --platforms <平台> [--head <ref>] [--base <ref>] [--report] [--offline]' +
      ' | record --platform <平台> (--cases <文档键/编号,…> | --pending [--doc <文档键>]) --commit <ref> --executor <执行方>' +
      ' --build <被测构建> --evidence <证据> --minutes <分钟> [--result 通过|未通过] [--offline]' +
      ' | bundle-scope --platforms <平台,…> --inputs <清单或目录,…>',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[人工确认] ${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  }
}
