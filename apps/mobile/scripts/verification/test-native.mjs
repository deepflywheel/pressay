import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parsePressayReleasePlatforms,
  selectedPressayReleasePlatforms,
} from '../../../../scripts/distribution/release-platforms.mjs';

export function mobileNativeChecks(platforms) {
  return [
    'test:recording-codec',
    'test:ime',
    ...(platforms === null || platforms.includes('ios') ? ['test:ios'] : []),
    ...(platforms === null || platforms.includes('android')
      ? ['test:android', 'test:android:instrumentation']
      : []),
  ];
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const platforms =
    parsePressayReleasePlatforms(process.env.DF_PRESSAY_PR_MOBILE_PLATFORMS) ??
    selectedPressayReleasePlatforms();
  const mobileRoot = fileURLToPath(new URL('../../', import.meta.url));
  for (const script of mobileNativeChecks(platforms)) {
    const result = spawnSync('pnpm', ['run', script], { cwd: mobileRoot, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
}
