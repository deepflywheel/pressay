#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { libraryOutput, prepareLibraryOutput } from '../../toolchain/scripts/library-output.mjs';
import { typecheckComponents } from '../../toolchain/scripts/typecheck-dependencies.mjs';
import { prepareDesktopRuntime } from '../../../apps/desktop/scripts/desktop-artifacts.mjs';
import { localEnvironment } from '../../runtime/local-environment.mjs';

import {
  assertPressayGuestContext,
  assertPressayRunToken,
  createPressayChannelRunArgs,
  createPressayE2EBuildCommand,
} from './desktop-execution.mjs';
import {
  E2E_CHANNEL_PATH,
  resolveE2ERoute,
} from '../../../scripts/toolchain/scripts/agent-delivery/macos-routing.mjs';

/**
 * Pressay Desktop E2E Access Control (the verification rules step execution).
 * The website's seamless browser E2E session is executed by web-e2e gate on the host, without the need for this script.
 *
 * Desktop E2E runs on the host, which reserves the keyboard focus, global input hooks, and foreground windows. It also writes test text into the system.
 * The user is currently positioned at (the verification rules). Therefore, this script only performs operations related to that location.
 * Three things, all following the hard rules of machine routing:
 *
 * The channel entry is fixed within the repository (scripts/toolchain/scripts/e2e-vm/df-macos-e2e); Tart and its base image jointly determine whether the local machine has an E2E client.
 * If there are passenger aircraft, they must be entered; if there are no passenger aircraft, the same build and test process will be executed on the host.
 * Named Machine (machine-capabilities.mjs) declares the passenger aircraft as a mandatory capability; no backtracking from the host is allowed in case of missing or failed capabilities.
 * Once the passenger aircraft is selected, any doctor, synchronization, or workload failures will result in a direct failure, without any possibility of reverting.
 */

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const gitRoot = path.resolve(scriptDir, '../../..');
const channelBinary = E2E_CHANNEL_PATH;

const hub =
  process.argv[2] === '--guest' ? process.argv[4] === '--hub' : process.argv[2] === '--hub';
const suites = [
  {
    name: 'desktop',
    project: 'apps/desktop',
    test: [
      './node_modules/.bin/playwright',
      'test',
      ...(hub
        ? ['(launch|auth-onboarding|hub-scroll|appearance|modes|updates)\\.e2e\\.spec\\.ts$']
        : []),
    ],
  },
];

if (process.argv[2] === '--guest') {
  const runToken = process.argv[3];
  assertPressayRunToken(runToken);
  assertPressayGuestContext({
    gitMetadataPresent: existsSync(path.join(gitRoot, '.git')),
  });
  const workspace = path.join(gitRoot);
  for (const { packageRoot, manifest } of typecheckComponents(workspace).values()) {
    const output = libraryOutput(gitRoot, packageRoot, manifest.dfLibraryBuild);
    if (output && existsSync(output.dist)) prepareLibraryOutput(output, packageRoot);
  }
  prepareDesktopRuntime();
  runSuites(runToken);
  process.exit(0);
}

const runToken = randomUUID();
const route = resolveE2ERoute();
if (route.route === 'guest') {
  console.log(`[pressay-e2e] ${route.localHostName} 使用 df-macos-e2e 客机`);
  const result = spawnSync(
    channelBinary,
    [...createPressayChannelRunArgs(gitRoot, runToken), ...(hub ? ['--hub'] : [])],
    {
      cwd: gitRoot,
      stdio: 'inherit',
    },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
} else {
  console.warn(
    `[pressay-e2e] ${route.localHostName} 没有 df-macos-e2e 客机，回退宿主；` +
      '测试可能征用前台窗口与全局输入资源',
  );
  const built = spawnSync('/bin/sh', ['-c', createPressayE2EBuildCommand()], {
    cwd: gitRoot,
    stdio: 'inherit',
  });
  if (built.status !== 0) process.exit(built.status ?? 1);
  runSuites(runToken, 'host');
}

function runSuites(runToken, execution = 'guest') {
  assertPressayRunToken(runToken);
  for (const suite of suites) {
    console.log(`[pressay-e2e] 在 ${execution} runner 内执行 ${suite.name} E2E`);
    const command = suite.test;
    const guestResult = spawnSync(command[0], command.slice(1), {
      cwd: path.join(gitRoot, suite.project),
      env: localEnvironment(process.env, path.join(gitRoot, suite.project)),
      stdio: 'inherit',
    });
    if (guestResult.status !== 0) process.exit(guestResult.status ?? 1);
  }
}
