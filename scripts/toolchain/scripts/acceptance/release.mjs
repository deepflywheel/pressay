#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { acceptanceCli } from './run.mjs';
import { assertToolchain } from '../verification.mjs';
import { releasePlan, run } from '../../../verification/verify.mjs';
import { parsePressayReleasePlatforms } from '../../../distribution/release-platforms.mjs';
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
    run(releasePlan(platforms), { platforms });
  }
} catch (error) {
  console.error('[verify:release] ' + error.message);
  process.exitCode = 1;
}
