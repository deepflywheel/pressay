import fs from 'node:fs';
import path from 'node:path';

export const pathExists = (target) => {
  try {
    fs.lstatSync(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
};

export const resolveLink = (target) => path.resolve(path.dirname(target), fs.readlinkSync(target));

export function mergeDirectory(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source)) {
    const sourcePath = path.join(source, entry);
    const targetPath = path.join(target, entry);
    if (!pathExists(targetPath)) {
      fs.renameSync(sourcePath, targetPath);
    } else if (fs.lstatSync(sourcePath).isDirectory() && fs.lstatSync(targetPath).isDirectory()) {
      mergeDirectory(sourcePath, targetPath);
      fs.rmSync(sourcePath, { recursive: true, force: true });
    } else {
      fs.rmSync(targetPath, { recursive: true, force: true });
      fs.renameSync(sourcePath, targetPath);
    }
  }
}

export function migratePath(source, target) {
  if (!pathExists(source)) return;
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) {
    fs.rmSync(source, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (!pathExists(target)) {
    fs.renameSync(source, target);
  } else if (stat.isDirectory() && fs.lstatSync(target).isDirectory()) {
    mergeDirectory(source, target);
    fs.rmSync(source, { recursive: true, force: true });
  } else {
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(source, target);
  }
}

export function ensureLink(source, target, dependencyPath) {
  const sourceStat = fs.lstatSync(source, { throwIfNoEntry: false });
  const alreadyCorrect = sourceStat?.isSymbolicLink() === true && resolveLink(source) === target;
  if (!alreadyCorrect) migratePath(source, target);

  fs.mkdirSync(target, { recursive: true });
  if (dependencyPath) {
    const bridge = path.join(target, 'node_modules');
    if (
      pathExists(bridge) &&
      (!fs.lstatSync(bridge).isSymbolicLink() || resolveLink(bridge) !== dependencyPath)
    ) {
      fs.rmSync(bridge, { recursive: true, force: true });
    }
    if (!pathExists(bridge)) {
      fs.symlinkSync(
        path.relative(target, dependencyPath),
        bridge,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    }
  }
  if (
    pathExists(source) &&
    (!fs.lstatSync(source).isSymbolicLink() || resolveLink(source) !== target)
  ) {
    fs.rmSync(source, { recursive: true, force: true });
  }
  if (!pathExists(source)) {
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.symlinkSync(
      path.relative(path.dirname(source), target),
      source,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  }
}
