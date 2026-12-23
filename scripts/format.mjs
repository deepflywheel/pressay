import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const realRoot = realpathSync(root);
const [mode, scope = 'all', ...extra] = process.argv.slice(2);
const [baseFlag, base] = extra;
const write = mode === '--write';
const extensions = {
  web: /\.(?:[cm]?js|jsx|[cm]?ts|tsx|astro|css|html|json|ya?ml|md)$/u,
  swift: /\.swift$/u,
  kotlin: /\.kts?$/u,
  clang: /\.(?:[chm]|cc|cpp|cxx|hh|hpp|hxx|mm)$/u,
  csharp: /\.cs$/u,
};
const scopes =
  scope === 'all'
    ? Object.keys(extensions)
    : scope === 'native'
      ? ['swift', 'kotlin', 'clang', 'csharp']
      : [scope];

if (
  (!write && mode !== '--check') ||
  (extra.length !== 0 && (extra.length !== 2 || baseFlag !== '--base' || !base || write)) ||
  scopes.some((name) => !Object.hasOwn(extensions, name))
) {
  console.error('Usage: pnpm format[:check] [all|web|native|swift|kotlin|clang|csharp]');
  console.error('Pass --base <revision> to format:check to check files changed in HEAD.');
  process.exit(2);
}

const files = execFileSync(
  'git',
  base
    ? [
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        '--diff-filter=ACMRT',
        '--end-of-options',
        base,
        'HEAD',
        '--',
      ]
    : [
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
        '--deduplicate',
        '--full-name',
      ],
  {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  },
)
  .split('\0')
  .filter(
    (file) =>
      file &&
      !/(?:^|\/)(?:artifacts|node_modules|vendor|__snapshots__)\//u.test(file) &&
      !/^packages\/[^/]+\/releases\//u.test(file) &&
      !/\.generated\./u.test(file) &&
      scopes.some((name) => extensions[name].test(file)) &&
      lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile() &&
      realpathSync(path.join(root, file)) === path.join(realRoot, file),
  )
  .sort();

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = 1;
}

function requireVersion(command, args, expected) {
  const actual = execFileSync(command, args, { cwd: root, encoding: 'utf8' }).trim();
  if (actual !== expected) throw new Error(`Expected ${expected}, got ${actual}`);
}

function runBatches(command, args, names, cwd = root) {
  // Stay below the Windows command-line limit, including paths with spaces.
  const limit = process.platform === 'win32' ? 12_000 : 100_000;
  let batch = [];
  let length = 0;
  for (const name of names) {
    if (length + name.length > limit) {
      run(command, [...args, ...batch], cwd);
      batch = [];
      length = 0;
    }
    batch.push(name);
    length += name.length + 3;
  }
  if (batch.length) run(command, [...args, ...batch], cwd);
}

function format(name, names) {
  switch (name) {
    case 'web': {
      const prettier = fileURLToPath(
        new URL('bin/prettier.cjs', import.meta.resolve('prettier/package.json')),
      );
      // Prettier does not account for plugin versions in its cache key.
      const key = createHash('sha256')
        .update(readFileSync(path.join(root, 'pnpm-lock.yaml')))
        .update(readFileSync(path.join(root, '.prettierrc.json')))
        .digest('hex');
      const cache =
        write ||
        process.env.DF_PRESSAY_PR_FRESH === '1' ||
        process.env.DF_PRESSAY_RELEASE_FRESH === '1'
          ? []
          : [
              '--cache',
              '--cache-strategy',
              'content',
              '--cache-location',
              path.join(root, 'node_modules/.cache/pressay', 'prettier-' + key),
            ];
      runBatches(
        process.execPath,
        [prettier, mode, ...cache, '--log-level', 'warn', '--ignore-path', '.prettierignore'],
        names,
      );
      break;
    }
    case 'swift':
      requireVersion('swiftformat', ['--version'], '0.64.7');
      runBatches('swiftformat', ['--config', '.swiftformat', ...(write ? [] : ['--lint'])], names);
      break;
    case 'kotlin': {
      const jar = process.env.DF_PRESSAY_KTLINT_JAR;
      if (!jar) throw new Error('Set DF_PRESSAY_KTLINT_JAR to the ktlint 1.8.0 CLI JAR.');
      const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
      const args = ['-jar', path.resolve(jar)];
      requireVersion(java, [...args, '--version'], 'ktlint version 1.8.0');
      runBatches(java, [...args, '--relative', ...(write ? ['--format'] : [])], names);
      break;
    }
    case 'clang':
      requireVersion('clang-format', ['--version'], 'clang-format version 21.1.8');
      runBatches('clang-format', write ? ['-i'] : ['--dry-run', '--Werror'], names);
      break;
    case 'csharp': {
      requireVersion('dotnet', ['--version'], '8.0.129');
      const directories = Map.groupBy(names, (file) => path.dirname(file));
      for (const [directory, sources] of directories) {
        runBatches(
          'dotnet',
          [
            'format',
            'whitespace',
            '.',
            '--folder',
            ...(write ? [] : ['--verify-no-changes']),
            '--include',
          ],
          sources.map((file) => path.basename(file)),
          path.resolve(root, directory),
        );
      }
      break;
    }
  }
}

for (const name of scopes) {
  const names = files.filter((file) => extensions[name].test(file)).map((file) => `./${file}`);
  if (!names.length) continue;
  try {
    console.log(
      `Formatting ${name}: ${names.length} candidate files (${write ? 'write' : 'check'})`,
    );
    format(name, names);
  } catch (error) {
    console.error(`[${name}] ${error.message}\nSee README.md for formatter setup.`);
    process.exitCode = 1;
  }
}

if (process.exitCode && !write) console.error(`Run pnpm format ${scope} to fix formatting.`);
