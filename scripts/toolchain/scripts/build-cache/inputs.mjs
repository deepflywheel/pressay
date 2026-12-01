import { assertComponentInput } from '../input-boundary.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { scriptInputs } from './script-graph.mjs';
import { typeInputs } from './type-inputs.mjs';

// Only enumerate product files and explicit release inputs, with content fingerprints calculated by Turbo.
export function buildInputs(root, packageRoot, extra = [], sourcePaths, typeProjects, appSources) {
  const expand = (file) => {
    assertComponentInput(root, packageRoot, file);
    if (!fs.existsSync(file)) throw new Error(`缓存输入缺失：${file}`);
    if (!fs.realpathSync.native(file).startsWith(fs.realpathSync.native(root) + path.sep))
      throw new Error('缓存输入越过仓库边界');
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error('缓存显式输入不能是符号链接');
    if (fs.statSync(file).isDirectory())
      return fs
        .readdirSync(file)
        .sort()
        .flatMap((name) => expand(path.join(file, name)));
    return [fs.realpathSync.native(file)];
  };
  const declaredScripts = extra
    .filter((file) => /\.[cm]?js$/u.test(file))
    .map((file) => path.resolve(packageRoot, file));
  const types = typeInputs(root, packageRoot, typeProjects ?? []);
  extra = [...extra, ...types.files];
  extra = extra
    .flatMap((file) => expand(path.resolve(packageRoot, file)))
    .map((file) => path.relative(packageRoot, file));
  const relative = (file) => path.relative(root, file).split(path.sep).join('/');
  const owner = relative(packageRoot);
  if (!/^(?:apps|packages)\/[^/]+$/u.test(owner)) throw new Error('Pressay 构建只接受本产品组件');
  if (
    appSources &&
    (!Array.isArray(appSources.exclude) ||
      appSources.exclude.some(
        (pattern) =>
          typeof pattern !== 'string' ||
          !pattern ||
          path.isAbsolute(pattern) ||
          pattern.split('/').includes('..'),
      ))
  )
    throw new Error('App 输入排除声明无效');
  const manifests = new Map();
  for (const parent of sourcePaths ? [] : new Set([path.join(root, 'packages')])) {
    if (!fs.existsSync(parent)) continue;
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      const directory = path.join(parent, entry.name),
        file = path.join(directory, 'package.json');
      if (!entry.isDirectory() || !fs.existsSync(file)) continue;
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      manifests.set(manifest.name, { directory: relative(directory), manifest });
    }
  }
  const directories = new Set([owner]),
    archives = new Set();
  const visit = (directory) => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, directory, 'package.json'), 'utf8'),
    );
    for (const [name, spec] of Object.entries({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.optionalDependencies,
    })) {
      if (spec.startsWith('workspace:')) {
        const dependency = manifests.get(name);
        if (!dependency) throw new Error(`缓存输入缺少 workspace 依赖：${name}`);
        if (!directories.has(dependency.directory)) {
          directories.add(dependency.directory);
          visit(dependency.directory);
        }
      } else if (spec.startsWith('file:'))
        archives.add(relative(path.resolve(root, directory, spec.slice(5))));
    }
  };
  if (!sourcePaths) visit(owner);
  const exact = new Set([
    ...archives,
    ...extra.map((file) => relative(path.resolve(packageRoot, file))),
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    '.npmrc',
  ]);
  for (const file of [
    ...archives,
    ...extra.map((file) => relative(path.resolve(packageRoot, file))),
  ]) {
    if (!fs.existsSync(path.join(root, file))) throw new Error(`缓存输入缺失：${file}`);
  }
  // Enumerate product inputs directly: company Git ignore rules are not product inputs.
  const ignored = new Set([
    'node_modules',
    'build',
    'bin',
    'obj',
    'Pods',
    '.cxx',
    '.kotlin',
    '.gradle',
    '.swiftpm',
    '.git',
    '.turbo',
    '.next',
    '.next-build',
    '.contracts-jest',
    '.eslintcache',
    'next-env.d.ts',
    '.DS_Store',
    'playwright-report',
    'test-results',
    'coverage',
  ]);
  const walk = (file) => {
    assertComponentInput(root, packageRoot, file);
    if (!fs.existsSync(file)) return [];
    if (fs.lstatSync(file).isSymbolicLink()) return [relative(file)];
    if (!fs.statSync(file).isDirectory()) return [relative(file)];
    return fs.readdirSync(file, { withFileTypes: true }).flatMap((entry) =>
      // The temporary pre-rendering module of Astro will appear and disappear with the build. The type declarations in.astro remain input.
      (entry.name === '.prerender' && path.basename(file) === '.astro') ||
      ignored.has(entry.name) ||
      entry.name.endsWith('.tsbuildinfo') ||
      /\.log(?:\.|$)/u.test(entry.name) ||
      entry.name === 'CLAUDE.md'
        ? []
        : walk(path.join(file, entry.name)),
    );
  };
  const files = [
    ...new Set(
      [
        ...(sourcePaths ? sourcePaths.map((part) => `${owner}/${part}`) : directories),
        ...exact,
        ...fs
          .readdirSync(root, { withFileTypes: true })
          .filter((entry) => entry.isFile() && !ignored.has(entry.name))
          .map((entry) => entry.name),
      ].flatMap((file) => walk(path.join(root, file))),
    ),
  ];
  const roots = [
    path.join(root, 'scripts/toolchain/scripts/build-cache/index.mjs'),
    ...declaredScripts,
    ...(sourcePaths ?? [])
      .filter((file) => /\.[cm]?js$/u.test(file))
      .map((file) => path.resolve(packageRoot, file)),
  ];
  const scripts = scriptInputs(root, packageRoot, roots);
  const outputPrefixes = [];
  for (const directory of directories) {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, directory, 'package.json'), 'utf8'),
    );
    for (const output of [
      ...(manifest.dfLibraryBuild?.outputs ?? []),
      ...(manifest.dfAppBuild?.outputs ?? []),
      ...Object.values(manifest.dfAppBuild?.variants ?? {}).flatMap(
        (variant) => variant.outputs ?? [],
      ),
    ])
      outputPrefixes.push(`${directory}/${output}`);
  }
  const isOutput = (file) =>
    outputPrefixes.some((prefix) => file === prefix || file.startsWith(prefix + '/'));
  const dependencyOutputs = [];
  const collect = (file, rootOutput = false) => {
    if (!fs.existsSync(file)) throw new Error(`缓存依赖产物缺失，请先构建依赖：${relative(file)}`);
    const real = fs.realpathSync.native(file);
    if (!real.startsWith(fs.realpathSync.native(root) + path.sep))
      throw new Error('缓存依赖产物越过仓库边界');
    if (!rootOutput && fs.lstatSync(file).isSymbolicLink())
      throw new Error('缓存依赖产物包含符号链接');
    if (fs.statSync(file).isDirectory()) {
      for (const name of fs.readdirSync(file).sort())
        if (name !== 'node_modules') collect(path.join(file, name));
    } else dependencyOutputs.push(relative(file));
  };
  for (const directory of typeProjects ? [] : directories) {
    if (directory === owner) continue;
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, directory, 'package.json'), 'utf8'),
    );
    for (const definition of [manifest.dfLibraryBuild, manifest.dfAppBuild]) {
      for (const output of definition?.outputs ?? []) {
        const target = path.resolve(root, directory, definition.outputDirectory ?? '.', output);
        const before = dependencyOutputs.length;
        collect(target, true);
        if (dependencyOutputs.length === before)
          throw new Error(`缓存依赖产物缺失，请先构建依赖：${relative(target)}`);
      }
    }
  }
  const selected = [
    ...new Set([
      ...files.filter(
        (file) =>
          !isOutput(file) &&
          ((sourcePaths
            ? sourcePaths.some(
                (part) => file === `${owner}/${part}` || file.startsWith(`${owner}/${part}/`),
              ) || file === `${owner}/package.json`
            : [...directories].some(
                (dir) =>
                  file.startsWith(`${dir}/`) &&
                  (dir !== owner ||
                    file === `${owner}/package.json` ||
                    !(appSources?.exclude ?? []).some((pattern) =>
                      path.posix.matchesGlob(file.slice(owner.length + 1), pattern),
                    )),
              )) ||
            path.posix.dirname(file) === '.' ||
            exact.has(file)),
      ),
      ...archives,
      ...scripts,
      ...dependencyOutputs,
      ...extra.map((file) => relative(path.resolve(packageRoot, file))),
    ]),
  ]
    .filter((file) => !file.endsWith('/CLAUDE.md') && fs.existsSync(path.join(root, file)))
    .map((file) => {
      assertComponentInput(root, packageRoot, path.join(root, file));
      if (
        !fs.realpathSync
          .native(path.join(root, file))
          .startsWith(fs.realpathSync.native(root) + path.sep)
      )
        throw new Error('缓存源链接越过仓库边界');
      return file;
    })
    .sort();
  return { files: selected, typeState: typeProjects ? types.state : undefined };
}
