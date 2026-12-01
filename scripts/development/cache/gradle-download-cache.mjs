import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const stat = (file) => {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);

function withSetupLock(home, action) {
  const lock = path.join(home, '.df-download-cache-setup');
  const started = Date.now();
  while (true) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8'));
        if (pid > 0 && !alive(pid)) {
          fs.rmSync(lock, { recursive: true });
          continue;
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (Date.now() - started > 30000) throw new Error(`Gradle 缓存初始化锁未释放：${lock}`);
      pause();
    }
  }
  try {
    return action();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

function assertMigrationIdle(home) {
  const daemons = path.join(home, 'daemon');
  if (fs.existsSync(daemons))
    for (const version of fs
      .readdirSync(daemons, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())) {
      for (const name of fs.readdirSync(path.join(daemons, version.name))) {
        const pid = /^daemon-(\d+)\.out\.log$/u.exec(name)?.[1];
        if (pid && alive(Number(pid)))
          throw new Error(`请先停止当前 worktree 的 Gradle daemon，再迁移下载缓存：${home}`);
      }
    }
  // The Wrapper has not been created during the download period; only the Wrapper of the current component is checked, without blocking other worktrees.
  const owner = home.includes(path.sep + 'node_modules' + path.sep)
    ? home.split(path.sep + 'node_modules' + path.sep)[0]
    : path.dirname(home);
  if (process.platform === 'win32') {
    const command = `$ErrorActionPreference='Stop'; if (Get-CimInstance Win32_Process -Filter "Name='java.exe'" | Where-Object { $_.CommandLine -match 'GradleWrapperMain|org\\.gradle\\.launcher\\.GradleMain' -and $_.CommandLine -match [regex]::Escape('${owner.replaceAll("'", "''")}') }) { exit 3 }`;
    const result = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { encoding: 'utf8' },
    );
    if (result.status !== 0) throw new Error('无法确认 Wrapper 已停止，旧 Gradle 缓存保持原位');
  } else {
    const result = spawnSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error('无法核验 Gradle Wrapper 状态，旧缓存保持原位');
    for (const line of result.stdout.split('\n')) {
      const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
      if (!match || path.basename(match[2].trim()) !== 'java') continue;
      const java = spawnSync('ps', ['-p', match[1], '-o', 'args='], { encoding: 'utf8' });
      if (
        java.stdout?.includes(owner + path.sep) &&
        /GradleWrapperMain|org\.gradle\.launcher\.GradleMain/u.test(java.stdout || '')
      )
        throw new Error('Gradle Wrapper 正在运行，旧缓存保持原位；完成后重试');
    }
  }
}

function eachFile(root, action) {
  if (!fs.existsSync(root)) return;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) eachFile(file, action);
    else if (entry.isFile()) action(file);
  }
}

function mergeArtifacts(previous, target) {
  const root = path.join(previous, 'files-2.1');
  eachFile(root, (file) => {
    const relative = path.relative(root, file);
    const digest = path.basename(path.dirname(file));
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(digest)) return;
    const destination = path.join(target, 'files-2.1', relative);
    if (stat(destination)) return;
    const actual = createHash(digest.length === 40 ? 'sha1' : 'sha256')
      .update(fs.readFileSync(file))
      .digest('hex');
    if (actual !== digest) return;
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const stage = destination + `.df-${randomUUID()}.tmp`;
    try {
      fs.copyFileSync(file, stage, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      try {
        fs.linkSync(stage, destination);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    } finally {
      fs.rmSync(stage, { force: true });
    }
  });
}

function mergeDistributions(previous, target) {
  for (const distribution of fs
    .readdirSync(previous, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())) {
    if (!/^gradle-.+-(?:bin|all)$/u.test(distribution.name)) continue;
    for (const version of fs
      .readdirSync(path.join(previous, distribution.name), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())) {
      const source = path.join(previous, distribution.name, version.name);
      if (!fs.readdirSync(source).some((name) => name.endsWith('.zip.ok'))) continue;
      const destination = path.join(target, distribution.name, version.name);
      if (stat(destination)) continue;
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      const stage = destination + `.df-${randomUUID()}.tmp`;
      try {
        fs.cpSync(source, stage, { recursive: true, filter: (file) => !file.endsWith('.lck') });
        try {
          fs.renameSync(stage, destination);
        } catch (error) {
          if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
        }
      } finally {
        fs.rmSync(stage, { recursive: true, force: true });
      }
    }
  }
}

function connectCache(home, relative, shared) {
  const local = path.join(home, relative),
    target = path.join(shared, relative);
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(path.dirname(local), { recursive: true });
  if (fs.lstatSync(path.dirname(local)).isSymbolicLink())
    throw new Error(`Gradle 只允许共享下载子目录：${local}`);
  const existing = stat(local);
  if (existing?.isSymbolicLink()) {
    if (fs.realpathSync(local) !== fs.realpathSync(target))
      throw new Error(`Gradle 下载缓存已有不同指向，保留原位：${local}`);
    return;
  }
  let backup;
  if (existing) {
    if (!existing.isDirectory()) throw new Error(`Gradle 缓存不是目录：${local}`);
    if (fs.readdirSync(local).length) {
      assertMigrationIdle(home);
      if (relative === 'caches/modules-2') mergeArtifacts(local, target);
      else mergeDistributions(local, target);
      backup = path.join(
        home,
        '.df-previous-downloads',
        relative.replaceAll('/', '-') + '-' + randomUUID(),
      );
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.renameSync(local, backup);
    } else fs.rmdirSync(local);
  }
  try {
    fs.symlinkSync(target, local, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (backup) fs.renameSync(backup, local);
    throw error;
  }
}

export function prepareGradleDownloadCaches(home, source = process.env) {
  const local = path.resolve(home);
  const defaultRoot = path.join(os.homedir(), '.cache/deepflywheel/gradle-downloads');
  const shared = path.resolve(source.DF_GRADLE_DOWNLOAD_CACHE_ROOT || defaultRoot);
  if (shared === local || shared.startsWith(local + path.sep))
    throw new Error('Gradle 共享下载缓存不能位于私有 home 内');
  fs.mkdirSync(local, { recursive: true });
  if (fs.lstatSync(local).isSymbolicLink())
    throw new Error('Gradle 私有 home 不得整体链接到共享目录');
  // The dedicated shared root is not managed by the ~/.gradle cleaner for other projects; only verifiable resources are imported for the first time.
  if (shared === path.resolve(defaultRoot)) {
    fs.mkdirSync(shared, { recursive: true });
    withSetupLock(shared, () => {
      const marker = path.join(shared, '.df-native-cache-seeded');
      if (!fs.existsSync(marker)) {
        const previous = path.join(os.homedir(), '.gradle');
        fs.mkdirSync(path.join(shared, 'wrapper/dists'), { recursive: true });
        fs.mkdirSync(path.join(shared, 'caches/modules-2'), { recursive: true });
        if (fs.existsSync(path.join(previous, 'wrapper/dists')))
          mergeDistributions(
            path.join(previous, 'wrapper/dists'),
            path.join(shared, 'wrapper/dists'),
          );
        if (fs.existsSync(path.join(previous, 'caches/modules-2')))
          mergeArtifacts(
            path.join(previous, 'caches/modules-2'),
            path.join(shared, 'caches/modules-2'),
          );
        fs.writeFileSync(marker, '1\n');
      }
    });
  }
  withSetupLock(local, () => {
    connectCache(local, 'wrapper/dists', shared);
    connectCache(local, 'caches/modules-2', shared);
    const init = path.join(local, 'init.d/df-download-cache-retention.gradle');
    const policy =
      'import org.gradle.api.cache.Cleanup\nbeforeSettings { settings -> settings.caches { cleanup = Cleanup.DISABLED } }\n';
    fs.mkdirSync(path.dirname(init), { recursive: true });
    if (!fs.existsSync(init) || fs.readFileSync(init, 'utf8') !== policy) {
      const stage = init + `.${randomUUID()}.tmp`;
      fs.writeFileSync(stage, policy);
      fs.renameSync(stage, init);
    }
  });
  return { DF_GRADLE_DOWNLOAD_CACHE_ROOT: shared };
}
