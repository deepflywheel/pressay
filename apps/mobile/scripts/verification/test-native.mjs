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
  const scripts = mobileNativeChecks(platforms);
  const combine = process.env.DF_PR_HEAD && scripts.includes('test:android:instrumentation');
  for (const script of scripts) {
    if (combine && script === 'test:android') continue;
    const started = performance.now();
    const args = ['run', script];
    const result = spawnSync('pnpm', args, { cwd: mobileRoot, stdio: 'inherit' });
    console.log(
      '[mobile-native]',
      script,
      Math.round(performance.now() - started),
      'ms',
      result.status,
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
}
