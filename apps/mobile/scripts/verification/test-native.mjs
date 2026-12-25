import { windowsPnpm } from '../../../../scripts/runtime/windows-pnpm.mjs';
import { mobileExecution } from './execution.mjs';
import { spawn } from 'node:child_process';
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
export async function runNativeChecks(scripts, parallel, run) {
  // In parallel mode the instrumentation Gradle invocation also executes the unit tasks.
  const combined = parallel && scripts.includes('test:android:instrumentation');
  const tasks = scripts.filter((name) => !combined || name !== 'test:android');
  if (combined && tasks.includes('test:ios')) {
    for (const name of tasks.filter(
      (name) => !['test:ios', 'test:android:instrumentation'].includes(name),
    ))
      await run(name);
    const results = await Promise.allSettled(
      ['test:ios', 'test:android:instrumentation'].map(async (name) => run(name)),
    );
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } else {
    for (const name of tasks) await run(name);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const platforms =
    parsePressayReleasePlatforms(process.env.DF_PRESSAY_PR_MOBILE_PLATFORMS) ??
    selectedPressayReleasePlatforms();
  const mobileRoot = fileURLToPath(new URL('../../', import.meta.url));
  const scripts = mobileNativeChecks(platforms);
  await runNativeChecks(scripts, mobileExecution().parallel, async (script) => {
    const started = performance.now();
    const status = await new Promise((resolve, reject) => {
      const [command, args] =
        process.platform === 'win32' ? windowsPnpm(['run', script]) : ['pnpm', ['run', script]];
      const child = spawn(command, args, { cwd: mobileRoot, stdio: 'inherit' });
      child.once('error', reject);
      child.once('close', resolve);
    });
    console.log('[mobile-native]', script, Math.round(performance.now() - started), 'ms', status);
    if (status !== 0) throw new Error(script + ' failed: ' + status);
  });
}
