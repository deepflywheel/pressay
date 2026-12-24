#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  E2E_CHANNEL_PATH,
  resolveE2ERoute,
} from '../../../../scripts/toolchain/scripts/agent-delivery/macos-routing.mjs';
import { stageFrozenMacUpdateInput } from './mac-update-input.mjs';
import { macUpdateSmokeRoot } from './mac-update-provenance.mjs';
import { macSigningIdentity } from '../../../../scripts/toolchain/scripts/store-release/signing-inputs.mjs';
import { assertResourceLockContext } from '../../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';

if (process.platform !== 'darwin') {
  throw new Error('打包态 macOS 更新门禁必须在 macOS 执行');
}

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const gitRoot = path.resolve(appRoot, '../..');
assertResourceLockContext(['df-macos-e2e', 'macos-desktop', 'worktree'], gitRoot);
const stagedArtifacts = path.join(appRoot, 'dist-update-smoke-input');
const guestArtifacts = path.posix.join(
  '/Users/admin/work/run',
  path.relative(gitRoot, stagedArtifacts).split(path.sep).join('/'),
);
const route = resolveE2ERoute();
const signingIdentity = macSigningIdentity();

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--candidate-root'))
  throw new Error('更新验收仅接受 --candidate-root <冻结产物目录>');
const inputRoot = args.length ? path.resolve(args[1]) : macUpdateSmokeRoot;
if (!args.length) run('pnpm', ['--dir', appRoot, 'run', 'package:mac:update-smoke'], gitRoot);

let gateStatus = 1;
if (route.route === 'host') {
  if (args.length) throw new Error('正式 ZIP 重启验收需要隔离的 macOS 客机');
  console.warn(
    `[pressay-update] ${route.localHostName} 没有 df-macos-e2e 客机，回退宿主；` +
      '测试会安装并启动临时 Pressay.app',
  );
  gateStatus = run(
    '/usr/bin/env',
    [
      `PRESSAY_UPDATE_SMOKE_ROOT=${inputRoot}`,
      './node_modules/.bin/playwright',
      'test',
      '--config',
      'playwright.update-smoke.config.ts',
    ],
    appRoot,
    false,
  );
} else {
  console.log(`[pressay-update] ${route.localHostName} 使用 df-macos-e2e 客机`);
  rmSync(stagedArtifacts, { recursive: true, force: true });
  if (args.length) stageFrozenMacUpdateInput(inputRoot, stagedArtifacts);
  else renameSync(inputRoot, stagedArtifacts);
  try {
    gateStatus = run(
      E2E_CHANNEL_PATH,
      [
        'run',
        'apps/desktop',
        '--formal',
        '--',
        'env',
        `PRESSAY_UPDATE_SMOKE_ROOT=${guestArtifacts}`,
        `PRESSAY_UPDATE_TARGET=${args.length ? 'production' : 'smoke'}`,
        `DF_PRESSAY_MAC_SIGNING_IDENTITY=${signingIdentity}`,
        './node_modules/.bin/playwright',
        'test',
        '--config',
        'playwright.update-smoke.config.ts',
      ],
      gitRoot,
      false,
    );
  } finally {
    if (!args.length && existsSync(macUpdateSmokeRoot)) {
      rmSync(macUpdateSmokeRoot, { recursive: true, force: true });
    }
    if (args.length) rmSync(stagedArtifacts, { recursive: true, force: true });
    else renameSync(stagedArtifacts, inputRoot);
  }
}
if (gateStatus !== 0) process.exit(gateStatus);

function run(command, args, cwd, exitOnFailure = true) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  const status = result.status ?? 1;
  if (exitOnFailure && status !== 0) process.exit(status);
  return status;
}
