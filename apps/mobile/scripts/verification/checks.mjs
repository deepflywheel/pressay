import { mobileExecution } from './execution.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { withReceipt } from '../../../../scripts/verification/pr/reuse.mjs';

function check(script) {
  const start = performance.now();
  const result = withReceipt({ gateId: 'mobile:' + script }, () => {
    const child = spawnSync('pnpm', ['run', script], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    if (child.error || child.status !== 0) throw child.error ?? new Error(script + ' failed');
    return { status: 'passed', exitCode: 0 };
  });
  console.log('[mobile]', script, Math.round(performance.now() - start), 'ms', result.status);
}
check('locales:check');
const javascript = () => ['lint', 'typecheck', 'test:coverage'].forEach(check);
if (process.argv.includes('--copy-only')) javascript();
else if (mobileExecution().parallel) {
  const start = performance.now();
  const native = new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['run', 'test:native'], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    child.once('error', reject);
    child.once('close', (code) => {
      console.log('[mobile] test:native', Math.round(performance.now() - start), 'ms', code);
      if (code === 0) resolve();
      else reject(new Error('Native checks failed'));
    });
  });
  const outcomes = await Promise.allSettled([native, Promise.resolve().then(javascript)]);
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
} else {
  javascript();
  check('test:native');
}
