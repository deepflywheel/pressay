#!/usr/bin/env node
import { discoverProducts, productPaths } from './product-integration.mjs';

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { mergeDevlogDirectory } from './artifact-devlogs.mjs';
import {
  ensureLink,
  mergeDirectory,
  migratePath,
  pathExists,
  resolveLink,
} from './artifact-layout-links.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const implementationRoot = path.resolve(scriptDir, '..');
const repositoryRoot = path.resolve(import.meta.dirname, '../../..');

const productConfig = Object.fromEntries(
  discoverProducts(repositoryRoot)
    .filter((product) => product.config.artifacts)
    .map((product) => [product.id, product.config.artifacts]),
);

const [product, command = 'prepare', ...options] = process.argv.slice(2);
if (
  options.length > 1 ||
  (options.length && (command !== 'prepare' || !options[0].startsWith('--component=')))
)
  throw new Error('产物准备只接受 --component=<apps|packages>/<name>');
const component = options[0]?.slice('--component='.length);
const config = productConfig[product];

if (!config || !['clean', 'prepare', 'verify', 'reset'].includes(command)) {
  console.error(
    `Usage: artifact-layout.mjs <${Object.keys(productConfig).join('|')}> <clean|prepare|verify|reset>`,
  );
  process.exit(2);
}

if (component !== undefined) {
  const match = /^(apps|packages)\/([a-z][a-z0-9-]*)$/u.exec(component);
  if (!match || !(match[1] === 'apps' ? config.apps : config.packages).includes(match[2]))
    throw new Error('未知产物组件');
}
const productRoot = path.join(repositoryRoot, productPaths(product, repositoryRoot).code);
const productArtifactsRoot = path.join(
  repositoryRoot,
  productPaths(product, repositoryRoot).artifacts,
);
const legacyDevlogsRoot = path.join(productRoot, 'dev-logs');
const devlogsRoot = path.join(productArtifactsRoot, 'devlogs');
const legacyAppDevlogsRoots = config.apps.map((appName) =>
  path.join(productArtifactsRoot, appName, 'devlogs'),
);

function mappings() {
  const productMappings = config.links
    .filter(([source]) => !component || source.startsWith(component + '/'))
    .map(([source, target]) => ({
      source: path.join(productRoot, source),
      target: path.join(productArtifactsRoot, target),
      dependencyPath:
        source.startsWith('packages/') || (config.dependencyLinks ?? []).includes(source)
          ? path.join(path.dirname(path.join(productRoot, source)), 'node_modules')
          : undefined,
    }));
  return productMappings;
}

function migrateLegacyDevlogs() {
  for (const [source, target] of [
    [legacyDevlogsRoot, devlogsRoot],
    ...legacyAppDevlogsRoots.map((source) => [source, devlogsRoot]),
  ]) {
    if (!pathExists(source)) continue;
    mergeDevlogDirectory(source, target);
    fs.rmSync(source, { recursive: true, force: true });
  }
}

function prepare() {
  fs.mkdirSync(productArtifactsRoot, { recursive: true });
  if (component) {
    for (const mapping of mappings())
      ensureLink(mapping.source, mapping.target, mapping.dependencyPath);
    return;
  }
  for (const [source, target] of config.artifactMigrations ?? []) {
    migratePath(path.join(productArtifactsRoot, source), path.join(productArtifactsRoot, target));
  }
  migratePath(
    path.join(productArtifactsRoot, 'packages'),
    path.join(productArtifactsRoot, 'shared', 'packages'),
  );
  for (const stage of ['package', 'release', 'deploy']) {
    migratePath(
      path.join(productArtifactsRoot, stage),
      path.join(productArtifactsRoot, 'shared', stage),
    );
  }
  migratePath(
    path.join(productArtifactsRoot, 'operations'),
    path.join(productArtifactsRoot, 'commands', 'ops'),
  );
  migrateLegacyDevlogs();
  for (const [source, target] of config.migrations ?? []) {
    migratePath(path.join(productRoot, source), path.join(productArtifactsRoot, target));
  }
  for (const mapping of mappings())
    ensureLink(mapping.source, mapping.target, mapping.dependencyPath);
}

const forbiddenNames = new Set([
  '.next',
  '.next-build',
  'build',
  'coverage',
  'dev-logs',
  'dist',
  'out',
  'playwright-report',
  'release',
  'test-results',
]);

function collectResidue(directory, output = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isSymbolicLink() || ['node_modules', '.pnpm-store'].includes(entry.name)) continue;
    if (
      (config.localWorkingDirectories ?? []).some(
        (relative) => target === path.join(productRoot, relative),
      )
    )
      continue;
    if (
      (config.localWorkingFiles ?? []).some(
        (relative) => target === path.join(productRoot, relative),
      )
    )
      continue;
    if (entry.isFile() && (entry.name === '.tsbuildinfo' || entry.name.endsWith('.tsbuildinfo'))) {
      output.push(target);
    } else if (entry.isDirectory()) {
      if (forbiddenNames.has(entry.name)) output.push(target);
      else collectResidue(target, output);
    }
  }
  return output;
}

function verify() {
  const errors = [];
  if (pathExists(legacyDevlogsRoot)) errors.push(legacyDevlogsRoot);
  for (const legacyAppDevlogsRoot of legacyAppDevlogsRoots) {
    if (pathExists(legacyAppDevlogsRoot)) errors.push(legacyAppDevlogsRoot);
  }
  for (const [source] of config.migrations ?? []) {
    const legacyPath = path.join(productRoot, source);
    if (pathExists(legacyPath)) errors.push(legacyPath);
  }
  for (const mapping of mappings()) {
    if (
      !pathExists(mapping.source) ||
      !fs.lstatSync(mapping.source).isSymbolicLink() ||
      resolveLink(mapping.source) !== mapping.target
    ) {
      errors.push(mapping.source);
    }
  }
  errors.push(...collectResidue(productRoot));
  const allowedProductEntries = new Set([
    ...config.apps,
    ...(config.artifactEntries ?? []),
    'ci',
    'commands',
    'devlogs',
    'shared',
  ]);
  if (pathExists(productArtifactsRoot)) {
    for (const entry of fs.readdirSync(productArtifactsRoot)) {
      if (!allowedProductEntries.has(entry)) errors.push(path.join(productArtifactsRoot, entry));
    }
  }
  const allowedAppEntries = new Set(['build', 'deploy', 'dev', 'package', 'release', 'verify']);
  for (const appName of config.apps) {
    const appRoot = path.join(productArtifactsRoot, appName);
    if (!pathExists(appRoot)) continue;
    for (const entry of fs.readdirSync(appRoot)) {
      if (!allowedAppEntries.has(entry)) {
        errors.push(path.join(appRoot, entry));
      }
    }
  }
  const productSharedRoot = path.join(productArtifactsRoot, 'shared');
  if (pathExists(productSharedRoot)) {
    const allowedSharedEntries = new Set([
      'deploy',
      'package',
      'release',
      ...(config.packages.length ? ['packages'] : []),
    ]);
    for (const entry of fs.readdirSync(productSharedRoot)) {
      if (!allowedSharedEntries.has(entry)) errors.push(path.join(productSharedRoot, entry));
    }
  }
  const packagesRoot = path.join(productSharedRoot, 'packages');
  if (pathExists(packagesRoot)) {
    for (const entry of fs.readdirSync(packagesRoot)) {
      if (!config.packages.includes(entry)) errors.push(path.join(packagesRoot, entry));
    }
  }
  if (errors.length) {
    throw new Error(
      `Artifact layout verification failed:\n- ${errors.map((item) => path.relative(repositoryRoot, item)).join('\n- ')}`,
    );
  }
  console.log(`${product} artifact layout verified.`);
}

if (command === 'clean') {
  for (const mapping of mappings().filter(({ source }) => source.startsWith(productRoot))) {
    fs.rmSync(mapping.source, { recursive: true, force: true });
  }
  for (const entry of fs.existsSync(productArtifactsRoot)
    ? fs.readdirSync(productArtifactsRoot, { withFileTypes: true })
    : []) {
    if ((config.persistentEntries ?? []).includes(entry.name)) continue;
    fs.rmSync(path.join(productArtifactsRoot, entry.name), { recursive: true, force: true });
  }
  prepare();
} else if (command === 'reset') {
  for (const mapping of mappings()) migratePath(mapping.source, mapping.target);
  prepare();
} else if (command === 'prepare') {
  prepare();
} else {
  verify();
}
