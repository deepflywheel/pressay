import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const semver = createRequire(new URL('../../../package.json', import.meta.url))('semver');
export function assertOwnedInput(root, file) {
  const product = path.resolve(root);
  const permitted = (target) => {
    const relative = path.relative(product, target);
    if (relative === '') return true;
    const [directory, name, group, version, archive, ...tail] = relative.split(path.sep);
    if (directory === 'packages' && group === 'releases') {
      return archive === 'package.tgz' && tail.length === 0 && semver.valid(version) !== null;
    }
    if (directory === 'packages' && group === 'code') return false;
    if (name === undefined)
      return directory !== '..' && !['company', 'products', '.git'].includes(directory);
    return [
      'apps',
      'packages',
      'config',
      'deploy',
      'scripts',
      'tests',
      'theme',
      'node_modules',
      'docs',
      'env',
      'artifacts',
    ].includes(directory);
  };
  const absolute = path.resolve(file);
  if (
    !permitted(absolute) ||
    (fs.existsSync(absolute) && !permitted(fs.realpathSync.native(absolute)))
  )
    throw new Error(`Pressay 输入越界：${absolute}`);
}

export function assertComponentInput(root, owner, file) {
  assertOwnedInput(root, file);
  const code = path.resolve(root);
  const [group, name] = path.relative(code, owner).split(path.sep);
  if (!['apps', 'packages'].includes(group) || !name) return;

  const target = path.resolve(file);
  for (const candidate of fs.existsSync(target)
    ? [target, fs.realpathSync.native(target)]
    : [target]) {
    const [targetGroup, app] = path.relative(code, candidate).split(path.sep);
    if (targetGroup === 'apps' && app && !(group === 'apps' && name === app)) {
      throw new Error(`Pressay 应用输入越界：${group}/${name} → ${path.relative(code, candidate)}`);
    }
  }
}
