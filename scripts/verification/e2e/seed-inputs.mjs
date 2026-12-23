import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { releaseDirectories } from './desktop-mirror-inputs.mjs';
import { lockedElectron } from './electron-seed.mjs';

const entries = [
  'scripts/runtime/product-command.mjs',
  'scripts/development/cache/NuGet.Config',
  'scripts/toolchain/scripts/e2e-vm/df-macos-e2e',
  'scripts/toolchain/scripts/e2e-vm/provision-base.sh',
  'scripts/verification/e2e/seed-inputs.mjs',
];

// Follow literal relative imports, including re-exports and dynamic imports,
// without executing install scripts or reading state outside the workspace.
// Package imports are covered by the frozen lockfile.
export function installationSources(workspace, entrypoints = entries) {
  const root = fs.realpathSync(workspace);
  const files = new Set(entrypoints);
  for (const relative of files) {
    const file = path.resolve(root, relative);
    if (!file.startsWith(root + path.sep) || fs.realpathSync(file) !== file)
      throw new Error(`安装输入越界或经过软链接：${relative}`);
    if (!/\.[cm]?js$/u.test(file)) continue;
    const { importedFiles } = ts.preProcessFile(fs.readFileSync(file, 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      if (fileName.startsWith('.'))
        files.add(path.normalize(path.join(path.dirname(relative), fileName)));
    }
  }
  return [...files].sort();
}

if (import.meta.main) {
  const workspace = process.argv[2];
  const { version, checksum } = lockedElectron(workspace);
  console.log(
    JSON.stringify({
      files: installationSources(workspace),
      releases: releaseDirectories(workspace),
      electron: `${version}:${checksum}`,
    }),
  );
}
