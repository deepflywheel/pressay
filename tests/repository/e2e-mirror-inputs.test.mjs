import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { mirrorFilters } from '../../scripts/verification/e2e/desktop-mirror-inputs.mjs';

const rsync = fs.existsSync('/opt/homebrew/bin/rsync') ? '/opt/homebrew/bin/rsync' : 'rsync';
const desktopArtifacts = 'artifacts/desktop';
const sharedDist = 'artifacts/shared/packages/contracts/dist/index.js';
const oldSharedDist = 'packages/contracts/dist/index.js';
const desktopInputs = [
  `${desktopArtifacts}/dist-e2e/main/index.js`,
  `${desktopArtifacts}/native/mac-helper/pressay-mac-helper`,
  `${desktopArtifacts}/native/mac-panel/pressay-panel-activation.node`,
  `${desktopArtifacts}/native/recording-codec/macos/libpressay-opusenc.dylib`,
];
const excludedArtifacts = [
  'artifacts/postgres',
  oldSharedDist,
  `${desktopArtifacts}/dist`,
  `${desktopArtifacts}/dist-dev`,
  `${desktopArtifacts}/native/windows-helper`,
  `${desktopArtifacts}/native/recording-codec/macos/CMakeCache.txt`,
];

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'pressay-mirror-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'source');
  const target = path.join(directory, 'target');
  const write = (file, text = 'fixture') => {
    const absolute = path.join(source, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, text);
  };
  write(
    'package.json',
    JSON.stringify({
      dependencies: { '@df/fixture': 'file:packages/fixture/releases/0.1.0/package.tgz' },
    }),
  );
  for (const file of [
    'apps/desktop/src/entry.js',
    'patches/fixture@1.0.0.patch',
    'artifacts/postgres/state',
    ...desktopInputs,
    sharedDist,
    oldSharedDist,
    ...excludedArtifacts.slice(2).map((file) => (file.endsWith('.txt') ? file : `${file}/old`)),
    'unrelated/other/foreign.mjs',
    'unrelated/tools/foreign.mjs',
    'packages/fixture/code/foreign.mjs',
    'packages/fixture/releases/0.1.0/package.tgz',
    'packages/fixture/releases/0.2.0/package.tgz',
  ])
    write(file);
  const filter = path.join(directory, 'filter');
  fs.writeFileSync(filter, mirrorFilters(source).join('\n') + '\n');
  const sync = (dry = false) =>
    execFileSync(
      rsync,
      [
        dry ? '-nrlpc' : '-rlpt',
        ...(dry ? ['--itemize-changes'] : []),
        '--filter',
        `merge ${filter}`,
        `${source}/`,
        `${target}/`,
      ],
      { encoding: 'utf8' },
    );
  return { source, target, write, sync };
}

test('E2E 镜像只纳入 Pressay 和显式锁定的发布版本', (t) => {
  const mirrorSources = fixture(t);
  mirrorSources.sync();
  for (const file of [
    'apps/desktop/src/entry.js',
    'patches/fixture@1.0.0.patch',
    'packages/fixture/releases/0.1.0/package.tgz',
    ...desktopInputs,
    sharedDist,
  ])
    assert.ok(fs.existsSync(path.join(mirrorSources.target, file)));
  for (const file of [
    ...excludedArtifacts,
    'products/other',
    'company',
    'packages/fixture/code',
    'packages/fixture/releases/0.2.0',
  ])
    assert.equal(fs.existsSync(path.join(mirrorSources.target, file)), false, file);
});

test('其他产品、package 源码和未锁定版本不参与 checksum，自己源码改变仍被检出', (t) => {
  const mirrorSources = fixture(t);
  mirrorSources.sync();
  for (const file of [
    'unrelated/other/foreign.mjs',
    'packages/fixture/code/foreign.mjs',
    'packages/fixture/releases/0.2.0/package.tgz',
  ])
    mirrorSources.write(file, 'changed');
  assert.equal(mirrorSources.sync(true), '');
  mirrorSources.write('apps/desktop/src/entry.js', 'changed');
  assert.match(mirrorSources.sync(true), /entry\.js/);
  mirrorSources.write(sharedDist, 'new shared bundle');
  assert.match(mirrorSources.sync(true), /shared\/packages\/contracts\/dist\/index\.js/);
  mirrorSources.write(desktopInputs[0], 'new main bundle');
  assert.match(mirrorSources.sync(true), /dist-e2e\/main\/index\.js/);
});

test('官网开发缓存不影响桌面镜像校验，官网源码仍受校验', (t) => {
  const mirrorSources = fixture(t);
  mirrorSources.write('apps/web/src/index.astro');
  mirrorSources.sync();
  mirrorSources.write('apps/web/.astro/content.d.ts');
  assert.equal(mirrorSources.sync(true), '');
  mirrorSources.write('apps/web/src/index.astro', 'changed');
  assert.match(mirrorSources.sync(true), /index\.astro/);
});

test('宿主本机配置和其他端生成物不进入 E2E 镜像，配置模板和原生工程源文件仍参与校验', (t) => {
  const { write, target, sync } = fixture(t);
  const local = [
    'apps/admin/dist/assets/index.js',
    'apps/mobile/android/.kotlin/sessions/state',
    'apps/mobile/ios/.xcode.env.local',
    'env/server/dev.env',
    'env/server/prod.env',
    'config/local.env',
    'config/local.key',
    'config/local.pem',
    'config/local.pfx',
  ];
  const sources = [
    'apps/admin/src/index.ts',
    'apps/mobile/ios/.xcode.env',
    'apps/mobile/android/build.gradle',
    'env/server/prod.env.example',
    'env/server/dev.env.example',
  ];
  for (const file of [...local, ...sources]) write(file);
  sync();
  for (const file of local) {
    assert.equal(fs.existsSync(path.join(target, file)), false, file);
    write(file, 'changed');
  }
  assert.equal(sync(true), '');
  for (const file of sources) write(file, 'changed');
  const changes = sync(true);
  for (const file of sources) assert.ok(changes.includes(file), file);
});

test('E2E 镜像拒绝跨目录源码依赖', (t) => {
  const mirrorSources = fixture(t);
  mirrorSources.write(
    'package.json',
    JSON.stringify({ dependencies: { foreign: 'file:packages/fixture/code' } }),
  );
  assert.throws(() => mirrorFilters(mirrorSources.source), /不是锁定发布包/);
});

test(
  '正式同步参数不展开共享包依赖链接，保留客机依赖',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const { source, target, write } = fixture(t);
    const bridge = 'artifacts/shared/packages/contracts/node_modules';
    write('packages/contracts/node_modules/host-only.js');
    fs.symlinkSync('../../../../packages/contracts/node_modules', path.join(source, bridge), 'dir');
    const installed = path.join(target, 'packages/contracts/node_modules/guest-only.js');
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.writeFileSync(installed, 'guest');
    const runner = path.resolve(
      import.meta.dirname,
      '../../scripts/toolchain/scripts/e2e-vm/df-macos-e2e',
    );
    fs.mkdirSync(path.join(source, 'scripts/verification/e2e'), { recursive: true });
    fs.copyFileSync(
      new URL('../../scripts/verification/e2e/desktop-mirror-inputs.mjs', import.meta.url),
      path.join(source, 'scripts/verification/e2e/desktop-mirror-inputs.mjs'),
    );
    // Run the production filters locally, replacing only the SSH transport.
    execFileSync('bash', [
      '-c',
      `
    source "$0" --help >/dev/null
    STATE_DIR="$(dirname "$1")"
    ACTIVE_VM=fixture
    ACTIVE_IP=fixture
    GUEST_REPO="$2"
    gssh() { :; }
    write_sync_sentinel() { :; }
    transport() {
      local args=()
      while [[ "$1" != -e ]]; do args+=("$1"); shift; done
      "$real_rsync" "\${args[@]}" "$3" "$GUEST_REPO/"
    }
    real_rsync="$HOST_RSYNC"
    HOST_RSYNC=transport
    sync_tree "$1" fixture
  `,
      runner,
      source,
      target,
    ]);
    assert.equal(fs.lstatSync(path.join(target, bridge), { throwIfNoEntry: false }), undefined);
    assert.equal(fs.readFileSync(installed, 'utf8'), 'guest');
    assert.ok(fs.existsSync(path.join(target, sharedDist)));
  },
);
