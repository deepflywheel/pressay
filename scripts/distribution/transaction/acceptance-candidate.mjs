#!/usr/bin/env node
import {
  macSigningIdentity,
  signingInput,
} from '../../toolchain/scripts/store-release/signing-inputs.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Final product acceptance frozen candidate: Build from the release manifest
 * `pressay:verify:release` The candidate JSON that was read. The previous version is taken from the manifest, which records the activated version:
 * Official installation package for the public version of Windows, checked against `.sha256` to ensure that the same directory cannot be overwritten;
 * The 'old lane' on macOS refers to upgrade test builds marked as the previous version, with updated sources pointing to the local machine. The 'new lane' represents the official ZIP and feed for this round.
 */
const SIGNER = 'Beijing Deep Flywheel Technology Development Co., Ltd.';
const MAC_FEED_URL = 'http://127.0.0.1:48219';
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** The `<installer>.sha256` in the version directory is a single line of `<digest>  <filename>`; any discrepancies in the summary or file name will be rejected. */
export function assertPublishedDigest(file, digestText) {
  const match = /^([a-f0-9]{64})\s+(\S+)\s*$/u.exec(String(digestText).trim());
  if (!match || match[2] !== path.basename(file))
    throw new Error(`上一版本摘要记录格式不符：${path.basename(file)}`);
  if (sha256(file) !== match[1])
    throw new Error(`上一版本安装包摘要与发布记录不符：${path.basename(file)}`);
}

/**
 * Signing inputs the desktop candidate needs: the macOS old lane is signed and checked against the
 * team, and the Windows manifest records the release signer. They come from the release signing
 * environment that the `acceptance:candidate` product command receives; running this file directly
 * would otherwise fail only after minutes of downloading and building.
 */
export const ACCEPTANCE_SIGNING_INPUTS = Object.freeze([
  'APPLE_TEAM_ID',
  'DF_PRESSAY_MAC_SIGNING_IDENTITY',
  'DF_PRESSAY_WINDOWS_SIGNER_THUMBPRINT',
]);

export function assertAcceptanceSigningInputs(scope, environment = process.env) {
  if (!scope?.macos && !scope?.windows) return;
  const missing = ACCEPTANCE_SIGNING_INPUTS.filter(
    (name) =>
      (name === 'DF_PRESSAY_WINDOWS_SIGNER_THUMBPRINT' ? scope.windows : scope.macos) &&
      !environment[name]?.trim(),
  );
  if (missing.length)
    throw new Error(
      `缺少发布签名环境 ${missing.join('、')}：请用产品命令 pressay:acceptance:candidate 生成冻结候选，` +
        '由发布入口注入签名环境，不要直接执行 acceptance-candidate.mjs',
    );
}

/**
 * Android ships the website APK, its SHA-256 file and the feed. There is no install/upgrade lane:
 * the frozen candidate binds the three prepared files, and `pressay:verify:release` runs apksigner
 * and aapt2 against the APK. Returns null when Android is out of scope.
 */
export function androidCandidateInputs(m, androidPackageDir) {
  if (!m.scope?.android) return null;
  if (!m.android?.preparedAt || !m.android.files?.length || !androidPackageDir)
    throw new Error('prepare 尚未准备完 Android 发布件');
  const roles = {};
  for (const item of m.android.files) {
    const role = item.name.endsWith('.apk')
      ? 'apk'
      : item.name.endsWith('.apk.sha256')
        ? 'checksum'
        : item.name === 'latest-android.yml'
          ? 'feed'
          : null;
    if (!role || roles[role]) throw new Error(`Android 发布件无法识别或重复：${item.name}`);
    const file = path.join(androidPackageDir, item.name);
    if (!existsSync(file) || sha256(file) !== item.sha256)
      throw new Error(`Android 发布件与 prepare 记录不符：${item.name}`);
    roles[role] = file;
  }
  if (!roles.apk || !roles.checksum || !roles.feed) throw new Error('Android 发布件不全');
  return roles;
}

function onlyFile(directory, suffix) {
  const found = readdirSync(directory).filter(
    (name) => name.endsWith(suffix) && !name.startsWith('.'),
  );
  if (found.length !== 1)
    throw new Error(`${directory} 需要且只有一个 *${suffix}，实际：${found.join(', ') || '无'}`);
  return path.join(directory, found[0]);
}

/**
 * Only file assembly and verification, no networking or building: The caller should prepare the previous version of the Windows installation package and the macOS old lane directory.
 * Return the candidate object and write it into `<acceptanceRoot>/candidate.json`.
 */
export function assembleAcceptanceCandidate({
  root,
  manifest: m,
  packageDir,
  acceptanceRoot,
  previousWindowsInstaller,
  macOldDir,
  macInputDigest,
  androidPackageDir,
}) {
  const scope = m.scope;
  if (
    !scope?.web ||
    !m.web?.archive ||
    (scope.backend && !m.backend?.packagePath) ||
    (!scope.macos && !scope.windows)
  )
    throw new Error('prepare 尚未准备完全部产物');
  const previous = {};
  for (const key of ['macos', 'windows']) {
    if (!scope[key]) continue;
    if (!m[key]?.preparedAt || !m[key].files?.length) throw new Error('prepare 尚未准备完全部产物');
    if (!m[key].previousVersion)
      throw new Error('manifest 缺少上一已激活版本，首次发布的平台不能生成升级候选');
    previous[key] = m[key].previousVersion;
  }
  const rel = (file) => path.relative(root, file);
  const android = androidCandidateInputs(m, androidPackageDir);
  const files = [];
  const platformInputs = {};
  if (scope.backend) {
    files.push(m.backend.packagePath);
    platformInputs.backend = { archive: rel(m.backend.packagePath) };
  }
  files.push(m.web.archive);
  platformInputs.web = { archive: rel(m.web.archive) };
  if (scope.windows) {
    const winFile = (name) => path.join(packageDir, name);
    const update = {
      installer: winFile(m.windows.installer),
      metadata: winFile('latest.yml'),
      blockmap: winFile(`${m.windows.installer}.blockmap`),
    };
    mkdirSync(path.join(acceptanceRoot, 'windows'), { recursive: true });
    const windowsManifest = path.join(acceptanceRoot, 'windows', 'windows-package-manifest.json');
    writeFileSync(
      windowsManifest,
      `${JSON.stringify(
        {
          schemaVersion: 4,
          version: previous.windows,
          updateVersion: m.version,
          signingMode: 'official',
          certificateThumbprint: signingInput('DF_PRESSAY_WINDOWS_SIGNER_THUMBPRINT'),
          certificateSubjectName: SIGNER,
          updateInstallerSha256: sha256(update.installer),
          updateMetadataSha256: sha256(update.metadata),
          updateBlockmapSha256: sha256(update.blockmap),
        },
        null,
        2,
      )}\n`,
    );

    files.push(
      ...m.windows.files.map((f) => winFile(f.name)),
      previousWindowsInstaller,
      windowsManifest,
      update.installer,
      update.metadata,
      update.blockmap,
    );
    platformInputs.windows = {
      manifest: rel(windowsManifest),
      files: {
        installer: rel(previousWindowsInstaller),
        updateInstaller: rel(update.installer),
        updateMetadata: rel(update.metadata),
        updateBlockmap: rel(update.blockmap),
      },
    };
  }
  if (scope.macos) {
    const macRoot = path.join(acceptanceRoot, 'mac');
    const macFormal = m.macos.files.map((f) => path.join(packageDir, f.name));
    const formalZip = macFormal.find((f) => f.endsWith('.zip'));
    mkdirSync(path.join(macRoot, 'new'), { recursive: true });
    mkdirSync(path.join(macRoot, 'old'), { recursive: true });
    const newZip = path.join(macRoot, 'new', path.basename(formalZip));
    const newFeed = path.join(macRoot, 'new', 'latest-mac.yml');
    copyFileSync(formalZip, newZip);
    copyFileSync(path.join(packageDir, 'latest-mac.yml'), newFeed);
    const old = {
      zip: onlyFile(macOldDir, '.zip'),
      dmg: onlyFile(macOldDir, '.dmg'),
      metadata: path.join(macOldDir, 'latest-mac.yml'),
    };
    for (const [key, file] of Object.entries(old)) {
      const target = path.join(macRoot, 'old', path.basename(file));
      if (path.resolve(file) !== path.resolve(target)) copyFileSync(file, target);
      old[key] = target;
    }
    const proof = (file) => ({
      path: path.relative(macRoot, file),
      sha256: sha256(file),
      bytes: statSync(file).size,
    });
    const macManifest = path.join(macRoot, 'build-manifest.json');
    writeFileSync(
      macManifest,
      `${JSON.stringify(
        {
          schemaVersion: 2,
          generatedAt: new Date().toISOString(),
          sourceInputSha256: macInputDigest,
          signingIdentity: macSigningIdentity(),
          feedUrl: MAC_FEED_URL,
          artifacts: [
            {
              lane: 'old',
              version: previous.macos,
              zip: proof(old.zip),
              metadata: proof(old.metadata),
              dmg: proof(old.dmg),
            },
            { lane: 'new', version: m.version, zip: proof(newZip), metadata: proof(newFeed) },
          ],
        },
        null,
        2,
      )}\n`,
    );

    files.push(...macFormal, macManifest, old.zip, old.dmg, old.metadata, newZip, newFeed);
    platformInputs.macos = { manifest: rel(macManifest) };
  }
  if (android) {
    files.push(android.apk, android.checksum, android.feed);
    platformInputs.android = {
      files: Object.fromEntries(Object.entries(android).map(([k, v]) => [k, rel(v)])),
    };
  }
  const seen = new Set();
  const artifacts = files
    .filter((file) => {
      const real = realpathSync(file);
      if (seen.has(real)) return false;
      seen.add(real);
      return true;
    })
    .map((file) => ({ path: rel(file), sha256: sha256(file) }));
  const candidate = {
    product: 'pressay',
    head: m.head,
    previousHead: m.previousHead,
    version: m.version,
    platforms: ['backend', 'web', 'macos', 'windows', 'android'].filter((p) => scope[p]),
    previousVersions: previous,
    artifacts,
    platformInputs,
  };
  writeFileSync(
    path.join(acceptanceRoot, 'candidate.json'),
    `${JSON.stringify(candidate, null, 2)}\n`,
  );
  return candidate;
}

/**
 * Release without desktop platforms (only backend, only website): No installation or upgrade required, only the backend aggregation package and website archives are frozen.
 * Return the candidate object and write it into `<acceptanceRoot>/candidate.json`.
 */
export function assembleServiceCandidate({ root, manifest: m, acceptanceRoot, androidPackageDir }) {
  const archives = [
    ['backend', m.backend?.packagePath],
    ['web', m.web?.archive],
  ].filter(([platform]) => m.scope?.[platform]);
  if (archives.some(([, file]) => !file)) throw new Error('prepare 尚未准备完全部产物');
  const android = androidCandidateInputs(m, androidPackageDir);
  if (!archives.length && !android) throw new Error('prepare 尚未准备完全部产物');
  const rel = (file) => path.relative(root, file);
  const androidFiles = android ? [android.apk, android.checksum, android.feed] : [];
  const candidate = {
    product: 'pressay',
    head: m.head,
    previousHead: m.previousHead,
    version: m.version,
    platforms: [...archives.map(([platform]) => platform), ...(android ? ['android'] : [])],
    previousVersions: {},
    artifacts: [...archives.map(([, file]) => file), ...androidFiles].map((file) => ({
      path: rel(file),
      sha256: sha256(file),
    })),
    platformInputs: {
      ...Object.fromEntries(archives.map(([platform, file]) => [platform, { archive: rel(file) }])),
      ...(android
        ? {
            android: {
              files: Object.fromEntries(Object.entries(android).map(([k, v]) => [k, rel(v)])),
            },
          }
        : {}),
    },
  };
  mkdirSync(acceptanceRoot, { recursive: true });
  writeFileSync(
    path.join(acceptanceRoot, 'candidate.json'),
    `${JSON.stringify(candidate, null, 2)}\n`,
  );
  return candidate;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    ...options,
    env: { ...process.env, ...options.env },
  });
  if (result.status !== 0) throw new Error(`命令失败：${command} ${args.join(' ')}`);
}

/** The upgrade test build must be output to the standard update-smoke root directory. A deeper output path will cause the universal merge to report that the pattern is too long. */
function buildMacOldLane(productRoot, outputRoot, version) {
  const appRoot = path.join(productRoot, 'apps/desktop');
  rmSync(outputRoot, { recursive: true, force: true });
  mkdirSync(path.join(outputRoot, '.tmp'), { recursive: true });
  run('pnpm', ['run', 'locales:release'], { cwd: appRoot });
  run('node', ['../../scripts/distribution/signing/unlock-signing-keychain.mjs'], { cwd: appRoot });
  run('pnpm', ['run', 'clean:dist'], { cwd: appRoot });
  run('pnpm', ['run', 'build:native'], { cwd: appRoot });
  run('pnpm', ['exec', 'vite', 'build', '--mode', 'update-smoke'], { cwd: appRoot });
  run('node', ['./scripts/verify-production-profile-artifact.mjs', '--update-smoke'], {
    cwd: appRoot,
  });
  run(
    'node',
    [
      'node_modules/electron-builder/out/cli/cli.js',
      '--config',
      'electron-builder.update-smoke.mjs',
      '--mac',
      '--universal',
      '--publish',
      'never',
    ],
    {
      cwd: appRoot,
      env: {
        TMPDIR: path.join(outputRoot, '.tmp'),
        PRESSAY_UPDATE_SMOKE_VERSION: version,
        PRESSAY_UPDATE_SMOKE_OUTPUT: outputRoot,
        PRESSAY_UPDATE_SMOKE_LANE: 'old',
      },
    },
  );
}

async function main(manifestArg) {
  if (!manifestArg) throw new Error('用法：pnpm run pressay:acceptance:candidate <manifest.json>');
  const { gitRoot, productRoot, readJSON } = await import('./state.mjs');
  const { clientTargets } = await import('../publish-release.mjs');
  const m = readJSON(path.resolve(manifestArg));
  const acceptanceDirectory = `acceptance-${m.head.slice(0, 9)}${m.refreshFrom ? '-' + m.web.sha256.slice(0, 12) : ''}`;
  assertAcceptanceSigningInputs(m.scope);
  const next = (out) => `下一步：pnpm run pressay:verify:release -- --candidate ${out}\n`;
  if (!m.scope?.macos && !m.scope?.windows) {
    // No desktop version released, manifest is not in the version directory: acceptance input and manifest candidate directory are side by side.
    const acceptanceRoot = path.join(
      path.dirname(path.dirname(path.resolve(manifestArg))),
      acceptanceDirectory,
    );
    const candidate = assembleServiceCandidate({
      root: gitRoot,
      manifest: m,
      acceptanceRoot,
      androidPackageDir: clientTargets.android.packageDir,
    });
    const out = path.join(acceptanceRoot, 'candidate.json');
    process.stdout.write(
      `冻结候选：${path.relative(gitRoot, out)}（${candidate.platforms.join('、')}，${candidate.artifacts.length} 个产物）\n${next(out)}`,
    );
    return;
  }
  const acceptanceRoot = path.join(gitRoot, 'artifacts/releases', m.version, acceptanceDirectory);
  let previousWindowsInstaller, macOldDir, macInputDigest;
  if (m.scope.windows) {
    const previousVersion = m.windows?.previousVersion;
    if (!previousVersion) throw new Error('manifest 缺少 Windows 上一已激活版本');
    const installerName = `Pressay-${previousVersion}-windows.exe`;
    previousWindowsInstaller = path.join(acceptanceRoot, 'windows', installerName);
    mkdirSync(path.dirname(previousWindowsInstaller), { recursive: true });
    const base = `${clientTargets.windows.publicRoot}/${previousVersion}`;
    if (!existsSync(previousWindowsInstaller))
      run('curl', [
        '-fsSL',
        '--retry',
        '3',
        '-o',
        previousWindowsInstaller,
        `${base}/${installerName}`,
      ]);
    const digest = await fetch(`${base}/${installerName}.sha256`).then((r) => {
      if (!r.ok) throw new Error(`读取上一版本摘要失败：${r.status}`);
      return r.text();
    });
    assertPublishedDigest(previousWindowsInstaller, digest);
  }
  if (m.scope.macos) {
    const { currentMacUpdateInputDigest, macUpdateSmokeRoot } =
      await import('../../../apps/desktop/scripts/mac-package/mac-update-provenance.mjs');
    macOldDir = path.join(macUpdateSmokeRoot, 'old');
    if (!m.macos?.previousVersion) throw new Error('manifest 缺少 macOS 上一已激活版本');
    buildMacOldLane(productRoot, macOldDir, m.macos.previousVersion);
    macInputDigest = currentMacUpdateInputDigest();
  }
  const candidate = assembleAcceptanceCandidate({
    root: gitRoot,
    manifest: m,
    packageDir: (m.scope.macos ? clientTargets.macos : clientTargets.windows).packageDir,
    acceptanceRoot,
    previousWindowsInstaller,
    macOldDir,
    macInputDigest,
    androidPackageDir: clientTargets.android.packageDir,
  });
  const out = path.join(acceptanceRoot, 'candidate.json');
  process.stdout.write(
    `冻结候选：${path.relative(gitRoot, out)}（${candidate.artifacts.length} 个产物）\n${next(out)}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  await main(process.argv[2]);
