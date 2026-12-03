import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export function copyOutput(source, target, root = true) {
  const link = fs.lstatSync(source);
  const stat = fs.statSync(source);
  if (!root && link.isSymbolicLink()) throw new Error(`缓存产物不能包含符号链接：${source}`);
  if (fs.statSync(source).isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(source).sort()) {
      if (name !== 'node_modules')
        copyOutput(path.join(source, name), path.join(target, name), false);
    }
    fs.chmodSync(target, stat.mode & 0o777);
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    fs.chmodSync(target, stat.mode & 0o777);
  }
}
export function snapshot(directory) {
  const rows = [];
  const visit = (file, relative) => {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error('缓存产物包含符号链接');
    if (stat.isDirectory()) {
      rows.push([relative, 'directory', stat.mode & 0o777]);
      for (const name of fs.readdirSync(file).sort())
        visit(path.join(file, name), `${relative}/${name}`);
    } else {
      rows.push([
        relative,
        stat.mode & 0o777,
        createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      ]);
    }
  };
  for (const name of fs.readdirSync(directory).sort())
    if (name !== 'manifest.json') visit(path.join(directory, name), name);
  return rows;
}
export function clearOutput(file) {
  if (!fs.existsSync(file)) return;
  if (fs.statSync(file).isDirectory()) {
    for (const name of fs.readdirSync(file))
      if (name !== 'node_modules')
        fs.rmSync(path.join(file, name), { recursive: true, force: true });
  } else fs.rmSync(file);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const context = JSON.parse(fs.readFileSync('context.json', 'utf8'));
  const spawn = createRequire(context.tooling)('cross-spawn');
  const { compactPath } = await import(context.spawnModule);
  for (const output of context.outputs) clearOutput(output);
  const code = await new Promise((resolve, reject) => {
    const child = spawn(context.command[0], context.command.slice(1), {
      cwd: context.cwd,
      env: compactPath(process.env),
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
  });
  if (code !== 0) process.exit(code ?? 1);
  const { buildInputs } = await import(context.inputsModule);
  const { inputData } = await import(context.dataModule);
  const recipe = JSON.parse(fs.readFileSync('recipe.json', 'utf8'));
  const { assertCacheContext } = await import(context.contextModule);
  await assertCacheContext(context.cacheContext, {
    repositoryRoot: context.repositoryRoot,
    packageRoot: context.cwd,
    toolchain: recipe.toolchain,
    env: process.env,
  });
  const modesChanged = recipe.sourceModes.some(
    ([file, mode]) => (fs.statSync(path.join(context.repositoryRoot, file)).mode & 0o777) !== mode,
  );
  const { files: current, typeState } = buildInputs(
    context.repositoryRoot,
    context.cwd,
    context.inputs,
    context.sourcePaths,
    context.typeProjects,
    context.appSources,
  );
  if (
    typeState !== recipe.typeState ||
    modesChanged ||
    JSON.stringify(current) !== JSON.stringify(context.inputFiles) ||
    current.some(
      (file) =>
        !inputData(context.repositoryRoot, file).equals(fs.readFileSync(path.join('inputs', file))),
    )
  ) {
    const added = current.filter((file) => !context.inputFiles.includes(file));
    const removed = context.inputFiles.filter((file) => !current.includes(file));
    const changed = current.filter(
      (file) =>
        context.inputFiles.includes(file) &&
        !inputData(context.repositoryRoot, file).equals(fs.readFileSync(path.join('inputs', file))),
    );
    throw new Error(
      `编译期间输入发生变化，拒绝写入缓存：${JSON.stringify({ added, removed, changed, modesChanged, typeStateChanged: typeState !== recipe.typeState })}`,
    );
  }
  fs.mkdirSync('artifacts');
  context.outputs.forEach((output, i) => copyOutput(output, path.join('artifacts', String(i))));
  fs.writeFileSync('artifacts/manifest.json', JSON.stringify(snapshot('artifacts')));
}
