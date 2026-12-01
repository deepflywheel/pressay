import fs from 'node:fs';
import { workspaceForDirectory } from './dependencies/workspaces.mjs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const readConfiguration = (pkg) => {
  const read = (directory) => {
    const file = path.join(root, directory, 'turbo.json');
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')).tasks ?? {}) : {};
  };
  return { ...read(workspaceForDirectory(pkg.directory)), ...read(pkg.directory) };
};

/** Returns null when the capability is incomplete. The caller continues with the public acceptance process; unknown packages cannot be skipped. */
export function preparedVerificationArguments(names, packages, readTasks = readConfiguration) {
  if (!names.length) return null;
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const visited = new Set();
  const active = new Set();
  function supported(name, task) {
    const key = `${name}#${task}`;
    if (active.has(key)) return false;
    if (visited.has(key)) return true;
    const pkg = byName.get(name);
    if (!pkg || !['build:library', 'verify:prepared'].includes(task)) return false;
    // The library node of the app is a Turbo transit node; the library must have an actual build entry.
    if (
      !pkg.scripts?.[task] &&
      !(task === 'build:library' && /\/apps\/[^/]+$/u.test(pkg.directory))
    )
      return false;
    if (task === 'verify:prepared' && !pkg.scripts.verify) return false;
    active.add(key);
    const dependencies = readTasks(pkg)[task]?.dependsOn;
    if (!Array.isArray(dependencies)) return false;
    for (const dependency of dependencies) {
      if (dependency.startsWith('^')) {
        for (const parent of pkg.dependencies ?? []) {
          if (byName.has(parent) && !supported(parent, dependency.slice(1))) return false;
        }
      } else {
        const parts = dependency.split('#');
        if (parts.length > 2 || !supported(parts.length === 2 ? parts[0] : name, parts.at(-1)))
          return false;
      }
    }
    active.delete(key);
    visited.add(key);
    return true;
  }
  if (!names.every((name) => supported(name, 'verify:prepared'))) return null;
  const workspaces = new Set(
    names.map((name) => workspaceForDirectory(byName.get(name).directory)),
  );
  if (workspaces.size !== 1) return null;
  const workspace = [...workspaces][0];
  const turbo = path
    .relative(path.join(root, workspace), path.join(root, 'scripts/toolchain/scripts/turbo.mjs'))
    .split(path.sep)
    .join('/');
  return [
    'exec',
    'node',
    turbo,
    'run',
    'verify:prepared',
    ...[...new Set(names)].sort().map((name) => `--filter=${name}`),
    '--concurrency=2',
    '--summarize',
  ];
}
