import spawn from 'cross-spawn';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { writeDevlogReplayFixture } from './devlog-replay-fixture.mjs';

const productRoot = process.cwd();
const outputDir = path.resolve(productRoot, 'artifacts/commands/verify/qa/devlog-replay');
const fixtureDir = path.join(outputDir, 'fixture');
const outputPath = path.join(outputDir, 'report.md');
const baselinePath = path.join(productRoot, 'scripts/qa/baselines/devlog-replay-report.md');
const updateBaseline = process.argv.includes('--update');

await writeDevlogReplayFixture(fixtureDir);
run('pnpm', ['exec', 'deepflywheel-devlog', 'validate', '--dir', fixtureDir]);

const cases = [
  [
    'trace',
    ['trace', '--dir', fixtureDir, '--trace', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '--strict'],
  ],
  [
    'report',
    [
      'report',
      '--dir',
      fixtureDir,
      '--trace',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      '--strict',
      '--reporter',
      './scripts/devlog/reporter.mjs',
    ],
  ],
];
const outputs = cases.map(([title, args]) => ({
  title,
  text: run('pnpm', ['exec', 'deepflywheel-devlog', ...args]),
}));
const report = `${[
  '# Devlog Replay Baseline',
  '',
  'Fixture: generated through `createDevlogRecord`.',
  '',
  ...outputs.flatMap(({ title, text }) => [`## ${title}`, '', '```text', text, '```', '']),
]
  .join('\n')
  .trimEnd()}\n`;

for (const needle of [
  'voice.flow.completed',
  'voice.delivery.completed',
  'voice diagnostics:',
  'Q3 runtime coverage: desktop-main -> server',
  'Q6 outcome: delivery=inserted, failures=0',
]) {
  if (!report.includes(needle)) throw new Error(`Missing replay evidence: ${needle}`);
}

fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(outputPath, report);
if (updateBaseline) {
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, report);
  console.log(`Updated Devlog replay baseline: ${baselinePath}`);
} else {
  const baseline = fs.existsSync(baselinePath) ? fs.readFileSync(baselinePath, 'utf8') : '';
  if (baseline !== report) throw new Error(`Devlog replay baseline mismatch: ${outputPath}`);
  console.log(`Devlog replay passed: ${outputPath}`);
}

function run(command, args) {
  const result = spawn.sync(command, args, {
    cwd: productRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0)
    throw new Error([result.stdout, result.stderr].filter(Boolean).join('\n'));
  return result.stdout.trimEnd();
}
