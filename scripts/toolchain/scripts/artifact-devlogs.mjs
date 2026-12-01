import fs from 'node:fs';
import path from 'node:path';

const pathExists = (target) => {
  try {
    fs.lstatSync(target);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
};

/**
 * When merging the old devlog directory, the content of the target and source files should be preserved.
 *
 * Normal artifact migration allows source to overwrite target; devlog is troubleshooting evidence, file conflicts with the same name
 * It must be added, and no new records written in the specification directory should be silently discarded due to layout migration.
 */
export function mergeDevlogDirectory(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source)) {
    const sourcePath = path.join(source, entry);
    const targetPath = path.join(target, entry);
    if (!pathExists(targetPath)) {
      fs.renameSync(sourcePath, targetPath);
      continue;
    }

    const sourceStat = fs.lstatSync(sourcePath);
    const targetStat = fs.lstatSync(targetPath);
    if (sourceStat.isDirectory() && targetStat.isDirectory()) {
      mergeDevlogDirectory(sourcePath, targetPath);
      fs.rmSync(sourcePath, { recursive: true, force: true });
      continue;
    }
    if (!sourceStat.isFile() || !targetStat.isFile()) {
      throw new Error(`Cannot safely merge devlog path: ${sourcePath}`);
    }

    const sourceContents = fs.readFileSync(sourcePath);
    const targetContents = fs.readFileSync(targetPath);
    if (sourceContents.length > 0 && targetContents.length > 0 && targetContents.at(-1) !== 0x0a) {
      fs.appendFileSync(targetPath, '\n');
    }
    if (sourceContents.length > 0) {
      fs.appendFileSync(targetPath, sourceContents);
    }
    fs.rmSync(sourcePath, { force: true });
  }
}
