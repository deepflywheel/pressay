import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const repositoryRoot = path.resolve(import.meta.dirname, '../../../../..');
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const slash = (value) => value.split(path.sep).join('/');

export function run(command, args, { cwd = repositoryRoot, log, ...options } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32' && ['pnpm', 'npm'].includes(command),
    ...options,
  });
  if (log)
    fs.appendFileSync(
      log,
      `$ ${command} ${args.join(' ')}\n${result.stdout ?? ''}${result.stderr ?? ''}\nexit=${result.status}\n`,
    );
  if (result.error || result.status !== 0)
    throw new Error(
      `${command} ${args.join(' ')}: ${result.error?.message ?? String(result.stderr ?? '') + String(result.stdout ?? '')}`,
    );
  return Buffer.isBuffer(result.stdout) ? result.stdout : result.stdout.trim();
}

export function libraries() {
  const directory = path.resolve(import.meta.dirname, '../..');
  const manifest = readJson(path.join(directory, 'package.json'));
  return [
    {
      slug: path.basename(path.dirname(directory)),
      directory,
      manifest,
      name: manifest.name,
      version: manifest.version,
    },
  ];
}

export function closure(library, all, { root = repositoryRoot } = {}) {
  const result = [],
    done = new Map(),
    active = new Set();
  function frozen(slug, version, expectedName) {
    const directory = releaseDirectory(root, slug, version);
    const record = readJson(path.join(directory, 'release.json'));
    const archive = path.join(directory, 'package.tgz');
    if (
      record.name !== expectedName ||
      record.version !== version ||
      record.sha256 !== sha256(fs.readFileSync(archive))
    ) {
      throw new Error(`锁定发布件不匹配：${expectedName}@${version}`);
    }
    const manifest = JSON.parse(
      run('tar', ['-xOzf', archive, 'package/package.json'], { cwd: root }),
    );
    if (manifest.name !== record.name || manifest.version !== version)
      throw new Error('锁定包元数据不匹配');
    return { slug, version, name: record.name, manifest, archive, record, frozen: true };
  }
  const visit = (current) => {
    if (active.has(current.name)) throw new Error(`共享库循环依赖：${current.name}`);
    if (done.has(current.name)) {
      if (done.get(current.name) !== current.version)
        throw new Error(`共享库版本冲突：${current.name}`);
      return;
    }
    active.add(current.name);
    if (current.frozen) {
      for (const [name, version] of Object.entries(current.record.bundled ?? {})) {
        visit(frozen(name.split('/').at(-1), version, name));
      }
    } else
      for (const [name, spec] of Object.entries({
        ...current.manifest.dependencies,
        ...current.manifest.optionalDependencies,
      })) {
        if (String(spec).startsWith('file:')) {
          const target = slash(path.relative(root, path.resolve(current.directory, spec.slice(5))));
          const match = /^packages\/([^/]+)\/releases\/([^/]+)\/package\.tgz$/u.exec(target);
          if (!match) throw new Error(`共享库本地依赖必须选择发布件：${name}`);
          visit(frozen(match[1], match[2], name));
        } else {
          const dependency = all.find((p) => p.name === name);
          if (dependency || name.startsWith('@deepflywheel/'))
            throw new Error(`共享库必须锁定不可变 release：${name}`);
        }
      }
    active.delete(current.name);
    done.set(current.name, current.version);
    result.push(current);
  };
  visit(library);
  return result;
}

export function releaseDirectory(root, slug, version) {
  if (!/^[a-z][a-z0-9-]*$/u.test(slug) || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/u.test(version))
    throw new Error('非法发布目录');
  releaseVersionParts(version);
  return path.join(root, 'packages', slug, 'releases', version);
}

function releaseVersionParts(version) {
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-z0-9-]+(?:\.[a-z0-9-]+)*))?$/u.exec(version);
  if (!match) throw new Error(`非法发布版本：${version}`);
  const prerelease = match[4]?.split('.');
  if (prerelease?.some((part) => /^0\d+$/u.test(part)))
    throw new Error('候选版本数字标识不能有前导零');
  return { core: match.slice(1, 4).map(BigInt), prerelease };
}

export function sourceSnapshot(root, library, ref = null) {
  const prefix = slash(path.relative(root, library.directory));
  const files = run(
    'git',
    ref ? ['ls-tree', '-r', '--name-only', ref, '--', prefix] : ['ls-files', '--', prefix],
    { cwd: root },
  )
    .split('\n')
    .filter(Boolean);
  if (!files.length) throw new Error(`${library.name} 没有已提交源码`);
  return sha256(
    JSON.stringify(
      files.map((file) => [
        file,
        sha256(
          ref
            ? run('git', ['show', `${ref}:${file}`], { cwd: root, encoding: null })
            : fs.lstatSync(path.join(root, file)).isSymbolicLink()
              ? Buffer.from(fs.readlinkSync(path.join(root, file)))
              : fs.readFileSync(path.join(root, file)),
        ),
      ]),
    ),
  );
}

export function historicalReleasePaths(root, slug, version) {
  return [
    releaseDirectory(root, slug, version),
    path.join(root, '_releases', 'packages', slug, version),
  ];
}
