import { execFileSync } from 'node:child_process';
import { assertToolchain, verificationStep } from '../toolchain/scripts/verification.mjs';
import { parsePressayReleasePlatforms } from '../distribution/release-platforms.mjs';
import { releaseCiSteps } from '../repository/ci-summary.mjs';
import { runPullRequest } from './verify.mjs';

// Shared application checks and the selected host gates run in the release profile.
// This separate receipt covers dependency installation, machine preparation and repository tests.
export function releaseCiPlan(platforms) {
  const scope = { kind: 'release', platforms };
  const commands = releaseCiSteps(platforms).map((id) => {
    const step = (command, args) =>
      verificationStep('pressay', id, command, args, { resources: ['worktree'] });
    if (id === 'install')
      return step('node', [
        'scripts/runtime/product-command.mjs',
        'install',
        '--skip-test-machine-prep',
      ]);
    if (id === 'repository-tests') return step('pnpm', ['run', 'verify:repository']);
    return step('node', [
      'scripts/development/prepare-test-machines.mjs',
      id.slice('prepare-'.length),
    ]);
  });
  return { scope, commands };
}
if (import.meta.main) {
  const { DF_PR_BASE: base, DF_PR_HEAD: expectedHead } = process.env;
  if (
    process.argv.length !== 3 ||
    ![base, expectedHead].every((x) => /^[a-f0-9]{40}$/u.test(x ?? ''))
  )
    throw Error('Invalid release CI range');
  const platforms = parsePressayReleasePlatforms(process.argv[2]);
  delete process.env.DF_PRESSAY_PR_MOBILE_PLATFORMS;
  delete process.env.DF_PRESSAY_RELEASE_PLATFORMS;
  assertToolchain();
  execFileSync('git', ['merge-base', '--is-ancestor', base, expectedHead]);
  runPullRequest(() => releaseCiPlan(platforms), undefined, { expectedHead, base });
}
