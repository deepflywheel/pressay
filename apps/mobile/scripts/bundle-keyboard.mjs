#!/usr/bin/env node
/**
 * JS bundle on keyboard surface: a unique packaging command for both ends.
 *
 * The keyboard is the second entry point (index.keyboard.js). It is built separately from the host app's bundle, and all build variants are included in the package.
 * The keyboard extension and IME are not connected to Metro. First, Metro generates JS, and then uses hermesc of the same version as the runtime to compile it into bytecode.
 * The first frame must be complete, and cold start should not take too much time to parse the source code.
 *
 *   node scripts/bundle-keyboard.mjs --platform android --bundle-out <file> --assets-out <dir>
 *   node scripts/bundle-keyboard.mjs --platform ios --bundle-out <file> --assets-out <dir> --hermesc <path>
 *
 * In Android, hermesc relies on the `hermes-compiler` package containing pre-compiled components, which are no longer included with react-native since version 0.82.
 * iOS must use the version of hermes-engine included in Pods.
 * The bytecode version must be consistent with the runtime of the extended link—explicitly passed by the caller (Xcode build phase).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMobileBuildDirectory } from './mobile-artifacts.mjs';
import { resolveHermesCompiler } from './hermes-compiler.mjs';

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function option(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

const platform = option('platform');
const bundleOut = option('bundle-out');
const assetsOut = option('assets-out');
if (!['android', 'ios'].includes(platform ?? '') || !bundleOut || !assetsOut) {
  console.error(
    '用法：bundle-keyboard.mjs --platform android|ios --bundle-out <file> --assets-out <dir> [--hermesc <path>]',
  );
  process.exit(2);
}

const hermesc = option('hermesc') ?? resolveHermesCompiler(mobileRoot);
if (!existsSync(hermesc)) {
  // Compiler deficiency results in an explicit failure: returning the plaintext JS will slow down the first frame, but the build will still succeed. This degradation will go unnoticed.
  console.error(`找不到 hermesc：${hermesc}`);
  process.exit(1);
}

const scratch = createMobileBuildDirectory('keyboard-');
const source = join(scratch, 'keyboard.js');
try {
  mkdirSync(dirname(resolve(bundleOut)), { recursive: true });
  mkdirSync(resolve(assetsOut), { recursive: true });
  execFileSync(
    process.platform === 'win32'
      ? process.execPath
      : join(mobileRoot, 'node_modules/.bin/react-native'),
    [
      ...(process.platform === 'win32'
        ? [join(mobileRoot, 'node_modules/react-native/cli.js')]
        : []),
      'bundle',
      '--platform',
      platform,
      '--dev',
      'false',
      '--minify',
      'true',
      '--entry-file',
      'index.keyboard.js',
      '--bundle-output',
      source,
      '--assets-dest',
      resolve(assetsOut),
    ],
    { cwd: mobileRoot, stdio: 'inherit' },
  );
  execFileSync(
    hermesc,
    ['-emit-binary', '-O', '-max-diagnostic-width=80', '-out', resolve(bundleOut), source],
    { stdio: 'inherit' },
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
