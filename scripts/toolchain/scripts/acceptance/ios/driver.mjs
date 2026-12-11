#!/usr/bin/env node
/**
 * Builds and serves the on-device acceptance driver (an XCUITest bundle that listens on port 8100).
 *
 *   node scripts/toolchain/scripts/acceptance/ios/driver.mjs build --device <udid>
 *   node scripts/toolchain/scripts/acceptance/ios/driver.mjs serve --device <udid>
 *
 * `build` needs DF_DEVELOPMENT_TEAM and the xcodeproj gem. `serve` keeps the test runner and the
 * iproxy forward alive until interrupted; keep it running while acceptance:ios runs.
 */
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../../..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { device: { type: 'string' }, port: { type: 'string', default: '8100' } },
});
if (!values.device) throw new Error('--device <udid> is required');
const project = path.join(root, 'artifacts/acceptance/ios-driver');
const base = [
  '-project',
  path.join(project, 'PressayDriver.xcodeproj'),
  '-scheme',
  'DriverUITests',
  '-destination',
  `id=${values.device}`,
  '-derivedDataPath',
  path.join(project, 'derived'),
];

if (positionals[0] === 'build') {
  const generated = spawnSync('ruby', [path.join(here, 'driver/generate-project.rb'), project], {
    stdio: 'inherit',
  });
  if (generated.status !== 0) process.exit(generated.status ?? 1);
  const built = spawnSync(
    'xcodebuild',
    [
      ...base,
      '-allowProvisioningUpdates',
      '-allowProvisioningDeviceRegistration',
      'build-for-testing',
    ],
    { encoding: 'utf8', maxBuffer: 1 << 30 },
  );
  const lines = `${built.stdout ?? ''}${built.stderr ?? ''}`.split('\n');
  console.log(
    lines
      .filter((line) => /error|SUCCEEDED|FAILED/u.test(line))
      .slice(-25)
      .join('\n'),
  );
  process.exit(built.status ?? 1);
}
if (positionals[0] !== 'serve') throw new Error('usage: driver.mjs build|serve --device <udid>');

const forward = spawn('iproxy', ['-u', values.device, `${values.port}:8100`], { stdio: 'ignore' });
process.on('exit', () => forward.kill());
process.on('SIGINT', () => process.exit(0));
// The runner exits whenever the device disconnects or the test host is killed; restart it.
for (;;) {
  const runner = spawn(
    'xcodebuild',
    [...base, 'test-without-building', '-only-testing:DriverUITests/DriverUITests/testServe'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  for (const stream of [runner.stdout, runner.stderr]) {
    stream.on('data', (chunk) => {
      const text = String(chunk);
      if (/error|Test Case|failed/iu.test(text)) process.stdout.write(text.slice(0, 400));
    });
  }
  await new Promise((resolve) => runner.on('exit', resolve));
  console.log('[driver] runner exited; restarting in 3 s');
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
