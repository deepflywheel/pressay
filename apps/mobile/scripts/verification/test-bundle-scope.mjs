#!/usr/bin/env node
/**
 * Package reverse check: Run the entire entry points in the root directory of the application on both iOS and Android.
 * (The official JS package for index*.js, the host app, and the keyboard surface. The sourcemap is handed over to a human for verification.)
 * Verify that each source file in the package is within the scope of influence of the platform. Failure to generate the package also results in failure.
 */
import { mobileExecution } from './execution.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBundleScope } from '../../../../scripts/distribution/transaction/attestation.mjs';
import {
  parsePressayReleasePlatforms,
  selectedPressayReleasePlatforms,
} from '../../../../scripts/distribution/release-platforms.mjs';
import runtime from '../metro-runtime.cjs';

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.resolve(mobileRoot, '../../artifacts/mobile/js');
const entries = readdirSync(mobileRoot)
  .filter((name) => /^index(?:\.[a-z]+)?\.js$/u.test(name))
  .sort();
if (!entries.includes('index.js')) throw new Error('移动端根目录缺少主入口 index.js');
mkdirSync(out, { recursive: true });

const platforms =
  selectedPressayReleasePlatforms() ??
  parsePressayReleasePlatforms(process.env.DF_PRESSAY_PR_MOBILE_PLATFORMS);
const selected = ['ios', 'android'].filter(
  (name) => platforms === null || platforms.includes(name),
);
const parallel = mobileExecution().parallel && selected.length > 1;

// Each platform owns its bundles, maps and assets. Keep entries in the same
// platform serial and bound Metro workers when both platforms run together.
async function checkPlatform(platform) {
  const maps = [];
  for (const entry of entries) {
    const name = `${platform}-${path.basename(entry, '.js')}`;
    const map = path.join(out, `${name}.map`);
    await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          path.join(mobileRoot, 'node_modules/react-native/cli.js'),
          'bundle',
          ...(parallel ? ['--max-workers', '4'] : []),
          '--platform',
          platform,
          '--dev',
          'false',
          '--entry-file',
          entry,
          '--bundle-output',
          path.join(out, `${name}.jsbundle`),
          '--sourcemap-output',
          map,
          '--assets-dest',
          path.join(out, `${name}-assets`),
        ],
        { cwd: mobileRoot, stdio: 'inherit' },
      );
      child.once('error', reject);
      child.once('close', (status, signal) => {
        if (status === 0) resolve();
        else reject(new Error('Metro ' + name + ' failed: ' + (signal ?? status)));
      });
    });
    if (entry === 'index.keyboard.js') {
      const sources = JSON.parse(readFileSync(map, 'utf8')).sources;
      if (sources.some((source) => /react-native-purchases|store-purchases/u.test(source))) {
        throw new Error(`${platform} 键盘 bundle 不得包含支付 SDK 或购买控制器`);
      }
      if (sources.some((source) => /heroui-native|react-native-true-sheet/u.test(source))) {
        throw new Error(
          `${platform} 键盘 bundle 不得包含主 App 的 HeroUI Native 或 TrueSheet 组件`,
        );
      }
    }
    runtime.assertRuntimeSingletons(JSON.parse(readFileSync(map, 'utf8')).sources, name);
    maps.push(map);
  }
  const { files } = assertBundleScope({ platforms: [platform], inputs: maps });
  console.log(`[包反查] ${platform}：${entries.join('、')} 读入的 ${files} 个文件都在平台范围内。`);
}

if (parallel) {
  const results = await Promise.allSettled(selected.map(checkPlatform));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
} else {
  for (const platform of selected) await checkPlatform(platform);
}
