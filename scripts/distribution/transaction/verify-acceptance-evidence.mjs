import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  acceptanceEnvironment,
  artifactSnapshot,
} from '../../../scripts/toolchain/scripts/acceptance/run.mjs';
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function assertReleaseAcceptance(manifest, { root, artifacts }) {
  const directory = path.join(root, 'artifacts/commands/verify/release', manifest.head, 'runs');
  const candidates = fs.existsSync(directory)
    ? fs.readdirSync(directory).map((id) => path.join(directory, id, 'summary.json'))
    : [];
  const reports = candidates
    .map((file) => ({ file, report: JSON.parse(fs.readFileSync(file)) }))
    .sort((a, b) => b.report.startedAt.localeCompare(a.report.startedAt));
  const latest = reports[0];
  if (
    !latest ||
    latest.report.schemaVersion !== 1 ||
    latest.report.status !== 'passed' ||
    latest.report.head !== manifest.head ||
    latest.report.purpose !== 'release' ||
    latest.report.product !== 'pressay' ||
    latest.report.candidate?.version !== manifest.version ||
    (manifest.previousHead && latest.report.candidate.previousHead !== manifest.previousHead)
  ) {
    throw new Error('缺少当前候选最新的 pressay:verify:release 实际产物验收证据');
  }
  const report = latest.report;
  if (
    Object.entries(acceptanceEnvironment()).some(
      ([key, value]) => report.environment?.[key] !== value,
    )
  ) {
    throw new Error('发布验收环境已变化');
  }
  const definition = path.join(root, 'scripts/distribution/acceptance/acceptance.mjs');
  if (report.definitionSha256 !== sha(definition)) throw new Error('发布验收定义已变化');
  const candidateInput = report.inputs?.candidate;
  if (!candidateInput || sha(candidateInput.path) !== candidateInput.sha256)
    throw new Error('冻结发布输入已变化或缺失');
  const candidate = JSON.parse(fs.readFileSync(candidateInput.path));
  if (
    !/^[a-f0-9]{40}$/u.test(candidate.previousHead ?? '') ||
    candidate.head !== report.head ||
    candidate.product !== 'pressay' ||
    candidate.version !== report.candidate.version ||
    candidate.previousHead !== report.candidate.previousHead ||
    JSON.stringify(candidate.platforms) !== JSON.stringify(report.candidate.platforms) ||
    JSON.stringify(candidate.previousVersions ?? {}) !==
      JSON.stringify(report.candidate.previousVersions ?? {}) ||
    JSON.stringify(artifactSnapshot(root, 'pressay', candidate.artifacts)) !==
      JSON.stringify(report.artifacts)
  ) {
    throw new Error('冻结发布候选与验收回执不符');
  }
  for (const [platform, selected] of Object.entries(manifest.scope)) {
    if (selected && !['admin'].includes(platform) && !report.candidate.platforms.includes(platform))
      throw new Error(`发布证据缺少 ${platform}`);
  }
  for (const platform of ['macos', 'windows']) {
    const previous = manifest[platform]?.previousVersion;
    if (
      manifest.scope[platform] &&
      previous &&
      report.candidate.previousVersions?.[platform] !== previous
    )
      throw new Error('安装升级起点不是上一实际发布版本');
  }
  const held = new Map(
    artifactSnapshot(root, 'pressay', report.artifacts).map((item) => [item.path, item.sha256]),
  );
  for (const item of artifactSnapshot(root, 'pressay', artifacts)) {
    if (held.get(item.path) !== item.sha256) throw new Error('待发布产物没有经过实际候选验收');
  }
  if (!report.steps.length) throw new Error('发布证据缺少实际执行步骤');
  for (const step of report.steps)
    if (step.exitCode !== 0 || sha(path.join(root, step.log)) !== step.logSha256)
      throw new Error('发布验收日志失效');
  for (const input of Object.values(report.inputs))
    if (sha(input.path) !== input.sha256) throw new Error('冻结发布输入已变化');
  return { path: latest.file, sha256: sha(latest.file) };
}
