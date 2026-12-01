import fs from 'node:fs';
import path from 'node:path';

/** Only copy the updated inputs from the frozen list; do not remove the original documents, nor include adjacent products or linked targets in the transfer. */
export function stageFrozenMacUpdateInput(inputRoot, stagingRoot) {
  if (fs.existsSync(stagingRoot)) throw new Error('更新暂存目录已存在');
  const source = fs.realpathSync(inputRoot);
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'build-manifest.json')));
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length !== 2)
    throw new Error('更新输入缺少两版冻结产物');
  const files = ['build-manifest.json'];
  for (const artifact of manifest.artifacts)
    for (const key of ['zip', 'dmg', 'metadata']) {
      if (artifact[key]) files.push(artifact[key].path);
    }
  const inputs = files.map((relative) => {
    if (typeof relative !== 'string' || path.isAbsolute(relative))
      throw new Error('更新输入路径无效');
    const file = fs.realpathSync(path.join(source, relative));
    const owned = path.relative(source, file);
    if (!owned || owned.startsWith('..') || path.isAbsolute(owned) || !fs.statSync(file).isFile())
      throw new Error('更新输入越界或不是普通文件');
    return { file, relative: owned };
  });
  if (new Set(inputs.map((item) => item.relative)).size !== inputs.length)
    throw new Error('更新输入重复');
  fs.mkdirSync(stagingRoot);
  try {
    for (const item of inputs) {
      const destination = path.join(stagingRoot, item.relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(item.file, destination);
    }
  } catch (error) {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}
