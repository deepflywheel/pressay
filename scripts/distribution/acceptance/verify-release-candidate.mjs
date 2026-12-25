#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { plan, run, releaseGateEvidencePath } from '../../verification/verify.mjs';
import { createHash } from 'node:crypto';
import {
  spawnWithResourceLocks,
  assertResourceLockContext,
} from '../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';
import { openWindowsHost } from '../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { runWindowsPackageProbe } from '../../../apps/desktop/scripts/windows-package/run-windows-package-probe.mjs';
import { clientTargets } from '../publish-release.mjs';
import { verifyAndroidReleaseArtifacts } from '../../../apps/mobile/scripts/store/release-android.mjs';
import {
  assertPressayReleaseSupport,
  candidateClients,
  verifyReleaseArchives,
} from './release-inputs.mjs';
import { artifactSnapshot } from '../../../scripts/toolchain/scripts/acceptance/run.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const [file, locked, platform] = process.argv.slice(2);
if (!file || (locked && locked !== '--resource-locked')) throw new Error('必须指定冻结的发布候选');
const candidate = JSON.parse(fs.readFileSync(file));
assertPressayReleaseSupport(candidate);
const declared = new Set(
  artifactSnapshot(root, 'pressay', candidate.artifacts).map((item) =>
    path.resolve(root, item.path),
  ),
);
const owned = (name) => {
  const resolved = path.resolve(root, name);
  if (!declared.has(fs.realpathSync(resolved))) throw new Error('平台输入没有绑定候选产物清单');
  return resolved;
};
if (locked) {
  const input = candidate.platformInputs[platform];
  if (platform !== 'windows') throw new Error('未知独占候选验证');
  assertResourceLockContext(['windows-host', 'worktree'], root);
  const manifest = JSON.parse(fs.readFileSync(owned(input.manifest)));
  if (manifest.version !== candidate.previousVersions?.windows)
    throw new Error('Windows 初始安装不是上一发布版本');
  if (manifest.updateVersion !== candidate.version)
    throw new Error('Windows 升级目标不是发布候选版本');
  const files = Object.fromEntries(
    Object.entries(input.files).map(([name, value]) => [name, owned(value)]),
  );
  const session = await openWindowsHost();
  try {
    await runWindowsPackageProbe(session, { manifest, testSigning: false, hostFiles: files });
  } finally {
    await session.close();
  }
} else {
  await verifyReleaseArchives(candidate, owned);
  if (process.platform === 'win32')
    process.env.DF_PRESSAY_RELEASE_BACKEND = candidate.platforms.includes('backend') ? '1' : '0';
  const platforms = candidateClients(candidate);
  const commands = plan({ profile: 'release', platforms }).filter(
    (step) => !['windows-package', 'macos-update'].includes(step.gateId),
  );
  run(commands, { profile: 'release', platforms, frozenCandidate: file });
  const actualGates = [];
  for (const p of platforms) {
    if (p === 'windows') {
      const input = candidate.platformInputs.windows;
      const formal = clientTargets.windows.collect(candidate.version, candidate.head);
      const installer = owned(path.join(clientTargets.windows.packageDir, formal.installer));
      if (owned(input.files.updateInstaller) !== installer)
        throw new Error('Windows 升级件不是当前 HEAD 的正式发布件');
      for (const item of formal.files)
        owned(path.join(clientTargets.windows.packageDir, item.name));
      const result = spawnWithResourceLocks(
        process.execPath,
        [fileURLToPath(import.meta.url), file, '--resource-locked', p],
        { cwd: root, resources: ['windows-host', 'worktree'], stdio: 'inherit' },
      );
      if (result.error || result.status !== 0) throw new Error('Windows 实际候选安装升级失败');
      actualGates.push('windows-package');
    } else if (p === 'android') {
      // No install/upgrade lane: verify the frozen APK itself (release certificate, package,
      // versionName/versionCode via apksigner and aapt2) and its SHA-256 file and feed.
      const input = candidate.platformInputs.android.files;
      const dir = clientTargets.android.packageDir;
      const artifacts = verifyAndroidReleaseArtifacts(dir, candidate.version);
      const roles = {
        apk: artifacts.installer,
        checksum: `${artifacts.installer}.sha256`,
        feed: clientTargets.android.feed,
      };
      for (const [role, name] of Object.entries(roles))
        if (owned(input[role]) !== owned(path.join(clientTargets.android.packageDir, name)))
          throw new Error(`Android 候选 ${role} 不是当前版本的正式发布件`);
      actualGates.push('android-package');
    } else if (p === 'macos') {
      const input = candidate.platformInputs.macos;
      const manifestFile = owned(input.manifest);
      const manifest = JSON.parse(fs.readFileSync(manifestFile));
      const formal = clientTargets.macos.collect(candidate.version, candidate.head);
      for (const item of formal.files) owned(path.join(clientTargets.macos.packageDir, item.name));
      const previous = manifest.artifacts?.find((item) => item.lane === 'old');
      if (previous?.version !== candidate.previousVersions?.macos)
        throw new Error('macOS 初始安装不是上一发布版本');
      const next = manifest.artifacts?.find((item) => item.lane === 'new');
      if (next?.version !== candidate.version) throw new Error('macOS 升级目标不是发布候选版本');
      const formalZip = formal.files.find((item) => item.name.endsWith('.zip'));
      if (!formalZip || next.zip.sha256 !== formalZip.sha256)
        throw new Error('macOS 升级 ZIP 不是本次正式发布件');
      for (const item of manifest.artifacts ?? [])
        for (const key of ['zip', 'dmg', 'metadata']) {
          if (item[key]) owned(path.join(path.dirname(manifestFile), item[key].path));
        }
      const result = spawnWithResourceLocks(
        process.execPath,
        [
          'apps/desktop/scripts/mac-package/run-mac-update-smoke.mjs',
          '--candidate-root',
          path.dirname(manifestFile),
        ],
        { cwd: root, resources: ['df-macos-e2e', 'macos-desktop', 'worktree'], stdio: 'inherit' },
      );
      if (result.error || result.status !== 0) throw new Error('macOS 实际候选安装升级失败');
      actualGates.push('macos-update');
    }
  }
  const evidence = releaseGateEvidencePath(candidate.head);
  const receipt = JSON.parse(fs.readFileSync(evidence));
  receipt.frozenCandidateSha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  receipt.artifacts = artifactSnapshot(root, 'pressay', candidate.artifacts);
  receipt.steps.push(
    ...actualGates.map((id) => ({ name: `pressay/${id}`, status: 'passed', exitCode: 0 })),
  );
  fs.writeFileSync(evidence, JSON.stringify(receipt, null, 2) + '\n');
}
