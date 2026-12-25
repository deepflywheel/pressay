import fs from 'node:fs';
import path from 'node:path';
import { createRequire, isBuiltin } from 'node:module';
import { codeRoot } from '../../runtime/local-environment.mjs';
import {
  assertComponentInput,
  assertOwnedInput,
} from '../../../scripts/toolchain/scripts/input-boundary.mjs';
import { findDerivedAssetDrift } from '../../../scripts/toolchain/scripts/sync-control-plane-assets.mjs';
const require = createRequire(path.join(codeRoot, 'package.json'));
const ts = require('typescript');
export const productRoot = path.resolve(codeRoot);
export const repositoryRoot = path.resolve(codeRoot);
export function assertProductInput(file, { root = repositoryRoot } = {}) {
  assertOwnedInput(root, file);
}

export function checkProductInputs(components = null) {
  const errors = [],
    manifests = [];
  const manifestsByName = new Map();
  const moduleCache = ts.createModuleResolutionCache(codeRoot, (file) => file);
  const resolveOptions = { moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true };
  const references = new Map();
  const apps = new Set(
    fs
      .readdirSync(path.join(codeRoot, 'apps'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name),
  );
  const component = (file) => {
    const [group, name] = path.relative(codeRoot, file).split(path.sep);
    return ['apps', 'packages'].includes(group) && name ? path.join(codeRoot, group, name) : null;
  };
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (
        directory === path.resolve(codeRoot) &&
        ![
          'apps',
          'packages',
          'config',
          'deploy',
          'scripts',
          'tests',
          'theme',
          'package.json',
          'eslint.config.ts',
        ].includes(entry.name)
      )
        continue;
      if (
        [
          'node_modules',
          'compat',
          'build',
          'Pods',
          '.git',
          '.gradle',
          '.cxx',
          '.next',
          '.next-build',
          '.contracts-jest',
          '.turbo',
        ].includes(entry.name) ||
        entry.name.startsWith('dist')
      )
        continue;
      const file = path.join(directory, entry.name);
      if (
        directory === path.join(codeRoot, 'packages') &&
        entry.isDirectory() &&
        !fs.existsSync(path.join(file, 'package.json'))
      )
        continue;
      const owner = component(file);
      if (components && owner && !components.has(owner)) continue;
      if (entry.isSymbolicLink()) {
        if (owner) assertComponentInput(repositoryRoot, owner, file);
        continue;
      }
      if (entry.isDirectory()) {
        visit(file);
        continue;
      }
      if (entry.name === 'package.json') manifests.push(file);
      const astro = file.endsWith('.astro');
      if (!astro && !/\.[cm]?[jt]sx?$/u.test(entry.name)) continue;
      const raw = fs.readFileSync(file, 'utf8');
      const content = astro ? (raw.match(/^---\r?\n([\s\S]*?)^---/mu)?.[1] ?? '') : raw;
      const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
      const inputs = new Set();
      references.set(file, inputs);
      const noteAppPath = (value) => {
        const qualified = /^(?:code\/)?apps\/([^/]+)(?:\/|$)/u.exec(value);
        if (qualified && apps.has(qualified[1]))
          inputs.add(path.join(codeRoot, 'apps', qualified[1]));
        const relative = /^(?:\.\.\/)+(?:apps\/)?([^/]+)(?:\/|$)/u.exec(value);
        if (!relative || !apps.has(relative[1])) return;
        for (const base of [path.dirname(file), ...(owner ? [owner] : [])]) {
          const target = path.resolve(base, value);
          if (
            target === path.join(codeRoot, 'apps', relative[1]) ||
            target.startsWith(path.join(codeRoot, 'apps', relative[1]) + path.sep)
          )
            inputs.add(target);
        }
      };
      const walk = (node) => {
        let specifier;
        if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) noteAppPath(node.text);
        if (
          ts.isCallExpression(node) &&
          /(?:^|\.)(?:join|resolve)$/u.test(node.expression.getText(source))
        ) {
          const parts = node.arguments.map((argument) =>
            ts.isStringLiteralLike(argument) ? argument.text : null,
          );
          const app = parts[parts.indexOf('apps') + 1];
          if (parts.includes('apps') && apps.has(app)) noteAppPath(`apps/${app}`);
        }
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
          specifier = node.moduleSpecifier?.text;
        if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
          specifier = node.argument.literal.text;
        const localUrl =
          ts.isNewExpression(node) &&
          node.expression.getText(source) === 'URL' &&
          node.arguments?.[1]?.getText(source) === 'import.meta.url';
        if (localUrl && ts.isStringLiteralLike(node.arguments[0]))
          specifier = node.arguments[0].text;
        if (
          ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            node.expression.getText(source) === 'require')
        )
          specifier = node.arguments[0]?.text;
        if (typeof specifier === 'string' && !isBuiltin(specifier)) {
          try {
            const local = specifier.startsWith('.')
              ? path.resolve(path.dirname(file), specifier)
              : null;
            const resolved = localUrl
              ? null
              : ts.resolveModuleName(
                  specifier,
                  astro ? file + '.ts' : file,
                  resolveOptions,
                  ts.sys,
                  moduleCache,
                ).resolvedModule?.resolvedFileName;
            const target = resolved ?? local;
            if (target && !(localUrl && target === repositoryRoot)) {
              assertProductInput(target);
              inputs.add(fs.existsSync(target) ? fs.realpathSync.native(target) : target);
            }
          } catch (error) {
            errors.push(`${path.relative(codeRoot, file)}: ${error.message}`);
          }
        }
        ts.forEachChild(node, walk);
      };
      walk(source);
    }
  };
  visit(path.resolve(codeRoot));
  const declared = manifests.map((file) => {
    const owner = component(file);
    const workspace = file === path.join(owner ?? codeRoot, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (workspace) manifestsByName.set(manifest.name, file);
    return { file, owner, workspace, manifest };
  });
  for (const { file, owner, workspace, manifest } of declared) {
    for (const dependencies of [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.optionalDependencies,
      manifest.peerDependencies,
    ]) {
      for (const [name, specifier] of Object.entries(dependencies ?? {})) {
        const local = /^(file|link):(.+)$/u.exec(specifier);
        const target = local
          ? path.resolve(path.dirname(file), local[2])
          : workspace && manifestsByName.get(name);
        if (target) {
          if (owner) assertComponentInput(repositoryRoot, owner, target);
          else assertProductInput(target);
        }
        if (target && local && !fs.existsSync(target)) errors.push(`本地依赖缺失：${target}`);
        if (
          workspace &&
          name.startsWith('@deepflywheel/') &&
          (!local ||
            local[1] !== 'file' ||
            !path
              .relative(path.join(repositoryRoot, 'packages'), target)
              .split(path.sep)
              .join('/')
              .match(/^[^/]+\/releases\/[^/]+\/package\.tgz$/u))
        ) {
          errors.push(`${path.relative(codeRoot, file)}：${name} 须锁定公司级发布件`);
        }
      }
    }
    if (!owner || !workspace) continue;
    const builds = [
      manifest.dfAppBuild,
      ...Object.values(manifest.dfAppBuild?.variants ?? {}),
      manifest.dfLibraryBuild,
    ];
    for (const definition of builds) {
      for (const input of definition?.inputs ?? [])
        assertComponentInput(repositoryRoot, owner, path.resolve(owner, input));
    }
  }

  // Import from application and shared package tracking through product tools. There is no application owner for product-level acceptance.
  const visitedByOwner = new Map();
  const visitInputs = (owner, file, ancestry = []) => {
    const visited = visitedByOwner.get(owner) ?? new Set();
    if (visited.has(file)) return;
    visited.add(file);
    visitedByOwner.set(owner, visited);
    const chain = [...ancestry, path.relative(codeRoot, file)];
    for (const target of references.get(file) ?? []) {
      try {
        assertComponentInput(repositoryRoot, owner, target);
      } catch (error) {
        errors.push(`${chain.join(' → ')}: ${error.message}`);
        continue;
      }
      visitInputs(owner, target, chain);
    }
  };
  for (const file of references.keys()) {
    const owner = component(file);
    if (owner) visitInputs(owner, file);
  }
  const registry = JSON.parse(fs.readFileSync(path.join(codeRoot, 'repository.json'), 'utf8'));
  const assets = registry.assets.filter((asset) => {
    const source = path.resolve(repositoryRoot, asset.source),
      target = path.resolve(repositoryRoot, asset.target);
    if (components && ![source, target].some((file) => components.has(component(file))))
      return false;
    assertProductInput(source);
    assertProductInput(target);
    return true;
  });
  for (const { asset } of findDerivedAssetDrift(repositoryRoot, assets)) {
    errors.push(`派生资产漂移：${asset.target}`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('[product-inputs] 应用输入、依赖发布包与派生资产边界通过');
}
if (import.meta.main) {
  const [option, ...directories] = process.argv.slice(2);
  if (
    option &&
    (option !== '--components' ||
      !directories.length ||
      directories.some((directory) => !/^(?:apps|packages)\/[^/]+$/u.test(directory)))
  ) {
    throw new Error('产品输入检查只接受 Pressay 应用或共享包范围');
  }
  checkProductInputs(
    option
      ? new Set(directories.map((directory) => path.resolve(repositoryRoot, directory)))
      : null,
  );
}
