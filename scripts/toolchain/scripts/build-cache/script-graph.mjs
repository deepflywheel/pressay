import { assertComponentInput } from '../input-boundary.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire, isBuiltin } from 'node:module';

const digest = (value) => createHash('sha256').update(value).digest('hex');
export function scriptInputs(root, packageRoot, seeds) {
  const record = path.join(packageRoot, 'node_modules/.cache/df-build/script-graph.json');
  const tooling = path.join(root, 'package.json');
  const compilerVersion = JSON.parse(fs.readFileSync(tooling, 'utf8')).devDependencies.typescript;
  const version = `${compilerVersion}:${digest(fs.readFileSync(new URL('./script-graph.mjs', import.meta.url)))}`;
  let cache = {};
  try {
    const saved = JSON.parse(fs.readFileSync(record, 'utf8'));
    if (saved.version === version) cache = saved.files;
  } catch {}
  let ts,
    dirty = false;
  const visited = new Set(),
    files = [];
  const visit = (file) => {
    file = path.resolve(file);
    assertComponentInput(root, packageRoot, file);
    if (!fs.existsSync(file)) throw new Error(`脚本输入缺失：${file}`);
    file = fs.realpathSync.native(file);
    if (fs.statSync(file).isDirectory()) return;
    if (!fs.realpathSync.native(file).startsWith(fs.realpathSync.native(root) + path.sep))
      throw new Error('脚本依赖越过仓库边界');
    if (visited.has(file)) return;
    visited.add(file);
    files.push(path.relative(root, file).split(path.sep).join('/'));
    if (!/\.[cm]?[jt]sx?$/u.test(file)) return;
    const source = fs.readFileSync(file, 'utf8'),
      hash = digest(source),
      key = path.relative(root, file);
    let references = cache[key]?.hash === hash ? cache[key].references : null;
    if (!references) {
      ts ??= createRequire(tooling)('typescript');
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      if (tree.parseDiagnostics.length) throw new Error(`无法解析缓存脚本：${file}`);
      references = [];
      const literal = (node) => (node && ts.isStringLiteralLike(node) ? node.text : null);
      const walk = (node) => {
        let specifier,
          resource = false;
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
          specifier = literal(node.moduleSpecifier);
        if (
          ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
        )
          specifier = literal(node.arguments[0]);
        if (
          ts.isNewExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'URL' &&
          node.arguments?.[1]?.getText(tree) === 'import.meta.url'
        ) {
          const relative = literal(node.arguments[0]);
          if (relative?.startsWith('.')) {
            specifier = relative;
            resource = true;
          }
        }
        if (specifier && !isBuiltin(specifier) && specifier.startsWith('.'))
          references.push({ specifier, resource });
        ts.forEachChild(node, walk);
      };
      walk(tree);
      cache[key] = { hash, references };
      dirty = true;
    }
    for (const { specifier, resource } of references) {
      if (resource) {
        const target = path.resolve(path.dirname(file), specifier);
        if (fs.existsSync(target) && fs.statSync(target).isFile()) visit(target);
      } else visit(createRequire(file).resolve(specifier));
    }
  };
  for (const seed of seeds) if (fs.existsSync(seed)) visit(seed);
  if (dirty) {
    fs.mkdirSync(path.dirname(record), { recursive: true });
    const temporary = `${record}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ version, files: cache }));
      fs.renameSync(temporary, record);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  return files;
}
