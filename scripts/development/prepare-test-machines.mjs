import { imageIdentity, recordBase } from './cache/guest-seed.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { codeRoot } from '../runtime/local-environment.mjs';
import { parseAvdExpectation } from '../../scripts/toolchain/scripts/platform-testing/android-emulator-selection.mjs';
// The configured system test image is used as a read-only input; each worktree has its own write-once copy of the disk.
export function prepareTestMachines({
  sourceHome = path.join(os.homedir(), '.tart'),
  targetHome = path.resolve(codeRoot, 'artifacts/tart'),
  platforms = ['android', 'macos'],
} = {}) {
  const sourceAvd = path.join(os.homedir(), '.android/avd/Pressay_API_35.avd/config.ini');
  const avdRoot = path.join(codeRoot, 'node_modules/.cache/pressay/android/avd');
  const targetAvd = path.join(avdRoot, 'Pressay_API_35.avd');
  if (platforms.includes('android') && fs.existsSync(sourceAvd) && !fs.existsSync(targetAvd)) {
    const config = fs.readFileSync(sourceAvd, 'utf8');
    const expected = parseAvdExpectation(config);
    fs.mkdirSync(targetAvd, { recursive: true });
    fs.writeFileSync(path.join(targetAvd, 'config.ini'), config);
    fs.writeFileSync(
      path.join(avdRoot, 'Pressay_API_35.ini'),
      `avd.ini.encoding=UTF-8\npath=${targetAvd}\ntarget=android-${expected.api}\n`,
    );
  }
  if (process.platform !== 'darwin' || !platforms.includes('macos')) return;
  for (const name of ['df-macos-e2e-base', 'df-macos-host-base']) {
    const source = path.join(sourceHome, 'vms', name),
      target = path.join(targetHome, 'vms', name);
    if (fs.existsSync(target) || !fs.existsSync(source)) continue;
    const listing = spawnSync('tart', ['list', '--format', 'json'], {
      encoding: 'utf8',
      env: { ...process.env, TART_HOME: sourceHome },
    });
    if (listing.status !== 0) throw Error('无法核验系统测试镜像状态');
    const machine = JSON.parse(listing.stdout).find((vm) => (vm.Name ?? vm.name) === name);
    if (!machine || String(machine.State ?? machine.state).toLowerCase() !== 'stopped')
      throw Error(`测试镜像 ${name} 必须停止后才能物化`);
    const original = name === 'df-macos-e2e-base' ? imageIdentity(source) : null;
    const stage = target + `.${process.pid}.tmp`;
    fs.mkdirSync(stage, { recursive: true });
    try {
      for (const file of ['config.json', 'disk.img', 'nvram.bin']) {
        const copied = spawnSync(
          '/bin/cp',
          ['-c', path.join(source, file), path.join(stage, file)],
          { stdio: 'inherit' },
        );
        if (copied.status !== 0) throw Error('无法建立产品内的 APFS 写时复制测试镜像');
      }
      fs.renameSync(stage, target);
      const configured = spawnSync('tart', ['set', name, '--random-mac'], {
        env: { ...process.env, TART_HOME: targetHome },
        stdio: 'inherit',
      });
      if (configured.status !== 0) {
        fs.rmSync(target, { recursive: true, force: true });
        throw Error('测试镜像身份初始化失败');
      }
      if (original) recordBase(targetHome, source, original);
      console.log(`[machines] 已物化 ${name} 到产品 artifacts/tart`);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
}
if (import.meta.main) {
  const platforms = process.argv.slice(2);
  if (platforms.some((platform) => !['android', 'macos'].includes(platform)))
    throw new Error('未知测试机器平台');
  prepareTestMachines(platforms.length ? { platforms } : {});
}
