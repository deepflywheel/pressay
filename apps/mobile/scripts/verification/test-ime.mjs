#!/usr/bin/env node
/**
 * Host behavior test for the core of the engine session.
 *
 * The shared `ime/cpp/PressayRime.cpp` at both ends is linked to the same version of librime on the host, and the actual loading during the build process is shown.
 * The compiled output is running `PressayRime.test.cpp`. The platform shell only performs type conversion, and the engine's behavior is finalized here.
 */
import { runRimeHost } from '../rime-wsl.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRimeSchema } from '../build-rime-schema.mjs';

const mobileRoot = fileURLToPath(new URL('../..', import.meta.url));
const cppDir = join(mobileRoot, 'ime/cpp');
const librimeRoot = join(mobileRoot, '../../artifacts/mobile/librime');
const outDir = join(mobileRoot, '../../artifacts/mobile/ime-test');

if (process.platform === 'win32') runRimeHost('test');
else {
  const schema = buildRimeSchema();
  const hostLib = join(librimeRoot, 'src/librime/build-host/lib');
  const depsLib = join(librimeRoot, 'dist/host/lib');
  const binary = join(outDir, 'pressay-rime-test');
  mkdirSync(outDir, { recursive: true });
  execFileSync(
    process.platform === 'linux' ? 'c++' : 'clang++',
    [
      '-std=c++17',
      '-O1',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-I',
      cppDir,
      '-I',
      join(librimeRoot, 'src/librime/src'),
      join(cppDir, 'PressayRime.cpp'),
      join(cppDir, 'PressayRime.test.cpp'),
      '-L',
      hostLib,
      '-lrime',
      `-Wl,-rpath,${hostLib}`,
      `-Wl,-rpath,${depsLib}`,
      '-o',
      binary,
    ],
    { stdio: 'inherit' },
  );

  const userDir = mkdtempSync(join(tmpdir(), 'pressay-ime-'));
  try {
    execFileSync(binary, [schema, userDir], { stdio: 'inherit' });
  } finally {
    rmSync(userDir, { recursive: true, force: true });
  }
}
