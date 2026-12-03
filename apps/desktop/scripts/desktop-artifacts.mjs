import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopArtifactsRelative } from './desktop-artifacts-path.mjs';
import {
  dependencyBridgeResolves,
  linkDependencyDirectory,
} from '../../../scripts/toolchain/scripts/artifact-layout-links.mjs';

export { desktopArtifactsRelative };
export const desktopRoot = fileURLToPath(new URL('../', import.meta.url));
export const desktopArtifacts = path.resolve(desktopRoot, desktopArtifactsRelative);

export function prepareDesktopRuntime() {
  fs.mkdirSync(desktopArtifacts, { recursive: true });
  // Unpacked Electron entry points resolve ESM and pnpm dependencies from the product directory.
  const manifest = path.join(desktopArtifacts, 'package.json');
  const manifestBody = '{"private":true,"type":"module"}\n';
  if (!fs.existsSync(manifest) || fs.readFileSync(manifest, 'utf8') !== manifestBody) {
    fs.writeFileSync(manifest, manifestBody);
  }
  const dependencies = path.join(desktopRoot, 'node_modules');
  const projection = path.join(desktopArtifacts, 'node_modules');
  // A projection made as a junction cannot reach pnpm's relative dependency links on Windows.
  if (
    fs.lstatSync(projection, { throwIfNoEntry: false })?.isSymbolicLink() &&
    !dependencyBridgeResolves(projection, dependencies)
  ) {
    fs.unlinkSync(projection);
  }
  try {
    linkDependencyDirectory(projection, dependencies);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  if (
    !fs.lstatSync(projection).isSymbolicLink() ||
    fs.realpathSync.native(projection) !== fs.realpathSync.native(dependencies)
  ) {
    throw new Error('桌面运行时依赖投影指向意外位置');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (target === 'prepare') prepareDesktopRuntime();
  else if (!['dist', 'dist-e2e', 'all'].includes(target)) throw new Error('未知桌面清理目标');
  else {
    const profiles = target === 'all' ? ['dist', 'dist-dev', 'dist-e2e'] : [target];
    for (const profile of profiles)
      fs.rmSync(path.join(desktopArtifacts, profile), { recursive: true, force: true });
  }
}
