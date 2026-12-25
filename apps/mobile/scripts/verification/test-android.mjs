#!/usr/bin/env node
import { unitTasks } from './android-tasks.mjs';

import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { androidEnv, androidProjectRoot } from '../android-toolchain.mjs';

/**
 * Android Unit Testing (JVM, no simulator required).
 *
 * These test cases have always existed, but there has never been an execution entry point: The gradle side wiring is consistent (`app/build.gradle`)
 * The `testOptions` has even set the system properties for `pressay.speechFixtures`, but there is nothing
 * Command invoked `gradlew test`, resulting in `ProviderConformanceTest` —— Android IME protocol mirror
 * Anti-drift access control with `@deepflywheel/speech` - never failed once. The other half of TS has failed.
 * If Kotlin doesn't work on this side, it's like having only half of the access control system. The only reason it exists is for playback from both sides at the same time.
 *
 * According to the criteria in the verification rules, this layer is classified as 'derived exclusive' rather than 'host exclusive':
 * Pure JVM, no simulator, no keyboard focus, no global hooks, thus passing default acceptance.
 *
 * The toolchain is missing, resulting in an explicit failure. It will not be silently skipped. Silencing the skip would make this layer appear green all the time.
 * And it has never actually been run, which is exactly the state that this script aims to terminate.
 */

const { env } = androidEnv();
const androidDir = path.join(androidProjectRoot, 'android');

const result = spawnSync(
  process.platform === 'win32' ? 'cmd.exe' : path.join(androidDir, 'gradlew'),
  [
    ...(process.platform === 'win32'
      ? ['/d', '/c', 'gradlew.bat', '--project-dir', '.']
      : ['--project-dir', androidDir]),
    ...unitTasks,
    '--console=plain',
  ],
  { cwd: androidDir, env, stdio: 'inherit' },
);

if (result.error) throw result.error;
process.exit(result.status ?? 1);
