import fs from 'node:fs';
import path from 'node:path';
import { parsePressayReleasePlatforms } from '../distribution/release-platforms.mjs';

export function releaseCiPath(root, head, platforms) {
  if (!/^[a-f0-9]{40}$/u.test(head) || !Array.isArray(platforms))
    throw Error('Invalid release CI identity');
  const selected = parsePressayReleasePlatforms(platforms.join(',') || 'none');
  return path.join(
    root,
    'artifacts/ci',
    head,
    'release-' + (selected.join('-') || 'none') + '.json',
  );
}
export function releaseCiSteps(platforms) {
  return [
    'install',
    ...['android', 'macos'].filter((p) => platforms.includes(p)).map((p) => 'prepare-' + p),
    'repository-tests',
  ];
}
export function assertReleaseCiScope(report, platforms) {
  const expected = releaseCiSteps(platforms);
  if (
    report.scope?.kind !== 'release' ||
    JSON.stringify(report.scope.platforms) !== JSON.stringify([...platforms].sort()) ||
    JSON.stringify(report.plannedSteps) !== JSON.stringify(expected) ||
    report.steps?.length !== expected.length ||
    !expected.every((id, i) => {
      const s = report.steps[i];
      return (
        s?.name === '验证 pressay/' + id &&
        s.status === 'passed' &&
        s.exitCode === 0 &&
        !s.carriedFrom
      );
    })
  )
    throw Error('发布 Local CI 平台或实际步骤不匹配');
}
// The company checks the candidate evidence delivered from external sources for this product; the product release only reads from its own archives.
export default function archiveCiSummary({ summary, root }) {
  if (!/^[0-9a-f]{40}$/u.test(summary.head) || !summary.products?.includes('pressay'))
    throw Error('Pressay CI 证据身份无效');
  const file =
    summary.scope?.kind === 'release'
      ? releaseCiPath(root, summary.head, summary.scope.platforms)
      : path.join(root, 'artifacts/ci', summary.head, 'summary.json');
  save(file, summary);
  // Keep a small timing record per attempt. Replacing the current verdict on a
  // retry must not erase a failed host batch from scheduling statistics.
  const steps = summary.steps
    ?.filter((step) => step.hostSchedule)
    .map(({ name, status, exitCode, startedAt, finishedAt, hostSchedule }) => ({
      name,
      status,
      exitCode,
      startedAt,
      finishedAt,
      hostSchedule,
    }));
  if (steps?.length) {
    const { head, startedAt, plannedSteps } = summary;
    const attempt = path.join(path.dirname(file), 'host-attempts', crypto.randomUUID() + '.json');
    save(attempt, { head, startedAt, plannedSteps, steps });
  }
  return file;
}

function save(file, summary) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + `.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
