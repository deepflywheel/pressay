#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertNoExternalSimulatorSelection,
  machineLockArguments,
} from '../ios-xctest-control.mjs';

if (process.platform !== 'darwin') throw new Error('iOS XCTest 只能在 macOS + Xcode 上执行。');
assertNoExternalSimulatorSelection(process.env);

const scriptsRoot = path.dirname(fileURLToPath(import.meta.url));
const worker = path.join(scriptsRoot, 'test-ios-xctest-locked.mjs');
const result = spawnSync('/usr/bin/lockf', machineLockArguments(worker), {
  env: process.env,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
