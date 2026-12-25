import { historicalDocumentPath, historicalPaths } from '../../runtime/historical-paths.mjs';
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseBundleScope,
  parseRegistry,
  parseCases,
  caseSection,
  BUNDLE_SCOPE_FILE,
  CASES_FILE,
  MIGRATION_FILE,
  PLATFORMS,
  movedPlatforms,
  retiredReason,
} from './attestation.mjs';
import {
  privateInput,
  privateInputRelativePath,
} from '../../../scripts/runtime/private-inputs.mjs';
import { isAttestationInput } from '../../../scripts/toolchain/scripts/agent-delivery/app-scope.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const history = historicalPaths();
const relativeDocument = (file) => {
  const prefix = history.documentRoot ? `${history.documentRoot}/` : '';
  if (prefix && file.startsWith(prefix)) return file.slice(prefix.length);
  return file.replace(/^pressay\//u, '');
};
const inputPath = (file) => {
  const privatePath = privateInput(file);
  if (privatePath && existsSync(privatePath)) return privatePath;
  return path.join(root, relativeDocument(file));
};
const baselineDoc = (file) => {
  const baseline = process.env.DF_PRESSAY_BASELINE_ROOT;
  if (!baseline || !history.documentRef || !file.startsWith('constitution/')) return undefined;
  return execFileSync('git', ['show', `${history.documentRef}:${historicalDocumentPath(file)}`], {
    cwd: baseline,
    encoding: 'utf8',
  });
};
const read = (file) =>
  existsSync(inputPath(file))
    ? readFileSync(inputPath(file), 'utf8')
    : (baselineDoc(file) ?? readFileSync(inputPath(file), 'utf8'));
// Executors can be interchanged by default; only human perception and necessary personal verification register handoff actions.
const handoffs = {
  F1: ['haptics'],
  O14: ['identity'],
  R24: ['identity'],
  I6: ['identity'],
};
const slug = (title) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\-\s]/gu, '')
    .replace(/\s/gu, '-');
function validateDuplicateChecks(rows, sectionFor) {
  const seen = new Map();
  for (const row of rows) {
    const checks = sectionFor(row)
      .split('\n')
      .filter((line) => /^- \[[ x]\]/u.test(line));
    for (const platform of row.platforms) {
      for (const check of checks) {
        const actionAndResult = check.replace(/^- \[[ x]\] \*\*[^*]+\*\* → /u, '');
        const key = `${platform} ${actionAndResult.replace(/\s+/gu, '')}`;
        if (seen.has(key)) throw new Error(`${platform} 重复验收: ${seen.get(key)} 与 ${row.key}`);
        seen.set(key, row.key);
      }
    }
  }
}

// The reference only declares the attribution of the criterion, and does not automatically generate approval through credentials; the publication still registers the matching evidence with the original number.
function validateReuseLinks(registry, rows, sectionFor) {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const documentFor = (row) => {
    const theme = row.theme ?? row.key.split('/')[0];
    return registry.docs.find((doc) => doc.key === theme)?.doc ?? `acceptance/${theme}.md`;
  };
  const documents = new Map(
    rows.map((row) => [`${documentFor(row)}#${row.key.split('/')[1]}`, row.key]),
  );
  for (const row of rows) {
    const section = sectionFor(row);
    const declared = new Set();
    for (const [platform, targets] of Object.entries(row.reuse ?? {})) {
      if (
        !row.platforms.includes(platform) ||
        !Array.isArray(targets) ||
        !targets.length ||
        new Set(targets).size !== targets.length
      ) {
        throw new Error(`${row.key} 的复用平台或目标列表不合法`);
      }
      for (const key of targets) {
        const target = byKey.get(key);
        if (!target || !target.platforms.includes(platform))
          throw new Error(`${row.key} 的复用目标不存在或不支持 ${platform}: ${key}`);
        declared.add(key);
      }
    }
    const linked = new Set();
    for (const line of section
      .split('\n')
      .filter((line) => line.trimStart().startsWith('- 复用：'))) {
      for (const match of line.matchAll(/\[([A-Z]\d+)\]\(([^#)]+\.md)#[^)]+\)/gu)) {
        const destination = path.posix.normalize(
          path.posix.join(path.posix.dirname(documentFor(row)), match[2]),
        );
        const key = documents.get(`${destination}#${match[1]}`);
        if (!key) throw new Error(`${row.key} 的复用链接未登记: ${match[2]}`);
        linked.add(key);
      }
    }
    if (
      [...linked].some((key) => !declared.has(key)) ||
      [...declared].some((key) => !linked.has(key))
    ) {
      throw new Error(`${row.key} 的复用链接与登记不一致`);
    }
    if (
      !/^- \[[ x]\]/mu.test(section) &&
      row.platforms.some((platform) => !row.reuse?.[platform]?.length)
    ) {
      throw new Error(`${row.key} 的纯引用未覆盖全部原平台`);
    }
  }
  const active = new Set();
  const done = new Set();
  const visit = (key, platform) => {
    const node = `${platform} ${key}`;
    if (active.has(node)) throw new Error(`复用存在循环: ${node}`);
    if (done.has(node)) return;
    active.add(node);
    for (const target of byKey.get(key).reuse?.[platform] ?? []) visit(target, platform);
    active.delete(node);
    done.add(node);
  };
  for (const row of rows) for (const platform of row.platforms) visit(row.key, platform);
}

describe('主题验收迁移的完整性与门禁登记', () => {
  it('动作和预期相同的验收项在同一平台重复登记时拒绝，不同平台可分别执行', () => {
    const first = { key: 'a/A1', platforms: ['macos'] };
    const second = { key: 'b/B1', platforms: ['macos'] };
    const section = (row) => `- [ ] **${row.key.split('/')[1]} Scenario** → Act → Verify。`;

    expect(() => validateDuplicateChecks([first, second], section)).toThrow('重复验收');
    expect(() =>
      validateDuplicateChecks([first, { ...second, platforms: ['windows'] }], section),
    ).not.toThrow();
  });

  // Registry checks need the supplied snapshot. The duplicate check also runs in standalone builds.
  if (!process.env.DF_PRESSAY_PRIVATE_ROOT) return;
  const migration = JSON.parse(read(MIGRATION_FILE));
  const registry = parseRegistry(
    read(CASES_FILE),
    privateInputRelativePath(CASES_FILE),
    parseBundleScope(readFileSync(path.join(root, BUNDLE_SCOPE_FILE), 'utf8')),
  );
  const sourceRoot = privateInput('migration/acceptance-source');
  if (
    sourceRoot &&
    readFileSync(path.join(sourceRoot, 'commit.txt'), 'utf8').trim() !== migration.sourceCommit
  ) {
    throw new Error('验收迁移样本与登记的来源提交不一致');
  }
  const originalPath = (file) =>
    historicalDocumentPath(file === CASES_FILE ? `code/${file}` : relativeDocument(file));
  const atSource = (file) =>
    sourceRoot
      ? readFileSync(path.join(sourceRoot, originalPath(file)), 'utf8')
      : execFileSync('git', ['show', `${migration.sourceCommit}:${originalPath(file)}`], {
          cwd: root,
          encoding: 'utf8',
        });
  const oldRegistry = parseRegistry(atSource(CASES_FILE), `code/${CASES_FILE}`);
  const target = (row) => {
    const doc = registry.docs.find((doc) => doc.key === row.theme);
    if (!doc) throw new Error(`未登记主题 ${row.theme}`);
    return doc.doc;
  };
  const metadata = new Map(migration.cases.map((row) => [row.key, row]));
  // Keep the original platform list intact when a case later gains coverage.
  const remainingPlatforms = (row) => {
    if (row.retired) return [];
    const moved = movedPlatforms(row) ?? [];
    return [
      ...row.platforms.filter((platform) => !moved.includes(platform)),
      ...(row.addedPlatforms ?? []),
    ];
  };
  const activeCases = migration.cases
    .map((row) => ({ ...row, platforms: remainingPlatforms(row) }))
    .filter((row) => row.platforms.length);
  const migratedDocuments = registry.docs.filter((doc) =>
    migration.cases.some((row) => !row.addedAfterMigration && row.theme === doc.key),
  );
  const validateReuse = (rows, sectionFor) => validateReuseLinks(registry, rows, sectionFor);
  it('原登记的每个测试项恰好迁移一次，现行用例保留登记，退役用例保留历史', () => {
    const oldKeys = [];
    for (const doc of oldRegistry.docs) {
      for (const c of parseCases(atSource(doc.doc), doc.doc)) {
        const key = `${doc.key}/${c.id}`;
        oldKeys.push(key);
        const rows = migration.cases.filter((row) => row.oldKey === key);
        expect(rows, key).toHaveLength(1);
        const row = rows[0];
        expect(row.source, key).toBe(originalPath(doc.doc));
        expect(row.sourceId, key).toBe(c.id);
        expect(row.platforms, key).toEqual(doc.casePlatforms.get(c.id) ?? doc.platforms);
        expect(row.smoke, key).toBe(doc.smoke.has(c.id));
        const registered = registry.docs.find((d) => d.key === row.theme).historical.get(key);
        if (row.moved?.to.startsWith('server:')) {
          // A server release suite must exist in this product.
          const suite = row.moved.to.slice('server:'.length);
          expect(
            existsSync(path.join(root, `apps/server/scripts/prompt-test/${suite}.json`)),
            `${key} 的移动目标`,
          ).toBe(true);
        } else if (row.moved) {
          const destination = activeCases.find((active) => active.key === row.moved.to);
          expect(destination, `${key} 的移动目标`).toBeDefined();
        }
        if (row.retired || !remainingPlatforms(row).length) {
          if (row.retired) expect(row.retired, key).toMatch(/\S/u);
          expect(registered, key).toBeUndefined();
          expect(caseSection(read(target(row)), row.id), key).toBeNull();
        } else {
          expect(registered, key).toBe(row.id);
        }
      }
    }

    expect(
      migration.cases
        .filter((row) => row.oldKey)
        .map((row) => row.oldKey)
        .sort(),
    ).toEqual(oldKeys.sort());
  });

  it('迁移后只给在用条目新增已知平台，且不重复登记原有或新增平台', () => {
    for (const row of migration.cases) {
      const added = row.addedPlatforms;
      if (added === undefined) continue;
      expect(row.retired, row.key).toBeUndefined();
      expect(Array.isArray(added) && added.length > 0, row.key).toBe(true);
      expect(new Set(added).size, row.key).toBe(added.length);
      for (const platform of added) {
        expect(Object.values(PLATFORMS), row.key).toContain(platform);
        expect(row.platforms, row.key).not.toContain(platform);
      }
    }
  });

  it('validates every inline action, outcome, platform and handoff', () => {
    for (const doc of registry.docs) {
      expect(doc.inline).toBe(true);
      for (const c of parseCases(read(doc.doc), doc.doc, doc)) {
        const row = metadata.get(`${doc.key}/${c.id}`);
        const ordered = ['macos', 'windows', 'ios', 'android', 'harmony', 'website'].filter((p) =>
          c.platforms.includes(p),
        );
        expect(c.platforms).toEqual(ordered);
        expect(c.section).not.toMatch(/需人工确认|^- 执行：/mu);
        expect(row?.handoff ?? []).toEqual(handoffs[c.id] ?? []);
        expect(c.section.includes('- 人工接力：')).toBe(Boolean(handoffs[c.id]));
        const checks = c.section.split('\n').filter((line) => /^- \[[ x]\]/u.test(line));
        expect(checks).toHaveLength(1);
        expect(checks[0].split(' → ')).toHaveLength(3);
        expect(checks[0].replace(/\[[^\]]+\]\([^)]+\)/gu, 'link')).not.toMatch(/。.+。$/u);
      }
    }
  });

  it('复用目标与文档双向登记，平台保持且无悬空或循环引用', () => {
    validateReuse(activeCases, (row) => caseSection(read(target(row)), row.id));

    expect(activeCases.filter((row) => row.reuse).length).toBeGreaterThan(0);
    expect(migratedDocuments).toHaveLength(12);
  });

  it('同平台相同 checkbox 只登记一次，不把跨平台检查误判为重复', () => {
    validateDuplicateChecks(activeCases, (row) => caseSection(read(target(row)), row.id));
  });

  it('manual 子目录仅收纳原触觉编号，本人验证只作条件接力', () => {
    const own = registry.docs.filter((doc) => doc.doc.startsWith('acceptance/manual/'));

    expect(own.map((doc) => doc.key)).toEqual(['manual-hardware']);
    expect(
      activeCases
        .filter((row) => target(row).includes('/manual/'))
        .map((row) => row.id)
        .sort(),
    ).toEqual(['F1']);
    const help = read('acceptance/manual/README.md');

    expect(help).toContain('不可由已授权工具代办的本人身份验证');
    expect(help).toContain('身份验证是所属用例的接力动作，不新增通过编号');
    expect(parseCases(read(own[0].doc), own[0].doc).map((c) => c.id)).toEqual(['F1']);
    const hardware = read(own[0].doc);

    expect(hardware).toContain('不能用回调日志代替真实触觉');
  });

  it('活动执行手册不再沿用整个平台或旧工具的固定人工限制', () => {
    const guides = ['README', 'ios', 'android', 'harmony', 'macos', 'windows', 'web', 'preparation']
      .map((name) => read(`acceptance-support/${name}.md`))
      .join('\n');

    expect(guides).not.toMatch(
      /需人工确认|iOS 全部由人测|computer use 对浏览器只读|只由人执行|Agent 就运行在它里面|Agent 能播放声音但听不到|Agent 的命令行没有终端/u,
    );
  });

  it('拒绝悬空、跨平台、循环、漏登记和平台覆盖不全的复用', () => {
    const a = { key: 'a/A1', platforms: ['macos'], reuse: { macos: ['b/B1'] } };
    const b = { key: 'b/B1', platforms: ['macos'] };
    const link = '- 复用：[B1](b.md#b1-目标)。';
    const section = (row) => (row.key === 'a/A1' ? link : '- [ ] 动作；结果。');

    expect(() => validateReuse([a, b], section)).not.toThrow();
    expect(() => validateReuse([a], section)).toThrow('不存在');
    expect(() => validateReuse([a, { ...b, platforms: ['windows'] }], section)).toThrow(
      '不支持 macos',
    );
    expect(() =>
      validateReuse([a, { ...b, reuse: { macos: ['a/A1'] } }], (row) =>
        row.key === 'a/A1' ? link : '- 复用：[A1](a.md#a1-目标)。',
      ),
    ).toThrow('循环');
    expect(() => validateReuse([{ ...a, reuse: undefined }, b], section)).toThrow('登记不一致');
    expect(() => validateReuse([{ ...a, platforms: ['macos', 'windows'] }, b], section)).toThrow(
      '未覆盖全部原平台',
    );
    const nested = { key: 'manual-hardware/F1', platforms: ['ios'] };
    const source = { key: 'a/A1', platforms: ['ios'], reuse: { ios: [nested.key] } };

    expect(() =>
      validateReuse([source, nested], (row) =>
        row.key === source.key
          ? '- 复用：[F1](manual/hardware.md#f1-触觉)。'
          : '- [ ] 动作；结果。',
      ),
    ).not.toThrow();
    expect(() =>
      validateReuse([source, nested], (row) =>
        row.key === source.key ? '- 复用：[F1](hardware.md#f1-触觉)。' : '- [ ] 动作；结果。',
      ),
    ).toThrow('链接未登记');
  });

  it('checks the two real delivery hosts per platform and the routing matrix', () => {
    const samples = read('acceptance-support/delivery-samples.md');
    for (const platform of ['macOS', 'Windows', 'iOS', 'Android', '鸿蒙']) {
      const rows = samples.split('\n').filter((line) => line.startsWith(`| ${platform} |`));
      expect(rows, platform).toHaveLength(2);
      expect(new Set(rows.map((line) => line.split('|')[2].trim())).size).toBe(2);
      for (const row of rows) expect(row).toMatch(/^[|] [^|]+ [|] [^|]+ [|] [^|]+ [|]$/u);
    }
    expect(samples).toContain('T19');
    const routing = read('acceptance-support/website-routing-samples.md');

    expect(routing.match(/^\d\. /gmu)).toHaveLength(7);
    for (const route of [
      '/api/',
      '/releases/',
      '/downloads/',
      '/keyboard/',
      '.well-known',
      'no-store',
      'sitemap',
      'oauth_flow',
    ]) {
      expect(routing).toContain(route);
    }
  });

  it('活动文档与工具指向验收文件和样本的本地链接、锚点均有效', () => {
    const list = (cwd, prefix) =>
      execFileSync(
        'git',
        ['ls-files', '--cached', '--others', '--exclude-standard', '--', prefix],
        { cwd, encoding: 'utf8' },
      )
        .trim()
        .split('\n');
    const acceptancePrefix = `${privateInputRelativePath('acceptance')}/`;
    const supportPrefix = privateInputRelativePath('acceptance-support');
    const samples = new Set(
      ['onboarding', 'delivery', 'website-routing'].map((name) =>
        path.posix.join(supportPrefix, name + '-samples.md'),
      ),
    );
    const files = [
      ...new Set([
        ...['apps', 'packages', 'config', 'deploy', 'scripts', 'tests', 'docs'].flatMap((prefix) =>
          list(root, prefix),
        ),
        ...(process.env.DF_PRESSAY_PRIVATE_ROOT
          ? [
              ...list(process.env.DF_PRESSAY_PRIVATE_ROOT, acceptancePrefix),
              ...list(process.env.DF_PRESSAY_PRIVATE_ROOT, supportPrefix),
              ...list(process.env.DF_PRESSAY_PRIVATE_ROOT, 'docs'),
            ]
          : []),
      ]),
    ].filter(
      (file) =>
        existsSync(inputPath(file)) &&
        /\.(?:md|mjs)$/u.test(file) &&
        !/(?:^|\/)(?:compat|archive|ledgers|constitution)\//u.test(file),
    );
    const anchors = new Map();
    for (const file of files) {
      for (const match of read(file).matchAll(/\[[^\]]*\]\(([^\s)]+)\)/gu)) {
        const [url, fragment] = match[1].split('#');
        if (/^[a-z]+:/iu.test(url)) continue;
        const destination = url
          ? path.posix.normalize(path.posix.join(path.posix.dirname(file), url))
          : file;
        const fromAcceptance = file.startsWith(acceptancePrefix) && url.endsWith('.md');
        if (
          !fromAcceptance &&
          !destination.startsWith(acceptancePrefix) &&
          !samples.has(destination)
        )
          continue;
        expect(
          existsSync(inputPath(destination)) || Boolean(baselineDoc(destination)),
          `${file}: ${match[1]}`,
        ).toBe(true);
        if (!fragment) continue;
        if (!anchors.has(destination)) {
          const headings = read(destination)
            .split('\n')
            .filter((line) => /^#{1,6} /u.test(line))
            .map((line) => slug(line.replace(/^#+ /u, '')));
          anchors.set(destination, new Set(headings));
        }
        expect(
          anchors.get(destination).has(decodeURIComponent(fragment)),
          `${file}: ${match[1]}`,
        ).toBe(true);
      }
    }
  });

  it('历史迁移编号保留原平台与冒烟身份，后续验收项按现行清单登记', () => {
    // Seven rows from the original migration, plus two late retirements of cases deleted after it that the
    // ledger still cites (instruction-mode/C12, onboarding-quality/Q2).
    const unsourced = migration.cases.filter((row) => !row.sourceId && !row.addedAfterMigration);
    for (const row of migration.cases.filter((entry) => entry.addedAfterMigration)) {
      expect(row.sourceId).toBeNull();
      expect(row.oldKey).toBeNull();
      expect(row.key).toBe(`${row.theme}/${row.id}`);
      expect(row.platforms.length).toBeGreaterThan(0);
      expect(retiredReason(row), row.key).toBeTruthy();
      expect(caseSection(read(target(row)), row.id), row.key).toBeNull();
    }
    expect(unsourced).toHaveLength(9);
    for (const key of ['instruction-mode/C12', 'onboarding-quality/Q2']) {
      const row = unsourced.find((item) => item.key === key);
      expect([row?.oldKey, retiredReason(row)?.includes('补登')], key).toEqual([null, true]);
    }
    expect(new Set(migration.cases.map((row) => row.key)).size).toBe(migration.cases.length);
    const actual = [];
    const current = [];
    for (const doc of registry.docs) {
      expect(isAttestationInput(doc.doc)).toBe(true);
      const source = read(doc.doc);
      for (const c of parseCases(source, doc.doc, doc)) {
        const key = `${doc.key}/${c.id}`;
        const platforms = doc.casePlatforms.get(c.id) ?? doc.platforms;
        const row = metadata.get(key);
        if (row) {
          actual.push(key);
          expect(platforms, key).toEqual(remainingPlatforms(row));
          expect(doc.smoke.has(c.id), key).toBe(row.smoke);
        } else {
          // A new ID can share a row with migrated IDs. Their disjoint scopes must cover the heading.
          const assigned = c.ids.flatMap((id) => doc.casePlatforms.get(id));
          expect(doc.casePlatforms.get(c.id)?.length, key).toBeGreaterThan(0);
          expect(assigned.toSorted(), key).toEqual(c.platforms.toSorted());
          expect(caseSection(source, c.id), key).toMatch(/^- \[[ x]\] .+/mu);
        }
        current.push({ key, platforms, section: caseSection(source, c.id) });
      }
    }

    expect(actual.sort()).toEqual(activeCases.map((row) => row.key).sort());
    validateDuplicateChecks(current, (row) => row.section);
    const directory = inputPath('acceptance');
    const filesIn = (dir) =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? filesIn(path.join(dir, entry.name))
          : entry.name === 'README.md'
            ? []
            : [path.relative(directory, path.join(dir, entry.name))],
      );

    expect(filesIn(directory).sort()).toEqual(
      [...new Set(registry.docs.map((doc) => path.relative(directory, inputPath(doc.doc))))].sort(),
    );
    for (const platform of Object.values(PLATFORMS)) {
      const guide = read(`acceptance-support/${platform === 'website' ? 'web' : platform}.md`);
      for (const doc of registry.docs) {
        const relative = path.posix.relative(
          privateInputRelativePath('acceptance-support'),
          privateInputRelativePath(doc.doc),
        );
        for (const c of parseCases(read(doc.doc), doc.doc, doc)) {
          if (!(doc.casePlatforms.get(c.id) ?? doc.platforms).includes(platform)) continue;
          const destination = `${relative}#${slug(c.heading)}`;
          expect(guide, `${platform} 未列出 ${doc.key}/${c.id}`).toContain(
            `[${c.id}](${destination})`,
          );
        }
      }
    }
  });

  it('Billing 客户端操作用例逐项登记平台与判据，并接入发布验收入口', () => {
    const doc = registry.docs.find((item) => item.key === 'billing');

    expect(doc?.doc).toBe('acceptance/billing.md');
    const cases = parseCases(read(doc.doc), doc.doc, doc);
    const ids = ['B1', 'B4', 'B31', 'B41'];

    expect(cases.map((c) => c.id)).toEqual(ids);
    expect([...doc.casePlatforms.keys()]).toEqual(ids);
    expect(read('acceptance-support/README.md')).toContain(
      `(${path.posix.relative(privateInputRelativePath('acceptance-support'), privateInputRelativePath(doc.doc))})`,
    );
    for (const c of cases) {
      const section = caseSection(read(doc.doc), c.id);
      expect(doc.casePlatforms.get(c.id).toSorted()).toEqual(c.platforms.toSorted());
      expect(section, c.id).toMatch(/^- \[[ x]\] .+/mu);
    }
  });
});
