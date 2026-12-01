import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Fix the Dev ENV, build the consumed output first; the LLM reads the current adapter through the source code conditions.
const productRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
// Compatible with pnpm transfer delimiter; this tool has no positional parameters.
const args = process.argv.slice(2).filter((value) => value !== '--');
const command = [
  '--dir',
  'apps/server',
  'exec',
  'node',
  '--conditions=deepflywheel-source',
  '--import',
  'tsx',
  'scripts/prompt-test/probe.mts',
  ...args,
];
const offline = args.includes('--report') || args.includes('--assessments');
const planning = args.includes('--help') || args.includes('--dry-run') || offline;
if (!args.includes('--help') && !offline) {
  const build = spawnSync(
    process.execPath,
    [
      path.join(repoRoot, 'scripts/toolchain/scripts/turbo.mjs'),
      'run',
      'build',
      '--filter=@pressay/server^...',
    ],
    { cwd: productRoot, stdio: 'inherit' },
  );
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);
}
const result = spawnSync(
  planning ? 'pnpm' : process.execPath,
  planning
    ? command
    : [
        path.join(repoRoot, 'scripts/toolchain/scripts/sops-env.mjs'),
        'run',
        'pressay',
        'server',
        'dev',
        '--',
        'pnpm',
        ...command,
      ],
  {
    cwd: productRoot,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'development', DEV_LOG_ENABLED: '0', PRESSAY_CAPTURE: '0' },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
