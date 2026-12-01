import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export function inputData(root, file) {
  const source = path.join(root, file),
    stat = fs.lstatSync(source);
  if (!stat.isSymbolicLink()) return fs.readFileSync(source);
  const real = fs.realpathSync.native(source);
  if (!real.startsWith(fs.realpathSync.native(root) + path.sep))
    throw new Error('缓存源链接越过仓库边界');
  return Buffer.from(
    JSON.stringify({
      link: path.relative(root, real).split(path.sep).join('/'),
      content: fs.statSync(source).isDirectory()
        ? 'directory'
        : createHash('sha256').update(fs.readFileSync(source)).digest('hex'),
    }),
  );
}
export function inputDigest(root, files, recipe) {
  const hash = createHash('sha256').update(JSON.stringify(recipe));
  for (const file of files) {
    const source = path.join(root, file);
    hash.update(
      JSON.stringify([
        file,
        fs.statSync(source).mode & 0o777,
        createHash('sha256').update(inputData(root, file)).digest('hex'),
      ]),
    );
  }
  return hash.digest('hex');
}
export function outputDigest(packageRoot, outputs) {
  const hash = createHash('sha256');
  const visit = (file, relative, root = false) => {
    const link = fs.lstatSync(file);
    if (!root && link.isSymbolicLink()) throw new Error('物化产物包含符号链接');
    const stat = fs.statSync(file);

    if (stat.isDirectory()) {
      hash.update(JSON.stringify([relative, 'directory', stat.mode & 0o777]));
      for (const name of fs.readdirSync(file).sort())
        if (name !== 'node_modules') visit(path.join(file, name), `${relative}/${name}`);
    } else
      hash.update(
        JSON.stringify([
          relative,
          'file',
          stat.mode & 0o777,
          createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
        ]),
      );
  };
  for (const output of outputs) visit(path.join(packageRoot, output), output, true);
  return hash.digest('hex');
}
export function readMaterialized(file, input, packageRoot, outputs) {
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    return record.input === input && record.output === outputDigest(packageRoot, outputs);
  } catch {
    return false;
  }
}
export function writeMaterialized(file, input, packageRoot, outputs) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(
      temporary,
      JSON.stringify({ input, output: outputDigest(packageRoot, outputs) }),
    );
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
