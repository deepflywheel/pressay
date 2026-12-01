import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
const code = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(code, 'package.json'));
const manifest = JSON.parse(fs.readFileSync(path.join(code, 'package.json'), 'utf8'));
const task = process.argv[2];
if (!['build:source', 'typecheck:source'].includes(task)) throw new Error(`未知任务：${task}`);
const cache = path.resolve(
  process.cwd(),
  process.env.TURBO_CACHE_DIR || path.join(os.homedir(), '.cache/deepflywheel/turbo'),
);
const artifacts = path.resolve(code, '../artifacts');
const temporary = path.join(artifacts, 'tmp');
fs.mkdirSync(temporary, { recursive: true });
const releases = [];
for (const group of [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]) {
  for (const [name, spec] of Object.entries(manifest[group] ?? {})) {
    if (!name.startsWith('@deepflywheel/')) continue;
    if (!/^file:.*\/releases\/\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?\/package\.tgz$/u.test(spec))
      throw new Error(`跨包依赖必须锁定 release：${name}`);
    const archive = path.resolve(code, spec.slice(5));
    const identity = /^packages\/([^/]+)\/releases\/([^/]+)\/package\.tgz$/u.exec(
      path.relative(path.resolve(code, '../../..'), archive).split(path.sep).join('/'),
    );
    if (!identity || fs.lstatSync(archive).isSymbolicLink())
      throw new Error(`发布归档越界：${name}`);
    const record = JSON.parse(
      fs.readFileSync(path.join(path.dirname(archive), 'release.json'), 'utf8'),
    );
    const digest = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    if (record.name !== name || record.version !== identity[2] || record.sha256 !== digest)
      throw new Error(`发布件校验失败：${name}`);
    releases.push([name, record.version, digest]);
  }
}
const env = {
  ...process.env,
  TURBO_CACHE_DIR: cache,
  DF_PACKAGE_TOOLCHAIN: JSON.stringify([
    process.version,
    process.platform,
    process.arch,
    require('typescript/package.json').version,
    require('turbo/package.json').version,
  ]),
  DF_PACKAGE_RELEASES: JSON.stringify(releases.sort()),
  TMPDIR: temporary,
  TMP: temporary,
  TEMP: temporary,
  XDG_CACHE_HOME: path.join(artifacts, 'tool-state/cache'),
};
const result = spawnSync(
  process.execPath,
  [
    require.resolve('turbo/bin/turbo'),
    'run',
    task,
    '--cache-dir',
    cache,
    '--cache',
    process.env.DF_BUILD_CACHE === 'off' ? 'local:' : 'local:rw',
    '--env-mode=strict',
    '--output-logs=errors-only',
  ],
  { cwd: code, env, stdio: 'inherit' },
);
if (result.error) throw result.error;
if (result.signal) process.kill(process.pid, result.signal);
else process.exitCode = result.status ?? 1;
