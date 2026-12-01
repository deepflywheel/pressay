import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

export function typeInputs(root, packageRoot, projects) {
  if (!projects.length) return { files: [], state: 'no-project' };
  const ts = createRequire(path.join(root, 'package.json'))('typescript');
  const found = new Set(),
    configs = new Set(),
    bindings = [];
  const label = (file) => (file ? path.relative(root, file).split(path.sep).join('/') : null);
  const add = (file) => {
    file = path.resolve(file);
    if (fs.existsSync(file)) file = fs.realpathSync.native(file);
    if (
      file.startsWith(root + path.sep) &&
      !file.split(path.sep).includes('node_modules') &&
      fs.existsSync(file)
    )
      found.add(file);
  };
  const readFile = (file) => {
    add(file);
    return ts.sys.readFile(file);
  };
  const visitConfig = (file) => {
    file = path.resolve(file);
    if (configs.has(file)) return;
    configs.add(file);
    const parsed = ts.getParsedCommandLineOfConfigFile(
      file,
      {},
      {
        ...ts.sys,
        readFile,
        onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
          throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
        },
      },
    );
    if (!parsed) throw new Error(`无法解析类型检查配置：${file}`);
    const queue = [...parsed.fileNames],
      seen = new Set();
    const resolution = ts.createModuleResolutionCache(
      packageRoot,
      (value) => value,
      parsed.options,
    );
    for (let index = 0; index < queue.length; index++) {
      const source = path.resolve(queue[index]);
      if (seen.has(source)) continue;
      seen.add(source);
      add(source);
      if (!source.startsWith(root + path.sep) || source.split(path.sep).includes('node_modules'))
        continue;
      const text = fs.readFileSync(source, 'utf8');
      const info = ts.preProcessFile(text, true, true);
      for (const ref of info.referencedFiles) {
        const target = path.resolve(path.dirname(source), ref.fileName);
        add(target);
        if (fs.existsSync(target)) queue.push(target);
      }
      for (const ref of info.importedFiles) {
        let resolved = ts.resolveModuleName(
          ref.fileName,
          source,
          parsed.options,
          ts.sys,
          resolution,
        ).resolvedModule?.resolvedFileName;
        if (resolved && fs.existsSync(resolved)) resolved = fs.realpathSync.native(resolved);
        bindings.push([label(source), ref.fileName, label(resolved)]);
        if (
          resolved &&
          resolved.startsWith(root + path.sep) &&
          !resolved.split(path.sep).includes('node_modules') &&
          !seen.has(resolved)
        )
          queue.push(resolved);
      }
    }
    for (const reference of parsed.projectReferences ?? [])
      visitConfig(ts.resolveProjectReferencePath(reference));
  };
  for (const project of projects) visitConfig(path.resolve(packageRoot, project));
  return {
    files: [...found].sort().map((file) => path.relative(packageRoot, file)),
    state: createHash('sha256')
      .update(
        JSON.stringify(bindings.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))),
      )
      .digest('hex'),
  };
}
