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

// Windows resolves a relative symlink reached through a junction against the junction's own
// location, so pnpm's relative dependency links (`..\..\..\node_modules\.pnpm\…`) break when read
// through a junction bridge. A directory symlink with an absolute target is reparsed to the target
// first and keeps them intact; junctions remain the fallback where symlinks are not permitted
// (pnpm then falls back to absolute junctions as well).
export function linkDependencyDirectory(link, target) {
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.relative(path.dirname(link), target), link, 'dir');
    return;
  }
  try {
    fs.symlinkSync(target, link, 'dir');
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    fs.symlinkSync(target, link, 'junction');
  }
}

// Whether every dependency link inside the target can still be reached through the bridge.
export function dependencyBridgeResolves(link, target) {
  if (process.platform !== 'win32' || !fs.existsSync(target)) return true;
  const entries = [];
  for (const name of fs.readdirSync(target)) {
    if (!name.startsWith('@')) entries.push(name);
    else if (fs.statSync(path.join(target, name), { throwIfNoEntry: false })?.isDirectory())
      for (const scoped of fs.readdirSync(path.join(target, name)))
        entries.push(path.join(name, scoped));
  }
  return entries.every((entry) => {
    const direct = path.join(target, entry);
    return (
      !fs.lstatSync(direct).isSymbolicLink() ||
      !fs.existsSync(direct) ||
      fs.existsSync(path.join(link, entry))
    );
  });
}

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
      (!fs.lstatSync(bridge).isSymbolicLink() ||
        resolveLink(bridge) !== dependencyPath ||
        !dependencyBridgeResolves(bridge, dependencyPath))
    ) {
      fs.rmSync(bridge, { recursive: true, force: true });
    }
    if (!pathExists(bridge)) linkDependencyDirectory(bridge, dependencyPath);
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
