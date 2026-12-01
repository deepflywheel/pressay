#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { nextUpdateVersion } from '../update-version.mjs';
import { timeBuildPhase } from '../build-timing.mjs';
import { runMacUpdateBuilds } from './mac-update-builds.mjs';

import {
  assertCurrentMacUpdatePackage,
  macUpdateFileProof,
  macUpdateSmokeRoot,
  writeMacUpdateManifest,
} from './mac-update-provenance.mjs';

if (process.platform !== 'darwin') {
  throw new Error('Squirrel/ShipIt 打包态升级 smoke 只在 macOS 构建');
}

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const currentVersion = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')).version;
const versions = [currentVersion, nextUpdateVersion(currentVersion)];
const require = createRequire(import.meta.url);
const electronBuilderCli = require.resolve('electron-builder/out/cli/cli.js');

const args = process.argv.slice(2);
if (
  args.length &&
  (args.length !== 2 || args[0] !== '--concurrency' || !['1', '2'].includes(args[1]))
) {
  throw new Error('仅接受 --concurrency 1|2');
}
const concurrency = args.length ? Number(args[1]) : 2;

rmSync(macUpdateSmokeRoot, { recursive: true, force: true });
mkdirSync(macUpdateSmokeRoot, { recursive: true });

const commands = versions.map((version, index) => {
  const lane = index === 0 ? 'old' : 'new';
  const output = path.join(macUpdateSmokeRoot, lane);
  const temporary = path.join(output, '.tmp');
  mkdirSync(temporary, { recursive: true });
  return {
    phase: `macos:package:${lane}`,
    command: process.execPath,
    args: [
      electronBuilderCli,
      '--config',
      'electron-builder.update-smoke.mjs',
      '--mac',
      '--universal',
      '--publish',
      'never',
    ],
    options: {
      cwd: appRoot,
      env: {
        ...process.env,
        TMPDIR: temporary,
        PRESSAY_UPDATE_SMOKE_VERSION: version,
        PRESSAY_UPDATE_SMOKE_OUTPUT: output,
        PRESSAY_UPDATE_SMOKE_LANE: lane,
      },
    },
  };
});
await runMacUpdateBuilds(commands, { concurrency });

const artifacts = [];
for (const [index, version] of versions.entries()) {
  const lane = index === 0 ? 'old' : 'new';
  const output = path.join(macUpdateSmokeRoot, lane);
  const zip = onlyMatching(output, (name) => name.endsWith('.zip'));
  const metadata = path.join(output, 'latest-mac.yml');
  if (!existsSync(metadata)) throw new Error(`缺少 Squirrel 更新 metadata：${metadata}`);
  const dmg = lane === 'old' ? onlyMatching(output, (name) => name.endsWith('.dmg')) : null;
  timeBuildPhase(`macos:verify-zip:${lane}`, () => verifySignedZip(zip, version));
  artifacts.push({
    lane,
    version,
    zip: macUpdateFileProof(zip),
    metadata: macUpdateFileProof(metadata),
    ...(dmg ? { dmg: macUpdateFileProof(dmg) } : {}),
  });
}

writeMacUpdateManifest(artifacts);
assertCurrentMacUpdatePackage();
process.stdout.write(`[pressay] 当前源码已生成同签名升级对：${versions.join(' → ')}\n`);

function onlyMatching(directory, predicate) {
  const matches = readdirSync(directory)
    .filter(predicate)
    .map((name) => path.join(directory, name));
  if (matches.length !== 1) {
    throw new Error(`期望 ${directory} 恰有一个目标产物，实际 ${matches.length}`);
  }
  return matches[0];
}

function verifySignedZip(zip, expectedVersion) {
  const temporary = path.join(macUpdateSmokeRoot, `.verify-${expectedVersion}`);
  mkdirSync(temporary, { recursive: true });
  try {
    execFileSync('ditto', ['-x', '-k', zip, temporary], { stdio: 'inherit' });
    const bundle = path.join(temporary, 'Pressay.app');
    execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', bundle], {
      stdio: 'inherit',
    });
    const actualVersion = execFileSync(
      '/usr/libexec/PlistBuddy',
      ['-c', 'Print :CFBundleShortVersionString', path.join(bundle, 'Contents/Info.plist')],
      { encoding: 'utf8' },
    ).trim();
    if (actualVersion !== expectedVersion) {
      throw new Error(`bundle 版本不匹配：${actualVersion} != ${expectedVersion}`);
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
