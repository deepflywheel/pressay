import { execFile } from 'node:child_process';
import { access, lstat, realpath } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { app } from 'electron';

const GKTOOL_PATH = '/usr/bin/gktool';
const PLUTIL_PATH = '/usr/bin/plutil';
const SCAN_TIMEOUT_MS = 2 * 60 * 1000;

export function usesNativeMacUpdateReadiness(): boolean {
  return process.platform === 'darwin';
}

export interface MacUpdateReadinessDependencies {
  readonly access: (filePath: string) => Promise<void>;
  readonly homeDirectory: () => string;
  readonly lstat: (filePath: string) => Promise<Stats>;
  readonly realpath: (filePath: string) => Promise<string>;
  readonly run: (command: string, args: string[], timeout?: number) => Promise<string>;
}

const DEFAULT_DEPENDENCIES: MacUpdateReadinessDependencies = {
  access,
  homeDirectory: () => app.getPath('home'),
  lstat,
  realpath,
  run,
};

/**
 * Squirrel.Mac's update-downloaded only indicates that the update has been decompressed, verified, and written to the ShipIt state.
 * Before exposing it as "installable", scan the staged bundle with the system's Gatekeeper; macOS 14.4
 * Previously, there was no gktool. In this case, we retain the same signature verification of Squirrel itself, without blocking upgrades.
 */
export async function prewarmPreparedMacUpdate(
  bundleIdentifier: string,
  dependencies: MacUpdateReadinessDependencies = DEFAULT_DEPENDENCIES,
): Promise<'scanned' | 'unsupported'> {
  try {
    await dependencies.access(GKTOOL_PATH);
  } catch {
    return 'unsupported';
  }

  const homeDirectory = path.resolve(dependencies.homeDirectory());
  const realHomeDirectory = await dependencies.realpath(homeDirectory);
  const shipItDirectory = path.join(
    dependencies.homeDirectory(),
    'Library',
    'Caches',
    `${bundleIdentifier}.ShipIt`,
  );
  const realShipItDirectory = await dependencies.realpath(shipItDirectory);
  const expectedRealShipItDirectory = path.join(
    realHomeDirectory,
    'Library',
    'Caches',
    `${bundleIdentifier}.ShipIt`,
  );
  if (realShipItDirectory !== expectedRealShipItDirectory) {
    throw new Error('Squirrel ShipIt directory resolves outside the application home');
  }
  const statePath = path.join(shipItDirectory, 'ShipItState.plist');
  const updateBundleUrl = (
    await dependencies.run(PLUTIL_PATH, ['-extract', 'updateBundleURL', 'raw', '--', statePath])
  ).trim();
  const updateBundlePath = path.resolve(fileURLToPath(updateBundleUrl));
  const allowedRoot = `${path.resolve(shipItDirectory)}${path.sep}`;

  if (!updateBundlePath.startsWith(allowedRoot) || !updateBundlePath.endsWith('.app')) {
    throw new Error('Squirrel staged bundle path is outside its ShipIt directory');
  }
  const lexicalMetadata = await dependencies.lstat(updateBundlePath);
  if (lexicalMetadata.isSymbolicLink()) {
    throw new Error('Squirrel staged bundle must not be a symbolic link');
  }
  const realUpdateBundlePath = await dependencies.realpath(updateBundlePath);
  const realAllowedRoot = `${realShipItDirectory}${path.sep}`;
  if (
    realUpdateBundlePath !== updateBundlePath ||
    !realUpdateBundlePath.startsWith(realAllowedRoot) ||
    !realUpdateBundlePath.endsWith('.app')
  ) {
    throw new Error('Squirrel staged bundle path is outside its ShipIt directory');
  }
  const beforeScan = await dependencies.lstat(realUpdateBundlePath);
  assertBundleDirectory(beforeScan);

  await dependencies.access(path.join(realUpdateBundlePath, 'Contents', 'Info.plist'));
  await dependencies.run(GKTOOL_PATH, ['scan', realUpdateBundlePath], SCAN_TIMEOUT_MS);
  const afterRealPath = await dependencies.realpath(updateBundlePath);
  const afterScan = await dependencies.lstat(afterRealPath);
  if (
    afterRealPath !== realUpdateBundlePath ||
    afterScan.dev !== beforeScan.dev ||
    afterScan.ino !== beforeScan.ino
  ) {
    throw new Error('Squirrel staged bundle changed during Gatekeeper scan');
  }
  assertBundleDirectory(afterScan);
  return 'scanned';
}

function assertBundleDirectory(metadata: Stats): void {
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error('Squirrel staged bundle is not a stable directory');
  }
}

function run(command: string, args: string[], timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: 'utf8', timeout }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}
