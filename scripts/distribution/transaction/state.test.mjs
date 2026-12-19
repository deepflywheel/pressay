import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { hostname } from 'node:os';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  save,
  loadManifest,
  transition,
  lockManifest,
  digest,
  identity,
  readJSON,
  assertClientOnlyCompatible,
  releaseScope,
  requiredGates,
  validateCandidate,
  validateLocalCI,
  nextState,
} from './state.mjs';

const head = 'a'.repeat(40);
const full = releaseScope('backend,macos,windows');
const candidate = {
  schemaVersion: 2,
  head,
  version: '1.0.0-beta.1',
  authorization: '本轮用户明确要求部署 Pressay',
  scope: full,
  observationSeconds: 60,
};
test('范围逐项显式：后端带 Admin，官网每轮都随发布切换', () => {
  assert.deepEqual(full, {
    backend: true,
    admin: true,
    web: true,
    macos: true,
    windows: true,
    ios: false,
    android: false,
  });
  assert.deepEqual(releaseScope('windows'), {
    backend: false,
    admin: false,
    web: true,
    macos: false,
    windows: true,
    ios: false,
    android: false,
  });
  assert.deepEqual(releaseScope('macos'), {
    backend: false,
    admin: false,
    web: true,
    macos: true,
    windows: false,
    ios: false,
    android: false,
  });
  assert.deepEqual(releaseScope('backend'), {
    backend: true,
    admin: true,
    web: true,
    macos: false,
    windows: false,
    ios: false,
    android: false,
  });
  assert.equal(releaseScope('backend,windows').web, true);
  // Android has been integrated through the official APK (**android**); iOS is not yet integrated and must be rejected.
  assert.deepEqual(releaseScope('backend,macos,windows,android'), {
    backend: true,
    admin: true,
    web: true,
    macos: true,
    windows: true,
    ios: false,
    android: true,
  });
  assert.equal(
    nextState('production_verified', 'activation_started', releaseScope('android')),
    'activation_started',
  );
  for (const invalid of [
    '',
    'ios',
    'android,ios',
    'macos,macos',
    'admin,macos',
    'macos windows',
    'web,android',
  ]) {
    assert.throws(() => releaseScope(invalid), invalid);
  }
});
test('仅官网单独声明：不含后端与桌面平台，与其他范围组合即拒绝', () => {
  const web = releaseScope('web');
  assert.deepEqual(web, {
    backend: false,
    admin: false,
    web: true,
    macos: false,
    windows: false,
    ios: false,
    android: false,
  });
  assert.doesNotThrow(() => validateCandidate({ ...candidate, scope: web }, { head, dirty: '' }));
  for (const invalid of ['web,macos', 'backend,web', 'web,web', 'website'])
    assert.throws(() => releaseScope(invalid), invalid);
});
test('仅官网跳过客户端激活，生产验证后直接切换官网，且不存在回滚', () => {
  const web = releaseScope('web');
  assert.equal(nextState('local_verified', 'artifacts_ready', web), 'artifacts_ready');
  assert.equal(nextState('artifacts_ready', 'production_verified', web), 'production_verified');
  assert.equal(nextState('production_verified', 'web_published', web), 'web_published');
  assert.equal(nextState('web_published', 'observed', web), 'observed');
  for (const [from, to] of [
    ['artifacts_ready', 'backend_deployed'],
    ['production_verified', 'activation_started'],
    ['production_verified', 'clients_activated'],
    ['production_verified', 'rolled_back'],
    ['artifacts_ready', 'web_published'],
  ]) {
    assert.throws(() => nextState(from, to, web), `${from} → ${to}`);
  }
});
test('仅后端发布可回滚后端直到官网切换，不激活客户端，生产验证后直接切换官网', () => {
  const backend = releaseScope('backend');
  assert.doesNotThrow(() =>
    validateCandidate({ ...candidate, scope: backend }, { head, dirty: '' }),
  );
  assert.equal(nextState('artifacts_ready', 'backend_deployed', backend), 'backend_deployed');
  assert.equal(
    nextState('backend_deployed', 'production_verified', backend),
    'production_verified',
  );
  assert.equal(nextState('production_verified', 'web_published', backend), 'web_published');
  assert.equal(nextState('web_published', 'observed', backend), 'observed');
  for (const from of ['artifacts_ready', 'backend_deployed', 'production_verified']) {
    assert.equal(nextState(from, 'rolled_back', backend), 'rolled_back');
  }
  for (const [from, to] of [
    ['artifacts_ready', 'production_verified'],
    ['production_verified', 'activation_started'],
    ['production_verified', 'clients_activated'],
    ['web_published', 'rolled_back'],
    ['observed', 'rolled_back'],
  ]) {
    assert.throws(() => nextState(from, to, backend), `${from} → ${to}`);
  }
});
test('平台门禁按实际发布范围选择，未发布平台不阻断但必需门禁不可缺失', () => {
  const web = releaseScope('web');
  const ci = {
    head,
    status: 'passed',
    environment: { node: 'v26.14.0' },
    steps: ['default', 'web-e2e'].map((name) => ({
      name: `验证 pressay/${name}`,
      status: 'passed',
      exitCode: 0,
    })),
  };
  assert.deepEqual(requiredGates(web), ['default', 'web-e2e']);
  assert.deepEqual(requiredGates(releaseScope('backend,macos')), [
    'default',
    'web-e2e',
    'macos-host',
    'macos-update',
    'e2e',
  ]);
  assert.deepEqual(requiredGates(releaseScope('windows')), [
    'default',
    'web-e2e',
    'windows-helper',
    'windows-package',
  ]);
  const macCI = {
    ...ci,
    steps: requiredGates(releaseScope('macos'))
      .filter((id) => id !== 'macos-update')
      .map((name) => ({ name: `验证 pressay/${name}`, status: 'passed', exitCode: 0 })),
  };
  const macRelease = {
    head,
    status: 'passed',
    environment: { node: 'v26.14.0' },
    steps: [{ name: 'pressay/macos-update', status: 'passed', exitCode: 0 }],
  };
  assert.throws(
    () => validateLocalCI(macCI, head, null, requiredGates(releaseScope('macos'))),
    /macos-update/,
  );
  assert.doesNotThrow(() =>
    validateLocalCI(macCI, head, macRelease, requiredGates(releaseScope('backend,macos'))),
  );
  assert.throws(
    () => validateLocalCI(macCI, head, null, requiredGates(releaseScope('windows'))),
    /windows-helper/,
  );
  for (const missing of requiredGates(releaseScope('macos'))) {
    const local = {
      ...macCI,
      steps: macCI.steps.filter((s) => s.name !== `验证 pressay/${missing}`),
    };
    const release = {
      ...macRelease,
      steps: macRelease.steps.filter((s) => s.name !== `pressay/${missing}`),
    };
    assert.throws(
      () => validateLocalCI(local, head, release, requiredGates(releaseScope('macos'))),
      missing,
    );
  }
  assert.doesNotThrow(() => validateLocalCI(ci, head, null, requiredGates(web)));
  assert.throws(
    () => validateLocalCI({ ...ci, steps: ci.steps.slice(1) }, head, null, requiredGates(web)),
    /default/,
  );
  assert.throws(
    () => validateLocalCI(ci, head, null, requiredGates(releaseScope('macos'))),
    /macos-host/,
  );
  assert.deepEqual(requiredGates(releaseScope('backend')), ['default', 'web-e2e']);
  assert.doesNotThrow(() =>
    validateLocalCI(ci, head, null, requiredGates(releaseScope('backend'))),
  );
  assert.throws(
    () => validateLocalCI(ci, head, null, requiredGates(releaseScope('backend,macos'))),
    /macos-host/,
  );
  assert.throws(() => validateLocalCI(ci, head, null, requiredGates(full)), /macos-host/);
});
test('候选拒绝脏源码、跨 HEAD、未支持平台与自相矛盾的范围', () => {
  assert.doesNotThrow(() => validateCandidate(candidate, { head, dirty: '' }));
  assert.doesNotThrow(() =>
    validateCandidate({ ...candidate, scope: releaseScope('windows') }, { head, dirty: '' }),
  );
  for (const identity of [
    { head, dirty: ' M file' },
    { head: 'b'.repeat(40), dirty: '' },
  ]) {
    assert.throws(() => validateCandidate(candidate, identity));
  }
  for (const scope of [
    { ...full, ios: true },
    { ...full, admin: false },
    { ...releaseScope('backend'), admin: false },
    { ...releaseScope('windows'), web: false },
    { ...full, web: false },
    { ...full, windows: 'yes' },
    { ...full, extra: false },
  ]) {
    assert.throws(
      () => validateCandidate({ ...candidate, scope }, { head, dirty: '' }),
      JSON.stringify(scope),
    );
  }
  assert.throws(() => validateCandidate({ ...candidate, schemaVersion: 1 }, { head, dirty: '' }));
  assert.throws(() => validateCandidate({ ...candidate, authorization: '' }, { head, dirty: '' }));
});
test('日常门禁与发行门禁按各自证据来源裁决，Local CI 不能冒充发行通过', () => {
  const names = ['default', 'web-e2e', 'ios-host', 'macos-host', 'windows-helper', 'e2e'];
  const ci = {
    head,
    status: 'passed',
    environment: { node: 'v26.14.0' },
    steps: names.map((name) => ({ name: `验证 pressay/${name}`, status: 'passed', exitCode: 0 })),
  };
  assert.throws(() => validateLocalCI(ci, head), /ios-ticket-lifecycle/);
  const releaseEvidence = {
    head,
    status: 'passed',
    environment: { node: 'v26.14.0' },
    steps: ['ios-ticket-lifecycle', 'windows-package', 'macos-update'].map((id) => ({
      name: `pressay/${id}`,
      status: 'passed',
      exitCode: 0,
    })),
  };
  assert.doesNotThrow(() => validateLocalCI(ci, head, releaseEvidence));
  for (const id of ['ios-ticket-lifecycle', 'windows-package', 'macos-update']) {
    const incomplete = {
      ...releaseEvidence,
      steps: releaseEvidence.steps.filter((step) => step.name !== `pressay/${id}`),
    };
    const forged = {
      ...ci,
      steps: [...ci.steps, { name: `验证 pressay/${id}`, status: 'passed', exitCode: 0 }],
    };
    assert.throws(() => validateLocalCI(forged, head, incomplete), new RegExp(id));
  }
  assert.throws(() => validateLocalCI({ ...ci, head: 'b'.repeat(40) }, head));
  assert.throws(() => validateLocalCI({ ...ci, steps: ci.steps.slice(1) }, head));
  assert.throws(() =>
    validateLocalCI(
      { ...ci, steps: ci.steps.map((s) => ({ ...s, status: 'not-executed' })) },
      head,
    ),
  );
  assert.throws(() =>
    validateLocalCI(
      { ...ci, steps: ci.steps.map((s) => ({ ...s, carriedFrom: 'b'.repeat(40) })) },
      head,
    ),
  );
});
test('Local CI 按改动只选部分门禁时，由同 HEAD 的完整验收证据补齐', () => {
  const names = [
    'default',
    'web-e2e',
    'ios-host',
    'macos-host',
    'windows-helper',
    'windows-package',
    'macos-update',
    'e2e',
  ];
  const scoped = {
    head,
    status: 'passed',
    environment: { node: 'v26.14.0' },
    steps: ['desktop:verify', 'macos-host'].map((name) => ({
      name: `验证 pressay/${name}`,
      status: 'passed',
      exitCode: 0,
    })),
  };
  const gates = {
    head,
    status: 'passed',
    environment: { node: 'v26.14.0' },
    steps: ['preflight', ...names, 'ios-ticket-lifecycle'].map((name) => ({
      name: `pressay/${name}`,
      status: 'passed',
      exitCode: 0,
    })),
  };
  assert.throws(() => validateLocalCI(scoped, head), /default/);
  assert.doesNotThrow(() => validateLocalCI(scoped, head, gates));
  assert.throws(() => validateLocalCI({ ...scoped, status: 'failed' }, head, gates));
  for (const invalid of [
    { ...gates, steps: gates.steps.filter((s) => s.name !== 'pressay/ios-ticket-lifecycle') },
    { ...gates, head: 'b'.repeat(40) },
    { ...gates, status: 'failed' },
    { ...gates, environment: { node: 'v26.8.2' } },
    { ...gates, steps: gates.steps.filter((s) => s.name !== 'pressay/ios-host') },
    {
      ...gates,
      steps: gates.steps.map((s) =>
        s.name === 'pressay/e2e' ? { ...s, status: 'not-executed', exitCode: null } : s,
      ),
    },
  ]) {
    assert.throws(() => validateLocalCI(scoped, head, invalid), JSON.stringify(invalid.head));
  }
});
test('禁止跳过生产验证激活；激活开始之后禁止自动退库', () => {
  assert.equal(nextState('backend_deployed', 'production_verified', full), 'production_verified');
  assert.throws(() => nextState('artifacts_ready', 'production_verified', full));
  assert.throws(() => nextState('artifacts_ready', 'activation_started', full));
  assert.equal(nextState('production_verified', 'rolled_back', full), 'rolled_back');
  assert.throws(() => nextState('activation_started', 'rolled_back', full));
  assert.throws(() => nextState('clients_activated', 'observed', full));
});
test('仅客户端发布没有后端切换与回滚，官网照常在客户端激活后切换', () => {
  const windows = releaseScope('windows');
  const macos = releaseScope('macos');
  assert.equal(nextState('artifacts_ready', 'production_verified', windows), 'production_verified');
  assert.throws(() => nextState('artifacts_ready', 'backend_deployed', windows));
  assert.throws(() => nextState('artifacts_ready', 'rolled_back', windows));
  assert.throws(() => nextState('production_verified', 'rolled_back', windows));
  assert.throws(() => nextState('artifacts_ready', 'activation_started', windows));
  for (const scope of [windows, macos]) {
    assert.equal(nextState('clients_activated', 'web_published', scope), 'web_published');
    assert.throws(() => nextState('clients_activated', 'observed', scope));
  }
});
test('仅官网或仅客户端发布要求现网后端是候选祖先，契约、报价目录或部署配置有改动时必须同时发布后端', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'pressay-client-only-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (file, content) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), content);
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q');
    const production = commit('packages/contracts/src/index.ts', 'v1');
    const clientOnly = commit('apps/desktop/src/main.ts', 'client');
    assert.doesNotThrow(() => assertClientOnlyCompatible(production, clientOnly, { cwd: repo }));
    const deploymentFingerprint = 'a'.repeat(64);
    assert.doesNotThrow(() =>
      assertClientOnlyCompatible(production, clientOnly, {
        cwd: repo,
        deploymentFingerprint,
        productionFingerprint: deploymentFingerprint,
      }),
    );
    assert.throws(
      () =>
        assertClientOnlyCompatible(production, clientOnly, { cwd: repo, deploymentFingerprint }),
      /backend/,
    );
    assert.throws(
      () =>
        assertClientOnlyCompatible(production, clientOnly, {
          cwd: repo,
          deploymentFingerprint,
          productionFingerprint: 'b'.repeat(64),
        }),
      /backend/,
    );
    for (const file of [
      'contracts/api/commands.md',
      'packages/contracts/src/index.ts',
      'packages/billing-catalog/src/offers.ts',
      'deploy/aws/service.yaml',
    ]) {
      git('checkout', '-q', clientOnly);
      const changed = commit(file, `changed ${file}`);
      assert.throws(
        () => assertClientOnlyCompatible(production, changed, { cwd: repo }),
        /backend/,
        file,
      );
    }
    git('checkout', '-q', '--orphan', 'unrelated');
    const unrelated = commit('README.md', 'other history');
    assert.throws(() => assertClientOnlyCompatible(production, unrelated, { cwd: repo }), /祖先/);
    assert.throws(
      () => assertClientOnlyCompatible('c'.repeat(40), clientOnly, { cwd: repo }),
      /祖先/,
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('本机发布锁拒绝并发和外机持有者，原进程退出后自动恢复', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pressay-lock-'));
  const file = path.join(dir, 'manifest.json');
  try {
    const release = lockManifest(file);
    assert.throws(() => lockManifest(file), /已有发布/);
    release();
    save(file + '.lock', { pid: process.pid, node: 'other-host' });
    assert.throws(() => lockManifest(file), /锁归属/);
    save(file + '.lock', { pid: 2147483646, node: hostname() });
    const releaseAgain = lockManifest(file);
    releaseAgain();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('事件写入前后中断均从持久证据恢复且只推进一次，拒绝篡改与不同证据', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pressay-event-'));
  const file = path.join(dir, 'manifest.json');
  // Bind Git identity to a clean, isolated candidate even when the developer is editing files.
  const source = path.join(dir, 'source');
  mkdirSync(source);
  execFileSync('git', ['init', '-q', source]);
  execFileSync('git', [
    '-C',
    source,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.com',
    'commit',
    '--allow-empty',
    '-qm',
    'Fixture',
  ]);
  vi.stubEnv('GIT_DIR', path.join(source, '.git'));
  vi.stubEnv('GIT_WORK_TREE', source);
  const current = identity();
  const m = { ...candidate, head: current.head, events: [], state: 'candidate_committed' };
  const event = {
    from: m.state,
    to: 'local_verified',
    head: m.head,
    at: new Date().toISOString(),
    node: hostname(),
    evidence: { verified: true },
  };
  const pending = {
    ...m,
    pendingTransition: { event, sha256: digest(JSON.stringify(event, null, 2) + '\n') },
  };
  try {
    save(file, pending);
    const once = loadManifest(file);
    assert.equal(once.state, event.to);
    assert.deepEqual(loadManifest(file), once);
    save(file, pending);
    assert.deepEqual(loadManifest(file), once);
    save(file, m);
    assert.throws(() => transition(file, m, event.to, { verified: false }), /已有发布事件/);
    transition(file, m, event.to, event.evidence);
    assert.deepEqual(readJSON(file), once);
    save(file, pending);
    save(path.join(dir, once.events[0].file), { ...event, evidence: {} });
    assert.throws(() => loadManifest(file), /事件摘要/);
    save(file, {
      ...pending,
      pendingTransition: { ...pending.pendingTransition, sha256: 'wrong' },
    });
    assert.throws(() => loadManifest(file), /中断记录/);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
