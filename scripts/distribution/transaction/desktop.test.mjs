import assert from 'node:assert/strict';
import { test } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import {
  __setReleaseStoreForTests,
  activateClients,
  assertAndroidCandidateVersion,
  assertClientVersions,
  assertPreviousFeeds,
  clientTargets,
  liveDesktopVersion,
  publishVersion,
  readClientClaims,
  switchPlatform,
  validateMacFeed,
  validateWindowsFeed,
} from '../publish-release.mjs';
import { releaseObjectHeaders } from '../release-objects.mjs';
import { gitRoot, productRoot, releaseScope } from './state.mjs';

const sha512 = (content) => createHash('sha512').update(content).digest('base64');
const sha256 = (content) => createHash('sha256').update(content).digest('hex');
const fixtureDir = () => mkdtempSync(path.join(tmpdir(), 'pressay-feed-'));

test('macOS 准备拒绝 ZIP、DMG、长度或版本与清单不一致的文件', () => {
  const dir = fixtureDir();
  const version = '1.0.0-beta.1';
  const zip = `Pressay-${version}-universal-mac.zip`,
    dmg = `Pressay-${version}.dmg`;
  const feed = {
    version,
    path: zip,
    sha512: sha512('fixture'),
    files: [zip, dmg].map((url) => ({ url, sha512: sha512('fixture'), size: 7 })),
  };
  try {
    for (const name of [zip, dmg]) writeFileSync(path.join(dir, name), 'fixture');
    const write = (f) => writeFileSync(path.join(dir, 'latest-mac.yml'), YAML.stringify(f));
    write(feed);
    const artifacts = validateMacFeed(dir, version);
    assert.equal(artifacts.files.length, 3);
    assert.equal(artifacts.installer, dmg);
    assert.equal(artifacts.payload, zip);
    write({ ...feed, version: '0.9.0' });
    assert.throws(() => validateMacFeed(dir, version));
    write({ ...feed, files: feed.files.map((f) => ({ ...f, size: 8 })) });
    assert.throws(() => validateMacFeed(dir, version));
    write(feed);
    writeFileSync(path.join(dir, zip), 'tampered');
    assert.throws(() => validateMacFeed(dir, version));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows 准备只接受描述唯一 Universal 安装器、带 blockmap 与匹配校验文件的清单', () => {
  const dir = fixtureDir();
  const version = '1.0.1';
  const installer = `Pressay-${version}-windows.exe`;
  const entry = { url: installer, sha512: sha512('installer'), size: 9 };
  const feed = {
    version,
    files: [entry],
    path: installer,
    sha512: entry.sha512,
    releaseDate: '2026-09-30T00:00:00.000Z',
  };
  const write = (f) => writeFileSync(path.join(dir, 'latest.yml'), YAML.stringify(f));
  try {
    writeFileSync(path.join(dir, installer), 'installer');
    writeFileSync(path.join(dir, `${installer}.blockmap`), 'blockmap');
    writeFileSync(path.join(dir, `${installer}.sha256`), `${sha256('installer')}  ${installer}\n`);
    write(feed);
    const artifacts = validateWindowsFeed(dir, version);
    assert.deepEqual(
      artifacts.files.map((f) => f.name),
      [installer, `${installer}.blockmap`, `${installer}.sha256`, 'latest.yml'],
    );
    assert.equal(artifacts.installer, installer);
    assert.equal(artifacts.payload, installer);
    for (const invalid of [
      { ...feed, version: '1.0.0' },
      { ...feed, path: 'Pressay-1.0.0-windows.exe' },
      { ...feed, files: [entry, { ...entry, url: 'other.exe' }] },
      { ...feed, files: [{ ...entry, size: 10 }] },
      { ...feed, sha512: sha512('other') },
    ]) {
      write(invalid);
      assert.throws(() => validateWindowsFeed(dir, version), JSON.stringify(invalid));
    }
    write(feed);
    writeFileSync(path.join(dir, `${installer}.sha256`), `${sha256('other')}  ${installer}\n`);
    assert.throws(() => validateWindowsFeed(dir, version), /SHA-256/);
    writeFileSync(path.join(dir, `${installer}.sha256`), `${sha256('installer')}  ${installer}\n`);
    rmSync(path.join(dir, `${installer}.blockmap`));
    assert.throws(() => validateWindowsFeed(dir, version), /blockmap/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Desktop targets must advance and cannot overwrite another candidate', () => {
  const head = 'a'.repeat(40);
  const claims = {
    macos: { activated: '1.0.0-beta.2', owner: null },
    windows: { activated: '0.9.0', owner: null },
  };
  assert.doesNotThrow(() => assertClientVersions('1.0.1', head, claims));
  assert.doesNotThrow(() =>
    assertClientVersions('1.0.1', head, {
      ...claims,
      windows: { activated: '0.9.0', owner: head },
    }),
  );
  assert.throws(() => assertClientVersions('1.0.0-beta.2', head, claims), /macOS/);
  assert.throws(
    () =>
      assertClientVersions('1.0.1', head, {
        ...claims,
        windows: { activated: '1.0.1', owner: head },
      }),
    /Windows/,
  );
  assert.throws(
    () =>
      assertClientVersions('1.0.1', head, {
        ...claims,
        macos: { activated: '1.0.0-beta.2', owner: 'b'.repeat(40) },
      }),
    /macOS/,
  );
  assert.throws(
    () =>
      assertClientVersions('1.0.1', head, {
        ...claims,
        windows: { activated: '0.9.0', owner: 'unowned' },
      }),
    /Windows/,
  );
  assert.throws(
    () =>
      assertClientVersions('1.0.1', head, { ...claims, windows: { activated: '', owner: null } }),
    /Windows/,
  );
});

test('Only an unchanged desktop peer may already be active at the candidate version', () => {
  const head = 'a'.repeat(40);
  const version = '1.8.6';
  for (const [target, peer] of [
    ['windows', 'macos'],
    ['macos', 'windows'],
  ]) {
    const scope = releaseScope(target);
    const claims = {
      [peer]: { activated: version, owner: head },
      [target]: { activated: '1.6.0', owner: null },
    };
    assert.doesNotThrow(() => assertClientVersions(version, head, claims, scope));
    for (const owner of [null, '', 'unowned', 'b'.repeat(40)]) {
      assert.throws(
        () =>
          assertClientVersions(
            version,
            head,
            {
              ...claims,
              [peer]: { activated: version, owner },
            },
            scope,
          ),
        /源码/,
      );
    }
    assert.throws(() => assertClientVersions('1.8.5', head, claims, scope));
    assert.throws(() =>
      assertClientVersions(
        version,
        head,
        {
          ...claims,
          [target]: { activated: version, owner: head },
        },
        scope,
      ),
    );
    assert.throws(() =>
      assertClientVersions(
        version,
        head,
        {
          ...claims,
          [target]: { activated: '1.6.0', owner: 'c'.repeat(40) },
        },
        scope,
      ),
    );
  }
});

test('Android can follow a desktop release at the same version without reusing its claim', () => {
  const head = 'a'.repeat(40);
  const version = '1.8.6';
  const claims = {
    macos: { activated: version, owner: 'b'.repeat(40) },
    windows: { activated: '1.6.0', owner: null },
    android: { activated: '1.8.1', owner: null },
  };
  const android = releaseScope('android');
  assert.doesNotThrow(() => assertClientVersions(version, head, claims, android));
  for (const selection of ['macos', 'windows', 'windows,android']) {
    assert.throws(
      () => assertClientVersions(version, head, claims, releaseScope(selection)),
      /macOS/,
    );
  }
  for (const conflict of [{ activated: version }, { owner: 'c'.repeat(40) }]) {
    const taken = { ...claims, android: { ...claims.android, ...conflict } };
    assert.throws(() => assertClientVersions(version, head, taken, android), /Android/);
  }
});

test('Android 只在范围内核对版本线：首次发布没有已激活版本也放行，此后必须更高且同版本目录归属当前候选', () => {
  const head = 'a'.repeat(40);
  const desktop = {
    macos: { activated: '1.0.3', owner: null },
    windows: { activated: '1.0.3', owner: null },
  };
  const scope = releaseScope('backend,macos,windows,android');
  assert.doesNotThrow(() =>
    assertClientVersions(
      '1.0.4',
      head,
      { ...desktop, android: { activated: '', owner: null } },
      scope,
    ),
  );
  assert.doesNotThrow(() =>
    assertClientVersions('1.0.4', head, { ...desktop, android: { activated: '', owner: null } }),
  );
  assert.throws(
    () =>
      assertClientVersions(
        '1.0.4',
        head,
        { ...desktop, android: { activated: '1.0.4', owner: null } },
        scope,
      ),
    /Android/,
  );
  assert.throws(
    () =>
      assertClientVersions(
        '1.0.4',
        head,
        { ...desktop, android: { activated: '', owner: 'b'.repeat(40) } },
        scope,
      ),
    /Android/,
  );
  assert.doesNotThrow(() =>
    assertAndroidCandidateVersion('1.0.4', { versionName: '1.0.4', versionCode: 7 }),
  );
  assert.throws(
    () => assertAndroidCandidateVersion('1.0.4', { versionName: '1.0.1', versionCode: 6 }),
    /versionName/,
  );
});

/** Memory storage surface: Semantic alignment for conditional writes of release-store, summary verification, and server-side replication. */
function memoryStore(initial = {}) {
  const objects = new Map(
    Object.entries(initial).map(([key, body]) => [
      key,
      { body: Buffer.from(body), sha256: sha256(body), headers: {} },
    ]),
  );
  const log = [];
  const store = {
    objects,
    log,
    head: (key) =>
      objects.has(key)
        ? {
            sha256: objects.get(key).sha256,
            checksumSha256: Buffer.from(objects.get(key).sha256, 'hex').toString('base64'),
            ...objects.get(key).headers,
          }
        : null,
    read: (key) => objects.get(key)?.body ?? null,
    any: (prefix) => [...objects.keys()].some((key) => key.startsWith(prefix)),
    put(key, { file, body, sha256: digest, headers, onlyIfAbsent }) {
      if (onlyIfAbsent && objects.has(key)) throw new Error(`S3 条件写入被拒绝：${key}`);
      const bytes = body !== undefined ? Buffer.from(body) : readFileSync(file);
      log.push(['put', key]);
      objects.set(key, { body: bytes, sha256: digest ?? sha256(bytes), headers });
    },
    copy(source, key, { sha256: digest, headers }) {
      log.push(['copy', source, key]);
      objects.set(key, { ...objects.get(source), sha256: digest, headers });
    },
    remove: (key) => {
      log.push(['remove', key]);
      objects.delete(key);
    },
    lock(key, body) {
      if (objects.has(key)) throw new Error(`S3 条件写入被拒绝：${key}`);
      log.push(['lock', key]);
      objects.set(key, { body: Buffer.from(body) });
    },
    unlock: (key) => {
      log.push(['unlock', key]);
      objects.delete(key);
    },
    verify(key, digest) {
      if (objects.get(key)?.sha256 !== digest) throw new Error(`S3 对象摘要不匹配：${key}`);
    },
    invalidate: (paths) => log.push(['invalidate', ...paths]),
  };
  __setReleaseStoreForTests(store);
  return store;
}

test('首次发布的平台在恢复前必须仍没有 feed；已有 feed 的平台核对准备时的摘要', () => {
  const m = {
    scope: releaseScope('backend,macos,android'),
    macos: { previousFeedSha256: sha256('feed-1') },
    android: { previousFeedSha256: null },
  };
  memoryStore({ 'releases/desktop/macos/latest-mac.yml': 'feed-1' });
  assert.doesNotThrow(() => assertPreviousFeeds(m));
  memoryStore({ 'releases/desktop/macos/latest-mac.yml': 'feed-2' });
  assert.throws(() => assertPreviousFeeds(m), /macOS/);
  memoryStore({
    'releases/desktop/macos/latest-mac.yml': 'feed-1',
    'releases/android/latest-android.yml': 'apk-feed',
  });
  assert.throws(() => assertPreviousFeeds(m), /Android/);
});

test('已激活版本与版本归属都从存放面读取：缺 candidate-head 却已有产物视为 unowned', () => {
  const head = 'a'.repeat(40);
  memoryStore({
    'releases/desktop/macos/latest-mac.yml': 'version: 1.1.0\npath: x.zip\n',
    'releases/desktop/windows/latest.yml': "version: '1.1.0'\n",
    'releases/desktop/macos/1.1.1/candidate-head': `${head}\n`,
    'releases/desktop/windows/1.1.1/Pressay-1.1.1-windows.exe': 'x',
  });
  assert.deepEqual(readClientClaims('1.1.1'), {
    macos: { activated: '1.1.0', owner: head },
    windows: { activated: '1.1.0', owner: 'unowned' },
    android: { activated: '', owner: null },
  });
});

test('准备先认领版本目录再上传，重试只补缺失对象，根副本不覆盖既有字节', () => {
  const dir = fixtureDir();
  const head = 'a'.repeat(40);
  const files = ['Pressay-1.1.1-windows.exe', 'Pressay-1.1.1-windows.exe.blockmap', 'latest.yml'];
  try {
    for (const name of files) writeFileSync(path.join(dir, name), name);
    const m = {
      version: '1.1.1',
      head,
      windows: { files: files.map((name) => ({ name, sha256: sha256(name) })) },
    };
    const store = memoryStore({
      'releases/desktop/windows/1.1.1/candidate-head': `${head}\n`,
      'releases/desktop/windows/1.1.1/latest.yml': 'latest.yml',
    });
    publishVersion(m, 'windows', dir);
    assert.deepEqual(
      store.log.filter(([op]) => op === 'put').map(([, key]) => key),
      [
        'releases/desktop/windows/1.1.1/Pressay-1.1.1-windows.exe',
        'releases/desktop/windows/1.1.1/Pressay-1.1.1-windows.exe.blockmap',
      ],
      '已有对象不重传',
    );
    assert.ok(
      store.objects.has('releases/desktop/windows/Pressay-1.1.1-windows.exe.blockmap'),
      '根目录副本供差量更新读取',
    );
    assert.equal(store.objects.has('releases/desktop/windows/latest.yml'), false, '准备不改 feed');
    assert.equal(
      store.objects.get('releases/desktop/windows/1.1.1/Pressay-1.1.1-windows.exe').headers
        .contentDisposition,
      'attachment',
    );
    const fresh = memoryStore();
    publishVersion(m, 'windows', dir);
    assert.deepEqual(
      fresh.log[0],
      ['put', 'releases/desktop/windows/1.1.1/candidate-head'],
      '归属先于产物写入',
    );
    memoryStore({ 'releases/desktop/windows/1.1.1/candidate-head': `${'b'.repeat(40)}\n` });
    assert.throws(() => publishVersion(m, 'windows', dir), /另一候选/);
    memoryStore({ 'releases/desktop/windows/1.1.1/x': 'x' });
    assert.throws(() => publishVersion(m, 'windows', dir), /另一候选/);
    memoryStore({
      'releases/desktop/windows/1.1.1/candidate-head': `${head}\n`,
      'releases/desktop/windows/Pressay-1.1.1-windows.exe': 'other',
    });
    assert.throws(() => publishVersion(m, 'windows', dir), /摘要/);
    writeFileSync(path.join(dir, files[0]), 'tampered');
    memoryStore({ 'releases/desktop/windows/1.1.1/candidate-head': `${head}\n` });
    assert.throws(() => publishVersion(m, 'windows', dir), /本地产物已改变/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('激活持平台锁、先换稳定下载再换 feed，失效边缘缓存后释放锁；feed 被他人改动即拒绝', () => {
  const m = {
    version: '1.1.1',
    head: 'a',
    macos: {
      installer: 'Pressay-1.1.1.dmg',
      previousFeedSha256: sha256('old-feed'),
      files: [
        { name: 'Pressay-1.1.1.dmg', sha256: sha256('dmg') },
        { name: 'latest-mac.yml', sha256: sha256('new-feed') },
      ],
    },
  };
  const base = {
    'releases/desktop/macos/1.1.1/Pressay-1.1.1.dmg': 'dmg',
    'releases/desktop/macos/1.1.1/latest-mac.yml': 'new-feed',
  };
  const store = memoryStore({ ...base, 'releases/desktop/macos/latest-mac.yml': 'old-feed' });
  switchPlatform(m, 'macos');
  assert.deepEqual(store.log, [
    ['lock', 'locks/releases/macos.activation'],
    ['copy', 'releases/desktop/macos/1.1.1/Pressay-1.1.1.dmg', 'downloads/Pressay-latest.dmg'],
    [
      'copy',
      'releases/desktop/macos/1.1.1/latest-mac.yml',
      'releases/desktop/macos/latest-mac.yml',
    ],
    ['invalidate', '/downloads/Pressay-latest.dmg', '/releases/desktop/macos/latest-mac.yml'],
    ['unlock', 'locks/releases/macos.activation'],
  ]);
  assert.equal(
    store.objects.get('releases/desktop/macos/latest-mac.yml').headers.cacheControl,
    'public, max-age=60',
  );
  assert.equal(
    store.objects.get('downloads/Pressay-latest.dmg').headers.contentDisposition,
    'attachment; filename="Pressay-latest.dmg"',
  );
  assert.doesNotThrow(() => switchPlatform(m, 'macos'), '已切换到本轮清单视为重试');
  const raced = memoryStore({ ...base, 'releases/desktop/macos/latest-mac.yml': 'someone-else' });
  assert.throws(() => switchPlatform(m, 'macos'), /其他发布/);
  assert.equal(raced.objects.has('locks/releases/macos.activation'), false, '失败也释放锁');
  memoryStore({ ...base, 'locks/releases/macos.activation': 'b' });
  assert.throws(() => switchPlatform(m, 'macos'), /条件写入/);
  const first = memoryStore(base);
  switchPlatform({ ...m, macos: { ...m.macos, previousFeedSha256: null } }, 'macos');
  assert.ok(first.objects.has('releases/desktop/macos/latest-mac.yml'), '首次发布从无到有');
});

test('未验证生产或范围内平台未准备时，激活在任何发布物写入前拒绝', () => {
  const scope = releaseScope('backend,macos,windows');
  const prepared = { head: 'a', preparedAt: 'now' };
  for (const state of [
    'candidate_committed',
    'local_verified',
    'artifacts_ready',
    'backend_deployed',
    'rolled_back',
  ]) {
    assert.throws(() =>
      activateClients('unused', { state, head: 'a', scope, macos: prepared, windows: prepared }),
    );
  }
  assert.throws(() =>
    activateClients('unused', { state: 'production_verified', head: 'a', macos: prepared }),
  );
  for (const windows of [
    undefined,
    { head: 'a', preparedAt: null },
    { head: 'b', preparedAt: 'now' },
  ]) {
    assert.throws(
      () =>
        activateClients('unused', {
          state: 'production_verified',
          head: 'a',
          scope,
          macos: prepared,
          windows,
        }),
      /Windows/,
    );
  }
  assert.throws(
    () =>
      activateClients(
        'unused',
        {
          state: 'production_verified',
          head: 'a',
          scope: releaseScope('backend,windows'),
          windows: prepared,
        },
        'macos',
      ),
    /范围/,
  );
  const withAndroid = releaseScope('backend,macos,windows,android');
  assert.throws(
    () =>
      activateClients('unused', {
        state: 'production_verified',
        head: 'a',
        scope: withAndroid,
        macos: prepared,
        windows: prepared,
      }),
    /Android/,
  );
});

test('每个客户端平台的 S3 键与公网路径一一对应，feed 与稳定下载短缓存，版本化 APK 作为附件下载', () => {
  for (const [platform, { feed, stable, publicRoot, storeRoot }] of Object.entries(clientTargets)) {
    assert.equal(new URL(publicRoot).pathname, `/${storeRoot}`, platform);
    assert.equal(
      releaseObjectHeaders(`${storeRoot}/${feed}`).cacheControl,
      'public, max-age=60',
      platform,
    );
    assert.equal(
      releaseObjectHeaders(`downloads/${stable}`).cacheControl,
      'public, max-age=300',
      platform,
    );
  }
  assert.equal(
    releaseObjectHeaders('releases/android/1.1.1/Pressay-1.1.1.apk').contentDisposition,
    'attachment',
  );
  assert.equal(
    releaseObjectHeaders('releases/android/1.1.1/Pressay-1.1.1.apk').contentType,
    'application/vnd.android.package-archive',
  );
});

test('桌面平台只能经发布事务发布，不保留绕过 prepare/activate 的直发入口', () => {
  const root = JSON.parse(readFileSync(path.join(gitRoot, 'package.json'), 'utf8')).scripts;
  const product = JSON.parse(readFileSync(path.join(productRoot, 'package.json'), 'utf8')).scripts;
  for (const name of Object.keys(root))
    assert.doesNotMatch(name, /^deploy:(?:pressay:)?(?:desktop|windows)$/u);
  for (const name of ['publish:desktop', 'publish:windows'])
    assert.equal(product[name], undefined, name);
  for (const file of ['publish-desktop-release.mjs', 'publish-windows-release.mjs']) {
    assert.equal(existsSync(path.join(productRoot, 'scripts', file)), false, file);
  }
});

test('生产探针模拟的桌面版本取自现网已激活的更新清单，清单缺失或版本无效时直接失败', () => {
  memoryStore({
    'releases/desktop/macos/latest-mac.yml': "version: '1.4.2'\npath: x.zip\n",
    'releases/desktop/windows/latest.yml': 'version: 1.4.1\n',
  });
  assert.equal(liveDesktopVersion('macos'), '1.4.2');
  assert.equal(liveDesktopVersion('windows'), '1.4.1');
  memoryStore({ 'releases/desktop/macos/latest-mac.yml': 'version: 1.5.0-beta.1\n' });
  assert.throws(() => liveDesktopVersion('macos'), /macOS.*1\.5\.0-beta\.1/u);
  memoryStore({});
  assert.throws(() => liveDesktopVersion('macos'), /缺失/u);
});

test('生产验证调用 Provider-Direct 探针时自行传入现网桌面版本，不依赖手动环境变量', () => {
  const source = readFileSync(path.join(import.meta.dirname, 'run.mjs'), 'utf8');
  const probe = source.slice(source.indexOf("'probe:provider-direct'"));
  assert.match(probe.slice(0, 200), /PROBE_CLIENT_VERSION: liveDesktopVersion\(\)/u);
});
