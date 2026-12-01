import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { acceptanceEnvironment } from '../../../scripts/toolchain/scripts/acceptance/run.mjs';
import { assertReleaseAcceptance } from './verify-acceptance-evidence.mjs';
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('发布事务拒绝旧候选、被替换的真实产物及较新的失败验收', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-release-receipt-'));
  try {
    const head = 'a'.repeat(40),
      manifest = { head, version: '1.0.0', scope: { macos: true, web: true } };
    const owner = path.join(root, 'artifacts');
    fs.mkdirSync(owner, { recursive: true });
    const artifact = path.join(owner, 'candidate.zip');
    fs.writeFileSync(artifact, 'actual signed candidate');
    const log = path.join(owner, 'real-probe.log');
    fs.writeFileSync(log, 'actual probe passed');
    const artifacts = [{ path: path.relative(root, artifact), sha256: sha(artifact) }];
    const candidate = {
      head,
      previousHead: head,
      product: 'pressay',
      version: '1.0.0',
      platforms: ['macos', 'web'],
      artifacts,
    };
    const input = path.join(owner, 'frozen.json');
    fs.writeFileSync(input, JSON.stringify(candidate));
    const definition = path.join(root, 'scripts/distribution/acceptance/acceptance.mjs');
    fs.mkdirSync(path.dirname(definition), { recursive: true });
    fs.writeFileSync(definition, 'fixture definition');
    const base = path.join(owner, 'commands/verify/release', head, 'runs');
    const directory = path.join(base, 'first');
    fs.mkdirSync(directory, { recursive: true });
    const report = {
      schemaVersion: 1,
      head,
      status: 'passed',
      purpose: 'release',
      product: 'pressay',
      startedAt: '2026-10-28T00:00:00Z',
      candidate: { version: '1.0.0', previousHead: head, platforms: ['macos', 'web'] },
      artifacts,
      environment: acceptanceEnvironment(),
      definitionSha256: sha(definition),
      inputs: { candidate: { path: input, sha256: sha(input) } },
      steps: [{ exitCode: 0, log: path.relative(root, log), logSha256: sha(log) }],
    };
    fs.writeFileSync(path.join(directory, 'summary.json'), JSON.stringify(report));
    assert.ok(assertReleaseAcceptance(manifest, { root, artifacts }).sha256);
    const reportFile = path.join(directory, 'summary.json');
    for (const invalid of [
      { ...report, environment: { ...report.environment, os: 'changed' } },
      { ...report, definitionSha256: 'a'.repeat(64) },
      { ...report, inputs: {} },
      { ...report, candidate: { ...report.candidate, platforms: ['macos'] } },
    ]) {
      fs.writeFileSync(reportFile, JSON.stringify(invalid));
      assert.throws(() => assertReleaseAcceptance(manifest, { root, artifacts }));
    }
    fs.writeFileSync(reportFile, JSON.stringify(report));
    assert.throws(
      () =>
        assertReleaseAcceptance({ ...manifest, previousHead: 'b'.repeat(40) }, { root, artifacts }),
      /最新/u,
    );
    assert.throws(
      () =>
        assertReleaseAcceptance(
          { ...manifest, macos: { previousVersion: '0.9.0' } },
          { root, artifacts },
        ),
      /上一实际/u,
    );
    fs.writeFileSync(artifact, 'other build');
    assert.throws(() => assertReleaseAcceptance(manifest, { root, artifacts }), /摘要不符/u);
    fs.writeFileSync(artifact, 'actual signed candidate');
    const failed = path.join(base, 'second');
    fs.mkdirSync(failed);
    fs.writeFileSync(
      path.join(failed, 'summary.json'),
      JSON.stringify({ ...report, status: 'failed', startedAt: '2026-10-28T01:00:00Z' }),
    );
    assert.throws(() => assertReleaseAcceptance(manifest, { root, artifacts }), /最新/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
