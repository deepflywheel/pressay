import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execute = promisify(execFile);
const activeLock = new AsyncLocalStorage();
const digest = (value) => createHash('sha256').update(value).digest('hex');
const checksum = (file) => digest(fs.readFileSync(file));
const inside = (file, root) => file === root || file.startsWith(root + path.sep);
const codeRoot = fileURLToPath(new URL('../../../', import.meta.url));
const repository = path.resolve(codeRoot);
export function sourceCacheRoot(source = process.env) {
  const root = path.resolve(
    source.DF_SOURCE_DOWNLOAD_CACHE_ROOT ||
      path.join(os.homedir(), '.cache/deepflywheel/downloads/sources'),
  );
  // Verify the existence of existing ancestors to prevent soft links pointing to storage within a warehouse from being disguised as external directories.
  let ancestor = root;
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  const real = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, root));
  for (let current = ancestor; current !== path.dirname(current); current = path.dirname(current)) {
    if (fs.existsSync(path.join(current, '.git')))
      throw new Error('原生源码共享缓存必须位于仓库外');
  }
  if (inside(real, fs.realpathSync(repository))) throw new Error('原生源码共享缓存必须位于仓库外');
  return root;
}
async function run(command, args, options = {}) {
  const pending = execute(command, args, { maxBuffer: 32 * 1024 * 1024, ...options });
  const lock = activeLock.getStore();
  const child =
    lock && pending.child.pid ? path.join(lock, `${pending.child.pid}-${randomUUID()}`) : undefined;
  if (child) fs.writeFileSync(child, '');
  try {
    return (await pending).stdout.trim();
  } finally {
    if (child) fs.rmSync(child, { force: true });
  }
}
const git = (args, options) =>
  run('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], options);

async function locked(root, key, action) {
  const directory = path.join(root, 'locks', `${key}.lock`);
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  const owner = `${process.pid}-${randomUUID()}`;
  const deadline = Date.now() + 30 * 60_000;
  while (true) {
    try {
      fs.mkdirSync(directory);
      try {
        fs.writeFileSync(path.join(directory, owner), '');
      } catch (error) {
        try {
          fs.rmdirSync(directory);
        } catch {}
        throw error;
      }
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        for (const name of fs.readdirSync(directory)) {
          const pid = Number(name.split('-')[0]);
          if (!pid) throw new Error(`无法识别下载锁：${directory}`);
          try {
            process.kill(pid, 0);
          } catch (error) {
            if (error.code === 'ESRCH') {
              // Only delete the dead process files that have been observed, without recursively deleting the lock directories that may have been replaced.
              try {
                fs.unlinkSync(path.join(directory, name));
              } catch (error) {
                if (error.code !== 'ENOENT') throw error;
              }
            }
          }
        }
        if (
          fs.readdirSync(directory).length === 0 &&
          Date.now() - fs.statSync(directory).mtimeMs > 1000
        )
          fs.rmdirSync(directory);
      } catch (error) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
      }
      if (Date.now() > deadline) throw new Error(`等待原生源码下载锁超时：${directory}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  const release = () => {
    fs.unlinkSync(path.join(directory, owner));
    try {
      fs.rmdirSync(directory);
    } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
  };
  let result;
  try {
    result = await activeLock.run(directory, action);
  } catch (error) {
    try {
      release();
    } catch {}
    throw error;
  }
  release();
  return result;
}
function privateDirectory(directory, root) {
  fs.mkdirSync(directory, { recursive: true });
  const real = fs.realpathSync(directory),
    shared = fs.realpathSync(root);
  if (inside(real, shared) || inside(shared, real))
    throw new Error('源码工作目录与共享缓存不得重叠');
}

export async function sourceArchive(
  source,
  {
    root = sourceCacheRoot(),
    legacy = [],
    curl = process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/curl.exe')
      : '/usr/bin/curl',
  } = {},
) {
  const url = new URL(source.url);
  if (!['https:', 'http:'].includes(url.protocol) || !/^[a-f0-9]{64}$/u.test(source.sha256))
    throw new Error('源码归档必须声明 HTTP 来源与 SHA-256');
  root = sourceCacheRoot({ DF_SOURCE_DOWNLOAD_CACHE_ROOT: root });
  const name = path.posix.basename(url.pathname);
  if (!name || name === '.' || name === '..') throw new Error('源码归档缺少文件名');
  const key = digest(`${url.href}\n${source.sha256}`);
  const archive = path.join(root, 'archives', key, name);
  return locked(root, `archive-${key}`, async () => {
    fs.mkdirSync(path.dirname(archive), { recursive: true });
    if (fs.existsSync(archive) && checksum(archive) === source.sha256) return archive;
    const partial = `${archive}.partial`;
    if (fs.existsSync(partial) && checksum(partial) === source.sha256) {
      fs.renameSync(partial, archive);
      return archive;
    }
    for (const old of legacy) {
      if (
        path.resolve(old) !== archive &&
        fs.existsSync(old) &&
        fs.statSync(old).isFile() &&
        checksum(old) === source.sha256
      ) {
        fs.copyFileSync(old, partial, fs.constants.COPYFILE_FICLONE);
        fs.renameSync(partial, archive);
        return archive;
      }
    }
    const resumed = fs.existsSync(partial) && fs.statSync(partial).size > 0;
    const download = (resume) =>
      run(curl, [
        '--fail',
        '--location',
        '--silent',
        '--show-error',
        '--retry',
        '2',
        '--retry-all-errors',
        '--connect-timeout',
        '15',
        '--speed-limit',
        '1024',
        '--speed-time',
        '30',
        '--max-time',
        '1800',
        ...(resume ? ['--continue-at', '-'] : []),
        '--output',
        partial,
        '--url',
        url.href,
      ]);
    try {
      await download(resumed);
    } catch (error) {
      if (!resumed || ![33, 36].includes(error.code)) throw error;
      fs.rmSync(partial, { force: true });
      await download(false);
    }
    if (checksum(partial) !== source.sha256) {
      fs.rmSync(partial, { force: true });
      throw new Error(`原生源码 SHA-256 不匹配：${name}`);
    }
    fs.writeFileSync(
      `${archive}.json`,
      JSON.stringify({ url: url.href, sha256: source.sha256, version: source.version }),
    );
    fs.renameSync(partial, archive);
    return archive;
  });
}

export async function prepareSourceArchives(
  sources,
  directory,
  { root = sourceCacheRoot(), legacyDirectories = [], ...options } = {},
) {
  root = sourceCacheRoot({ DF_SOURCE_DOWNLOAD_CACHE_ROOT: root });
  fs.mkdirSync(root, { recursive: true });
  privateDirectory(directory, root);
  const names = new Map(),
    result = {};
  for (const [key, source] of Object.entries(sources)) {
    const name = path.posix.basename(new URL(source.url).pathname),
      target = path.join(directory, name);
    if (names.has(name) && names.get(name) !== source.sha256)
      throw new Error(`私有归档文件名冲突：${name}`);
    names.set(name, source.sha256);
    const archive = await sourceArchive(source, {
      root,
      ...options,
      legacy: [target, ...legacyDirectories.map((old) => path.join(old, name))],
    });
    await locked(root, `copy-${digest(path.resolve(target))}`, async () => {
      if (!fs.existsSync(target) || checksum(target) !== source.sha256) {
        const temporary = `${target}.${randomUUID()}.tmp`;
        try {
          fs.copyFileSync(archive, temporary, fs.constants.COPYFILE_FICLONE);
          fs.renameSync(temporary, target);
        } finally {
          fs.rmSync(temporary, { force: true });
        }
      }
    });
    result[key] = target;
  }
  return result;
}

async function hasCommit(directory, commit) {
  try {
    await git(['-C', directory, 'cat-file', '-e', `${commit}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}
async function gitObjects(source, root, seed) {
  if (!/^[a-f0-9]{40}$/u.test(source.commit)) throw new Error('Git 源码须锁定完整 commit');
  const cache = path.join(root, 'git', digest(source.url));
  return locked(root, `git-${digest(source.url)}`, async () => {
    if (!fs.existsSync(cache)) {
      fs.mkdirSync(path.dirname(cache), { recursive: true });
      await git(['init', '--bare', cache]);
    }
    if (!(await hasCommit(cache, source.commit))) {
      const location =
        seed && (await hasCommit(seed, source.commit)) ? path.resolve(seed) : source.url;
      await git(['-C', cache, 'fetch', '--no-tags', '--depth=1', location, source.commit]);
      await git(['-C', cache, 'update-ref', `refs/cache/${source.commit}`, source.commit]);
    }
    await git(['-C', cache, 'fsck', '--strict', '--no-dangling', source.commit]);
    return cache;
  });
}

export async function prepareGitSource(
  source,
  directory,
  { root = sourceCacheRoot(), ancestors = [], legacyDirectory } = {},
) {
  root = sourceCacheRoot({ DF_SOURCE_DOWNLOAD_CACHE_ROOT: root });
  fs.mkdirSync(root, { recursive: true });
  const identity = `${source.url}\n${source.commit}`;
  if (ancestors.includes(identity)) throw new Error('Git submodule 依赖存在循环');
  return locked(root, `checkout-${digest(path.resolve(directory))}`, async () => {
    if (fs.lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error('Git 源码工作副本不得使用共享软链');
    privateDirectory(path.dirname(directory), root);
    const exists = fs.existsSync(path.join(directory, '.git'));
    const cache = await gitObjects(source, root, exists ? directory : legacyDirectory);
    // Nested submodules append a working directory at each depth. Allocate
    // a short sibling atomically so Git for Windows can still enter the path.
    const working = exists
      ? directory
      : fs.mkdtempSync(path.join(path.dirname(directory), '.git-src-'));
    try {
      if (exists) {
        const commit = await git(['-C', directory, 'rev-parse', 'HEAD']);
        if (commit !== source.commit) throw new Error(`源码工作副本 commit 不匹配：${directory}`);
        const objects = await git(['-C', directory, 'rev-parse', '--git-path', 'objects']);
        const objectRoot = path.resolve(directory, objects);
        if (
          inside(fs.realpathSync(objectRoot), fs.realpathSync(root)) ||
          fs.existsSync(path.join(objectRoot, 'info/alternates'))
        )
          throw new Error('源码工作副本不得引用共享对象目录');
      } else {
        if (fs.existsSync(directory) && fs.readdirSync(directory).length)
          throw new Error(`源码工作目录非空：${directory}`);
        await git(['init', working]);
        await git(['-C', working, 'fetch', '--no-tags', '--depth=1', cache, source.commit]);
        await git(['-C', working, 'remote', 'add', 'origin', source.url]);
        await git(['-C', working, 'checkout', '--detach', source.commit]);
      }
      if (fs.existsSync(path.join(working, '.gitmodules'))) {
        await git(['-C', working, 'submodule', 'init']);
        const entries = (await git(['-C', working, 'ls-tree', '-r', source.commit]))
          .split('\n')
          .filter((row) => row.startsWith('160000 '));
        const modules = await git([
          '-C',
          working,
          'config',
          '-f',
          '.gitmodules',
          '--get-regexp',
          '^submodule\\..*\\.path$',
        ]);
        for (const entry of entries) {
          const [header, relative] = entry.split('\t'),
            commit = header.split(' ')[2];
          if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/u).includes('..'))
            throw new Error('非法 submodule 路径');
          const module = modules
            .split('\n')
            .map((row) => row.match(/^submodule\.(.+)\.path (.+)$/u))
            .find((row) => row?.[2] === relative)?.[1];
          if (!module) throw new Error(`submodule 未声明：${relative}`);
          const url = await git(['-C', working, 'config', '--get', `submodule.${module}.url`]);
          await prepareGitSource({ url, commit }, path.join(working, relative), {
            root,
            ancestors: [...ancestors, identity],
            legacyDirectory: legacyDirectory && path.join(legacyDirectory, relative),
          });
        }
      }
      if (!exists) {
        if (fs.existsSync(directory)) fs.rmdirSync(directory);
        fs.renameSync(working, directory);
      }
      return directory;
    } finally {
      if (!exists) fs.rmSync(working, { recursive: true, force: true });
    }
  });
}

async function main() {
  const [command, manifest, directory] = process.argv.slice(2);
  if (command !== 'archives' || !manifest || !directory)
    throw new Error('用法：native-source-cache.mjs archives <清单> <私有下载目录>');
  await prepareSourceArchives(JSON.parse(fs.readFileSync(manifest, 'utf8')), directory);
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
