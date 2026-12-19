import fs from 'node:fs';
import path from 'node:path';
// The company checks the candidate evidence delivered from external sources for this product; the product release only reads from its own archives.
export default function archiveCiSummary({ summary, root }) {
  if (!/^[0-9a-f]{40}$/u.test(summary.head) || !summary.products?.includes('pressay'))
    throw Error('Pressay CI 证据身份无效');
  const file = path.join(root, 'artifacts/ci', summary.head, 'summary.json');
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
