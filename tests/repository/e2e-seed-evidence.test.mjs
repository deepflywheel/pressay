import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const script = path.resolve(
  import.meta.dirname,
  '../../scripts/toolchain/scripts/e2e-vm/df-macos-e2e',
);
// Exercise the real orchestration and evidence writer with no VM, SSH,
// dependency installer or product workload. All state belongs to the fixture.
const simulate = String.raw`
  source "$0" --help >/dev/null
  TART=:
  OUT_DIR="$PWD/out"
  CACHE_STATE_DIR="$PWD/cache"
  LEGACY_SEED_ATTESTATION="$PWD/legacy"
  STATE_DIR="$PWD/state"
  repo_root_for() { echo "$REPO_ROOT"; }
  acquire_channel_lock() { :; }
  release_channel_lock() { :; }
  vm_exists() { [[ "$1" == "$BASE_VM" || -f "$CACHE_STATE_DIR/abcd.attestation" ]]; }
  start_vm() { sleep 0.05; ACTIVE_VM="$1"; ACTIVE_IP=mock; }
  vm_running() { :; }
  stop_vm() { :; }
  delete_vm() { :; }
  sync_tree() { :; }
  scp() { :; }
  gssh() { if [[ "$FAIL" == "$TIMING_PHASE" ]]; then return 43; fi; }
  validate_active_seed() { [[ "$FAIL" != "$TIMING_PHASE" ]]; }
  collect_artifacts() { :; }
  base_instance_id() { echo base; }
  resolve_base_os_build() { echo os; }
  dependency_input_hash() { echo input; }
  expected_node_version() { echo node; }
  expected_pnpm_version() { echo pnpm; }
  lockfile_hash() { echo lock; }
  full_seed_hash() { echo abcd; }
  date() { echo "$STAMP"; }
  uuidgen() { echo uuid; }
  node() { printf 'expected-electron-proof\n%s\n' "$0"; }
  cmd_run "$REPO_ROOT" --formal -- mock
`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-evidence-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const proof = path.join(root, 'cache/abcd.attestation');
  const run = (stamp, fail = '', status = 0) => {
    const result = spawnSync('bash', ['-c', simulate, script], {
      cwd: root,
      env: { HOME: root, PATH: process.env.PATH, STAMP: stamp, FAIL: fail },
      encoding: 'utf8',
    });
    assert.equal(result.status, status, result.stderr);
    const file = fs
      .readdirSync(root, { recursive: true })
      .find((name) => name.endsWith('timings.tsv') && name.includes(stamp));
    assert.ok(file, result.stderr);
    const [header, ...rows] = fs.readFileSync(path.join(root, file), 'utf8').trim().split('\n');
    assert.equal(header, 'phase\tduration_ms\telapsed_ms\texit_code\tseed_mode\tseed_hash');
    const metrics = {};
    let total = 0;
    for (const row of rows) {
      const [phase, duration, elapsed, exitCode, mode, hash] = row.split('\t');
      assert.ok(Number(duration) >= 0, row);
      if (phase === 'seed-boot') assert.ok(Number(duration) >= 45, row);
      total += Number(duration);
      assert.equal(Number(elapsed), total);
      assert.equal(hash, 'abcd');
      metrics[phase] = { mode, exitCode: Number(exitCode) };
    }
    return metrics;
  };
  return { proof, run };
}

test('冷启动与命中分别计时，首次发布时间不变，只有正式执行客机复验成功后才更新最近验证时间', (t) => {
  const { proof, run } = fixture(t);
  const first = run('first');
  for (const phase of [
    'seed-boot',
    'toolchain',
    'seed-mirror',
    'pnpm-install',
    'electron-cache',
    'electron-transfer',
    'electron-install',
    'pnpm-offline',
    'seed-verify',
    'proof-boot',
    'proof-verify',
    'final-verify',
    'tests',
    'cleanup',
  ])
    assert.deepEqual(first[phase], { mode: 'online', exitCode: 0 }, phase);
  const original = fs.readFileSync(proof, 'utf8');
  assert.match(original, /^published_at=first$/mu);
  assert.match(original, /^electron=expected-electron-proof$/mu);
  const failed = run('second', 'final-verify', 1);
  assert.deepEqual(failed['final-verify'], { mode: 'hit', exitCode: 1 });
  assert.equal(failed.tests, undefined);
  assert.equal(fs.readFileSync(proof, 'utf8'), original);
  const hit = run('third');
  assert.equal(hit['pnpm-install'], undefined);
  assert.deepEqual(hit.tests, { mode: 'hit', exitCode: 0 });
  const current = fs.readFileSync(proof, 'utf8');
  assert.match(current, /^published_at=first$/mu);
  assert.match(current, /^verified_at=first$/mu);
  assert.match(current, /^last_verified_at=third$/mu);
});

test('冷启动 Electron 安装失败时保留阶段耗时和错误码，不发布依赖证明或启动测试', (t) => {
  const { proof, run } = fixture(t);
  const failed = run('failure', 'electron-install', 43);
  assert.deepEqual(failed['electron-install'], { mode: 'online', exitCode: 43 });
  assert.equal(failed.tests, undefined);
  assert.equal(fs.existsSync(proof), false);
});
