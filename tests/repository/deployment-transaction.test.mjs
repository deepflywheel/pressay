import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cpSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readlinkSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildRelease,
  materializeEscapingSymlinks,
} from '../../scripts/toolchain/scripts/deployment/release-core.mjs';
import {
  deploy,
  deploymentEvidenceDirectory,
} from '../../scripts/toolchain/scripts/deployment/release.mjs';
import { registrations } from '../../scripts/toolchain/scripts/deployment/registrations.mjs';

test('部署证据按产品当前布局归属，迁移后不再写旧产物根', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'df-deployment-layout-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => deploymentEvidenceDirectory('fixture', root), /非 Pressay/);
  const product = path.join(root, 'products/fixture/code');
  mkdirSync(product, { recursive: true });
  writeFileSync(path.join(product, 'package.json'), '{"name":"fixture"}');
  assert.equal(
    deploymentEvidenceDirectory('pressay', root),
    path.join(root, 'artifacts/commands/deploy'),
  );
});

test('根部署入口加载 Pressay 事务后报告清单缺失，不陷入模块加载等待', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'df-deployment-entry-'));
  try {
    const manifest = path.join(dir, 'missing.json');
    const target = path.join(dir, 'target.json');
    writeFileSync(target, '{}');
    const result = spawnSync(
      process.execPath,
      ['scripts/toolchain/scripts/deployment/release.mjs', 'deploy', 'pressay', 'status', manifest],
      {
        cwd: path.resolve(import.meta.dirname, '../..'),
        encoding: 'utf8',
        timeout: 10_000,
        env: { ...process.env, DF_PRESSAY_DEPLOYMENT_TARGET: target },
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ENOENT/);
    assert.ok(result.stderr.includes(manifest));
    assert.doesNotMatch(result.stderr, /unsettled top-level await/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const stage of ['verify', 'activate', 'recovery-check'])
  test(`外部 ${stage} 失败：${stage === 'verify' ? '自动恢复并清理锁' : '保留部署锁和现场'}`, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'df-deployment-transaction-'));
    writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}');
    const implRoot = path.join(dir);
    const bin = path.join(dir, 'commands');
    const log = path.join(dir, 'calls');
    const head = 'a'.repeat(40);
    const releaseId = `fixture-${stage}-${process.pid}`;
    const originalPath = process.env.PATH;
    const events = [];
    try {
      for (const p of [bin, log, path.join(implRoot, 'scripts/deployment'), path.join(dir, 'app')])
        mkdirSync(p, { recursive: true });
      writeFileSync(path.join(implRoot, 'scripts/deployment/static-server.mjs'), '');
      writeFileSync(path.join(dir, 'app/index.js'), '');
      const nginx = path.join(dir, 'fixture.conf');
      writeFileSync(nginx, '# fixture');
      const registration = {
        id: 'transaction-fixture',
        product: 'pressay',
        appKey: 'DF-A9998',
        scope: 'shared',
        host: 'test.invalid',
        deploymentRoot: '/fixture',
        entry: 'bin/start',
        nginx: [nginx],
        nginxSiteNames: stage === 'verify' ? { 'fixture.conf': 'fixture.conf' } : undefined,
        apps: {
          server: {
            materialization: {
              kind: 'copy',
              copies: [{ source: path.join(dir, 'app'), target: '.' }],
            },
          },
        },
        processes: [{ id: 'server', app: 'server', command: ':', inFlight: { carries: false } }],
        healthcheck: [':'],
        tenantChecks: [],
      };
      registrations[registration.id] = registration;
      const prepared = buildRelease({
        registration,
        gitRoot: dir,
        implRoot,
        ref: head,
        releaseId,
        validateEnvironment: false,
      });
      writeFileSync(
        path.join(bin, 'git'),
        `#!/bin/sh\nif [ "$1" = rev-parse ]; then echo ${head}; fi\n`,
        { mode: 0o700 },
      );
      writeFileSync(path.join(bin, 'scp'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
      writeFileSync(
        path.join(bin, 'ssh'),
        `#!${process.execPath}\nconst fs=require('fs');const d=${JSON.stringify(log)};const n=fs.readdirSync(d).length;fs.writeFileSync(d+'/'+n+'.sh',fs.readFileSync(0));\n`,
        { mode: 0o700 },
      );
      process.env.PATH = `${bin}:${originalPath}`;
      await assert.rejects(
        deploy(registration.id, {
          prepared,
          transaction: {
            verify: () => {
              events.push('verify');
              if (stage !== 'activate') throw new Error('production probe failed');
            },
            commit: () => {
              events.push('activate');
              throw new Error('activation failed');
            },
            canRollback: () => !events.includes('activate'),
            onRecovered: () => {
              events.push('recovered');
              if (stage === 'recovery-check') throw new Error('previous release smoke failed');
            },
          },
        }),
      );
      const scripts = readdirSync(log)
        .sort()
        .map((name) => readFileSync(path.join(log, name), 'utf8'));
      for (const script of scripts)
        assert.equal(
          spawnSync('bash', ['-n'], { input: script }).status,
          0,
          '生成的部署 shell 必须语法有效',
        );
      const site = stage === 'verify' ? 'fixture.conf' : 'fixture';
      const expanded = scripts[1].replaceAll("'\"'\"'", "'");
      assert.equal(
        expanded.split(`site='${site}'`).length - 1,
        3,
        '备份、安装、恢复必须使用同一站点名',
      );
      assert.ok(!expanded.includes(`site='${stage === 'verify' ? 'fixture' : 'fixture.conf'}'`));
      if (stage === 'verify') {
        assert.deepEqual(events, ['verify', 'recovered']);
        assert.match(scripts[2], /bash .*rollback\/run.sh/);
        assert.match(scripts[3], /rm -rf .*df-deploy-pressay.lock/);
      } else if (stage === 'activate') {
        assert.deepEqual(events, ['verify', 'activate']);
        assert.equal(scripts.length, 2, '已开始激活时不得执行恢复或删除锁');
      } else {
        assert.deepEqual(events, ['verify', 'recovered']);
        assert.match(scripts[2], /bash .*rollback\/run.sh/);
        assert.equal(scripts.length, 3, '旧服务复验失败时不得删除恢复锁');
        const evidence = JSON.parse(
          readFileSync(
            path.resolve(
              import.meta.dirname,
              '../../artifacts/commands/deploy',
              `${releaseId}.json`,
            ),
            'utf8',
          ),
        );
        assert.equal(evidence.recovered, false);
        assert.match(evidence.detail, /恢复失败/);
      }
    } finally {
      process.env.PATH = originalPath;
      delete registrations['transaction-fixture'];
      rmSync(
        path.resolve(import.meta.dirname, '../../artifacts/commands/deploy', `${releaseId}.json`),
        { force: true },
      );
      rmSync(dir, { recursive: true, force: true });
    }
  });

test('部署副本把指出包目录的链接实体化，即使目标仍在 workspace 内', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-materialize-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Since the repository split, artifacts/ sits inside the workspace root; dist links point there.
  const built = path.join(root, 'artifacts/shared/packages/contracts/dist');
  mkdirSync(built, { recursive: true });
  writeFileSync(path.join(built, 'index.js'), 'export const ok = true;\n');
  const source = path.join(root, 'packages/contracts');
  mkdirSync(path.join(source, 'lib'), { recursive: true });
  writeFileSync(path.join(source, 'lib/own.js'), 'export {};\n');
  symlinkSync('../../artifacts/shared/packages/contracts/dist', path.join(source, 'dist'));
  symlinkSync('lib/own.js', path.join(source, 'own.js'));
  const copied = path.join(root, 'mirror/packages/contracts');
  cpSync(source, copied, { recursive: true, verbatimSymlinks: true });

  materializeEscapingSymlinks(copied, source);

  assert.equal(lstatSync(path.join(copied, 'dist')).isDirectory(), true);
  assert.equal(
    readFileSync(path.join(copied, 'dist/index.js'), 'utf8'),
    'export const ok = true;\n',
  );
  assert.equal(readlinkSync(path.join(copied, 'own.js')), 'lib/own.js');
});
