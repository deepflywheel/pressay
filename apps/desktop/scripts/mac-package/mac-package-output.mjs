#!/usr/bin/env node
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** Directly use the `directories.output` file named electron-builder.yml, without creating a separate relative path; this directory is shared between macOS and Windows versions. */
export const macPackageRoot = path.resolve(
  appRoot,
  parse(readFileSync(path.join(appRoot, 'electron-builder.yml'), 'utf8')).directories.output,
);

/** The only source for the macOS product name: finalization, cleanup, and precise download of the full version. Pre-release remnants will not be selected by mistake. */
export function macPackageArtifacts(version) {
  const dmg = `Pressay-${version}.dmg`;
  const zip = `Pressay-${version}-universal-mac.zip`;
  return {
    dmg,
    zip,
    blockmaps: [`${dmg}.blockmap`, `${zip}.blockmap`],
    feed: 'latest-mac.yml',
    app: 'mac-universal',
  };
}

/** Invalidate the old versions of the product before packaging; Windows products and other versions are not included in this build, retained. */
export function cleanMacPackageOutput({ packageRoot = macPackageRoot, version }) {
  const root = path.resolve(packageRoot);
  if (root === path.parse(root).root) throw new Error('macOS package 输出根不得是文件系统根');
  const { dmg, zip, blockmaps, feed, app } = macPackageArtifacts(version);
  for (const name of [app, `${app}-arm64-temp`, `${app}-x64-temp`, dmg, zip, ...blockmaps, feed]) {
    rmSync(path.join(root, name), { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { version } = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
  cleanMacPackageOutput({ version });
}
