import { lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { mobileArtifacts } from './mobile-artifacts.mjs';

const mobileRoot = path.resolve(import.meta.dirname, '..');
let previousBuilds;

export function archivePreviousBuild(relativePath) {
  const source = path.join(mobileRoot, relativePath);
  const entry = lstatSync(source, { throwIfNoEntry: false });
  if (!entry || entry.isSymbolicLink()) return;
  if (!entry.isDirectory()) throw new Error(`构建路径不是目录：${source}`);

  // The old compilation cache contains absolute paths. The old output is retained, but it is rebuilt from a new path.
  mkdirSync(mobileArtifacts, { recursive: true });
  previousBuilds ??= mkdtempSync(path.join(mobileArtifacts, 'previous-builds-'));
  const destination = path.join(previousBuilds, relativePath);
  mkdirSync(path.dirname(destination), { recursive: true });
  try {
    renameSync(source, destination);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function linkBuildDirectory(relativePath, artifactPath) {
  const source = path.join(mobileRoot, relativePath);
  const target = path.join(mobileArtifacts, artifactPath);
  mkdirSync(target, { recursive: true });
  archivePreviousBuild(relativePath);
  try {
    symlinkSync(
      process.platform === 'win32' ? target : path.relative(path.dirname(source), target),
      source,
      'junction',
    );
  } catch (error) {
    if (error.code !== 'EEXIST' || realpathSync(source) !== realpathSync(target)) throw error;
  }
}

function prepareBuildLayout(platform) {
  switch (platform) {
    case 'android':
      // RN settings write automatic link metadata under the root build, and the CLI looks for the APK in app/build.
      linkBuildDirectory('android/build', 'android/gradle/root');
      linkBuildDirectory('android/app/build', 'android/gradle/app');
      for (const module of ['app', 'audio', 'ime']) archivePreviousBuild(`android/${module}/.cxx`);
      for (const module of ['audio', 'ime']) archivePreviousBuild(`android/${module}/build`);
      break;
    case 'ios':
      // CocoaPods and RN use the fixed ios/build/generated path.
      linkBuildDirectory('ios/build', 'ios-codegen');
      break;
    default:
      throw new Error('用法：prepare-build-layout.mjs android|ios');
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  prepareBuildLayout(process.argv[2]);
}
