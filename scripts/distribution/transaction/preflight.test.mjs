import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { test } from 'vitest';
import {
  checkProbeAudio,
  assertPreflight,
  formatPreflight,
  releaseChecks,
  runPreflight,
} from './preflight.mjs';

const full = {
  backend: true,
  admin: true,
  web: true,
  macos: true,
  windows: true,
  ios: false,
  android: false,
};
const head = 'a'.repeat(40);
const okDeps = () => ({
  gitRemote: async () => {},
  awsSdkCredentials: async () => {},
  productionRuntime: async () => ({
    gitRef: 'b'.repeat(40),
    digest: 'sha256:' + '1'.repeat(64),
    releaseId: 'live',
    taskDefinition: 'task:1',
  }),
  productionHead: async () => 'b'.repeat(40),
  isAncestor: async () => true,
  productionLogin: async () => {},
  clientVersions: async () => {},
  deployLockFree: async () => {},
  productionRuntimeStable: async () => {},
  signing: async () => {},
  previousWindowsInstaller: async () => {},
  kvsCapacity: () => {},
  devPorts: [],
});
const names = (checks) => checks.map((c) => c.name);

test('前置检查并行跑完全部项，失败不短路，逐项给出问题与修法', async () => {
  const report = await runPreflight([
    {
      name: 'A',
      fix: '修 A',
      run: async () => {
        throw new Error('A 坏了');
      },
    },
    { name: 'B', fix: '修 B', run: async () => {} },
    {
      name: 'C',
      fix: '修 C',
      run: () => {
        throw new Error('C 坏了');
      },
    },
  ]);
  assert.deepEqual(report.passed, ['B']);
  assert.deepEqual(
    report.failures.map((f) => [f.name, f.problem, f.fix]),
    [
      ['A', 'A 坏了', '修 A'],
      ['C', 'C 坏了', '修 C'],
    ],
  );
  assert.throws(() => assertPreflight(report), /未开始任何长任务[\s\S]*A 坏了[\s\S]*修 C/u);
  assert.match(
    formatPreflight(await runPreflight([{ name: 'B', fix: '', run: () => {} }])),
    /全部通过/u,
  );
});

test('同步阻塞项在并行项之后依次执行，不让并行项误判超时；结果按声明顺序报告', async () => {
  const report = await runPreflight([
    {
      name: '阻塞',
      fix: '',
      blocking: true,
      run: () => {
        const end = Date.now() + 120;
        while (Date.now() < end);
      },
    },
    {
      name: '并行',
      fix: '',
      timeoutMs: 100,
      run: () => new Promise((resolve) => setTimeout(resolve, 20)),
    },
  ]);
  assert.deepEqual(report.passed, ['阻塞', '并行']);
});

test('单项超时按失败计，不拖住其余检查', async () => {
  const started = Date.now();
  const report = await runPreflight([
    { name: '慢', fix: '等', timeoutMs: 50, run: () => new Promise(() => {}) },
    { name: '快', fix: '', run: async () => {} },
  ]);
  assert.ok(Date.now() - started < 1_000);
  assert.deepEqual(report.passed, ['快']);
  assert.match(report.failures[0].problem, /超时/u);
});

test('init 与 prepare 查全部会中途拦停的前提，run 只查上线还要用的', () => {
  const init = names(
    releaseChecks({ stage: 'init', scope: full, version: '1.3.1', head, dirty: '' }, okDeps()),
  );
  for (const name of [
    '源码干净',
    'Git 远端',
    'AWS 凭据（JS SDK）',
    '现网回滚镜像',
    '生产登录会话',
    '客户端版本号可用',
    '部署锁空闲',
    '现网服务稳定',
    'KVS 容量',
    'macos 签名凭据',
    'windows 签名凭据',
    'Windows 上一正式版可下载',
    'Docker',
    'dev 冒烟端口空闲',
  ]) {
    assert.ok(init.includes(name), name);
  }
  assert.deepEqual(
    names(
      releaseChecks({ stage: 'prepare', scope: full, version: '1.3.1', head, dirty: '' }, okDeps()),
    ),
    init,
  );
  const run = names(
    releaseChecks({ stage: 'run', scope: full, version: '1.3.1', head, dirty: '' }, okDeps()),
  );
  assert.ok(
    run.includes('生产探针录音') && run.includes('现网回滚镜像') && run.includes('部署锁空闲'),
  );
  assert.ok(
    !run.some((name) => /签名|CocoaPods|Docker|端口|KVS/u.test(name)),
    'run 阶段只翻指针，不再查 KVS 容量',
  );
  const webOnly = names(
    releaseChecks(
      { stage: 'init', scope: { web: true }, version: '1.3.1', head, dirty: '' },
      okDeps(),
    ),
  );
  assert.ok(
    !webOnly.includes('部署锁空闲') &&
      !webOnly.includes('客户端版本号可用') &&
      !webOnly.some((n) => /签名/u.test(n)),
  );
  assert.ok(webOnly.includes('KVS 容量'));
  for (const checks of [webOnly, init])
    assert.equal(checks.includes('CocoaPods'), process.platform !== 'win32');
  const mobile = names(
    releaseChecks(
      { stage: 'prepare', scope: { windows: true, android: true, web: true }, head },
      okDeps(),
    ),
  );
  assert.equal(mobile.includes('CocoaPods'), process.platform !== 'win32');
  assert.ok(mobile.includes('android 签名凭据') && mobile.includes('windows 签名凭据'));
  const clientOnly = names(
    releaseChecks(
      { stage: 'prepare', scope: { macos: true }, version: '1.3.1', head, dirty: '' },
      okDeps(),
    ),
  );
  assert.ok(!clientOnly.includes('KVS 容量'), '不写官网路由集合的发布不查 KVS');
});

test('重入 prepare 只为未准备完成的平台查签名，已准备平台的凭据过期不拦停', async () => {
  const manifest = {
    windows: { preparedAt: '2026-11-05T00:00:00.000Z' },
    macos: { preparedAt: null },
  };
  const checks = names(
    releaseChecks(
      { stage: 'prepare', scope: full, version: '1.3.1', head, dirty: '', manifest },
      okDeps(),
    ),
  );
  assert.ok(checks.includes('macos 签名凭据'));
  assert.ok(!checks.includes('windows 签名凭据'));
  const signed = [];
  const deps = {
    ...okDeps(),
    signing: async (platform) => {
      signed.push(platform);
      if (platform === 'windows') throw new Error('SimplySign 会话过期');
    },
  };
  const prepared = {
    rollbackTaskDefinition: 'task:1',
    rollbackRelease: 'live',
    previousHead: 'b'.repeat(40),
    rollbackDigest: 'sha256:' + '1'.repeat(64),
    windows: { preparedAt: '2026-11-05T00:00:00.000Z' },
    macos: { preparedAt: '2026-11-05T00:00:00.000Z' },
  };
  const report = await runPreflight(
    releaseChecks(
      { stage: 'prepare', scope: full, version: '1.3.1', head, dirty: '', manifest: prepared },
      deps,
    ).filter((check) => !/CocoaPods|Docker|端口/u.test(check.name)),
  );
  assert.deepEqual(report.failures, []);
  assert.deepEqual(signed, []);
  const fresh = names(
    releaseChecks(
      { stage: 'prepare', scope: full, version: '1.3.1', head, dirty: '', manifest: {} },
      okDeps(),
    ),
  );
  assert.ok(fresh.includes('macos 签名凭据') && fresh.includes('windows 签名凭据'));
});

test('发布事务把 manifest 交给前置检查，用于判断哪些平台已准备', () => {
  const source = readFileSync(new URL('./run.mjs', import.meta.url), 'utf8');
  assert.match(source, /await preflight\(action, \{[^}]*manifest: m[,}]/u);
  assert.match(source, /await preflight\(stage, \{[^}]*manifest: m \?\? undefined/u);
});

test('现网提交不是候选祖先、源码不干净、签名不可用都在开跑前一次报出', async () => {
  const deps = {
    ...okDeps(),
    isAncestor: async () => false,
    signing: async (platform) => {
      if (platform === 'windows') throw new Error('私钥不可用');
    },
  };
  const report = await runPreflight(
    releaseChecks(
      {
        stage: 'prepare',
        scope: { ...full, backend: false },
        version: '1.3.1',
        head,
        dirty: ' M x',
      },
      deps,
    ),
  );
  const failed = Object.fromEntries(report.failures.map((f) => [f.name, f]));
  assert.match(failed['现网提交是候选祖先'].problem, /bbbbbbbbb 不是候选 aaaaaaaaa 的祖先/u);
  assert.match(failed['现网提交是候选祖先'].fix, /merge -s ours/u);
  assert.match(failed['源码干净'].problem, /未提交/u);
  assert.match(failed['windows 签名凭据'].fix, /SimplySign/u);
  assert.ok(!failed['macos 签名凭据']);
});

test('发布事务在 init、prepare、run 的长任务之前先跑前置检查', () => {
  const source = readFileSync(new URL('./run.mjs', import.meta.url), 'utf8');
  const runRelease = source.slice(source.indexOf('export async function runRelease'));
  assert.ok(
    runRelease.indexOf("await preflight('init'") < runRelease.indexOf('initialize(file, values)'),
  );
  assert.ok(
    runRelease.indexOf('await preflight(action') <
      runRelease.indexOf('await prepareArtifacts(file, m, '),
  );
  assert.ok(
    runRelease.indexOf('await preflight(action') < runRelease.indexOf('await deployCandidate('),
  );
});

test('probe files are decoded before deployment, including the separate command input', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'probe-wav-'));
  try {
    const file = path.join(dir, 'dictation.wav');
    const command = path.join(dir, 'command.wav');
    const wav = Buffer.alloc(32044);
    wav.write('RIFF');
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16000, 24);
    wav.writeUInt32LE(32000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(32000, 40);
    writeFileSync(file, wav);
    writeFileSync(command, wav);
    checkProbeAudio(file, command);
    wav.writeUInt16LE(2, 22);
    writeFileSync(command, wav);
    assert.throws(() => checkProbeAudio(file, command), /mono/);
    writeFileSync(file, wav.subarray(0, 80));
    assert.throws(() => checkProbeAudio(file, command), /越界/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('web-only switches check the shared lock and retries request exact capacity accounting', () => {
  const facts = { scope: { web: true }, version: '1.3.1', head, dirty: '' };
  assert.ok(names(releaseChecks({ ...facts, stage: 'run' }, okDeps())).includes('部署锁空闲'));
  for (const manifest of [undefined, { web: { releaseId: 'r' } }]) {
    const checks = releaseChecks(
      { ...facts, stage: 'prepare', manifest },
      { ...okDeps(), kvsCapacity: (retry) => retry },
    );
    assert.equal(checks.find((c) => c.name === 'KVS 容量').run(), Boolean(manifest));
  }
});

test('backend checks pinned runtime without depending on old Git objects', async () => {
  const deps = {
    ...okDeps(),
    isAncestor: () => {
      throw Error('must not call');
    },
  };
  const checks = (manifest) =>
    releaseChecks({ stage: 'init', scope: { backend: true }, head, manifest }, deps).find(
      (c) => c.name === '现网回滚镜像',
    );
  await checks().run();
  const runtime = await deps.productionRuntime();
  const manifest = {
    rollbackTaskDefinition: runtime.taskDefinition,
    rollbackRelease: runtime.releaseId,
    previousHead: runtime.gitRef,
    rollbackDigest: runtime.digest,
  };
  await checks(manifest).run();
  for (const key of Object.keys(manifest))
    await assert.rejects(checks({ ...manifest, [key]: 'changed' }).run());
});
