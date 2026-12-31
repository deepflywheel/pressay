import path from 'node:path';
import {
  workspacePackages,
  assertToolchain,
  verificationStep,
} from '../../../scripts/toolchain/scripts/verification.mjs';
import { pullRequestScope } from './scope.mjs';
import { prChecks, repositoryStep, harmonyStep, runPullRequest } from '../verify.mjs';

const gitRoot = path.resolve(import.meta.dirname, '../../..');
const code = '.';

export function pressayPullRequestPlan(scope, packages = workspacePackages(), base) {
  const verification = prChecks({
    packages,
    attestation: scope.attestation,
    ...(scope.full
      ? {}
      : {
          apps: scope.apps,
          productPackages: scope.productPackages,
          prPlatforms: scope.platforms,
          allProductTests: Boolean(scope.reasons?.productTests),
          allReleaseTests: Boolean(scope.reasons?.releaseTests),
        }),
  });
  // Do not narrow a mixed diff, including a dependency selected by either graph.
  const only = (reason) =>
    !scope.full &&
    scope.reasons?.[reason]?.length > 0 &&
    Object.values(scope.reasons)
      .flat()
      .every((file) => scope.reasons[reason].includes(file));
  if (only('mobileCopy')) {
    const mobile = verification.findIndex((step) => step.gateId === 'mobile:verify');
    if (mobile < 0) throw Error('Missing mobile checks');
    const checks = ['locales:check', 'lint', 'typecheck', 'test:coverage'];
    if (scope.reasons.mobileBundle) checks.push('test:bundle-scope');
    verification.splice(
      mobile,
      1,
      ...checks.map((name) =>
        verificationStep(
          'pressay',
          'mobile:' + name,
          'pnpm',
          ['--dir', 'apps/mobile', 'run', name],
          { resources: ['worktree'] },
        ),
      ),
    );
  }
  if (only('homePage') || only('transactionPage')) {
    const browser = verification.find((step) => step.gateId === 'web-e2e');
    // Keep all login, checkout and download journeys, including locale variants.
    const core =
      'browser/(locale|auth|billing|download)/|browser/site/(analytics|header-|footer|system-theme|theme-defaults|typography)';
    browser.rawCommand.args.push(
      only('homePage') ? core + '|browser/home/' : core + '|browser/home/scene-copy',
    );
  }
  if (only('desktopUi')) {
    const host = verification.findIndex((step) => step.gateId === 'macos-host');
    if (host < 0) throw Error('Missing macOS host gate');
    verification.splice(host, 1);
    // Version changes also need the upgrade scenarios.
    if (!scope.reasons.desktopUi.includes('apps/desktop/package.json'))
      verification.find((step) => step.gateId === 'e2e').rawCommand.args.push('--hub');
  }
  if (!scope.full && base) {
    // The caller supplied the verified ancestor from the complete PR interval.
    const format = verification.find((step) => step.gateId === 'format:check');
    format.rawCommand.args.push('--base', base);
  }
  if (scope.full || scope.reasons?.repository) verification.push(repositoryStep());
  if (scope.full || scope.reasons?.harmony) {
    verification.push(harmonyStep());
  }
  return [...preparationSteps(scope.platforms), ...verification];
}

export function preparationSteps(platforms) {
  const prepare = (id, script, args, resources) =>
    verificationStep('pressay', id, 'node', [`${code}/scripts/${script}.mjs`, ...args], {
      resources,
    });
  return [
    prepare(
      'install',
      'runtime/product-command',
      ['install', '--skip-test-machine-prep'],
      ['worktree'],
    ),
    ...platforms
      .filter((platform) => ['android', 'macos'].includes(platform))
      .map((platform) =>
        prepare(
          `prepare-${platform}`,
          'development/prepare-test-machines',
          [platform],
          ['worktree'],
        ),
      ),
  ];
}

if (import.meta.main) {
  const { DF_PR_BASE: base, DF_PR_HEAD: head } = process.env;
  if (process.argv.length !== 2 || ![base, head].every((ref) => /^[a-f0-9]{40}$/u.test(ref ?? '')))
    throw new Error('PR 提交范围无效');
  delete process.env.DF_PRESSAY_RELEASE_PLATFORMS;
  delete process.env.DF_PRESSAY_PR_MOBILE_PLATFORMS;
  runPullRequest(
    () => {
      assertToolchain();
      const packages = workspacePackages();
      const scope = pullRequestScope(base, head, packages, gitRoot);
      const commands = pressayPullRequestPlan(scope, packages, base);
      console.log(
        `[pressay-pr] ${JSON.stringify({ scope, steps: commands.map((step) => step.gateId) })}`,
      );
      return { scope, commands };
    },
    undefined,
    { expectedHead: head, base },
  );
}
