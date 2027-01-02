#!/usr/bin/env node
import { readFileSync, statSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import semver from 'semver';
import YAML from 'yaml';
import { verifyMacosSignatures } from '../../apps/desktop/scripts/mac-package/verify-macos-signatures.mjs';
import { macPackageArtifacts } from '../../apps/desktop/scripts/mac-package/mac-package-output.mjs';
import { assertWindowsReleaseReceipt } from '../../apps/desktop/scripts/windows-package/windows-package-provenance.mjs';
import { resolveAndroidSigning } from '../../apps/mobile/scripts/store/android-signing.mjs';
import {
  androidReleaseDir,
  readAndroidVersion,
  validateAndroidFeed,
} from '../../apps/mobile/scripts/store/release-android.mjs';
import {
  clientPlatforms,
  desktopPlatforms,
  fileDigest,
  gitRoot,
  productRoot,
  loadManifest,
  save,
  transition,
  validateCandidate,
} from './transaction/state.mjs';
import { registration, run } from './transaction/io.mjs';
import { createReleaseStore, releaseStoreConfig, sha256Hex } from './transaction/release-store.mjs';
import { releaseObjectHeaders } from './release-objects.mjs';

const packageDir = path.join(gitRoot, 'artifacts/desktop/package');
// The S3 keys correspond one-to-one with CloudFront public paths: Desktop is in releases/desktop/<platform>, and Android is in releases/android.
// Stable downloads are located in downloads/.
let activeStore = null;
const store = () => (activeStore ??= createReleaseStore(releaseStoreConfig(registration)));
/** Test injection into memory storage, not reaching AWS. */
export function __setReleaseStoreForTests(fake) {
  activeStore = fake;
}
const hash512 = (file) => createHash('sha512').update(readFileSync(file)).digest('base64');
const describe = (dir, names) =>
  names.map((name) => ({
    name,
    sha256: fileDigest(path.join(dir, name)),
    size: statSync(path.join(dir, name)).size,
  }));

export function validateMacFeed(dir, version) {
  const feed = YAML.parse(readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8'));
  const { dmg, zip } = macPackageArtifacts(version);
  if (
    feed.version !== version ||
    feed.path !== zip ||
    feed.sha512 !== hash512(path.join(dir, zip))
  ) {
    throw new Error('macOS 更新清单版本、ZIP 或摘要不匹配');
  }
  if (feed.files?.length !== 2) throw new Error('macOS 更新清单必须穷尽 DMG 与 ZIP');
  for (const name of [dmg, zip]) {
    const item = feed.files.find((f) => f.url === name);
    const file = path.join(dir, name);
    if (item?.sha512 !== hash512(file) || item?.size !== statSync(file).size)
      throw new Error(`更新清单文件不匹配：${name}`);
  }
  const names = [dmg, zip, `${zip}.blockmap`, 'latest-mac.yml'].filter((n) =>
    existsSync(path.join(dir, n)),
  );
  return { installer: dmg, payload: zip, files: describe(dir, names) };
}

export function validateWindowsFeed(dir, version) {
  const installer = `Pressay-${version}-windows.exe`;
  const checksum = `${installer}.sha256`;
  const names = [installer, `${installer}.blockmap`, checksum, 'latest.yml'];
  for (const name of names)
    if (!existsSync(path.join(dir, name))) throw new Error(`缺少 Windows 发布件：${name}`);
  const feed = YAML.parse(readFileSync(path.join(dir, 'latest.yml'), 'utf8'));
  const file = path.join(dir, installer);
  if (feed.version !== version || feed.path !== installer || feed.sha512 !== hash512(file)) {
    throw new Error('Windows 更新清单版本、安装器或摘要不匹配');
  }
  // The Universal NSIS has only one installer; the additional entries indicate that the list contains components from other builds.
  const [item] = feed.files ?? [];
  if (
    feed.files?.length !== 1 ||
    item.url !== installer ||
    item.sha512 !== feed.sha512 ||
    item.size !== statSync(file).size
  ) {
    throw new Error('Windows 更新清单必须且只能描述 Universal 安装器');
  }
  if (
    readFileSync(path.join(dir, checksum), 'utf8').trim() !== `${fileDigest(file)}  ${installer}`
  ) {
    throw new Error('Windows 安装器 SHA-256 校验文件不匹配');
  }
  return { installer, payload: installer, files: describe(dir, names) };
}

/** When the scope includes Android, the versionName in build.gradle must be equal to the current product version. */
export function assertAndroidCandidateVersion(version, gradleVersion = readAndroidVersion()) {
  if (gradleVersion.versionName !== version) {
    throw new Error(
      `Android versionName ${gradleVersion.versionName} 必须等于本轮产品版本 ${version}`,
    );
  }
}

/** Platform differences only exist in building, product determination, file name, and storage root; the same path is used for uploading, public network verification, and activation. */
export const desktopTargets = {
  macos: {
    label: 'macOS',
    feed: 'latest-mac.yml',
    stable: 'Pressay-latest.dmg',
    packageDir,
    storeRoot: 'releases/desktop/macos',
    publicRoot: 'https://pressay.ai/releases/desktop/macos',
    // Pre-check (release-transaction/preflight.mjs) executes the same set of commands asynchronously, with credential criteria applied only once.
    preflightCommands: [
      ['node', ['scripts/distribution/signing/unlock-signing-keychain.mjs']],
      [
        'node',
        ['scripts/distribution/signing/with-apple-api-credentials.mjs', 'notarization', 'true'],
      ],
    ],
    preflight() {
      for (const [command, args] of this.preflightCommands)
        run(command, args, { cwd: productRoot });
    },
    build: () => run('pnpm', ['run', 'package:mac'], { cwd: productRoot }),
    collect(version) {
      const artifacts = validateMacFeed(packageDir, version);
      verifyMacosSignatures({
        appPath: path.join(packageDir, 'mac-universal/Pressay.app'),
        dmgPath: path.join(packageDir, artifacts.installer),
      });
      return artifacts;
    },
  },
  windows: {
    label: 'Windows',
    feed: 'latest.yml',
    stable: 'Pressay-latest.exe',
    packageDir,
    storeRoot: 'releases/desktop/windows',
    publicRoot: 'https://pressay.ai/releases/desktop/windows',
    preflightCommands: [
      ['node', ['apps/desktop/scripts/windows-package/windows-signing-preflight.mjs']],
    ],
    preflight() {
      for (const [command, args] of this.preflightCommands)
        run(command, args, { cwd: productRoot });
    },
    // package:win performs construction, signature, verification, and source determination on the executor. It retrieves the result after the host runs the installation probe; if it fails, no retrieval receipt is generated.
    build: () => run('pnpm', ['run', 'package:win'], { cwd: productRoot }),
    collect(version, head) {
      // The source is determined by the executor; the host verifies that the retrieved item is indeed the determined one, and it comes from the candidate HEAD.
      assertWindowsReleaseReceipt({ head });
      return validateWindowsFeed(packageDir, version);
    },
  },
};

/** The Android website APK is shared for upload, verification, and activation on both mobile and desktop platforms; the initial release did not include an activated inventory. */
export const clientTargets = {
  ...desktopTargets,
  android: {
    label: 'Android',
    feed: 'latest-android.yml',
    stable: 'Pressay-latest.apk',
    packageDir: androidReleaseDir,
    storeRoot: 'releases/android',
    publicRoot: 'https://pressay.ai/releases/android',
    firstReleaseAllowed: true,
    preflight: () => {
      resolveAndroidSigning();
    },
    build: () =>
      run('pnpm', ['--filter', '@pressay/mobile', 'run', 'android:apk'], { cwd: productRoot }),
    collect(version) {
      assertAndroidCandidateVersion(version);
      return validateAndroidFeed(androidReleaseDir, version);
    },
  },
};

/** Read all active feeds. Only Android may legitimately lack a feed before the first release. */
export function readActivatedVersions() {
  return Object.fromEntries(
    clientPlatforms.map((platform) => {
      const { storeRoot, feed, firstReleaseAllowed, label } = clientTargets[platform];
      const body = store().read(`${storeRoot}/${feed}`);
      if (body === null && firstReleaseAllowed) return [platform, null];
      const version = body === null ? null : YAML.parse(String(body))?.version;
      if (typeof version !== 'string' || !semver.valid(version))
        throw new Error(`无法读取 ${label} 已激活版本`);
      return [platform, version];
    }),
  );
}

export function readClientClaims(version) {
  return Object.fromEntries(
    clientPlatforms.map((platform) => {
      const { storeRoot, feed } = clientTargets[platform];
      const body = store().read(`${storeRoot}/${feed}`);
      const activated = body === null ? '' : String(YAML.parse(String(body))?.version ?? '').trim();
      return [platform, { activated, owner: versionOwner(storeRoot, version) }];
    }),
  );
}

/** Version directory ownership: Candidate-head written before the product; if there is a product but no ownership record, it is read as unowned, and reuse is also prohibited. */
/**
 * The desktop version production clients currently report: the activated feed of the platform
 * that runs the production probes. Probes identify as this version instead of trusting a value
 * typed into the environment, so they exercise exactly what live users send.
 */
export function liveDesktopVersion(platform = process.platform === 'win32' ? 'windows' : 'macos') {
  const target = desktopTargets[platform];
  if (!target) throw new Error(`未知桌面平台：${String(platform)}`);
  const body = store().read(`${target.storeRoot}/${target.feed}`);
  const version = body === null ? '' : String(YAML.parse(String(body))?.version ?? '').trim();
  if (!/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/u.test(version))
    throw new Error(`${target.label} 现网更新清单没有可用的已激活版本：${version || '缺失'}`);
  return version;
}

function versionOwner(storeRoot, version) {
  const head = store().read(`${storeRoot}/${version}/candidate-head`);
  if (head !== null) return String(head).trim();
  return store().any(`${storeRoot}/${version}/`) ? 'unowned' : null;
}

// A staged desktop release may include changes to release checks and the Android build number.
// Compare committed inputs, never the working tree. Missing history must fail closed.
function sameDesktopSource(owner, head) {
  if (!/^[a-f0-9]{40}$/u.test(owner) || !/^[a-f0-9]{40}$/u.test(head)) return false;
  if (owner === head) return true;
  try {
    run('git', ['merge-base', '--is-ancestor', owner, head], { capture: true });
    run(
      'git',
      [
        'diff',
        '--quiet',
        '--no-ext-diff',
        '--ignore-submodules=none',
        owner,
        head,
        '--',
        '.',
        ':(exclude)apps/mobile/android/app/build.gradle',
        ':(exclude)scripts/distribution/publish-release.mjs',
        ':(exclude)scripts/distribution/transaction/desktop.test.mjs',
        ':(exclude)scripts/distribution/transaction/preflight.mjs',
      ],
      { capture: true },
    );
    return true;
  } catch {
    return false;
  }
}

/** Only the already active desktop peer can share this version. */
export function assertClientVersions(
  version,
  head,
  claims,
  scope = { macos: true, windows: true },
) {
  const desktop = desktopPlatforms.some((platform) => scope[platform]);
  for (const platform of clientPlatforms) {
    if (desktopPlatforms.includes(platform) ? !desktop : !scope[platform]) continue;
    const { label, firstReleaseAllowed } = clientTargets[platform];
    const { activated, owner } = claims[platform] ?? {};
    if (desktopPlatforms.includes(platform) && !scope[platform] && activated === version) {
      if (!sameDesktopSource(owner, head))
        throw new Error(`${label} ${version} 无法确认与本轮桌面源码一致，禁止同版补发`);
      continue;
    }
    if (owner && owner !== head)
      throw new Error(`${label} ${version} 已由其他候选准备，版本号不得复用`);
    if (!activated && firstReleaseAllowed) continue;
    if (!semver.valid(activated)) throw new Error(`无法读取 ${label} 已激活版本`);
    const line = desktopPlatforms.includes(platform) ? '；桌面共用一条版本线' : '';
    if (!semver.gt(version, activated))
      throw new Error(`候选版本 ${version} 必须高于 ${label} 已激活的 ${activated}${line}`);
  }
}

const feedDigest = (body) => (body === null ? null : sha256Hex(body));

/** The platforms within the pre-recovery verification scope still have the appearance of preparation; the platforms for the first release must still have no feeds. */
export function assertPreviousFeeds(m) {
  for (const platform of clientPlatforms.filter((p) => m.scope[p])) {
    const { storeRoot, feed, label } = clientTargets[platform];
    const current = feedDigest(store().read(`${storeRoot}/${feed}`));
    if (current !== (m[platform].previousFeedSha256 ?? null))
      throw new Error(`${label} feed 已偏离准备时的状态，禁止自动恢复`);
  }
}

export function projectedClientVersions(m, live = readActivatedVersions()) {
  return Object.fromEntries(
    clientPlatforms.map((platform) => [platform, m.scope[platform] ? m.version : live[platform]]),
  );
}

function staleProjection(m) {
  const live = readActivatedVersions();
  const expected = m.state === 'clients_activated' ? live : projectedClientVersions(m, live);
  const check = (actual, target) => {
    const platform = clientPlatforms.find((p) => actual?.[p] !== target[p]);
    return (
      platform && {
        label: clientTargets[platform].label,
        current: target[platform],
        frozen: actual?.[platform],
      }
    );
  };
  return (
    check(m.web.versions, expected) ||
    (m.scope.backend &&
      ['local_verified', 'artifacts_ready'].includes(m.state) &&
      check(m.backend.websiteVersions, live))
  );
}

/** Under the product lock, check every scoped feed before the first write and every other platform's live version as well. */
export function assertWebsiteProjection(m) {
  if (['artifacts_ready', 'production_verified'].includes(m.state)) assertPreviousFeeds(m);
  const stale = staleProjection(m);
  if (stale) {
    const hint =
      m.state === 'artifacts_ready'
        ? '；用 init --refresh-from <旧清单> 在新目录重新准备并验收'
        : '';
    throw new Error(
      `${stale.label} 应展示 ${stale.current}，候选官网投影的 ${stale.frozen} 已过期${hint}`,
    );
  }
}

/** A stale projection gets a new transaction. Never edit the frozen archive or reuse its acceptance receipt. */
export function reusePreparedClients(m, previous) {
  if (
    !['local_verified', 'artifacts_ready'].includes(previous.state) ||
    !previous.web ||
    previous.ecs ||
    previous.site ||
    previous.production_verified_at ||
    previous.head !== m.head ||
    previous.version !== m.version ||
    previous.deploymentFingerprint !== m.deploymentFingerprint ||
    JSON.stringify(previous.rehearse) !== JSON.stringify(m.rehearse) ||
    Object.keys(m.scope).some((key) => previous.scope[key] !== m.scope[key])
  )
    throw new Error('只可从尚未切换的同一候选、范围和环境重新准备官网');
  assertPreviousFeeds(previous);
  if (!staleProjection(previous)) throw new Error('官网投影未过期，请沿用原事务');
  for (const platform of clientPlatforms.filter((p) => m.scope[p])) {
    const client = previous[platform];
    if (!client?.preparedAt || client.head !== m.head || client.activatedAt)
      throw new Error(`${platform} 必须已准备且尚未激活`);
    m[platform] = client;
  }
  // Reuse paid work only when both the receipt and any semantic review still match. Waivers are per transaction.
  for (const name of [
    'fullRegression',
    'contentRegression',
    'onboardingRegression',
    'segmentedNameRegression',
  ]) {
    const receipt = previous[name];
    if (!receipt?.passedAt || receipt.waived) continue;
    if (
      receipt.head !== m.head ||
      fileDigest(receipt.path) !== receipt.sha256 ||
      (receipt.review && fileDigest(receipt.review.path) !== receipt.review.sha256)
    )
      throw new Error(`${name} 回执已改变或不属于候选 HEAD`);
    m[name] = receipt;
  }
}

function verifyRemote(m, platform) {
  const base = `${clientTargets[platform].storeRoot}/${m.version}`;
  for (const f of m[platform].files) store().verify(`${base}/${f.name}`, f.sha256);
}

/** Public network address takes the publicOrigin of registration: Before switching DNS, it can point to a test domain name for distribution. After switching, it becomes https://pressay.ai. */
const publicUrl = (pathname) => `${releaseStoreConfig(registration).publicOrigin}${pathname}`;

function publicDigest(url) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pressay-public-'));
  try {
    const file = path.join(dir, 'body');
    run('curl', ['-fsSL', '--max-time', '300', '-o', file, url]);
    return fileDigest(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function verifyClientPublic(m, platform, activated = false) {
  const { installer, payload, files } = m[platform];
  const { feed, stable, publicRoot } = clientTargets[platform];
  const base = publicUrl(new URL(publicRoot).pathname);
  // Full retrieval and comparison via public HTTPS; no writing of file content or credentials into evidence.
  for (const f of files) {
    if (publicDigest(`${base}/${m.version}/${f.name}`) !== f.sha256)
      throw new Error(`公网产物摘要不匹配：${f.name}`);
  }
  const range = run(
    'curl',
    [
      '-fsS',
      '--max-time',
      '30',
      '-r',
      '0-1023',
      '-o',
      '/dev/null',
      '-w',
      '%{http_code}:%{size_download}',
      `${base}/${payload}`,
    ],
    { capture: true },
  );
  if (range !== '206:1024') throw new Error(`公网产物 Range 请求失败：${payload}`);
  if (activated) {
    if (publicDigest(`${base}/${feed}`) !== files.find((f) => f.name === feed).sha256)
      throw new Error(`公网 ${feed} 不是本轮清单`);
    if (
      publicDigest(publicUrl(`/downloads/${stable}`)) !==
      files.find((f) => f.name === installer).sha256
    )
      throw new Error(`公网 ${stable} 不是本轮安装包`);
  }
}

/** First write the claimed version directory with conditions, then upload each item one by one. After an interruption, the same candidate will be retried only to complete the missing objects, without overwriting existing bytes. */
export function publishVersion(m, platform, packageDir = clientTargets[platform].packageDir) {
  const root = clientTargets[platform].storeRoot;
  const versionDir = `${root}/${m.version}`;
  const owner = versionOwner(root, m.version);
  if (owner && owner !== m.head) throw new Error('版本已经由另一候选准备，禁止覆盖');
  const claim = `${versionDir}/candidate-head`;
  if (!owner)
    store().put(claim, {
      body: `${m.head}\n`,
      headers: releaseObjectHeaders(claim),
      onlyIfAbsent: true,
    });
  for (const f of m[platform].files) {
    const key = `${versionDir}/${f.name}`;
    if (store().head(key)) {
      store().verify(key, f.sha256);
      continue;
    }
    const local = path.join(packageDir, f.name);
    if (fileDigest(local) !== f.sha256) throw new Error('本地产物已改变，禁止重试上传');
    store().put(key, {
      file: local,
      sha256: f.sha256,
      headers: releaseObjectHeaders(key),
      onlyIfAbsent: true,
    });
  }
  // Update the client to read versioned installation packages and blockmaps from the platform root; the root copy will not be overwritten once written.
  for (const f of m[platform].files.filter((f) => f.name !== clientTargets[platform].feed)) {
    const key = `${root}/${f.name}`;
    if (store().head(key)) store().verify(key, f.sha256);
    else
      store().copy(`${versionDir}/${f.name}`, key, {
        sha256: f.sha256,
        headers: releaseObjectHeaders(key),
      });
  }
  verifyRemote(m, platform);
}

export function prepareClient(file, m, platform) {
  const target = clientTargets[platform];
  if (!m.scope?.[platform]) throw new Error(`${target?.label ?? platform} 不在本轮范围`);
  if (m.state !== 'local_verified') throw new Error(`${target.label} 准备需要 local_verified`);
  if (!m[platform]) {
    const claims = readClientClaims(m.version);
    assertClientVersions(m.version, m.head, claims, m.scope);
    target.build();
    validateCandidate(m);
    const artifacts = target.collect(m.version, m.head);
    // The platform released for the first time does not have an activated inventory: it is marked as null. Both activation and restoration require that the inventory still does not exist.
    const body = claims[platform].activated
      ? store().read(`${target.storeRoot}/${target.feed}`)
      : null;
    const previous = body === null ? null : YAML.parse(String(body));
    if (
      artifacts.versionCode !== undefined &&
      previous &&
      !(artifacts.versionCode > Number(previous.versionCode))
    ) {
      throw new Error(
        `${target.label} versionCode ${artifacts.versionCode} 必须高于已激活的 ${previous.versionCode}`,
      );
    }
    m[platform] = {
      ...artifacts,
      head: m.head,
      preparedAt: null,
      previousVersion: previous?.version ?? null,
      previousFeedSha256: feedDigest(body),
    };
    save(file, m);
  }
  publishVersion(m, platform);
  verifyClientPublic(m, platform);
  m[platform].preparedAt = new Date().toISOString();
  save(file, m);
}

const feedSha = (m, platform) =>
  m[platform].files.find((f) => f.name === clientTargets[platform].feed).sha256;

/**
 * Single-platform switching: Maintain the platform lock, first switch to a stable download, then switch to the feed, and finally invalidate the edge caches of these two objects.
 * Switched to the current list as a retry; the platform must still have no list before the switch for the first release.
 */
export function switchPlatform(m, platform) {
  const { feed, stable, storeRoot, label } = clientTargets[platform];
  const lock = `locks/releases/${platform}.activation`;
  store().lock(lock, `${m.head}\n`);
  try {
    const current = feedDigest(store().read(`${storeRoot}/${feed}`));
    const next = feedSha(m, platform);
    if (current !== next && current !== (m[platform].previousFeedSha256 ?? null))
      throw new Error(`${label} feed 已被其他发布改动`);
    const versionDir = `${storeRoot}/${m.version}`;
    const installer = m[platform].files.find((f) => f.name === m[platform].installer);
    store().copy(`${versionDir}/${installer.name}`, `downloads/${stable}`, {
      sha256: installer.sha256,
      headers: releaseObjectHeaders(`downloads/${stable}`),
    });
    store().copy(`${versionDir}/${feed}`, `${storeRoot}/${feed}`, {
      sha256: next,
      headers: releaseObjectHeaders(`${storeRoot}/${feed}`),
    });
    store().invalidate([`/downloads/${stable}`, `/${storeRoot}/${feed}`]);
  } finally {
    store().unlock(lock);
  }
}

/** The activation start event covers all platforms; `only` only switches one of them, and only after all are switched in, it enters clients_activated. */
export function activateClients(file, m, only = null) {
  const scoped = clientPlatforms.filter((p) => m.scope?.[p]);
  if (!['production_verified', 'activation_started'].includes(m.state) || !scoped.length)
    throw new Error('必须先完成同候选生产验证');
  if (only && !scoped.includes(only)) throw new Error(`${only} 不在本轮范围`);
  for (const platform of scoped) {
    if (!m[platform]?.preparedAt || m[platform].head !== m.head)
      throw new Error(`必须先完成同候选 ${clientTargets[platform].label} 准备`);
  }
  assertWebsiteProjection(m);
  const targets = only ? [only] : scoped;
  for (const platform of targets) verifyRemote(m, platform);
  if (m.state === 'production_verified')
    transition(
      file,
      m,
      'activation_started',
      Object.fromEntries(scoped.map((p) => [p, m[p].files])),
    );
  for (const platform of targets) {
    switchPlatform(m, platform);
    verifyClientPublic(m, platform, true);
    m[platform].activatedAt ??= new Date().toISOString();
    save(file, m);
  }
  if (scoped.every((p) => m[p].activatedAt)) {
    transition(
      file,
      m,
      'clients_activated',
      Object.fromEntries(scoped.map((p) => [p, { feedSha256: feedSha(m, p) }])),
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [action, platform, file, ...extra] = process.argv.slice(2);
  if (action !== 'prepare' || !clientPlatforms.includes(platform) || !file || extra.length) {
    throw new Error('用法：publish-release.mjs prepare <macos|windows|android> <manifest.json>');
  }
  const m = loadManifest(path.resolve(file));
  prepareClient(path.resolve(file), m, platform);
}
