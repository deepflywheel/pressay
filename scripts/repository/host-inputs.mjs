import { spawnSync } from 'node:child_process';
import {
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

const desktop = 'artifacts/desktop';
const shell = desktop + '/runtime-shells/e2e';
export const nativeHostInputs = [
  desktop + '/native/mac-helper/pressay-mac-helper',
  desktop + '/native/mac-panel/pressay-panel-activation.node',
  desktop + '/native/recording-codec/macos/libpressay-opusenc.dylib',
];

const required = [
  'scripts/runtime/run-local.mjs',
  'apps/desktop/scripts/desktop-artifacts.mjs',
  'apps/desktop/scripts/verification/host-probe.mjs',
  'apps/desktop/vitest.host.config.ts',
  'apps/desktop/tests/host/macos/swift-probes.ts',
  'apps/desktop/node_modules/.bin/vitest',
  'apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
  desktop + '/dist-e2e/main/index.js',
  shell + '/Pressay E2E.app/Contents/MacOS/Pressay E2E',
  shell + '/stamp.json',
  ...nativeHostInputs,
];

// Check both sides of the transfer. In particular a workspace link can exist while its
// compiled entry point or pnpm target is absent on a fresh machine.
export function verifyHostInputs(root) {
  const manifest = JSON.parse(readFileSync(path.join(root, 'apps/desktop/package.json'), 'utf8'));
  const inputs = [...required];
  for (const [name, spec] of Object.entries({
    ...manifest.dependencies,
    ...manifest.devDependencies,
  })) {
    const directory = 'apps/desktop/node_modules/' + name;
    const file = directory + '/package.json';
    inputs.push(file);
    if (spec.startsWith('workspace:')) {
      const { main, dependencies } = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
      if (main) {
        inputs.push(directory + '/' + main);
        // Node resolves dependencies relative to the real compiled location, not the workspace link.
        const output = path.relative(
          root,
          path.dirname(realpathSync(path.join(root, directory, 'dist'))),
        );
        inputs.push(output + '/package.json');
        for (const dependency of Object.keys(dependencies ?? {})) {
          inputs.push(output + '/node_modules/' + dependency + '/package.json');
        }
      }
    }
  }
  for (const file of inputs) {
    if (!statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing macOS host input: ${file}`);
    }
  }
}

const ignored = new Set([
  '.cache',
  '.turbo',
  '.git',
  '.DS_Store',
  '.vite',
  '.vite-temp',
  '.eslintcache',
  '.npmrc',
  'AGENTS.md',
  'CLAUDE.md',
  'constitution',
  'local.env',
]);

// Keep only reachable virtual-store entries. A pnpm package's dependencies are siblings
// under its own virtual node_modules, including scoped and peer-specific symlinks.
export function hostInputManifest(root) {
  const base = realpathSync.native(root);
  const entries = new Set();
  const links = [];
  let files = 0,
    bytes = 0;
  function include(relative) {
    if (entries.has(relative)) return;
    const file = path.join(root, relative);
    const info = lstatSync(file);
    entries.add(relative);
    if (info.isSymbolicLink()) {
      const link = readlinkSync(file);
      const target = path.relative(root, path.resolve(path.dirname(file), link));
      if (path.isAbsolute(link) || target.startsWith('../') || target === '..')
        throw new Error(`Non-portable macOS host link: ${relative}`);
      links.push(relative);
      const store = /^(node_modules\/\.pnpm\/[^/]+\/node_modules)\//u.exec(target);
      if (store) include(store[1]);
      else if (/^packages\/[^/]+$/u.test(target)) include(target);
      else if (/^artifacts\/shared\/packages\/[^/]+\/dist$/u.test(target)) {
        include(target);
        include(path.dirname(target) + '/package.json');
        include(path.dirname(target) + '/node_modules');
      }
      return;
    }
    if (info.isFile()) {
      files++;
      bytes += info.size;
      return;
    }
    if (!info.isDirectory()) throw new Error(`Unsupported macOS host input: ${relative}`);
    const source = !relative.includes('node_modules') && !relative.startsWith('artifacts/');
    for (const name of readdirSync(file)) {
      if (ignored.has(name)) continue;
      if (
        source &&
        /^\.env(?:\.|$)|\.local\.|\.(?:local|key|pem|pfx|p12|log|tsbuildinfo)$/u.test(name)
      )
        continue;
      if (relative === 'node_modules' && name.startsWith('.') && name !== '.bin') continue;
      if (/^packages\/[^/]+$/u.test(relative) && ['code', 'releases'].includes(name)) continue;
      if (
        source &&
        [
          '.build',
          'build',
          'coverage',
          'test-results',
          'playwright-report',
          'DerivedData',
          '.idea',
          '.vscode',
        ].includes(name)
      )
        continue;
      if (relative === 'apps/desktop' && /^dist(?:-|$)/u.test(name)) continue;
      include(relative + '/' + name);
    }
  }
  for (const input of [
    'package.json',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    'apps/desktop',
    'scripts',
    'config',
    'node_modules',
    desktop + '/dist-e2e',
    shell + '/Pressay E2E.app',
    shell + '/stamp.json',
    ...nativeHostInputs,
  ])
    include(input);
  for (const link of links) {
    const target = path.relative(base, realpathSync.native(path.join(root, link)));
    if (!entries.has(target)) throw new Error(`Unresolved macOS host link: ${link}`);
  }
  return { entries: [...entries].sort(), files, bytes, links: links.length };
}

export function packHostWorkspace(root, archive) {
  const started = performance.now();
  const { entries, ...metrics } = hostInputManifest(root);
  verifyHostInputs(root);
  // A null-delimited list preserves spaces, non-ASCII names and literal symlinks. Never
  // let tar recursively add a second, unfiltered copy of a listed directory.
  const packed = spawnSync('tar', ['-cf', archive, '--no-recursion', '--null', '-T', '-'], {
    cwd: root,
    input: entries.join('\0') + '\0',
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (packed.error || packed.status !== 0)
    throw packed.error ?? new Error('macOS host archive failed');
  return {
    ...metrics,
    archiveBytes: statSync(archive).size,
    durationMs: Math.round(performance.now() - started),
  };
}

if (import.meta.main) verifyHostInputs(path.resolve(import.meta.dirname, '../..'));
