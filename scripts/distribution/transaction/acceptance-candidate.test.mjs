import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import {
  ACCEPTANCE_SIGNING_INPUTS,
  acceptanceCandidatePath,
  assembleAcceptanceCandidate,
  assembleServiceCandidate,
  assertAcceptanceSigningInputs,
  assertPublishedDigest,
} from './acceptance-candidate.mjs';

const roots = [];
beforeEach(() => {
  vi.stubEnv('DF_PRESSAY_MAC_SIGNING_IDENTITY', 'Developer ID Application: Example (A1B2C3D4E5)');
  vi.stubEnv('DF_PRESSAY_WINDOWS_SIGNER_THUMBPRINT', 'A'.repeat(40));
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const sha = (text) => createHash('sha256').update(text).digest('hex');
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-acceptance-'));
  roots.push(root);
  const write = (relative, text = relative) => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  const packageDir = path.join(root, 'artifacts/desktop/package');
  const pkg = (name) => write(`artifacts/desktop/package/${name}`, `formal ${name}`);
  for (const name of [
    'Pressay-1.2.1-windows.exe',
    'Pressay-1.2.1-windows.exe.blockmap',
    'Pressay-1.2.1-windows.exe.sha256',
    'latest.yml',
    'Pressay-1.2.1.dmg',
    'Pressay-1.2.1-universal-mac.zip',
    'Pressay-1.2.1-universal-mac.zip.blockmap',
    'latest-mac.yml',
  ])
    pkg(name);
  const macOldDir = path.join(root, 'artifacts/desktop/update-smoke/old');
  write('artifacts/desktop/update-smoke/old/Pressay-update-smoke-1.1.1-universal.zip');
  write('artifacts/desktop/update-smoke/old/Pressay-update-smoke-1.1.1.dmg');
  write('artifacts/desktop/update-smoke/old/latest-mac.yml', 'version: 1.1.1\n');
  const previousWindowsInstaller = write(
    'artifacts/releases/1.2.1/acceptance-abc/windows/Pressay-1.1.0-windows.exe',
    'official 1.1.0',
  );
  const manifest = {
    scope: { backend: true, web: true, windows: true, macos: true },
    head: 'a'.repeat(40),
    previousHead: 'b'.repeat(40),
    version: '1.2.1',
    backend: { packagePath: write('artifacts/shared/package/r/pressay-r.tgz') },
    web: { archive: write('artifacts/releases/1.2.1/candidate-abc/web-activated.tgz') },
    windows: {
      preparedAt: 'now',
      previousVersion: '1.1.0',
      installer: 'Pressay-1.2.1-windows.exe',
      files: [
        'Pressay-1.2.1-windows.exe',
        'Pressay-1.2.1-windows.exe.blockmap',
        'Pressay-1.2.1-windows.exe.sha256',
        'latest.yml',
      ].map((name) => ({ name })),
    },
    macos: {
      preparedAt: 'now',
      previousVersion: '1.1.1',
      files: [
        'Pressay-1.2.1.dmg',
        'Pressay-1.2.1-universal-mac.zip',
        'Pressay-1.2.1-universal-mac.zip.blockmap',
        'latest-mac.yml',
      ].map((name) => ({ name })),
    },
  };
  return {
    root,
    packageDir,
    macOldDir,
    previousWindowsInstaller,
    manifest,
    acceptanceRoot: path.join(root, 'artifacts/releases/1.2.1/acceptance-abc'),
  };
}

test('冻结候选以 manifest 的上一已激活版本为起点，穷尽列出验收与待发布产物', () => {
  const releaseCandidate = fixture();
  const candidate = assembleAcceptanceCandidate({
    ...releaseCandidate,
    macInputDigest: 'c'.repeat(64),
  });
  assert.deepEqual(candidate.platforms, ['backend', 'web', 'macos', 'windows']);
  assert.deepEqual(candidate.previousVersions, { windows: '1.1.0', macos: '1.1.1' });
  assert.equal(candidate.previousHead, 'b'.repeat(40));
  const listed = new Set(candidate.artifacts.map((item) => item.path));
  for (const file of [
    releaseCandidate.manifest.backend.packagePath,
    releaseCandidate.manifest.web.archive,
    releaseCandidate.previousWindowsInstaller,
    ...releaseCandidate.manifest.windows.files.map((item) =>
      path.join(releaseCandidate.packageDir, item.name),
    ),
    ...releaseCandidate.manifest.macos.files.map((item) =>
      path.join(releaseCandidate.packageDir, item.name),
    ),
  ]) {
    assert.ok(
      listed.has(path.relative(releaseCandidate.root, file)),
      `候选漏列 ${path.relative(releaseCandidate.root, file)}`,
    );
  }
  for (const item of candidate.artifacts)
    assert.equal(item.sha256, sha(readFileSync(path.join(releaseCandidate.root, item.path))));
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(releaseCandidate.acceptanceRoot, 'candidate.json'))),
    candidate,
  );

  const windows = JSON.parse(
    readFileSync(path.join(releaseCandidate.root, candidate.platformInputs.windows.manifest)),
  );
  assert.equal(windows.version, '1.1.0');
  assert.equal(windows.updateVersion, '1.2.1');
  assert.equal(windows.updateInstallerSha256, sha('formal Pressay-1.2.1-windows.exe'));
  assert.equal(
    candidate.platformInputs.windows.files.updateInstaller,
    path.relative(
      releaseCandidate.root,
      path.join(releaseCandidate.packageDir, 'Pressay-1.2.1-windows.exe'),
    ),
  );
  assert.equal(
    candidate.platformInputs.windows.files.installer,
    path.relative(releaseCandidate.root, releaseCandidate.previousWindowsInstaller),
  );

  const mac = JSON.parse(
    readFileSync(path.join(releaseCandidate.root, candidate.platformInputs.macos.manifest)),
  );
  const [old, next] = mac.artifacts;
  assert.equal(mac.feedUrl, 'http://127.0.0.1:48219');
  assert.deepEqual(
    [old.lane, old.version, next.lane, next.version],
    ['old', '1.1.1', 'new', '1.2.1'],
  );
  assert.ok(old.dmg && !next.dmg, '首次安装 DMG 只来自 old lane');
  assert.equal(
    next.zip.sha256,
    sha('formal Pressay-1.2.1-universal-mac.zip'),
    'new lane 必须是本轮正式 ZIP',
  );
});

test('上一版本缺失、产物未准备或 old lane 不唯一时拒绝生成', () => {
  const releaseCandidate = fixture();
  assert.throws(
    () =>
      assembleAcceptanceCandidate({
        ...releaseCandidate,
        manifest: {
          ...releaseCandidate.manifest,
          windows: { ...releaseCandidate.manifest.windows, previousVersion: null },
        },
        macInputDigest: 'c'.repeat(64),
      }),
    /上一已激活版本/,
  );
  assert.throws(
    () =>
      assembleAcceptanceCandidate({
        ...releaseCandidate,
        manifest: {
          ...releaseCandidate.manifest,
          macos: { ...releaseCandidate.manifest.macos, preparedAt: null },
        },
        macInputDigest: 'c'.repeat(64),
      }),
    /尚未准备/,
  );
  writeFileSync(path.join(releaseCandidate.macOldDir, 'second.dmg'), 'x');
  assert.throws(
    () => assembleAcceptanceCandidate({ ...releaseCandidate, macInputDigest: 'c'.repeat(64) }),
    /只有一个 \*\.dmg/,
  );
});

test('上一版本 Windows 安装包按版本目录的 .sha256 核对，摘要或文件名不符都拒绝', () => {
  const releaseCandidate = fixture();
  const good = `${sha('official 1.1.0')}  Pressay-1.1.0-windows.exe\n`;
  assertPublishedDigest(releaseCandidate.previousWindowsInstaller, good);
  assert.throws(
    () =>
      assertPublishedDigest(
        releaseCandidate.previousWindowsInstaller,
        `${'0'.repeat(64)}  Pressay-1.1.0-windows.exe`,
      ),
    /摘要与发布记录不符/,
  );
  assert.throws(
    () =>
      assertPublishedDigest(
        releaseCandidate.previousWindowsInstaller,
        `${sha('official 1.1.0')}  other.exe`,
      ),
    /格式不符/,
  );
});

test('不含桌面平台的发布只冻结范围内的后台聚合包与官网归档', () => {
  const releaseCandidate = fixture();
  const acceptanceRoot = path.join(
    releaseCandidate.root,
    'artifacts/releases/backend/acceptance-abc',
  );
  const manifest = {
    ...releaseCandidate.manifest,
    scope: { backend: true, admin: true, web: true, macos: false, windows: false },
  };
  const candidate = assembleServiceCandidate({
    root: releaseCandidate.root,
    manifest,
    acceptanceRoot,
  });
  assert.deepEqual(candidate.platforms, ['backend', 'web']);
  assert.deepEqual(candidate.previousVersions, {});
  assert.deepEqual(
    candidate.artifacts.map((item) => item.path),
    [
      path.relative(releaseCandidate.root, manifest.backend.packagePath),
      path.relative(releaseCandidate.root, manifest.web.archive),
    ],
  );
  for (const item of candidate.artifacts)
    assert.equal(item.sha256, sha(readFileSync(path.join(releaseCandidate.root, item.path))));
  assert.deepEqual(candidate.platformInputs, {
    backend: { archive: candidate.artifacts[0].path },
    web: { archive: candidate.artifacts[1].path },
  });
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(acceptanceRoot, 'candidate.json'))),
    candidate,
  );

  const webOnly = assembleServiceCandidate({
    root: releaseCandidate.root,
    manifest: { ...manifest, scope: { web: true } },
    acceptanceRoot,
  });
  assert.deepEqual(webOnly.platforms, ['web']);
  assert.throws(
    () =>
      assembleServiceCandidate({
        root: releaseCandidate.root,
        manifest: { ...manifest, backend: undefined },
        acceptanceRoot,
      }),
    /尚未准备完全部产物/u,
  );
});

test('Android 在范围内时冻结 APK、校验文件与清单，并核对与 prepare 记录一致', () => {
  const releaseCandidate = fixture();
  const androidPackageDir = path.join(releaseCandidate.root, 'artifacts/mobile/android-release');
  mkdirSync(androidPackageDir, { recursive: true });
  const names = ['Pressay-1.2.0.apk', 'Pressay-1.2.0.apk.sha256', 'latest-android.yml'];
  for (const name of names) writeFileSync(path.join(androidPackageDir, name), `body ${name}`);
  const android = {
    preparedAt: 'now',
    files: names.map((name) => ({ name, sha256: sha(`body ${name}`) })),
  };
  const acceptanceRoot = path.join(releaseCandidate.root, 'artifacts/releases/android/acceptance');
  const manifest = { ...releaseCandidate.manifest, scope: { android: true }, android };
  const candidate = assembleServiceCandidate({
    root: releaseCandidate.root,
    manifest,
    acceptanceRoot,
    androidPackageDir,
  });
  const rel = (name) => path.relative(releaseCandidate.root, path.join(androidPackageDir, name));
  assert.deepEqual(candidate.platforms, ['android']);
  assert.deepEqual(
    candidate.artifacts.map((item) => item.path),
    names.map(rel),
  );
  assert.deepEqual(candidate.platformInputs, {
    android: { files: { apk: rel(names[0]), checksum: rel(names[1]), feed: rel(names[2]) } },
  });

  writeFileSync(path.join(androidPackageDir, names[0]), 'rebuilt');
  assert.throws(
    () =>
      assembleServiceCandidate({
        root: releaseCandidate.root,
        manifest,
        acceptanceRoot,
        androidPackageDir,
      }),
    /与 prepare 记录不符/u,
  );
  assert.throws(
    () =>
      assembleServiceCandidate({
        root: releaseCandidate.root,
        manifest: { ...manifest, android: { files: android.files } },
        acceptanceRoot,
        androidPackageDir,
      }),
    /尚未准备完 Android/u,
  );
});

test('桌面候选缺签名环境时在下载与构建前立即失败，并指向正式入口', () => {
  const complete = Object.fromEntries(ACCEPTANCE_SIGNING_INPUTS.map((name) => [name, 'x']));
  assert.doesNotThrow(() => assertAcceptanceSigningInputs({ macos: true }, complete));
  assert.throws(
    () =>
      assertAcceptanceSigningInputs(
        { macos: true, windows: true },
        { ...complete, APPLE_TEAM_ID: ' ' },
      ),
    /APPLE_TEAM_ID.*pressay:acceptance:candidate/u,
  );
  // Service-only candidates neither sign nor build desktop packages.
  assert.doesNotThrow(() => assertAcceptanceSigningInputs({ backend: true, web: true }, {}));
});

test('冻结候选有正式产品命令入口，指向本脚本', () => {
  const manifest = JSON.parse(
    readFileSync(path.join(import.meta.dirname, '../../../package.json'), 'utf8'),
  );
  assert.equal(
    manifest.scripts['pressay:acceptance:candidate'],
    'node ./scripts/runtime/product-command.mjs acceptance:candidate',
  );
  assert.equal(
    manifest.scripts['acceptance:candidate'],
    'node scripts/runtime/run-local.mjs --script acceptance:candidate',
  );
  assert.equal(
    manifest.dfLocalScripts['acceptance:candidate'],
    'node scripts/distribution/transaction/acceptance-candidate.mjs',
  );
});

for (const platforms of [
  ['macos'],
  ['windows'],
  ['macos', 'windows'],
  ['backend', 'macos'],
  ['backend', 'windows'],
]) {
  test(`仅发布 ${platforms.join('、')} 时只读取选中平台和官网产物，缺少选中平台则拒绝`, () => {
    const input = fixture();
    const scope = { web: true, ...Object.fromEntries(platforms.map((p) => [p, true])) };
    for (const key of ['backend', 'windows', 'macos']) {
      if (!scope[key])
        Object.defineProperty(input.manifest, key, {
          get() {
            throw new Error('Unexpected ' + key);
          },
        });
    }
    input.manifest.scope = scope;
    if (!scope.macos) {
      input.macOldDir = undefined;
      vi.stubEnv('DF_PRESSAY_MAC_SIGNING_IDENTITY', '');
    }
    if (!scope.windows) {
      input.previousWindowsInstaller = undefined;
      vi.stubEnv('DF_PRESSAY_WINDOWS_SIGNER_THUMBPRINT', '');
    }
    const candidate = assembleAcceptanceCandidate({ ...input, macInputDigest: 'c'.repeat(64) });
    assert.deepEqual(candidate.platforms.sort(), ['web', ...platforms].sort());
    assert.deepEqual(Object.keys(candidate.platformInputs).sort(), candidate.platforms);
    assert.deepEqual(
      Object.keys(candidate.previousVersions).sort(),
      platforms.filter((p) => p !== 'backend').sort(),
    );
    const desktop = scope.windows ? 'windows' : 'macos';
    input.manifest[desktop].preparedAt = null;
    assert.throws(() => assembleAcceptanceCandidate(input), /尚未准备/);
  });
}
test('单桌面签名检查不依赖未选平台的凭据', () => {
  assert.doesNotThrow(() =>
    assertAcceptanceSigningInputs({ windows: true }, { DF_PRESSAY_WINDOWS_SIGNER_THUMBPRINT: 'x' }),
  );
  assert.doesNotThrow(() =>
    assertAcceptanceSigningInputs(
      { macos: true },
      { APPLE_TEAM_ID: 'x', DF_PRESSAY_MAC_SIGNING_IDENTITY: 'x' },
    ),
  );
  assert.throws(() => assertAcceptanceSigningInputs({ windows: true }, {}), /WINDOWS_SIGNER/);
});

test('服务与桌面按各自目录定位冻结清单，刷新官网时隔离旧证据', () => {
  const root = path.resolve('sample');
  const file = path.join(root, 'web', 'run', 'manifest.json');
  const manifest = { head: '123456789abc', version: '1.0.0', scope: { web: true } };
  assert.equal(
    acceptanceCandidatePath(root, file, manifest),
    path.join(root, 'web', 'acceptance-123456789', 'candidate.json'),
  );
  assert.equal(
    acceptanceCandidatePath(root, file, {
      ...manifest,
      scope: { macos: true },
      refreshFrom: {},
      web: { sha256: 'abcdef12345678' },
    }),
    path.join(root, 'artifacts/releases/1.0.0/acceptance-123456789-abcdef123456/candidate.json'),
  );
});
