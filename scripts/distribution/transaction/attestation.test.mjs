import { historicalPaths } from '../../runtime/historical-paths.mjs';
import { canonicalProductPath } from './attestation.mjs';
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectSourceToContain } from '../../../tests/support/source-matching.ts';
import {
  privateInput,
  privateInputRelativePath,
  privateInputLogicalPath,
} from '../../../scripts/runtime/private-inputs.mjs';
import { isAttestationInput } from '../../../scripts/toolchain/scripts/agent-delivery/app-scope.mjs';
import {
  loadWorkspacePackages,
  loadWorkspacePackagesAtRef,
} from '../../../scripts/toolchain/scripts/agent-delivery/config.mjs';
import {
  BUNDLE_SCOPE_FILE,
  CASES_FILE,
  LEDGER_FILE,
  MIGRATION_FILE,
  PLATFORMS,
  appendLedgerRecord,
  assertBundleScope,
  assertManualAttestations,
  bundleScopeViolations,
  caseScope,
  caseSection,
  formatAttestationReport,
  inScope,
  judgeManualAttestations,
  matchGlob,
  parseBundleScope,
  parseCases,
  parseLedger,
  parseRegistry,
  pendingCaseKeys,
  platformScopes,
} from './attestation.mjs';

const gitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const privateRoot = process.env.DF_PRESSAY_PRIVATE_ROOT;
const historicalRoot = process.env.DF_PRESSAY_BASELINE_ROOT ?? gitRoot;
const history = historicalPaths();
const existingPath = (file) => {
  const candidate =
    /^(?:acceptance|acceptance-support|constitution|docs|ledgers)\//u.test(file) ||
    [CASES_FILE, MIGRATION_FILE, 'config/attestation-regressions.md'].includes(file)
      ? privateInput(file)
      : undefined;
  return candidate && existsSync(candidate) ? candidate : path.join(gitRoot, file);
};
const read = (file) => readFileSync(existingPath(file), 'utf8');
const P = 'apps';

if (privateRoot)
  describe('人工用例登记与仓库双向对账', () => {
    const registry = parseRegistry(
      read(CASES_FILE),
      privateInputRelativePath(CASES_FILE),
      parseBundleScope(read(BUNDLE_SCOPE_FILE)),
    );
    const list = (cwd, ...args) =>
      execFileSync('git', ['ls-files', ...args], {
        cwd,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
        .split('\n')
        .filter((file) => file && existsSync(path.join(cwd, file)));
    const privateFiles = list(privateRoot, '--cached', '--others', '--exclude-standard').map(
      (file) => privateInputLogicalPath(file),
    );
    const tracked = [
      ...new Set(
        [...list(gitRoot, '--cached', '--others', '--exclude-standard'), ...privateFiles].map(
          canonicalProductPath,
        ),
      ),
    ];
    const trackedPaths = new Set(tracked);
    const scopes = platformScopes({ registry, packages: loadWorkspacePackages(gitRoot, tracked) });
    const matches = (glob) =>
      /^[\w./-]+$/u.test(glob)
        ? trackedPaths.has(glob)
        : tracked.some((file) => matchGlob(file, glob));
    const platformsOf = (file) => Object.values(PLATFORMS).filter((p) => inScope(file, scopes[p]));

    it('登记到仓库：每条 glob、每份文档与每条被引用的用例都真实存在', () => {
      const globs = [
        ...registry.resolution,
        ...registry.acceptanceDependencies,
        ...registry.apps.flatMap((app) => [
          ...app.extra,
          ...app.excluded,
          ...Object.values(app.only).flat(),
        ]),
        ...registry.docs.flatMap((doc) => [...doc.scopes.values()].flat()),
      ];
      for (const glob of globs) expect(matches(glob), glob).toBe(true);
      for (const app of registry.apps)
        expect(tracked, app.directory).toContain(`${app.directory}/package.json`);
      for (const entry of registry.versions) {
        const files = tracked.filter((file) => matchGlob(file, entry.glob));
        expect(files.length, entry.glob).toBeGreaterThan(0);
        for (const field of entry.fields)
          expect(
            files.some((file) => read(file).includes(field)),
            `${entry.glob} 里没有 ${field}`,
          ).toBe(true);
      }
      for (const doc of registry.docs) {
        expect(existsSync(existingPath(doc.doc)), doc.doc).toBe(true);
        const ids = parseCases(read(doc.doc), doc.doc, doc).map((c) => c.id);
        for (const id of [
          ...doc.smoke,
          ...doc.scopes.keys(),
          ...doc.casePlatforms.keys(),
          ...doc.historical.values(),
        ])
          expect(ids, `${doc.key}/${id}`).toContain(id);
      }
    });

    it('仓库到登记：应用目录下每个文件只落在共用、某一个平台专属或不影响产物之一', () => {
      for (const app of registry.apps) {
        for (const file of tracked.filter((f) => f.startsWith(`${app.directory}/`))) {
          const owners = app.platforms.filter((p) =>
            app.only[p].some((glob) => matchGlob(file, glob)),
          );
          expect(owners.length, `${file} 同时专属于 ${owners.join('、')}`).toBeLessThanOrEqual(1);
        }
      }
    });

    it('共用文件计入同应用的所有平台，专属文件只计入本平台，不影响产物的都不计入', () => {
      const expected = {
        [`${P}/mobile/src/app/AppProvider.tsx`]: ['ios', 'android', 'harmony'],
        [`${P}/mobile/index.js`]: ['ios', 'android', 'harmony'],
        [`${P}/mobile/index.keyboard.js`]: ['ios', 'android', 'harmony'],
        [`${P}/mobile/metro.config.js`]: ['ios', 'android', 'harmony'],
        [`${P}/mobile/ime/cpp/PressayRime.cpp`]: ['ios', 'android', 'harmony'],
        [`${P}/mobile/harmony/entry/src/main/ets/ime/ImeController.ts`]: ['harmony'],
        [`${P}/mobile/metro.harmony.config.js`]: ['harmony'],
        [`${P}/mobile/ios/.xcode.env`]: ['ios'],
        [`${P}/mobile/ios/PressayKeyboard/KeyboardViewController.swift`]: ['ios'],
        // Only signature and upload parameters are determined; the app is not included (manual cases registered to ensure no impact on the product).
        [`${P}/mobile/scripts/store/release-ios.mjs`]: [],
        [`${P}/mobile/scripts/verification/test-native.mjs`]: [],
        [`${P}/mobile/scripts/verification/ios-ticket-lifecycle-fixture.mjs`]: [],
        [`${P}/mobile/android/app/src/main/AndroidManifest.xml`]: ['android'],
        // Regarding the page import, it displays the version number and injects JS packages at both ends (the package is checked for errors to eliminate false positives).
        [`${P}/mobile/store/app-store/config.json`]: ['ios', 'android', 'harmony'],
        [`${P}/mobile/store/app-store/en-US.json`]: [],
        [`${P}/mobile/store/play-store/en-US.json`]: [],
        [`${P}/mobile/README.md`]: [],
        [`${P}/desktop/src/main/index.ts`]: ['macos', 'windows'],
        [`${P}/desktop/vite.config.ts`]: ['macos', 'windows'],
        [`${P}/desktop/public/artwork/backdrop.webp`]: ['macos', 'windows'],
        [`${P}/desktop/native/mac-helper/Sources/FieldReader.swift`]: ['macos'],
        [`${P}/desktop/native/windows-helper/Program.cs`]: ['windows'],
        [`${P}/desktop/native/fake-helper/main.mjs`]: [],
        'scripts/distribution/packaging/finalize-dmg.mjs': ['macos'],
        'pnpm-lock.yaml': ['ios', 'android', 'harmony', 'macos', 'windows', 'website'],
      };
      for (const [file, platforms] of Object.entries(expected)) {
        expect(tracked, file).toContain(file);
        expect(platformsOf(file), file).toEqual(platforms);
      }
      const repositoryTest = 'tests/repository/product-layout.test.mjs';

      expect(existsSync(path.join(gitRoot, repositoryTest)), repositoryTest).toBe(true);
      expect(platformsOf(repositoryTest), repositoryTest).toEqual([]);
      expect(platformsOf('products/another-product/code/pnpm-lock.yaml')).toEqual([]);
    });

    it('依赖闭包包含产品源码包与显式选择的共享库发布版本', () => {
      const declaredRelease = (app, name) => {
        const specifier = JSON.parse(read(`${P}/${app}/package.json`)).dependencies[name];
        expect(specifier).toMatch(/^file:.*\/package\.tgz$/u);
        return path.posix.normalize(
          path.posix.join(`${P}/${app}`, path.posix.dirname(specifier.slice(5))),
        );
      };

      expect(scopes.ios.dependencies).toContain('packages/contracts');
      expect(scopes.ios.dependencies).toContain('packages/speech-client');
      expect(
        scopes.ios.dependencies.filter((directory) =>
          directory.startsWith('packages/speech/releases/'),
        ),
      ).toEqual([declaredRelease('mobile', '@deepflywheel/speech')]);
      expect(
        scopes.macos.dependencies.filter((directory) =>
          directory.startsWith('packages/devlog/releases/'),
        ),
      ).toEqual([declaredRelease('desktop', '@deepflywheel/devlog')]);
      expect(
        scopes.macos.dependencies.some((directory) =>
          /^packages\/[^/]+\/code(?:\/|$)/u.test(directory),
        ),
      ).toBe(false);
      expect(scopes.ios.dependencies).not.toContain(`${P}/mobile`);
    });

    it('历史路径映射固定识别迁移前缀，当前路径与其他产品保持原样', () => {
      const suffix = 'apps/mobile/src/app/AppProvider.tsx';

      expect(canonicalProductPath(`${history.codeRoots[1]}/${suffix}`)).toBe(suffix);
      for (const file of [
        suffix,
        `unrelated/component/${suffix}`,
        `unrelated/${history.codeRoots[1]}/${suffix}`,
      ]) {
        expect(canonicalProductPath(file)).toBe(file);
      }
    });

    it('历史提交的 workspace 图仍按原始目录读取产品包', () => {
      const historical = loadWorkspacePackagesAtRef(
        (args) => execFileSync('git', args, { cwd: historicalRoot, encoding: 'utf8' }),
        history.regressionRef,
      );

      expect(historical.find((pkg) => pkg.name === '@pressay/mobile')?.directory).toBe(
        `${history.codeRoots[1]}/apps/mobile`,
      );
      expect(historical.find((pkg) => pkg.name === '@pressay/contracts')?.directory).toBe(
        `${history.codeRoots[1]}/packages/contracts`,
      );
    });

    it('登记的 iOS 冷启动回归提交 落在 iOS 平台范围内，冒烟用例必须重测', () => {
      const files = execFileSync(
        'git',
        ['show', '--name-only', '--format=', history.regressionRef],
        {
          cwd: historicalRoot,
          encoding: 'utf8',
        },
      )
        .split('\n')
        .filter(Boolean)
        .map(canonicalProductPath);

      expect(files.filter((file) => inScope(file, scopes.ios))).toEqual(
        expect.arrayContaining([`${P}/mobile/src/app/AppProvider.tsx`]),
      );
      const doc = registry.docs.find((doc) => doc.historical.has('ios-manual/I4'));

      expect(doc.smoke.has(doc.historical.get('ios-manual/I4'))).toBe(true);
    });

    it('回归样本：每条样本的关键文件都在对应用例该平台的影响范围内', () => {
      const samples = read('config/attestation-regressions.md')
        .split(/^## /mu)
        .slice(1)
        .filter((section) => !section.startsWith('登记规则'))
        .map((section) => {
          const value = (name) => section.match(new RegExp(`^- ${name}：(.+?)。?$`, 'mu'))?.[1];
          return {
            title: section.split('\n')[0],
            intro: value('引入')?.match(/^`([a-f0-9]{40})`$/u)?.[1],
            fix: value('修复')?.match(/^`([a-f0-9]{40})`$/u)?.[1],
            platform: PLATFORMS[value('平台')],
            key: value('用例')?.match(/^`([^`]+)`$/u)?.[1],
            reason: value('归因'),
            files: [...section.matchAll(/^ {2}- `([^`]+)`$/gmu)].map((match) => match[1]),
          };
        });

      expect(samples.length).toBeGreaterThanOrEqual(3);
      for (const sample of samples) {
        expect(
          sample.intro &&
            sample.fix &&
            sample.platform &&
            sample.key &&
            sample.reason &&
            sample.files.length > 0,
          sample.title,
        ).toBeTruthy();
        const touched = execFileSync('git', ['show', '--name-only', '--format=', sample.intro], {
          cwd: historicalRoot,
          encoding: 'utf8',
        })
          .split('\n')
          .map(canonicalProductPath);
        execFileSync('git', ['cat-file', '-e', `${sample.fix}^{commit}`], { cwd: historicalRoot });
        const [docKey, id] = sample.key.split('/');
        const doc = registry.docs.find((d) => d.key === docKey);
        expect(
          doc && parseCases(read(doc.doc), doc.doc, doc).some((c) => c.id === id),
          sample.key,
        ).toBe(true);
        expect(doc.casePlatforms.get(id) ?? doc.platforms, sample.key).toContain(sample.platform);
        for (const file of sample.files) {
          expect(tracked, file).toContain(file);
          expect(touched, `${sample.title}：引入提交没有改动 ${file}`).toContain(file);
          expect(
            inScope(file, caseScope({ doc, id, platform: sample.platform, scopes })),
            `${sample.title}：${file} 漏出 ${sample.key} 的范围`,
          ).toBe(true);
        }
      }
    });

    it('Local CI 把登记、回归样本、台账与每份登记的用例文档都当作人工确认的输入', () => {
      for (const file of [
        BUNDLE_SCOPE_FILE,
        CASES_FILE,
        MIGRATION_FILE,
        'config/attestation-regressions.md',
        LEDGER_FILE,
        ...registry.docs.map((doc) => doc.doc),
      ]) {
        expect(isAttestationInput(file), file).toBe(true);
      }

      expect(isAttestationInput('docs/distribution.md')).toBe(false);
    });

    it('每个平台都有冒烟用例，台账可解析', () => {
      for (const platform of Object.values(PLATFORMS)) {
        expect(
          registry.docs.some((doc) => doc.smoke.size > 0 && doc.platforms.includes(platform)),
          platform,
        ).toBe(true);
      }

      expect(() => parseLedger(read(LEDGER_FILE))).not.toThrow();
    });
  });

const REGISTRY = `# 人工用例

## 阻断

- 状态：拦截。

## 依赖解析

- 影响范围：
  - \`fixtures/tooling/pnpm-lock.yaml\`

## 版本号

- 版本字段：
  - \`apps/*/package.json\`：\`"version"\`。
  - \`apps/mobile/ios/project.pbxproj\`：\`CURRENT_PROJECT_VERSION\`、\`MARKETING_VERSION\`。

## 应用

### 移动端

- 目录：\`apps/mobile\`。
- 平台：iOS、Android。
- 不影响产物：
  - \`apps/mobile/*.md\`：说明文档。
- 仅 iOS：
  - \`apps/mobile/ios/**\`
- 仅 Android：
  - \`apps/mobile/android/**\`

### 桌面端

- 目录：\`apps/desktop\`。
- 平台：macOS、Windows。
- 仅 macOS：
  - \`apps/desktop/mac/**\`
- 仅 Windows：
  - \`apps/desktop/win/**\`

### 官网

- 目录：\`apps/web\`。
- 平台：官网。

## 文档

### iOS 人工

- 键：\`ios-manual\`。
- 文档：[ios.md](../acceptance/ios.md)。
- 平台：iOS。
- 冒烟：\`I1\`。
- 单条范围：
  - \`I2\`：画中画只经过承载代码。
    - \`apps/mobile/ios/pip/**\`

### 移动端通用

- 键：\`mobile-common\`。
- 文档：[mobile.md](../acceptance/mobile.md)。
- 平台：iOS、Android。

### 桌面写入

- 键：\`desktop-write\`。
- 文档：[desktop.md](../acceptance/desktop.md)。
- 平台：macOS、Windows。
- 冒烟：\`P1\`。
- 单条平台：
  - \`P1\`：macOS。
  - \`P2\`：Windows。
`;
const manifest = (name, deps = [], extra = {}) =>
  `${JSON.stringify(
    { name, ...extra, dependencies: Object.fromEntries(deps.map((d) => [d, 'workspace:*'])) },
    null,
    2,
  )}\n`;
const MOBILE_MANIFEST = { version: '1.0.4', scripts: { build: 'tsc' } };
const IOS_DOC =
  '# iOS\n\n## 用途\n\n## I1 冷启动口述\n\n1. 强杀主 App。\n\n```bash\n# 先清日志\n```\n\n2. 点语音键。\n\n## I2 画中画（与视频并存）\n';
const FILES = {
  'acceptance/ios.md': IOS_DOC,
  'acceptance/mobile.md': '# 通用\n\n## 2 口述\n\n### 2.1 第一句\n',
  'acceptance/desktop.md': '# 写入\n\n### P1 macOS\n\n### P2 Windows\n',
  'fixtures/tooling/pnpm-lock.yaml': 'lock: 1\n',
  'apps/mobile/package.json': manifest('@t/mobile', ['@t/speech'], MOBILE_MANIFEST),
  'apps/mobile/README.md': 'r1',
  'apps/mobile/src/flow.ts': 's1',
  'apps/mobile/ios/keyboard.swift': 'k1',
  'apps/mobile/ios/.xcode.env': 'export NODE_BINARY=node\n',
  'apps/mobile/ios/pip/carrier.swift': 'p1',
  'apps/mobile/ios/project.pbxproj':
    '\t\tCURRENT_PROJECT_VERSION = 50;\n\t\tDEVELOPMENT_TEAM = AAA;\n',
  'apps/mobile/android/ime.kt': 'a1',
  'apps/web/package.json': manifest('@t/web'),
  'apps/desktop/package.json': manifest('@t/desktop'),
  'apps/desktop/src/main.ts': 'd1',
  'apps/desktop/mac/helper.swift': 'm1',
  'apps/desktop/win/helper.cs': 'w1',
  'packages/speech/package.json': manifest('@t/speech', ['@t/base']),
  'packages/speech/index.ts': 'sp1',
  'packages/base/package.json': manifest('@t/base'),
  'packages/base/index.ts': 'b1',
  'packages/unrelated/package.json': manifest('@t/unrelated'),
  'packages/unrelated/index.ts': 'u1',
  'server/route.ts': 'r1',
};
const EMPTY_LEDGER = '# 台账\n\n## 记录\n\n（尚无记录）\n';
const IOS_CASES = ['ios-manual/I1', 'ios-manual/I2', 'mobile-common/2.1'];
const record = (commit, patch = {}) => ({
  date: '2026-10-18',
  platform: 'ios',
  cases: IOS_CASES,
  commit,
  result: '通过',
  executor: 'hekang',
  build: 'iOS 1.0.5 (52)',
  evidence: '按通过标准逐条通过',
  ...patch,
});

function fixture({ registry = REGISTRY, internal = false, files = {} } = {}) {
  const ledgerFile = internal ? privateInputRelativePath(LEDGER_FILE) : LEDGER_FILE;
  const cwd = mkdtempSync(path.join(tmpdir(), 'pressay-attestation-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = (message, files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      writeFileSync(path.join(cwd, file), text);
    }
    git('add', '-A');
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@df.test',
      'commit',
      '-qm',
      message,
      '--allow-empty',
    );
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const cut = commit('base', {
    [BUNDLE_SCOPE_FILE]: registry,
    [CASES_FILE]: registry,
    [ledgerFile]: EMPTY_LEDGER,
    ...FILES,
    ...files,
  });
  git('switch', '-q', '-c', 'release/x');
  const ledger = () => readFileSync(path.join(cwd, ledgerFile), 'utf8');
  const attest = (r, extra = {}) =>
    commit('attest', { [ledgerFile]: appendLedgerRecord(ledger(), r), ...extra });
  const merge = () =>
    git('-c', 'user.name=t', '-c', 'user.email=t@df.test', 'merge', '-q', '--no-edit', 'main');
  return {
    cwd,
    git,
    commit,
    cut,
    attest,
    merge,
    cleanup: () => rmSync(cwd, { recursive: true, force: true }),
  };
}
const judge = (f, head, platforms = ['ios']) =>
  judgeManualAttestations({ head, platforms, base: 'main', cwd: f.cwd });
const status = (judgement, key, platform = 'ios') =>
  judgement.cases.find((c) => c.key === key && c.platform === platform)?.status;
it('full acceptance rejects results from a previous candidate even for unrelated changes', () => {
  const full = REGISTRY.replace('- 状态：拦截。', '- 状态：拦截。\n- 执行：全量。');
  expect(() => parseRegistry(full)).toThrow(/Full acceptance/);
  const registry = full.replace(/- 单条范围：[\s\S]*?(?=### 移动端通用)/u, '');
  const f = fixture({ registry });
  try {
    const docs = 'a'.repeat(40);
    const inputs = {
      ...FILES,
      [CASES_FILE]: registry,
      [MIGRATION_FILE]: '{}',
      [LEDGER_FILE]: appendLedgerRecord(EMPTY_LEDGER, record(f.cut, { docsCommit: docs })),
    };
    const snapshot = {
      commit: docs,
      relativePath: (file) => file,
      read: (file) => inputs[file],
      readAt: (_, file) => inputs[file],
      changedDependencies: () => [],
    };
    const check = (head) =>
      judgeManualAttestations({ head, platforms: ['ios'], base: 'main', cwd: f.cwd, snapshot });
    expect(check(f.cut).cases.map((c) => c.status)).toEqual(IOS_CASES.map(() => 'passed'));
    const next = f.commit('unrelated change', { 'notes.txt': 'change' });
    expect(check(next).cases.map((c) => c.status)).toEqual(IOS_CASES.map(() => 'pending'));
  } finally {
    f.cleanup();
  }
});

const allPassedAfter = (files, platforms = ['ios']) => {
  const releaseEvidence = fixture();
  try {
    releaseEvidence.attest(record(releaseEvidence.cut));
    return judge(releaseEvidence, releaseEvidence.commit('change', files), platforms);
  } finally {
    releaseEvidence.cleanup();
  }
};

describe('平台范围', () => {
  it('旧候选仍可使用原平台清单，只有登记鸿蒙的候选才能核对鸿蒙用例', () => {
    const expanded = REGISTRY.replaceAll('iOS、Android。', 'iOS、Android、鸿蒙。');
    expect(() => parseRegistry(expanded, CASES_FILE, parseBundleScope(REGISTRY))).toThrow(
      /候选未登记的平台：鸿蒙/u,
    );
    const f = fixture({ registry: expanded });
    try {
      const key = 'mobile-common/2.1';
      const android = f.attest(record(f.cut, { platform: 'android', cases: [key] }));
      const pending = judge(f, android, ['harmony']);
      expect(status(pending, key, 'harmony')).toBe('pending');
      const harmony = f.attest(record(f.cut, { platform: 'harmony', cases: [key] }));
      const result = judge(f, harmony, ['ios', 'android', 'harmony']);
      expect(status(result, key, 'harmony')).toBe('passed');
      expect(status(result, key, 'android')).toBe('passed');
      expect(status(result, key, 'ios')).toBe('pending');
    } finally {
      f.cleanup();
    }
  });

  it('首轮全量：所有用例首轮未测，跨平台文档在每个平台各算一次，单条平台只在限定平台出现', () => {
    const releaseEvidence = fixture();
    try {
      expect(
        judge(releaseEvidence, releaseEvidence.cut, ['ios', 'android']).cases.map(
          (c) => `${c.platform} ${c.key} ${c.status}`,
        ),
      ).toEqual([
        'ios ios-manual/I1 pending',
        'ios ios-manual/I2 pending',
        'ios mobile-common/2.1 pending',
        'android mobile-common/2.1 pending',
      ]);
      expect(
        judge(releaseEvidence, releaseEvidence.cut, ['macos', 'windows']).cases.map(
          (c) => `${c.platform} ${c.key}`,
        ),
      ).toEqual(['macos desktop-write/P1', 'windows desktop-write/P2']);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('不计入：版本号行、测试文件、不影响产物、另一平台专属、另一应用、服务端与闭包外的包', () => {
    const j = allPassedAfter({
      'apps/mobile/ios/project.pbxproj':
        '\t\tCURRENT_PROJECT_VERSION = 51;\n\t\tDEVELOPMENT_TEAM = AAA;\n',
      'apps/mobile/package.json': manifest('@t/mobile', ['@t/speech'], {
        ...MOBILE_MANIFEST,
        version: '1.0.5',
      }),
      'apps/mobile/ios/keyboard.test.swift': 't',
      'apps/mobile/README.md': 'r2',
      'apps/mobile/android/ime.kt': 'a2',
      'apps/desktop/src/main.ts': 'd2',
      'server/route.ts': 'r2',
      'packages/unrelated/index.ts': 'u2',
    });

    expect(j.cases.every((c) => c.status === 'passed')).toBe(true);
  });

  it('版本字段只在登记的文件里豁免：package.json 的 build 脚本、登记文件的其他字段与别处的同名字段照常计入', () => {
    for (const files of [
      {
        'apps/mobile/package.json': manifest('@t/mobile', ['@t/speech'], {
          ...MOBILE_MANIFEST,
          scripts: { build: 'tsc && x' },
        }),
      },
      {
        'apps/mobile/ios/project.pbxproj':
          '\t\tCURRENT_PROJECT_VERSION = 50;\n\t\tDEVELOPMENT_TEAM = BBB;\n',
      },
      { 'apps/mobile/src/meta.txt': 'CURRENT_PROJECT_VERSION = 51;\n' },
    ]) {
      expect(status(allPassedAfter(files), 'ios-manual/I1'), Object.keys(files)[0]).toBe('retest');
    }
  });

  it('计入：两端共用代码、点开头文件、依赖锁文件与间接依赖的包', () => {
    for (const files of [
      { 'apps/mobile/src/flow.ts': 's2' },
      { 'apps/mobile/ios/.xcode.env': 'export NODE_BINARY=/x\n' },
      { 'fixtures/tooling/pnpm-lock.yaml': 'lock: 2\n' },
      { 'packages/base/index.ts': 'b2' },
    ]) {
      expect(status(allPassedAfter(files), 'ios-manual/I1'), Object.keys(files)[0]).toBe('retest');
    }
  });

  it('两端共用代码同时牵动 iOS 与 Android，平台专属代码只牵动本平台', () => {
    const releaseEvidence = fixture();
    try {
      releaseEvidence.attest(record(releaseEvidence.cut));
      releaseEvidence.attest(
        record(releaseEvidence.cut, { platform: 'android', cases: ['mobile-common/2.1'] }),
      );
      const shared = releaseEvidence.commit('shared', { 'apps/mobile/src/flow.ts': 's2' });

      expect([
        status(judge(releaseEvidence, shared, ['ios', 'android']), 'mobile-common/2.1', 'ios'),
        status(judge(releaseEvidence, shared, ['ios', 'android']), 'mobile-common/2.1', 'android'),
      ]).toEqual(['retest', 'retest']);
      releaseEvidence.attest(record(shared));
      const androidOnly = releaseEvidence.attest(
        record(shared, { platform: 'android', cases: ['mobile-common/2.1'] }),
        { 'apps/mobile/android/ime.kt': 'a2' },
      );
      const j = judge(releaseEvidence, androidOnly, ['ios', 'android']);

      expect(status(j, 'mobile-common/2.1', 'ios')).toBe('passed');
      expect(status(j, 'mobile-common/2.1', 'android')).toBe('retest');
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('桌面共用代码牵动 macOS 与 Windows，helper 只牵动各自平台', () => {
    const releaseEvidence = fixture();
    try {
      releaseEvidence.attest(
        record(releaseEvidence.cut, { platform: 'macos', cases: ['desktop-write/P1'] }),
      );
      const recorded = releaseEvidence.attest(
        record(releaseEvidence.cut, { platform: 'windows', cases: ['desktop-write/P2'] }),
      );
      const mac = releaseEvidence.commit('mac helper', { 'apps/desktop/mac/helper.swift': 'm2' });

      expect(
        judge(releaseEvidence, mac, ['macos', 'windows']).cases.map(
          (c) => `${c.platform} ${c.status}`,
        ),
      ).toEqual(['macos retest', 'windows passed']);
      expect(
        judge(releaseEvidence, recorded, ['macos', 'windows']).cases.every((c) => c.valid),
      ).toBe(true);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('写明理由的单条范围收窄有效；冒烟用例不受收窄，始终取平台范围', () => {
    const keyboard = allPassedAfter({ 'apps/mobile/ios/keyboard.swift': 'k2' });

    expect([
      status(keyboard, 'ios-manual/I1'),
      status(keyboard, 'ios-manual/I2'),
      status(keyboard, 'mobile-common/2.1'),
    ]).toEqual(['retest', 'passed', 'retest']);
    expect(keyboard.cases.find((c) => c.key === 'ios-manual/I1').changed).toEqual([
      'apps/mobile/ios/keyboard.swift',
    ]);
    const pip = allPassedAfter({ 'apps/mobile/ios/pip/carrier.swift': 'p2' });

    expect([status(pip, 'ios-manual/I1'), status(pip, 'ios-manual/I2')]).toEqual([
      'retest',
      'retest',
    ]);
  });
});

const SHARED_DOC = '# 写入\n\n### P1 macOS\n\n### P2 Windows\n\n### P3 设置页界面\n';
const SHARED_REGISTRY = REGISTRY.replace(
  '- 单条平台：\n  - `P1`：macOS。\n  - `P2`：Windows。\n',
  '- 单条平台：\n  - `P1`：macOS。\n  - `P2`：Windows。\n- 共用实现：\n  - `P3`：macOS、Windows。\n',
);

describe('共用实现', () => {
  it('一端确认即覆盖同组平台；任一端范围内变化都使两端一起重测', () => {
    const releaseEvidence = fixture({
      registry: SHARED_REGISTRY,
      files: { 'acceptance/desktop.md': SHARED_DOC },
    });
    try {
      const recorded = releaseEvidence.attest(
        record(releaseEvidence.cut, { platform: 'macos', cases: ['desktop-write/P3'] }),
      );
      const both = judge(releaseEvidence, recorded, ['macos', 'windows']);
      expect(status(both, 'desktop-write/P3', 'macos')).toBe('passed');
      expect(status(both, 'desktop-write/P3', 'windows')).toBe('passed');
      expect(
        both.cases.find((c) => c.key === 'desktop-write/P3' && c.platform === 'windows').record
          .platform,
      ).toBe('macos');
      // Single-platform cases of the same document stay per platform.
      expect(status(both, 'desktop-write/P2', 'windows')).toBe('pending');
      expect(
        formatAttestationReport(judge(releaseEvidence, releaseEvidence.cut, ['windows'])),
      ).toContain('P3（共用实现，macOS、Windows 任一端确认即可）');
      // The scope is the union of the group: a Windows helper change also sends macOS back to retest.
      const helper = releaseEvidence.commit('win helper', { 'apps/desktop/win/helper.cs': 'w2' });
      const changed = judge(releaseEvidence, helper, ['macos', 'windows']);
      expect(status(changed, 'desktop-write/P3', 'macos')).toBe('retest');
      expect(status(changed, 'desktop-write/P3', 'windows')).toBe('retest');
      const retested = releaseEvidence.attest(
        record(helper, { platform: 'windows', cases: ['desktop-write/P3'] }),
      );
      const again = judge(releaseEvidence, retested, ['macos', 'windows']);
      expect(status(again, 'desktop-write/P3', 'macos')).toBe('passed');
      expect(status(again, 'desktop-write/P3', 'windows')).toBe('passed');
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('登记拒绝冒烟、只有一个平台或超出用例平台的共用实现', () => {
    expect(() =>
      parseRegistry(SHARED_REGISTRY.replace('- 冒烟：`P1`。', '- 冒烟：`P1`、`P3`。')),
    ).toThrow(/共用实现 P3 不能是冒烟用例/u);
    expect(() =>
      parseRegistry(SHARED_REGISTRY.replace('`P3`：macOS、Windows。', '`P3`：macOS。')),
    ).toThrow(/至少要两个平台/u);
    expect(() =>
      parseRegistry(SHARED_REGISTRY.replace('`P3`：macOS、Windows。', '`P2`：macOS、Windows。')),
    ).toThrow(/超出用例平台/u);
  });
});

describe('验收快照输入', () => {
  it('从指定快照读取用例和台账，并按快照提供的共用依赖变化要求重测', () => {
    const product = fixture();
    try {
      const head = product.cut;
      const archived = 'a'.repeat(40);
      const docs = 'b'.repeat(40);
      const guide = 'acceptance-support/ios.md';
      const inputs = {
        ...FILES,
        [CASES_FILE]: REGISTRY.replace('状态：拦截', '状态：只报告'),
        [MIGRATION_FILE]: '{}',
        [LEDGER_FILE]: appendLedgerRecord(EMPTY_LEDGER, record(head, { docsCommit: archived })),
      };
      const snapshot = {
        commit: docs,
        relativePath: (file) => file,
        read: (file) => inputs[file],
        readAt: (ref, file) => (ref === archived ? inputs[file] : null),
        changedDependencies: () => [],
      };
      const options = { head, platforms: ['ios'], base: 'main', cwd: product.cwd };
      const original = judgeManualAttestations({ ...options, snapshot });

      expect(original).toMatchObject({ docsCommit: docs, blocking: false });
      expect(original.cases.every((item) => item.status === 'passed')).toBe(true);
      const changed = { ...snapshot, changedDependencies: () => [guide] };
      expect(
        judgeManualAttestations({ ...options, snapshot: changed }).cases.map((item) => [
          item.status,
          item.changed,
        ]),
      ).toEqual(IOS_CASES.map(() => ['retest', [guide]]));
    } finally {
      product.cleanup();
    }
  });
});

describe('发布分支基线与失效判定', () => {
  it('未通过的记录使用例失败；修复后重测通过即恢复有效', () => {
    const releaseEvidence = fixture();
    try {
      releaseEvidence.attest(record(releaseEvidence.cut));
      const failed = releaseEvidence.attest(
        record(releaseEvidence.cut, {
          cases: ['ios-manual/I1'],
          result: '未通过',
          evidence: 'I1 第 3 条：点结束后跳到了 Pressay',
        }),
      );

      expect(status(judge(releaseEvidence, failed), 'ios-manual/I1')).toBe('failed');
      const fixed = releaseEvidence.commit('fix', { 'apps/mobile/ios/keyboard.swift': 'k2' });
      const passed = releaseEvidence.attest(
        record(fixed, { cases: ['ios-manual/I1', 'mobile-common/2.1'] }),
      );

      expect(judge(releaseEvidence, passed).cases.every((c) => c.valid)).toBe(true);
      expect(
        assertManualAttestations({
          head: passed,
          platforms: ['ios'],
          base: 'main',
          cwd: releaseEvidence.cwd,
          fetch: false,
        }).cutPoint,
      ).toBe(releaseEvidence.cut);
      expect(() =>
        assertManualAttestations({
          head: fixed,
          platforms: ['ios'],
          base: 'main',
          cwd: releaseEvidence.cwd,
          fetch: false,
        }),
      ).toThrow(/ios-manual 需重测：I1/);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('非祖先的记录不算；上一版合回 main 的记录在同一主版本内沿用，主版本变化即全量', () => {
    const releaseEvidence = fixture();
    try {
      releaseEvidence.git('switch', '-q', 'main');
      const before = releaseEvidence.attest(record(releaseEvidence.cut));
      releaseEvidence.git('switch', '-q', '-c', 'side');
      const side = releaseEvidence.commit('side', { 'apps/mobile/ios/keyboard.swift': 'side' });
      releaseEvidence.git('switch', '-q', '-c', 'release/y', before);
      const head = releaseEvidence.attest(record(side));

      // The side record is not an ancestor; the previous release's record still counts.
      expect(judge(releaseEvidence, head).cases.every((c) => c.status === 'passed')).toBe(true);
      const changed = releaseEvidence.commit('next release', {
        'apps/mobile/ios/keyboard.swift': 'k2',
        'apps/mobile/package.json': manifest('@t/mobile', ['@t/speech'], {
          ...MOBILE_MANIFEST,
          version: '1.1.0',
        }),
      });
      const j = judge(releaseEvidence, changed);

      expect([status(j, 'ios-manual/I1'), status(j, 'ios-manual/I2')]).toEqual([
        'retest',
        'passed',
      ]);
      const major = releaseEvidence.commit('major', {
        'apps/mobile/package.json': manifest('@t/mobile', ['@t/speech'], {
          ...MOBILE_MANIFEST,
          version: '2.0.0',
        }),
      });

      expect(judge(releaseEvidence, major).cases.every((c) => c.status === 'pending')).toBe(true);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('周期用例在登记的版本数内沿用通过记录，到期、正文变化或之后未通过即需重测', () => {
    const registry = REGISTRY.replace(
      '- 键：`mobile-common`。\n- 文档：[mobile.md](../acceptance/mobile.md)。\n- 平台：iOS、Android。\n',
      '- 键：`mobile-common`。\n- 文档：[mobile.md](../acceptance/mobile.md)。\n- 平台：iOS、Android。\n- 周期：\n  - `2.1`：每 3 个版本。\n',
    );
    expect(registry).not.toBe(REGISTRY);
    const releaseEvidence = fixture({ registry });
    const bump = (version, extra = {}) =>
      releaseEvidence.commit(`v${version}`, {
        'apps/mobile/src/flow.ts': `s-${version}`,
        'apps/mobile/package.json': manifest('@t/mobile', ['@t/speech'], {
          ...MOBILE_MANIFEST,
          version,
        }),
        ...extra,
      });
    try {
      releaseEvidence.attest(record(releaseEvidence.cut));
      const second = bump('1.0.5');
      const third = bump('1.0.6');
      const j = judge(releaseEvidence, third);

      expect([status(j, 'ios-manual/I1'), status(j, 'mobile-common/2.1')]).toEqual([
        'retest',
        'passed',
      ]);
      expect(j.cases.find((c) => c.key === 'mobile-common/2.1').periodic).toBe(true);
      expect(formatAttestationReport(j)).toContain('2.1（每 3 个版本，周期内沿用）');
      expect(status(judge(releaseEvidence, second), 'mobile-common/2.1')).toBe('passed');
      expect(status(judge(releaseEvidence, bump('1.0.7')), 'mobile-common/2.1')).toBe('retest');
    } finally {
      releaseEvidence.cleanup();
    }
    const edited = fixture({ registry });
    try {
      edited.attest(record(edited.cut));
      const text = edited.commit('edit', {
        'acceptance/mobile.md': '# 通用\n\n## 2 口述\n\n### 2.1 第一句（改）\n',
        'apps/mobile/src/flow.ts': 's2',
      });

      expect(status(judge(edited, text), 'mobile-common/2.1')).toBe('retest');
      const failed = edited.attest(
        record(text, {
          cases: ['mobile-common/2.1'],
          result: '未通过',
          evidence: '2.1 第 1 条丢字',
        }),
      );
      const fixedElsewhere = edited.commit('code', { 'apps/mobile/src/flow.ts': 's3' });

      expect(status(judge(edited, failed), 'mobile-common/2.1')).toBe('failed');
      expect(status(judge(edited, fixedElsewhere), 'mobile-common/2.1')).toBe('retest');
    } finally {
      edited.cleanup();
    }
  });

  it('登记拒绝写法不对、少于 2 个版本或登记为冒烟的周期', () => {
    const withPeriod = (line) =>
      REGISTRY.replace('- 冒烟：`I1`。\n', `- 冒烟：\`I1\`。\n- 周期：\n  - ${line}\n`);

    expect(() => parseRegistry(withPeriod('`I2`：每 3 个版本。'))).not.toThrow();
    expect(() => parseRegistry(withPeriod('`I2`：三个版本。'))).toThrow(/周期写成/);
    expect(() => parseRegistry(withPeriod('`I2`：每 1 个版本。'))).toThrow(/至少为 2/);
    expect(() => parseRegistry(withPeriod('`I1`：每 3 个版本。'))).toThrow(/不能是冒烟/);
  });

  it('测试期间合入 main：带入的改动计入影响范围，切出点不随合入移动，只重测受影响的即恢复', () => {
    const releaseEvidence = fixture();
    try {
      const attested = releaseEvidence.attest(record(releaseEvidence.cut));
      releaseEvidence.git('switch', '-q', 'main');
      releaseEvidence.commit('main moves', {
        'apps/mobile/ios/keyboard.swift': 'from-main',
        'server/route.ts': 'r3',
      });
      releaseEvidence.git('switch', '-q', 'release/x');
      releaseEvidence.merge();
      const merged = releaseEvidence.git('rev-parse', 'HEAD');
      const j = judge(releaseEvidence, merged);

      expect(j).toMatchObject({ cutPoint: releaseEvidence.cut, mergedMain: true });
      expect([status(j, 'ios-manual/I1'), status(j, 'ios-manual/I2')]).toEqual([
        'retest',
        'passed',
      ]);
      expect(judge(releaseEvidence, attested).mergedMain).toBe(false);
      const retested = releaseEvidence.attest(
        record(merged, { cases: ['ios-manual/I1', 'mobile-common/2.1'] }),
      );

      expect(
        assertManualAttestations({
          head: retested,
          platforms: ['ios'],
          base: 'main',
          cwd: releaseEvidence.cwd,
          fetch: false,
        }),
      ).toMatchObject({ cutPoint: releaseEvidence.cut, mergedMain: true });
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('rebase 到 main 后已有确认全部失效，等于重新全量回归', () => {
    const releaseEvidence = fixture();
    try {
      const fix = releaseEvidence.commit('fix', { 'apps/mobile/ios/keyboard.swift': 'k2' });
      releaseEvidence.attest(record(fix));
      releaseEvidence.git('switch', '-q', 'main');
      releaseEvidence.commit('main moves', { 'server/route.ts': 'r3' });
      releaseEvidence.git('switch', '-q', 'release/x');
      releaseEvidence.git(
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@df.test',
        'rebase',
        '-q',
        'main',
      );
      const j = judge(releaseEvidence, releaseEvidence.git('rev-parse', 'HEAD'));

      expect(j.mergedMain).toBe(false);
      expect(j.cases.every((c) => c.status === 'pending')).toBe(true);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('阻断状态为只报告时：照常判定并列出无效用例，但不拦截', () => {
    const releaseEvidence = fixture({
      registry: REGISTRY.replace('- 状态：拦截。', '- 状态：只报告。'),
    });
    try {
      const logged = [];
      const evidence = assertManualAttestations({
        head: releaseEvidence.cut,
        platforms: ['ios'],
        base: 'main',
        cwd: releaseEvidence.cwd,
        fetch: false,
        log: { write: (text) => logged.push(text) },
      });

      expect(evidence).toMatchObject({ blocking: false, cases: [] });
      expect(evidence.invalid.map((c) => c.case)).toEqual(IOS_CASES);
      expect(logged.join('')).toContain('阻断状态为只报告');
      expect(formatAttestationReport(judge(releaseEvidence, releaseEvidence.cut))).toContain(
        'ios-manual 首轮未测',
      );
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('批量记录只取首轮未测与需重测，不覆盖本构建已记的未通过', () => {
    const releaseEvidence = fixture();
    try {
      const j = judge(releaseEvidence, releaseEvidence.cut);

      expect(pendingCaseKeys(j, { platform: 'ios' })).toEqual(IOS_CASES);
      expect(
        pendingCaseKeys(j, {
          platform: 'ios',
          doc: 'ios-manual',
          alreadyRecorded: new Set(['ios-manual/I1']),
        }),
      ).toEqual(['ios-manual/I2']);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('用例那一节的文字变了即失效，重测通过即恢复；用例之外的公共部分不计入', () => {
    const releaseEvidence = fixture();
    const doc = 'acceptance/ios.md';
    const edit = (from, to) =>
      releaseEvidence.commit('doc', {
        [doc]: readFileSync(path.join(releaseEvidence.cwd, doc), 'utf8').replace(from, to),
      });
    try {
      releaseEvidence.attest(record(releaseEvidence.cut));

      expect(
        judge(releaseEvidence, edit('## 用途\n', '## 用途\n\n用途改了。\n')).cases.every(
          (c) => c.valid,
        ),
      ).toBe(true);
      // The change is after "# Clear log first" in the code block: the code block does not truncate this section.
      const step = edit('2. 点语音键。', '2. 点语音键，不说话再点结束。');
      const j = judge(releaseEvidence, step);

      expect([
        status(j, 'ios-manual/I1'),
        status(j, 'ios-manual/I2'),
        status(j, 'mobile-common/2.1'),
      ]).toEqual(['retest', 'passed', 'passed']);
      expect(formatAttestationReport(j)).toContain(
        `ios-manual 需重测：I1（冒烟），变化：${doc}（I1 一节）`,
      );
      expect(
        judge(
          releaseEvidence,
          releaseEvidence.attest(record(step, { cases: ['ios-manual/I1'] })),
        ).cases.every((c) => c.valid),
      ).toBe(true);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('共用判据或准备方法变化会使已确认的场景重验', () => {
    const dependency = 'acceptance-support/preparation.md';
    const registry = REGISTRY.replace(
      '## 版本号',
      `## 验收依赖\n\n- 影响范围：\n  - \`${dependency}\`\n\n## 版本号`,
    );
    const releaseEvidence = fixture({ registry });
    try {
      const prepared = releaseEvidence.commit('prepare', { [dependency]: '语料甲' });
      const passed = releaseEvidence.attest(record(prepared));

      expect(judge(releaseEvidence, passed).cases.every((c) => c.valid)).toBe(true);
      const changed = releaseEvidence.commit('new preparation', { [dependency]: '语料乙' });

      expect(
        judge(releaseEvidence, changed).cases.every(
          (c) => c.status === 'retest' && c.changed.includes(dependency),
        ),
      ).toBe(true);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('历史编号可追溯但不能将旧通过自动转成新用例通过，且仍校验平台', () => {
    const registry = REGISTRY.replace(
      '- 冒烟：`I1`。',
      '- 冒烟：`I1`。\n- 历史编号：\n  - `legacy-ios/I1`：`I1`。',
    );
    const releaseEvidence = fixture({ registry });
    try {
      const head = releaseEvidence.attest(
        record(releaseEvidence.cut, { cases: ['legacy-ios/I1'] }),
      );

      expect(judge(releaseEvidence, head).cases.find((c) => c.key === 'ios-manual/I1').status).toBe(
        'pending',
      );
      const invalid = releaseEvidence.attest(
        record(releaseEvidence.cut, { platform: 'android', cases: ['legacy-ios/I1'] }),
      );

      expect(() => judge(releaseEvidence, invalid)).toThrow(
        /Android 上不存在的用例：legacy-ios\/I1/,
      );
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('iOS 用例新增 Android 后，两端分别验收，Android 只接受现行编号', () => {
    const oldKey = 'legacy-ios/I3';
    const key = 'mobile-common/2.1';
    const registry = REGISTRY.replace(
      '### 桌面写入',
      `- 历史编号：\n  - \`${oldKey}\`：\`2.1\`。\n\n### 桌面写入`,
    );
    const f = fixture({ registry });
    try {
      const head = f.attest(record(f.cut, { cases: [oldKey] }), {
        [MIGRATION_FILE]: JSON.stringify({
          cases: [{ oldKey, key, platforms: ['ios'], addedPlatforms: ['android'] }],
        }),
      });
      const both = judge(f, head, ['ios', 'android']);
      expect(status(both, key, 'ios')).toBe('pending');
      expect(status(both, key, 'android')).toBe('pending');
      const current = f.attest(record(f.cut, { platform: 'android', cases: [key] }));
      expect(status(judge(f, current, ['android']), key, 'android')).toBe('passed');
      const invalid = f.attest(record(f.cut, { platform: 'android', cases: [oldKey] }));
      expect(() => judge(f, invalid, ['android'])).toThrow(/Android .*legacy-ios\/I3/u);
    } finally {
      f.cleanup();
    }
  });

  it('历史编号引用缺失的新编号仍拒绝判定', () => {
    const registry = REGISTRY.replace(
      '- 冒烟：`I1`。',
      '- 冒烟：`I1`。\n- 历史编号：\n  - `legacy-ios/I1`：`I9`。',
    );
    const releaseEvidence = fixture({ registry });
    try {
      expect(() => judge(releaseEvidence, releaseEvidence.cut)).toThrow(/不存在的用例：I9/);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('迁移映射登记理由的退役编号：旧记录保留但不计入，未登记或与现行用例冲突仍拒绝', () => {
    const migration = (cases) => JSON.stringify({ cases });
    const retiredRow = {
      oldKey: 'legacy-ios/9.1',
      key: 'ios-manual/I9',
      platforms: ['ios'],
      retired: '该场景已退役。',
    };
    const f = fixture();
    try {
      const head = f.attest(record(f.cut, { cases: ['legacy-ios/9.1', 'ios-manual/I9'] }), {
        [MIGRATION_FILE]: migration([retiredRow]),
      });
      expect(judge(f, head).cases.every((c) => c.status === 'pending')).toBe(true);
      const android = f.attest(record(f.cut, { platform: 'android', cases: ['legacy-ios/9.1'] }));
      expect(() => judge(f, android)).toThrow(/Android 上不存在的用例：legacy-ios\/9\.1/);
      const unreasoned = f.commit('unreasoned', {
        [MIGRATION_FILE]: migration([{ ...retiredRow, retired: ' ' }]),
      });
      expect(() => judge(f, unreasoned)).toThrow(/iOS 上不存在的用例：legacy-ios\/9\.1/);
      const conflict = f.commit('conflict', {
        [MIGRATION_FILE]: migration([{ ...retiredRow, key: 'ios-manual/I1' }]),
      });
      expect(() => judge(f, conflict)).toThrow(/退役编号与当前用例冲突：ios-manual\/I1/);
    } finally {
      f.cleanup();
    }
  });

  it('迁移映射登记移动的平台：该平台旧记录保留但不计入，其余平台照常，移动登记不全或目标悬空即拒绝', () => {
    const migration = (cases) => JSON.stringify({ cases });
    const movedRow = {
      oldKey: 'legacy-ios/9.1',
      key: 'ios-manual/I9',
      platforms: ['ios', 'android'],
      moved: { platforms: ['ios', 'android'], to: 'ios-manual/I1', reason: '判据移到 I1。' },
    };
    const f = fixture();
    try {
      const head = f.attest(record(f.cut, { cases: ['legacy-ios/9.1', 'ios-manual/I9'] }), {
        [MIGRATION_FILE]: migration([movedRow]),
      });
      expect(judge(f, head).cases.every((c) => c.status === 'pending')).toBe(true);
      const partial = f.commit('partial', {
        [MIGRATION_FILE]: migration([
          { ...movedRow, moved: { ...movedRow.moved, platforms: ['android'] } },
        ]),
      });
      expect(() => judge(f, partial)).toThrow(/iOS 上不存在的用例：legacy-ios\/9\.1/);
      for (const [name, moved] of [
        ['unreasoned', { ...movedRow.moved, reason: ' ' }],
        ['foreign', { ...movedRow.moved, platforms: ['macos'] }],
        ['malformed', { ...movedRow.moved, to: 'I1' }],
      ]) {
        const invalid = f.commit(name, { [MIGRATION_FILE]: migration([{ ...movedRow, moved }]) });
        expect(() => judge(f, invalid), name).toThrow(/移动登记不合法：ios-manual\/I9/);
      }
      const both = f.commit('both', {
        [MIGRATION_FILE]: migration([{ ...movedRow, retired: '已退役。' }]),
      });
      expect(() => judge(f, both)).toThrow(/不能同时登记退役与移动/);
      const server = f.commit('server', {
        [MIGRATION_FILE]: migration([
          { ...movedRow, moved: { ...movedRow.moved, to: 'server:release-content' } },
        ]),
      });
      expect(judge(f, server).cases.every((c) => c.status === 'pending')).toBe(true);
      const unknownSuite = f.commit('unknown-suite', {
        [MIGRATION_FILE]: migration([
          { ...movedRow, moved: { ...movedRow.moved, to: 'server:unknown' } },
        ]),
      });
      expect(() => judge(f, unknownSuite)).toThrow(/移动登记不合法/);
      const dangling = f.commit('dangling', {
        [MIGRATION_FILE]: migration([
          { ...movedRow, moved: { ...movedRow.moved, to: 'ios-manual/I8' } },
        ]),
      });
      expect(() => judge(f, dangling)).toThrow(/移动目标不是现行用例：ios-manual\/I8/);
    } finally {
      f.cleanup();
    }
  });

  it('台账引用了该平台不存在的用例即拒绝判定', () => {
    const releaseEvidence = fixture();
    try {
      const head = releaseEvidence.attest(
        record(releaseEvidence.cut, { platform: 'android', cases: ['ios-manual/I1'] }),
      );

      expect(() => judge(releaseEvidence, head)).toThrow(/Android 上不存在的用例：ios-manual\/I1/);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('文档仍覆盖、单条平台已收窄的平台：旧记录保留但不计入', () => {
    const releaseEvidence = fixture();
    try {
      const head = releaseEvidence.attest(
        record(releaseEvidence.cut, { platform: 'windows', cases: ['desktop-write/P1'] }),
      );
      const result = judge(releaseEvidence, head, ['macos', 'windows']);

      expect(
        result.cases.filter((c) => c.key === 'desktop-write/P1').map((c) => c.platform),
      ).toEqual(['macos']);
      expect(status(result, 'desktop-write/P1', 'macos')).toBe(
        status(
          judge(releaseEvidence, releaseEvidence.cut, ['macos', 'windows']),
          'desktop-write/P1',
          'macos',
        ),
      );
      const outside = releaseEvidence.attest(
        record(releaseEvidence.cut, { platform: 'ios', cases: ['desktop-write/P1'] }),
      );

      expect(() => judge(releaseEvidence, outside)).toThrow(
        /iOS 上不存在的用例：desktop-write\/P1/,
      );
    } finally {
      releaseEvidence.cleanup();
    }
  });
});

describe('格式（manual cases 与 attestations）', () => {
  const sha = 'a'.repeat(40);
  it('追加记录替换占位并可回读', () => {
    const next = appendLedgerRecord(EMPTY_LEDGER, record(sha));

    expect(next).not.toContain('（尚无记录）');
    expect(parseLedger(next)).toEqual([
      {
        title: '2026-10-18 · iOS · 3 条用例',
        platform: 'ios',
        cases: IOS_CASES,
        commit: sha,
        result: '通过',
        executor: 'hekang',
        build: 'iOS 1.0.5 (52)',
        evidence: '按通过标准逐条通过',
      },
    ]);
  });

  it('耗时按整数分钟写入并回读，缺省视为旧记录，零或非整数拒绝', () => {
    const next = appendLedgerRecord(EMPTY_LEDGER, record(sha, { minutes: 25 }));

    expect(next).toContain('- 耗时：25 分钟。');
    expect(parseLedger(next)[0].minutes).toBe(25);
    expect(parseLedger(appendLedgerRecord(EMPTY_LEDGER, record(sha)))[0]).not.toHaveProperty(
      'minutes',
    );
    for (const text of ['0 分钟', '1.5 分钟', '半小时'])
      expect(() => parseLedger(next.replace('- 耗时：25 分钟。', `- 耗时：${text}。`))).toThrow(
        /不符合台账格式/u,
      );
  });

  it('台账拒绝缺字段、短 SHA、未知结论、空泛证据与非法用例键', () => {
    for (const patch of [
      { commit: 'abc1234' },
      { result: '基本通过' },
      { evidence: '测过了' },
      { executor: '' },
      { cases: ['I1'] },
    ]) {
      expect(() => appendLedgerRecord(EMPTY_LEDGER, record(sha, patch))).toThrow(/不符合台账格式/);
    }

    expect(() => parseLedger('# 台账\n')).toThrow(/缺少「记录」一节/);
  });

  it('登记拒绝不写理由的排除与收窄、平台不属于唯一应用、重复文档键与超出文档平台的单条平台', () => {
    expect(() => parseRegistry(REGISTRY.replace('- 状态：拦截。', '- 状态：半拦截。'))).toThrow(
      /阻断状态只能是/,
    );
    expect(() => parseRegistry(REGISTRY.replace('：说明文档。', '：'))).toThrow(
      /不影响产物每条都要写理由/,
    );
    expect(() => parseRegistry(REGISTRY.replace('：画中画只经过承载代码。', '：'))).toThrow(
      /单条范围每条都要写理由/,
    );
    expect(() =>
      parseRegistry(
        REGISTRY.replace('- 平台：macOS、Windows。\n- 仅 macOS', '- 平台：macOS。\n- 仅 macOS'),
      ),
    ).toThrow(/Windows 必须恰好属于一个应用/);
    expect(() => parseRegistry(REGISTRY.replace('`mobile-common`', '`ios-manual`'))).toThrow(
      /文档键重复/,
    );
    expect(() => parseRegistry(REGISTRY.replace('`P2`：Windows。', '`P2`：Android。'))).toThrow(
      /超出文档平台/,
    );
    expect(() => parseRegistry(REGISTRY.replace('：`"version"`。', '：version。'))).toThrow(
      /版本号一节每条写成/,
    );
  });

  it('用例小节到下一个同级或更高级标题为止，代码块里以 # 开头的行不算标题', () => {
    expect(caseSection(IOS_DOC, 'I1')).toBe(
      '## I1 冷启动口述\n\n1. 强杀主 App。\n\n```bash\n# 先清日志\n```\n\n2. 点语音键。',
    );
    expect(
      caseSection(
        '## 2 口述\n\n### 2.1 第一句\n\nx\n\n#### 细节\n\ny  \n\n### 2.2 第二句\n',
        '2.1',
      ),
    ).toBe('### 2.1 第一句\n\nx\n\n#### 细节\n\ny');
    expect(caseSection(IOS_DOC, 'I9')).toBe(null);
  });

  it('目录范围按前缀匹配，含点开头的文件；其余按 glob 匹配', () => {
    expect(matchGlob('a/ios/.xcode.env', 'a/ios/**')).toBe(true);
    expect(matchGlob('a/iosx/b', 'a/ios/**')).toBe(false);
    expect(matchGlob('a/scripts/release-ios.mjs', 'a/scripts/*ios*')).toBe(true);
    expect(matchGlob('a/README.md', 'a/*.md')).toBe(true);
  });

  it('用例从编号标题列出：编号后接空白或括号，非编号标题不算', () => {
    expect(
      parseCases(
        '## 用途\n## A 系统自带\n## I2 画中画（并存）\n### P2 Windows\n### 4.10 断网\n## 1 注册\n',
        'x',
      ).map((c) => c.id),
    ).toEqual(['I2', 'P2', '4.10']);
    expect(() => parseCases('## I1 a\n## I1 b\n', 'x')).toThrow(/编号重复/);
  });
});

describe('包反查', () => {
  const packages = [
    ['@t/web', 'apps/web', []],
    ['@t/mobile', 'apps/mobile', ['@t/speech']],
    ['@t/desktop', 'apps/desktop', []],
    ['@t/speech', 'packages/speech', ['@t/base']],
    ['@t/base', 'packages/base', []],
    ['@t/unrelated', 'packages/unrelated', []],
  ].map(([name, directory, dependencies]) => ({ name, directory, dependencies }));
  const scopes = platformScopes({ registry: parseRegistry(REGISTRY), packages });
  const violations = (files) =>
    bundleScopeViolations({ files, scope: scopes.ios, tracked: new Set(Object.keys(FILES)) });

  it('放行：范围内受版本控制的文件、node_modules 里的外部依赖、闭包内包的构建产物', () => {
    expect(
      violations([
        'apps/mobile/src/flow.ts',
        'packages/base/index.ts',
        'fixtures/tooling/node_modules/.pnpm/react@19.0.0/node_modules/react/index.js',
        'packages/speech/dist/index.js',
        'artifacts/shared/packages/base/build/cjs/index.js',
      ]),
    ).toEqual([]);
  });

  it('违例：被排除、另一平台专属、范围外、不受版本控制、闭包外包的产物与仓库外的文件', () => {
    expect(
      violations([
        'apps/mobile/README.md',
        'apps/mobile/android/ime.kt',
        'apps/desktop/src/main.ts',
        'apps/mobile/src/generated.ts',
        'artifacts/mobile/generated.js',
        'artifacts/shared/packages/unrelated/build/index.js',
        '../outside.js',
      ]),
    ).toEqual([
      { file: '../outside.js', reason: '在仓库之外' },
      { file: 'apps/desktop/src/main.ts', reason: '不在平台范围内' },
      { file: 'apps/mobile/README.md', reason: '被「apps/mobile/*.md」挡在范围外' },
      { file: 'apps/mobile/android/ime.kt', reason: '被「apps/mobile/android/**」挡在范围外' },
      { file: 'apps/mobile/src/generated.ts', reason: '不受版本控制，门禁看不到它的变化' },
      { file: 'artifacts/mobile/generated.js', reason: '不受版本控制的生成文件' },
      {
        file: 'artifacts/shared/packages/unrelated/build/index.js',
        reason: 'packages/unrelated 的构建产物，但该包不在依赖闭包内',
      },
    ]);
  });

  it('读清单文件或目录，跳过虚拟模块，顺着符号链接找到真实文件；违例按平台列出', () => {
    const releaseEvidence = fixture();
    try {
      const abs = (file) => path.join(releaseEvidence.cwd, file);
      const inputs = abs('fixtures/artifacts/inputs');
      mkdirSync(inputs, { recursive: true });
      writeFileSync(
        path.join(inputs, 'main.json'),
        JSON.stringify({ sources: ['__prelude__', abs('apps/mobile/src/flow.ts')] }),
      );

      expect(
        assertBundleScope({
          platforms: ['ios', 'android'],
          inputs: [inputs],
          cwd: releaseEvidence.cwd,
        }),
      ).toEqual({ manifests: 1, files: 1 });
      writeFileSync(
        path.join(inputs, 'main.json'),
        JSON.stringify({
          sourcesFormat: 'repository-relative-v1',
          sources: ['apps/mobile/src/flow.ts'],
        }),
      );

      expect(
        assertBundleScope({
          platforms: ['ios', 'android'],
          inputs: [inputs],
          cwd: releaseEvidence.cwd,
        }),
      ).toEqual({ manifests: 1, files: 1 });
      writeFileSync(
        path.join(inputs, 'main.json'),
        JSON.stringify({ sourcesFormat: 'repository-relative-v1', sources: ['../outside.ts'] }),
      );

      expect(() =>
        assertBundleScope({ platforms: ['ios'], inputs: [inputs], cwd: releaseEvidence.cwd }),
      ).toThrow(/越过仓库边界/);
      // Closure external workspace packages linked through node_modules: will be treated as external dependencies and will not be released if not linked.
      mkdirSync(abs('apps/mobile/node_modules/@t'), { recursive: true });
      symlinkSync('../../../../packages/unrelated', abs('apps/mobile/node_modules/@t/unrelated'));
      const bad = abs('fixtures/artifacts/bad.map');
      writeFileSync(
        bad,
        JSON.stringify({
          sources: [
            abs('apps/mobile/README.md'),
            abs('apps/mobile/node_modules/@t/unrelated/index.ts'),
          ],
        }),
      );

      expect(() =>
        assertBundleScope({
          platforms: ['ios', 'android'],
          inputs: [bad],
          cwd: releaseEvidence.cwd,
        }),
      ).toThrow(
        new RegExp(
          [
            'iOS：',
            '- apps/mobile/README\\.md：被「apps/mobile/\\*\\.md」挡在范围外',
            '- packages/unrelated/index\\.ts：不在平台范围内',
            'Android：',
          ].join('\n'),
          'u',
        ),
      );
      writeFileSync(bad, JSON.stringify({ sources: [] }));

      expect(() =>
        assertBundleScope({ platforms: ['ios'], inputs: [bad], cwd: releaseEvidence.cwd }),
      ).toThrow(/没有 sources 清单/);
    } finally {
      releaseEvidence.cleanup();
    }
  });

  it('接线：移动端默认验收两端各打全部入口并反查，桌面生产构建记下三份包的输入、验收在构建后反查', async () => {
    const mobile = JSON.parse(read(`${P}/mobile/package.json`)).scripts;

    expect(mobile.verify).toMatch(/&& pnpm run test:bundle-scope$/u);
    const script = read(`${P}/mobile/scripts/verification/test-bundle-scope.mjs`);
    for (const wiring of [
      "['ios', 'android'].filter((name) => platforms === null || platforms.includes(name))",
      '/^index(?:\\.[a-z]+)?\\.js$/u',
      "'--sourcemap-output', map",
      'assertBundleScope({platforms: [platform], inputs: maps})',
    ])
      expectSourceToContain(script, wiring);
    const desktop = JSON.parse(read(`${P}/desktop/package.json`)).scripts;

    expect(desktop.verify).toMatch(/&& pnpm run build && pnpm run bundle:scope$/u);
    expect(desktop['bundle:scope']).toContain(
      'bundle-scope --platforms macos,windows --inputs ../../artifacts/desktop/bundle-inputs',
    );
    const vite = read(`${P}/desktop/vite.config.ts`);
    for (const part of ['main', 'preload', 'renderer'])
      expect(vite).toContain(`recordBundleInputs('${part}', recordsBundleInputs)`);

    expect(desktop['test:bundle-scope']).toBe('vite build && pnpm run bundle:scope');
    // The entry point for running Local CI when only registering, samples, or use-case documents is to first build the dependencies between both ends, and then run the access control test and reverse check of the packages between both ends.
    const { dfLocalScripts } = JSON.parse(read('package.json'));

    const { pressayPullRequestPlan } = await import('../../verification/pr/run.mjs');
    const steps = pressayPullRequestPlan({
      full: false,
      apps: [],
      platforms: [],
      productPackages: [],
      attestation: true,
    });
    expect(steps.map((step) => step.gateId)).toEqual([
      'install',
      'format:check',
      'app-deps-build',
      'test:release',
      'attestation',
    ]);
    expect(steps[2].rawCommand.args).toEqual(
      expect.arrayContaining(['@pressay/desktop^...', '@pressay/mobile^...']),
    );
    expect(steps.at(-1).rawCommand.args.at(-1)).toBe('test:bundle-scope');
    expect(dfLocalScripts['test:bundle-scope'].split(' && ')).toEqual([
      'pnpm --filter @pressay/mobile run test:bundle-scope',
      'pnpm --filter @pressay/desktop run test:bundle-scope',
    ]);
  });
});

describe('阻断点接线', () => {
  it('发布事务 init 对范围内客户端平台判定并写入 manifest 与转换证据', () => {
    const run = read('scripts/distribution/transaction/run.mjs');
    const init = run.slice(run.indexOf('function initialize'), run.indexOf('function walk'));

    expectSourceToContain(init, 'assertManualAttestations({ head, platforms: attested })');
    expectSourceToContain(init, 'clientPlatforms.filter((p) => scope[p])');
    expect(init).toMatch(/manualAttestation: m\.manualAttestation/u);
  });

  it('iOS 提交审核前阻断判定，内部 TestFlight 只列出待测用例', () => {
    const connect = read('apps/mobile/scripts/store/app-store-connect.mjs');
    const submit = connect.slice(connect.indexOf('async function submitReview'));

    expect(submit.indexOf('checkIosAttestation()')).toBeGreaterThan(-1);
    expect(submit.indexOf('checkIosAttestation()')).toBeLessThan(submit.indexOf("method: 'POST'"));
    const gate = read('scripts/distribution/ios-attestation.mjs');
    expectSourceToContain(gate, "'check', '--platforms', 'ios']");
    expectSourceToContain(gate, "if (reportOnly) args.push('--report')");
    const testflight = read('apps/mobile/scripts/store/publish-ios-testflight.mjs');

    expectSourceToContain(testflight, 'checkIosAttestation({ reportOnly: true })');
  });
});

describe('inline acceptance rows', () => {
  const registration = {
    inline: true,
    casePlatforms: new Map([
      ['A1', ['ios']],
      ['A2', ['android']],
      ['A3', ['ios', 'android']],
    ]),
  };
  const text = [
    '## Sign-in [iOS · Android]',
    '- [ ] **A1 / A2 Login** → Sign in → Account visible。',
    '  - Evidence: screen recording',
    '- [ ] **A3 Logout** → Sign out → Account hidden。',
  ].join('\n');

  it('binds the same row and notes to both IDs without capturing the next row', () => {
    const cases = parseCases(text, 'guide', registration);
    expect(cases.map((item) => item.id)).toEqual(['A1', 'A2', 'A3']);
    expect(caseSection(text, 'A1')).toBe(caseSection(text, 'A2'));
    expect(caseSection(text, 'A1')).toContain('screen recording');
    expect(caseSection(text, 'A1')).not.toContain('Logout');
    expect(caseSection(text.replace('visible', 'changed'), 'A3')).toBe(caseSection(text, 'A3'));
    expect(caseSection(text, 'A4')).toBeNull();
  });

  it('rejects incomplete, ambiguous or duplicated registrations', () => {
    for (const invalid of [
      text.replace('A1 / A2', 'A1'),
      text.replace('A1 / A2', 'A1 / A3'),
      text.replace('A1 / A2', 'A1 / A2 / A9'),
      text.replace('A3 Logout', 'A1 / A2 Logout'),
      text.replace('Android', 'Unknown'),
      text.replace(' → Account visible。', ''),
      text.replace(' → Sign in', ' → Extra → Sign in'),
    ]) {
      expect(() => parseCases(invalid, 'guide', registration)).toThrow();
    }
  });
});

it('partitions a checklist by ledger key and rejects duplicate or unowned IDs', () => {
  const registry =
    REGISTRY.replace('- 状态：拦截。', '- 状态：拦截。\n- 条目：行内。').split('## 文档')[0] +
    `## 文档

### First
- 键：\`first\`。
- 文档：[cases](../acceptance/both.md)。
- 平台：iOS。
- 单条平台：
  - \`A1\`：iOS。

### Second
- 键：\`second\`。
- 文档：[cases](../acceptance/both.md)。
- 平台：iOS。
- 单条平台：
  - \`B1\`：iOS。
`;
  const rows =
    '## Section [iOS]\n- [ ] **A1 First** → Start → Ready。\n- [ ] **B1 Second** → Stop → Done。';
  const { docs } = parseRegistry(registry);
  expect(docs.map((doc) => parseCases(rows, doc.doc, doc).map((c) => c.id))).toEqual([
    ['A1'],
    ['B1'],
  ]);
  expect(() => parseRegistry(registry.replace('B1', 'A1'))).toThrow(/duplicate registration/);
  expect(() => parseCases(rows.replace('B1', 'B2'), docs[0].doc, docs[0])).toThrow(/registration/);
  expect(() => parseCases(rows.replace('A1 First', 'A1 / B1 First'), docs[0].doc, docs[0])).toThrow(
    /registration/,
  );
});
