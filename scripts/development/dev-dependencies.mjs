import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export function isDevLaunch(script = '') {
  return (
    script === 'dev' ||
    (script.startsWith('dev:') && script !== 'dev:doctor') ||
    ['ios:mobile', 'android:mobile'].includes(script)
  );
}

function checkDependency(directory, name, locked) {
  const target = path.join(directory, 'node_modules', name);
  const { version, specifier } = locked;
  if (version.startsWith('link:')) {
    return fs.realpathSync(target) === fs.realpathSync(path.resolve(directory, version.slice(5)));
  }
  const installed = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'));
  // Local releases live under releases/<version>/package.tgz. Check each consumer's
  // actual link even when pnpm's installed lockfile claims the workspace is current.
  if (specifier.startsWith('file:')) {
    const archive = path.resolve(directory, specifier.slice(5));
    return (
      fs.existsSync(archive) &&
      installed.name === name &&
      installed.version === path.basename(path.dirname(archive))
    );
  }
  const resolved = version.split('(')[0];
  return specifier.startsWith('npm:')
    ? resolved === installed.name + '@' + installed.version
    : installed.name === name && resolved === installed.version;
}

export function dependencyDrift(root) {
  try {
    const wanted = fs
      .readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8')
      .replaceAll('\r\n', '\n');
    const current = fs
      .readFileSync(path.join(root, 'node_modules/.pnpm/lock.yaml'), 'utf8')
      .replaceAll('\r\n', '\n');
    if (wanted !== current) return 'installed lockfile differs from pnpm-lock.yaml';
    // Load lazily so a clean checkout can bootstrap without any installed packages.
    const { parse } = createRequire(import.meta.url)('yaml');
    const { importers } = parse(wanted.split('\npackages:\n', 1)[0]);
    const projects = [
      '.',
      ...fs
        .globSync(['apps/*/package.json', 'packages/*/package.json'], { cwd: root })
        .map((file) => path.dirname(file).split(path.sep).join('/')),
    ];
    if (projects.length !== Object.keys(importers).length) return 'workspace projects changed';
    for (const project of projects) {
      const directory = path.join(root, project);
      const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
      const importer = importers[project];
      if (!importer) return project;
      for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        const dependencies = manifest[group] ?? {};
        const locked = importer[group] ?? {};
        if (Object.keys(dependencies).length !== Object.keys(locked).length)
          return project + ' ' + group;
        for (const [name, specifier] of Object.entries(dependencies)) {
          if (
            locked[name]?.specifier !== specifier ||
            (group !== 'optionalDependencies' && !checkDependency(directory, name, locked[name]))
          ) {
            return project + ' → ' + name;
          }
        }
      }
    }
    return null;
  } catch (error) {
    return error.message;
  }
}

export function assertDevDependencies(root) {
  const reason = dependencyDrift(root);
  if (reason) throw new Error('Dependencies still out of sync before startup: ' + reason);
}

export function ensureDevDependencies(root, run = spawnSync) {
  const reason = dependencyDrift(root);
  if (!reason) return;
  console.error('[dev] Dependency sync required:', reason);
  const result = run(
    'pnpm',
    ['install', '--frozen-lockfile', '--optimistic-repeat-install=false'],
    {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Dependency sync failed. Development startup stopped.');
  assertDevDependencies(root);
}
