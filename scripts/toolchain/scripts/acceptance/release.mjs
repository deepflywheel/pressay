#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { isMainThread, workerData } from 'node:worker_threads';
import { codeRoot } from '../product-integration.mjs';
import { preparationSteps } from '../../../verification/pr/run.mjs';
import { parseArgs } from 'node:util';
import { acceptanceCli } from './run.mjs';
import { assertToolchain } from '../verification.mjs';
import { releasePlan, run, repositoryStep, runPullRequest } from '../../../verification/verify.mjs';
import { parsePressayReleasePlatforms } from '../../../distribution/release-platforms.mjs';
// Windows release preparation can overlap the database rehearsal. Its receipt
// is distinct from both a PR verdict and the subsequent platform gates.
export function releaseCiPlan(platforms) {
  return {
    scope: { kind: 'release', platforms },
    commands: [...preparationSteps(platforms), repositoryStep()],
  };
}

function prepareWindowsRelease({ base, head, platforms }) {
  if (![base, head].every((ref) => /^[a-f0-9]{40}$/u.test(ref ?? '')) || !Array.isArray(platforms))
    throw Error('Invalid release CI range');
  const selected = parsePressayReleasePlatforms(platforms.join(',') || 'none');
  delete process.env.DF_PRESSAY_PR_MOBILE_PLATFORMS;
  delete process.env.DF_PRESSAY_RELEASE_PLATFORMS;
  assertToolchain();
  execFileSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: codeRoot });
  runPullRequest(() => releaseCiPlan(selected), undefined, { expectedHead: head, base });
}

if (!isMainThread && workerData?.windowsRelease) prepareWindowsRelease(workerData.windowsRelease);
else if (isMainThread && import.meta.main)
  try {
    const args = process.argv.slice(2);
    if (args[0] === '--') args.shift();
    const { values } = parseArgs({
      args,
      options: { candidate: { type: 'string' }, platforms: { type: 'string' } },
    });
    delete process.env.DF_PRESSAY_PR_MOBILE_PLATFORMS;
    delete process.env.DF_PRESSAY_RELEASE_PLATFORMS;
    delete process.env.DF_PR_HEAD;
    delete process.env.DF_PR_BASE;
    assertToolchain();
    if (values.candidate !== undefined) await acceptanceCli('release', args);
    else {
      const platforms = parsePressayReleasePlatforms(values.platforms);
      if (process.platform === 'win32' && process.env.DF_PRESSAY_RELEASE_BASE) {
        prepareWindowsRelease({
          base: process.env.DF_PRESSAY_RELEASE_BASE,
          head: process.env.DF_PRESSAY_RELEASE_HEAD,
          platforms,
        });
      }
      run(releasePlan(platforms), { platforms });
    }
  } catch (error) {
    console.error('[verify:release] ' + error.message);
    process.exitCode = 1;
  }
