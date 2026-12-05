import { nativeDependencyCaches } from '../../../../scripts/development/cache/native-dependency-cache.mjs';
import { packageManagerCaches } from '../../../../scripts/development/cache/package-manager-cache.mjs';
import { productPaths, repositoryRoot as productRepositoryRoot } from '../product-integration.mjs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { killTimeoutMs } from './in-flight.mjs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const YAML = createRequire(new URL('../../../../package.json', import.meta.url))('yaml');
import { serviceId } from './service-identity.mjs';
import { writeReleaseLinks, verifyReleaseLinks } from './links.mjs';
import { publishedReferences } from '../dependency-references.mjs';

const deploymentNodeImage = `node:${readFileSync(path.join(productRepositoryRoot, '.nvmrc'), 'utf8').trim()}-bookworm-slim`;
const executableMode = 0o755;
const firstPartyScopes = ['@deepflywheel', '@pressay'];
// Tool cache and logs are not runtime artifacts: turbo task logs, ESLint cache (records local absolute paths), and tsc incremental information.
// The workspace package is copied as a whole by directory. These files will be included in the release along with the package.
const isToolResidueDirectory = (name) => name === '.turbo';
const isToolResidueFile = (name) =>
  name === '.eslintcache' || name.endsWith('.tsbuildinfo') || name.endsWith('.log');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: { ...process.env, CI: 'true', ...options.env },
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    const detail = options.capture ? result.stderr?.trim() : '';
    throw new Error(`命令失败：${command} ${args.join(' ')}${detail ? `\n${detail}` : ''}`);
  }
  return options.capture ? result.stdout.trim() : '';
}

function workspacePnpmVersion(root) {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = /^pnpm@(\d+\.\d+\.\d+)(?:\+.*)?$/u.exec(manifest.packageManager ?? '')?.[1];
  if (!version) throw new Error('Deployment workspace must pin pnpm');
  return version;
}

export function runWorkspacePnpm(root, args, options = {}) {
  return run(
    'npm',
    ['exec', '--yes', '--package', `pnpm@${workspacePnpmVersion(root)}`, '--', 'pnpm', ...args],
    {
      ...options,
      env: { ...packageManagerCaches(), ...nativeDependencyCaches(), ...options.env },
      cwd: root,
    },
  );
}

function copyEntry(source, target, { excludeNodeModules = false, dereference = true } = {}) {
  if (!existsSync(source)) throw new Error(`release 输入不存在：${source}`);
  mkdirSync(path.dirname(target), { recursive: true });
  cpSync(source, target, {
    recursive: true,
    dereference,
    force: true,
    filter: (candidate) => !(excludeNodeModules && path.basename(candidate) === 'node_modules'),
  });
}

function materializeApp(app, target, implRoot) {
  mkdirSync(target, { recursive: true });
  const materialization = app.materialization;
  if (materialization.kind === 'copy') {
    for (const item of materialization.copies) {
      const destination = item.target === '.' ? target : path.join(target, item.target);
      copyEntry(item.source, destination, { excludeNodeModules: true });
    }
    pruneFirstPartySources(target);
    pruneBuildResidue(target);
    return;
  }
  if (materialization.kind !== 'pnpm-deploy') {
    throw new Error(`未知 materialization：${materialization.kind}`);
  }
  const repositoryRoot = productRepositoryRoot;
  const owner = /^@([^/]+)\//u.exec(materialization.packageName)?.[1];
  if (owner !== 'pressay') throw new Error('Pressay 发布只接受自己的包');
  const stagingRoot = path.join(
    repositoryRoot,
    productPaths(owner, repositoryRoot).artifacts,
    'commands/stage/dependencies',
  );
  mkdirSync(stagingRoot, { recursive: true });
  const staging = mkdtempSync(path.join(stagingRoot, 'df-pnpm-deploy-'));
  try {
    const deployed = deployProductionDependencies(
      materialization.packageName,
      staging,
      materialization.workspaceRoot ?? implRoot,
    );
    for (const name of materialization.include) {
      const source = path.join(deployed, name);
      const destination = path.join(target, name);
      copyEntry(source, destination, {
        dereference: name !== 'node_modules',
      });
      if (name === 'node_modules') {
        makeSymlinksPortable(destination, deployed, target);
      }
    }
    for (const item of materialization.overlays) {
      copyEntry(item.source, path.join(target, item.target), {
        excludeNodeModules: true,
      });
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  pruneFirstPartySources(target);
  pruneBuildResidue(target);
  assertLinuxX64RuntimeDependencies(target, app.runtimeImportSpecifiers);
}

function assertDecryptableEnvironment(appName, app) {
  if (!app.environment) return;
  const required = app.requiredEnv ?? [];
  if (required.some((key) => !/^[A-Z][A-Z0-9_]*$/u.test(key))) {
    throw new Error(`${appName} registration 含非法 required ENV 键`);
  }
  const command = required.length
    ? required
        .map((key) => `[ -n "\${${key}:-}" ] || { echo "缺少必需 ENV：${key}" >&2; exit 65; }`)
        .join('; ')
    : ':';
  run('sops', ['exec-env', app.environment, command], { capture: true });
}

export function selectProductionWorkspaceProjects(packageName, projects) {
  const byName = new Map();
  for (const project of projects) {
    if (!project.name || !project.path || !project.manifest) continue;
    if (byName.has(project.name)) {
      throw new Error(`workspace 包名重复：${project.name}`);
    }
    byName.set(project.name, project);
  }
  if (!byName.has(packageName)) {
    throw new Error(`workspace 不含部署包：${packageName}`);
  }

  const selected = new Map();
  const pending = [packageName];
  while (pending.length > 0) {
    const name = pending.pop();
    if (!name || selected.has(name)) continue;
    const project = byName.get(name);
    if (!project) continue;
    selected.set(name, project);
    const manifest = project.manifest;
    const dependencies = {
      ...manifest.peerDependencies,
      ...manifest.optionalDependencies,
      ...manifest.dependencies,
    };
    for (const [dependencyName, spec] of Object.entries(dependencies)) {
      if (String(spec).startsWith('file:')) continue;
      if (byName.has(dependencyName) && !selected.has(dependencyName)) {
        pending.push(dependencyName);
      }
    }
  }
  return [...selected.values()].sort((left, right) => left.path.localeCompare(right.path));
}

function resolvedReference(value) {
  if (typeof value === 'string') return value;
  return typeof value?.version === 'string' ? value.version : null;
}

function resolveSnapshotKey(name, reference, snapshots) {
  if (!reference || reference.startsWith('link:') || reference.startsWith('workspace:')) {
    return null;
  }
  const alias = reference.startsWith('npm:') ? reference.slice('npm:'.length) : null;
  for (const candidate of [alias, `${name}@${reference}`, reference]) {
    if (candidate && snapshots[candidate]) return candidate;
  }
  throw new Error(`lockfile 无法解析依赖：${name}@${reference}`);
}

export function pruneProductionLockfile(lockfile, importerPaths) {
  const importers = { '.': {} };
  const pending = [];
  for (const importerPath of importerPaths) {
    const source = lockfile.importers?.[importerPath];
    if (!source) throw new Error(`lockfile 缺少 importer：${importerPath}`);
    const target = {};
    for (const section of ['dependencies', 'optionalDependencies']) {
      if (!source[section]) continue;
      target[section] = source[section];
      for (const [name, value] of Object.entries(source[section])) {
        pending.push([name, resolvedReference(value)]);
      }
    }
    importers[importerPath] = target;
  }

  const snapshots = {};
  const packages = {};
  while (pending.length > 0) {
    const [name, reference] = pending.pop();
    const key = resolveSnapshotKey(name, reference, lockfile.snapshots ?? {});
    if (!key || snapshots[key]) continue;
    const snapshot = lockfile.snapshots[key];
    snapshots[key] = snapshot;
    for (const section of ['dependencies', 'optionalDependencies']) {
      for (const [dependencyName, dependencyReference] of Object.entries(snapshot[section] ?? {})) {
        pending.push([dependencyName, resolvedReference(dependencyReference)]);
      }
    }
    const packageKey = key.replace(/\(.+$/u, '');
    const packageEntry = lockfile.packages?.[packageKey];
    if (!packageEntry) throw new Error(`lockfile 缺少 package：${packageKey}`);
    packages[packageKey] = packageEntry;
  }

  return {
    ...Object.fromEntries(
      Object.entries(lockfile).filter(
        ([name]) => !['importers', 'packages', 'snapshots'].includes(name),
      ),
    ),
    importers,
    packages,
    snapshots,
  };
}

export function copyDeploymentWorkspace(
  packageName,
  implRoot,
  targetRoot,
  { sourceRepositoryRoot, targetRepositoryRoot },
) {
  implRoot = realpathSync(implRoot);
  sourceRepositoryRoot = realpathSync(sourceRepositoryRoot);
  mkdirSync(targetRoot, { recursive: true });
  for (const name of ['.npmrc', 'pnpm-workspace.yaml']) {
    copyEntry(path.join(implRoot, name), path.join(targetRoot, name), {
      dereference: false,
    });
  }
  const rootManifest = JSON.parse(readFileSync(path.join(implRoot, 'package.json'), 'utf8'));
  writeFileSync(
    path.join(targetRoot, 'package.json'),
    `${JSON.stringify(
      {
        name: rootManifest.name,
        private: true,
        type: rootManifest.type,
        packageManager: rootManifest.packageManager,
        engines: rootManifest.engines,
        ...(rootManifest.pnpm ? { pnpm: rootManifest.pnpm } : {}),
      },
      null,
      2,
    )}\n`,
  );
  const patches = path.join(implRoot, 'patches');
  if (existsSync(patches)) {
    copyEntry(patches, path.join(targetRoot, 'patches'), {
      dereference: false,
    });
  }

  const listed = JSON.parse(
    runWorkspacePnpm(implRoot, ['list', '--recursive', '--depth', '-1', '--json'], {
      capture: true,
    }),
  );
  const projects = listed.map((project) => ({
    name: project.name,
    path: project.path,
    manifest: JSON.parse(readFileSync(path.join(project.path, 'package.json'), 'utf8')),
  }));
  const selected = selectProductionWorkspaceProjects(packageName, projects);
  const importerPaths = [];
  const copiedProjects = [];
  for (const project of selected) {
    const relative = path.relative(implRoot, project.path);
    for (const reference of publishedReferences(
      path.relative(sourceRepositoryRoot, project.path).split(path.sep).join('/'),
      project.manifest,
      sourceRepositoryRoot,
    )) {
      const source = path.join(sourceRepositoryRoot, reference.file);
      const destination = path.join(targetRepositoryRoot, reference.file);
      copyEntry(source, destination, { dereference: false });
    }
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`)) {
      throw new Error(`workspace 包路径越界：${project.path}`);
    }
    copyEntry(project.path, path.join(targetRoot, relative), {
      excludeNodeModules: true,
      dereference: false,
    });
    materializeEscapingSymlinks(path.join(targetRoot, relative), project.path);
    const { devDependencies: _devDependencies, ...productionManifest } = project.manifest;
    writeFileSync(
      path.join(targetRoot, relative, 'package.json'),
      `${JSON.stringify(productionManifest, null, 2)}\n`,
    );
    importerPaths.push(relative.split(path.sep).join('/'));
    copiedProjects.push({
      ...project,
      relative,
      copiedPath: path.join(targetRoot, relative),
    });
  }
  const lockfile = YAML.parse(readFileSync(path.join(implRoot, 'pnpm-lock.yaml'), 'utf8'));
  const prunedLockfile = pruneProductionLockfile(lockfile, importerPaths);
  writeFileSync(
    path.join(targetRoot, 'pnpm-lock.yaml'),
    YAML.stringify(prunedLockfile, { lineWidth: 0 }),
  );
  return copiedProjects;
}

// The shared package (diagnostics system) links the dist directory to the build artifacts in the Git root the local artifacts directory directory.
// The link becomes unresolvable once it leaves the source workspace. After copying, judge based on the realpath on the source side:
// Links that remain within the product code directory of the target remain as they are, while links that escape are packaged according to the contents of the release package.
/**
 * Materialize every link that leaves the copied package. The boundary is the package itself, not the workspace:
 * since the repository split, artifacts/ (where package dist links point) lives inside the workspace root, so a
 * workspace boundary would leave those links in place and the payload would point back into the source checkout.
 */
export function materializeEscapingSymlinks(copiedRoot, sourceRoot) {
  const packageReal = realpathSync(sourceRoot);
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const candidate = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        const sourceCandidate = path.join(sourceRoot, path.relative(copiedRoot, candidate));
        const real = realpathSync(sourceCandidate);
        const relative = path.relative(packageReal, real);
        const escapes =
          relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
        if (!escapes) continue;
        rmSync(candidate);
        // ensure-dist-target has a bridge in the artifact directory that points back to the source package node_modules. This bridge is used only for locally resolving dependencies from the real path in the local artifacts directory.
        // cpSync does not unreference inner links. The bridge uses out-of-bounds linking to enter the payload. The dependencies of the production package are resolved along the parent node_modules, and they do not require cpSync.
        const bridge = path.join(real, 'node_modules');
        cpSync(real, candidate, {
          recursive: true,
          dereference: true,
          filter: (entry) => entry !== bridge,
        });
      } else if (entry.isDirectory()) {
        visit(candidate);
      }
    }
  };
  visit(copiedRoot);
}

function packageModulePath(nodeModules, packageName) {
  const parts = packageName.split('/');
  if (
    (packageName.startsWith('@') && parts.length !== 2) ||
    (!packageName.startsWith('@') && parts.length !== 1) ||
    parts.some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(`非法 workspace 包名：${packageName}`);
  }
  return path.join(nodeModules, ...parts);
}

export function composeProductionPayload(packageName, workspaceRoot, deployed, projects) {
  const target = projects.find((project) => project.name === packageName);
  if (!target) throw new Error(`生产 workspace 不含目标包：${packageName}`);
  mkdirSync(deployed, { recursive: true });
  copyEntry(path.join(target.copiedPath, 'package.json'), path.join(deployed, 'package.json'), {
    dereference: false,
  });
  const deployedNodeModules = path.join(deployed, 'node_modules');
  const hoistedNodeModules = path.join(deployedNodeModules, '.df-hoisted/node_modules');
  copyEntry(path.join(workspaceRoot, 'node_modules'), hoistedNodeModules, {
    dereference: false,
  });
  // The hoisted install links the target package into the root node_modules. The payload is that package, so the
  // self link has no destination; nothing in the package imports itself by name.
  rmSync(packageModulePath(hoistedNodeModules, packageName), { recursive: true, force: true });
  const locations = [
    { source: path.join(workspaceRoot, 'node_modules'), target: hoistedNodeModules },
  ];
  for (const project of projects) {
    if (project.name === packageName) continue;
    const destination = packageModulePath(hoistedNodeModules, project.name);
    rmSync(destination, { recursive: true, force: true });
    copyEntry(project.copiedPath, destination, { dereference: false });
    locations.push({ source: project.copiedPath, target: destination });
  }
  const privateNodeModules = path.join(target.copiedPath, 'node_modules');
  if (existsSync(privateNodeModules)) {
    copyEntry(privateNodeModules, deployedNodeModules, { dereference: false });
    locations.push({ source: privateNodeModules, target: deployedNodeModules });
  }
  rebaseProductionLinks(deployedNodeModules, workspaceRoot, locations);
  const linkFallback = (name) => {
    const destination = packageModulePath(deployedNodeModules, name);
    if (existsSync(destination)) return;
    mkdirSync(path.dirname(destination), { recursive: true });
    symlinkSync(
      path.relative(path.dirname(destination), packageModulePath(hoistedNodeModules, name)),
      destination,
    );
  };
  for (const entry of readdirSync(hoistedNodeModules, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.name.startsWith('@')) {
      for (const child of readdirSync(path.join(hoistedNodeModules, entry.name)))
        linkFallback(`${entry.name}/${child}`);
    } else linkFallback(entry.name);
  }
  for (const directory of [deployedNodeModules, hoistedNodeModules])
    for (const name of ['.modules.yaml', '.pnpm', '.pnpm-workspace-state-v1.json'])
      rmSync(path.join(directory, name), { recursive: true, force: true });
  return deployed;
}

function rebaseProductionLinks(directory, workspaceRoot, locations) {
  const within = (root, candidate) =>
    candidate === root || candidate.startsWith(`${root}${path.sep}`);
  const sources = locations
    .map((location) => ({ ...location, source: realpathSync(location.source) }))
    .sort((a, b) => b.source.length - a.source.length);
  const targets = [...locations].sort((a, b) => b.target.length - a.target.length);
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const candidate = path.join(current, entry.name);
      if (entry.isDirectory()) visit(candidate);
      else if (entry.isSymbolicLink()) {
        const origin = targets.find((location) => within(location.target, candidate));
        const sourceLink = path.join(origin.source, path.relative(origin.target, candidate));
        let resolved = path.resolve(path.dirname(sourceLink), readlinkSync(candidate));
        const containerRoot = '/workspace/code';
        if (within(containerRoot, resolved))
          resolved = path.join(workspaceRoot, path.relative(containerRoot, resolved));
        resolved = realpathSync(resolved);
        const destination = sources.find((location) => within(location.source, resolved));
        if (!destination) throw new Error(`生产依赖链接越界：${candidate}`);
        const target = path.join(destination.target, path.relative(destination.source, resolved));
        unlinkSync(candidate);
        symlinkSync(path.relative(path.dirname(candidate), target), candidate);
      }
    }
  };
  visit(directory);
}

function assertProductionDependenciesResolve(deployed, projects) {
  const targetName = JSON.parse(readFileSync(path.join(deployed, 'package.json'), 'utf8')).name;
  const locations = [deployed];
  for (const project of projects) {
    if (project.name && project.name !== targetName) {
      locations.push(packageModulePath(path.join(deployed, 'node_modules'), project.name));
    }
  }
  for (const location of locations) {
    const manifestPath = path.join(location, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const dependencies = {
      ...manifest.peerDependencies,
      ...manifest.optionalDependencies,
      ...manifest.dependencies,
    };
    for (const dependency of Object.keys(dependencies)) {
      let current = realpathSync(location);
      let resolved = false;
      while (current.startsWith(deployed)) {
        const candidate = packageModulePath(path.join(current, 'node_modules'), dependency);
        if (existsSync(path.join(candidate, 'package.json'))) {
          resolved = true;
          break;
        }
        if (current === deployed) break;
        current = path.dirname(current);
      }
      if (!resolved) {
        throw new Error(`生产依赖无法解析：${manifest.name} -> ${dependency}`);
      }
    }
  }
}

export function runtimeImportProbeSource(manifest, overrides = {}) {
  const dependencies = Object.keys({
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies,
    ...manifest.dependencies,
  });
  for (const [name, entries] of Object.entries(overrides)) {
    if (!dependencies.includes(name)) throw new Error(`未登记的运行依赖：${name}`);
    if (
      !Array.isArray(entries) ||
      entries.length === 0 ||
      entries.some(
        (entry) => typeof entry !== 'string' || (entry !== name && !entry.startsWith(`${name}/`)),
      )
    )
      throw new Error(`运行依赖入口必须属于对应包且不能为空：${name}`);
  }
  if (dependencies.length === 0) return null;
  // DefinitelyTyped packages contain declarations; they are not executable runtime entries.
  const specifiers = dependencies
    .filter((name) => !name.startsWith('@types/'))
    .flatMap((name) => (Object.hasOwn(overrides, name) ? overrides[name] : [name]));
  return [
    `const dependencies = ${JSON.stringify(specifiers)};`,
    'await Promise.all(dependencies.map((dependency) => import(dependency)));',
    'process.stdout.write("runtime-import-ok\\n");',
  ].join('\n');
}

function assertLinuxX64RuntimeDependencies(appRoot, runtimeImportSpecifiers) {
  const manifest = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
  const source = runtimeImportProbeSource(manifest, runtimeImportSpecifiers);
  if (source === null) return;
  if (process.platform === 'linux' && process.arch === 'x64') {
    run('node', ['--input-type=module', '--eval', source], {
      cwd: appRoot,
      capture: true,
    });
    return;
  }
  run(
    'docker',
    [
      'run',
      '--rm',
      '--platform',
      'linux/amd64',
      '--memory',
      '512m',
      '--volume',
      `${realpathSync(appRoot)}:/app:ro`,
      '--workdir',
      '/app',
      deploymentNodeImage,
      'node',
      '--input-type=module',
      '--eval',
      source,
    ],
    { capture: true },
  );
}

export function productionInstallState(workspaceRoot, sourceWorkspace, mirrorRoot) {
  const modern =
    existsSync(path.join(sourceWorkspace, '.product-root')) ||
    (path.basename(sourceWorkspace) === 'code' &&
      path.basename(path.dirname(path.dirname(sourceWorkspace))) === 'products');
  if (!modern) return null;
  const shared = packageManagerCaches();
  const temporary = path.join(workspaceRoot, '.release-install-tmp');
  return {
    store: shared.PNPM_CONFIG_STORE_DIR,
    cache: shared.PNPM_CONFIG_CACHE_DIR,
    state: shared.PNPM_CONFIG_STATE_DIR,
    npm: shared.npm_config_cache,
    nodegyp: nativeDependencyCaches().npm_config_devdir,
    temporary,
    containerTemporary:
      '/workspace/' + path.relative(mirrorRoot, temporary).split(path.sep).join('/'),
  };
}

export function productionCacheMounts(caches) {
  return Object.entries({
    store: 'PNPM_CONFIG_STORE_DIR',
    cache: 'PNPM_CONFIG_CACHE_DIR',
    state: 'PNPM_CONFIG_STATE_DIR',
    npm: 'npm_config_cache',
    nodegyp: 'npm_config_devdir',
  })
    .flatMap(([name, variable]) => [
      '--volume',
      `${caches[name]}:/pnpm/${name}`,
      '--env',
      `${variable}=/pnpm/${name}`,
    ])
    .concat(['--env', 'npm_package_config_node_gyp_devdir=/pnpm/nodegyp']);
}

function installProductionWorkspace(workspaceRoot, implRoot, mirrorRoot) {
  const local = productionInstallState(workspaceRoot, implRoot, mirrorRoot);
  const installArguments = [
    '--dir',
    workspaceRoot,
    'install',
    '--prod',
    '--frozen-lockfile',
    '--prefer-offline',
    '--optimistic-repeat-install=false',
    '--config.node-linker=hoisted',
  ];
  if (local) mkdirSync(local.temporary, { recursive: true });
  if (process.platform === 'linux' && process.arch === 'x64') {
    runWorkspacePnpm(implRoot, installArguments, {
      cwd: path.resolve(implRoot, '..'),
      ...(local ? { env: { TMPDIR: local.temporary } } : {}),
    });
    return;
  }
  const gitRoot = path.resolve(implRoot, '..');
  const shared = packageManagerCaches();
  const caches = local ?? {
    store: shared.PNPM_CONFIG_STORE_DIR,
    cache: shared.PNPM_CONFIG_CACHE_DIR,
    state: shared.PNPM_CONFIG_STATE_DIR,
    npm: shared.npm_config_cache,
    nodegyp: nativeDependencyCaches().npm_config_devdir,
  };
  for (const directory of [caches.store, caches.cache, caches.state, caches.npm, caches.nodegyp])
    mkdirSync(directory, { recursive: true });
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const gid = typeof process.getgid === 'function' ? process.getgid() : 1000;
  run(
    'docker',
    [
      'run',
      '--rm',
      '--platform',
      'linux/amd64',
      '--memory',
      '2g',
      '--user',
      `${uid}:${gid}`,
      '--env',
      'CI=true',
      '--env',
      'HOME=/tmp/df-home',
      ...(local ? ['--env', `TMPDIR=${local.containerTemporary}`] : []),
      ...productionCacheMounts(caches),
      '--env',
      'NODE_OPTIONS=--max-old-space-size=1024',
      '--volume',
      `${realpathSync(mirrorRoot)}:/workspace`,
      '--workdir',
      `/workspace/${path.relative(mirrorRoot, workspaceRoot).split(path.sep).join('/')}`,
      deploymentNodeImage,
      'sh',
      '-lc',
      [
        'ulimit -c 0',
        `npm install --global --prefix /tmp/df-pnpm pnpm@${workspacePnpmVersion(implRoot)} || exit $?`,
        `/tmp/df-pnpm/bin/pnpm --dir /workspace/${path.relative(mirrorRoot, workspaceRoot).split(path.sep).join('/')} --store-dir=/pnpm/store --cache-dir=/pnpm/cache --optimistic-repeat-install=false --prefer-offline --config.node-linker=hoisted install --prod --frozen-lockfile`,
        'status=$?',
        'if [ "$status" -ne 0 ]; then',
        `  test -f /workspace/${path.relative(mirrorRoot, workspaceRoot).split(path.sep).join('/')}/node_modules/.modules.yaml || exit "$status"`,
        `  test -f /workspace/${path.relative(mirrorRoot, workspaceRoot).split(path.sep).join('/')}/node_modules/.pnpm/lock.yaml || exit "$status"`,
        "  echo 'pnpm 在完整写入依赖后由 QEMU 异常退出；已通过安装完成标记校验' >&2",
        'fi',
      ].join('\n'),
    ],
    { cwd: gitRoot },
  );
}

function deployProductionDependencies(packageName, staging, implRoot) {
  const deployed = path.join(staging, 'payload');
  const product = /^@([^/]+)\//u.exec(packageName)?.[1];
  if (!product) throw new Error(`部署包缺少产品 scope：${packageName}`);
  const workspace = productPaths(product, productRepositoryRoot).code;
  const sourceWorkspace = path.join(productRepositoryRoot, workspace);
  const mirrorRoot = path.join(staging, 'workspace');
  const containerWorkspace = path.join(mirrorRoot, workspace);
  const projects = copyDeploymentWorkspace(packageName, sourceWorkspace, containerWorkspace, {
    sourceRepositoryRoot: productRepositoryRoot,
    targetRepositoryRoot: mirrorRoot,
  });
  installProductionWorkspace(containerWorkspace, sourceWorkspace, mirrorRoot);
  composeProductionPayload(packageName, containerWorkspace, deployed, projects);
  assertProductionDependenciesResolve(deployed, projects);
  return deployed;
}

function makeSymlinksPortable(directory, sourceRoot, targetRoot) {
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const candidate = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(candidate);
      } else if (entry.isSymbolicLink()) {
        const link = readlinkSync(candidate);
        if (!path.isAbsolute(link)) continue;
        const linkSourceRoot = link.startsWith('/out/payload/') ? '/out/payload' : sourceRoot;
        const relativeSource = path.relative(linkSourceRoot, link);
        if (
          relativeSource === '..' ||
          relativeSource.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relativeSource)
        ) {
          throw new Error(`依赖含不可移植绝对软链接：${candidate} -> ${link}`);
        }
        const portableTarget = path.join(targetRoot, relativeSource);
        const portableLink = path.relative(path.dirname(candidate), portableTarget);
        unlinkSync(candidate);
        symlinkSync(portableLink, candidate);
      }
    }
  };
  visit(directory);
}

export function pruneFirstPartySources(appRoot) {
  const roots = firstPartyScopes
    .flatMap((scope) => [
      path.join(appRoot, 'node_modules', scope),
      path.join(appRoot, 'node_modules/.df-hoisted/node_modules', scope),
    ])
    .filter((root) => existsSync(root));
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const candidate = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        if (
          ['src', 'source', 'test', 'tests', '__tests__', 'coverage'].includes(entry.name) ||
          isToolResidueDirectory(entry.name)
        ) {
          rmSync(candidate, { recursive: true, force: true });
        } else {
          visit(candidate);
        }
      } else if (
        entry.name.endsWith('.ts') ||
        entry.name.endsWith('.tsx') ||
        entry.name.endsWith('.map') ||
        /\.(?:test|spec)\.[cm]?js$/u.test(entry.name) ||
        isToolResidueFile(entry.name)
      ) {
        rmSync(candidate, { force: true });
      }
    }
  };
  for (const root of roots) visit(root);
}

function pruneBuildResidue(appRoot) {
  const visit = (directory, insideNodeModules = false) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const candidate = path.join(directory, entry.name);
      const inDependencies = insideNodeModules || entry.name === 'node_modules';
      const compiledDistSource = entry.name === 'src' && path.basename(directory) === 'dist';
      if (entry.isDirectory()) {
        if (
          (!inDependencies &&
            ((['source', 'src', 'coverage', 'test-results'].includes(entry.name) &&
              !compiledDistSource) ||
              entry.name === '.cache' ||
              entry.name.endsWith('-cache') ||
              isToolResidueDirectory(entry.name))) ||
          (entry.name === 'cache' && path.basename(directory).startsWith('.next')) ||
          (entry.name === 'types' && path.basename(directory).startsWith('.next'))
        ) {
          rmSync(candidate, { recursive: true, force: true });
        } else {
          visit(candidate, inDependencies);
        }
      } else if (
        !insideNodeModules &&
        (entry.name.endsWith('.ts') ||
          entry.name.endsWith('.tsx') ||
          entry.name.endsWith('.map') ||
          isToolResidueFile(entry.name) ||
          (entry.name === 'trace' && path.basename(directory).startsWith('.next')))
      ) {
        rmSync(candidate, { force: true });
      }
    }
  };
  visit(appRoot);
}

function shellCase(process, appPath, configPath) {
  // --same-process: Causes sops to use execve instead of child processes, and then exec bash outside. No intermediate layer on the PID chain that can't handle SIGTERM forwarding.
  const envWrapper = configPath
    ? `exec sops exec-env --same-process "$DF_RELEASE_ROOT/${configPath}" ${JSON.stringify(`exec bash -c ${JSON.stringify(process.command)}`)}`
    : process.command;
  return `  ${process.id})
    cd "$DF_RELEASE_ROOT/${appPath}"
    ${envWrapper}
    ;;`;
}

function createStartScript(registration, aggregate) {
  const cases = registration.processes.map((process) => {
    const appPath = aggregate ? `apps/${process.app}` : 'app';
    const app = registration.apps[process.app];
    const configPath = app.environment
      ? aggregate
        ? `config/${process.app}/prod.private.env`
        : 'config/prod.private.env'
      : null;
    return shellCase(process, appPath, configPath);
  });
  const defaultProcess = registration.processes.length === 1 ? registration.processes[0].id : '';
  return `#!/usr/bin/env bash
set -euo pipefail
DF_RELEASE_ROOT="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd -P)"
export DF_RELEASE_ROOT
process_id="\${1:-${defaultProcess}}"
case "$process_id" in
${cases.join('\n')}
  *)
    echo "未知进程：$process_id" >&2
    exit 64
    ;;
esac
`;
}

function createActionScript(registration, aggregate, action) {
  const descriptor =
    action === 'migrate'
      ? registration.migrate
      : action === 'drain'
        ? registration.inFlightWork?.drain
        : undefined;
  const commands =
    action === 'healthcheck' ? registration.healthcheck : descriptor ? [descriptor.command] : [];
  const appName = descriptor?.app;
  const app = appName ? registration.apps[appName] : undefined;
  const appPath = appName ? (aggregate ? `apps/${appName}` : 'app') : '.';
  const configPath =
    app?.environment && appName
      ? aggregate
        ? `config/${appName}/prod.private.env`
        : 'config/prod.private.env'
      : null;
  const lines = commands.length
    ? commands.map((command) =>
        configPath
          ? `sops exec-env "$DF_RELEASE_ROOT/${configPath}" ${JSON.stringify(`bash -c ${JSON.stringify(command)}`)}`
          : command,
      )
    : [':'];
  return `#!/usr/bin/env bash
set -euo pipefail
DF_RELEASE_ROOT="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd -P)"
export DF_RELEASE_ROOT
cd "$DF_RELEASE_ROOT/${appPath}"
${lines.join('\n')}
`;
}

function createEcosystem(registration) {
  const apps = registration.processes
    .filter((process) => process.managed !== false)
    .map((process) => ({
      name: serviceId(registration, process),
      cwd: '__RELEASE_ROOT__',
      script: '__START__',
      args: [process.id],
      interpreter: 'none',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_restarts: 10,
      kill_timeout: killTimeoutMs(registration, process),
      out_file: `/var/log/deepflywheel/${serviceId(registration, process)}.out.log`,
      error_file: `/var/log/deepflywheel/${serviceId(registration, process)}.err.log`,
      merge_logs: true,
      time: true,
    }));
  return `const path = require('node:path');
const releaseRoot = path.resolve(__dirname, '..');
const apps = ${JSON.stringify(apps, null, 2)};
for (const app of apps) {
  app.cwd = releaseRoot;
  app.script = path.join(releaseRoot, 'bin/start');
}
module.exports = { apps };
`;
}

function walkFiles(root, relative = '') {
  return readdirSync(path.join(root, relative))
    .sort()
    .flatMap((name) => {
      const next = path.join(relative, name);
      const stat = lstatSync(path.join(root, next));
      return stat.isDirectory() ? walkFiles(root, next) : [next];
    });
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function assertSafeReleaseFiles(releaseRoot) {
  const forbidden = [
    /(^|\/)\.sops\.yaml$/u,
    /(^|\/)\.env(?:\.|$)/u,
    /(^|\/)(coverage|logs?|test-results|node_modules\/\.cache)(\/|$)/u,
  ];
  const files = walkFiles(releaseRoot);
  const invalid = files.filter((file) => {
    const normalized = file.replaceAll(path.sep, '/');
    const firstPartyPath = !normalized.includes('/node_modules/');
    const segments = normalized.split('/');
    const scope = segments.lastIndexOf('node_modules');
    const firstPartyPackage = firstPartyPath || firstPartyScopes.includes(segments[scope + 1]);
    if (
      firstPartyPackage &&
      (segments.some(isToolResidueDirectory) || isToolResidueFile(segments.at(-1)))
    ) {
      return true;
    }
    const compiledDistJavaScript = /(^|\/)dist\/src\/.*\.[cm]?js$/u.test(normalized);
    return (
      forbidden.some((pattern) => pattern.test(normalized)) ||
      (firstPartyPath &&
        ((/(^|\/)(source|src|\.cache|[^/]+-cache)(\/|$)/u.test(normalized) &&
          !compiledDistJavaScript) ||
          /\.(?:ts|tsx|map)$/u.test(normalized)))
    );
  });
  if (invalid.length) {
    throw new Error(`release 含禁止文件：${invalid.join(', ')}`);
  }
}

function assertLinuxX64NativeModules(releaseRoot) {
  const nativeModules = walkFiles(releaseRoot).filter((file) => file.endsWith('.node'));
  for (const relative of nativeModules) {
    const header = readFileSync(path.join(releaseRoot, relative)).subarray(0, 20);
    const isElf =
      header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46;
    const isLittleEndian = header[5] === 1;
    const machine = isLittleEndian
      ? header[18] | (header[19] << 8)
      : (header[18] << 8) | header[19];
    if (!isElf || machine !== 62) {
      throw new Error(`release 原生模块不是 Linux x64 ELF：${relative}`);
    }
  }
}

export function writeChecksums(releaseRoot) {
  writeReleaseLinks(releaseRoot);
  const files = walkFiles(releaseRoot)
    .filter((file) => file !== 'checksums.sha256')
    .filter((file) => !lstatSync(path.join(releaseRoot, file)).isSymbolicLink())
    .map((file) => `${sha256File(path.join(releaseRoot, file))}  ${file}`);
  writeFileSync(path.join(releaseRoot, 'checksums.sha256'), `${files.join('\n')}\n`);
}

export function validateRelease(releaseRoot) {
  const manifestPath = path.join(releaseRoot, 'manifest.json');
  const checksumPath = path.join(releaseRoot, 'checksums.sha256');
  for (const required of [
    manifestPath,
    checksumPath,
    path.join(releaseRoot, 'bin/start'),
    path.join(releaseRoot, 'bin/migrate'),
    path.join(releaseRoot, 'bin/healthcheck'),
    path.join(releaseRoot, 'bin/drain'),
    ...(existsSync(path.join(releaseRoot, 'links.json'))
      ? [path.join(releaseRoot, 'bin/verify-links.mjs')]
      : []),
  ]) {
    if (!existsSync(required)) throw new Error(`release 缺少：${required}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const manifestKeys = Object.keys(manifest).sort();
  const expectedManifestKeys = [
    'apps',
    'ciphertext',
    'entry',
    'gitRef',
    'platform',
    'product',
    'releaseId',
    'schemaVersion',
    'stage',
  ].sort();
  if (
    JSON.stringify(manifestKeys) !== JSON.stringify(expectedManifestKeys) ||
    manifest.schemaVersion !== 1 ||
    manifest.stage !== 'prod' ||
    manifest.entry !== 'bin/start' ||
    manifest.platform !== 'linux-x64'
  ) {
    throw new Error('release manifest schema/stage 不合法');
  }
  const expected = readFileSync(checksumPath, 'utf8').trim().split('\n');
  for (const line of expected) {
    const match = /^([a-f0-9]{64})  (.+)$/u.exec(line);
    if (!match) throw new Error(`非法 checksum 行：${line}`);
    const [, digest, relative] = match;
    const file = path.join(releaseRoot, relative);
    if (!existsSync(file) || sha256File(file) !== digest) {
      throw new Error(`release 摘要不匹配：${relative}`);
    }
  }
  assertSafeReleaseFiles(releaseRoot);
  assertLinuxX64NativeModules(releaseRoot);
  verifyReleaseLinks(releaseRoot);
  return manifest;
}

export function buildRelease({
  registration,
  gitRoot,
  implRoot,
  ref,
  releaseId,
  validateEnvironment = true,
}) {
  const aggregate = Object.keys(registration.apps).length > 1;
  const artifactBase =
    registration.scope === 'shared'
      ? path.join(gitRoot, productPaths(registration.product, gitRoot).artifacts, 'shared')
      : path.join(
          gitRoot,
          productPaths(registration.product, gitRoot).artifacts,
          registration.scope,
        );
  const releaseRoot = path.join(artifactBase, 'release', releaseId);
  const packageDir = path.join(artifactBase, 'package', releaseId);
  const packagePath = path.join(packageDir, `${registration.id}-${releaseId}.tgz`);
  if (existsSync(releaseRoot)) {
    throw new Error(`release 已存在，禁止覆盖：${releaseRoot}`);
  }
  mkdirSync(path.join(releaseRoot, 'bin'), { recursive: true });
  for (const [appName, app] of Object.entries(registration.apps)) {
    if (validateEnvironment) assertDecryptableEnvironment(appName, app);
    const appTarget = path.join(releaseRoot, aggregate ? `apps/${appName}` : 'app');
    materializeApp(app, appTarget, implRoot);
    if (app.environment) {
      const configTarget = path.join(
        releaseRoot,
        aggregate ? `config/${appName}/prod.private.env` : 'config/prod.private.env',
      );
      copyEntry(app.environment, configTarget);
    }
  }
  const scripts = {
    start: createStartScript(registration, aggregate),
    migrate: createActionScript(registration, aggregate, 'migrate'),
    healthcheck: createActionScript(registration, aggregate, 'healthcheck'),
    drain: createActionScript(registration, aggregate, 'drain'),
  };
  for (const [name, source] of Object.entries(scripts)) {
    const file = path.join(releaseRoot, 'bin', name);
    writeFileSync(file, source);
    chmodSync(file, executableMode);
  }
  copyEntry(
    fileURLToPath(new URL('./static-server.mjs', import.meta.url)),
    path.join(releaseRoot, 'bin/static-server.mjs'),
  );
  copyEntry(
    fileURLToPath(new URL('./links.mjs', import.meta.url)),
    path.join(releaseRoot, 'bin/verify-links.mjs'),
  );
  writeFileSync(path.join(releaseRoot, 'bin/ecosystem.config.cjs'), createEcosystem(registration));
  if (registration.nginx?.length) {
    const nginxRoot = path.join(releaseRoot, 'bin/nginx');
    mkdirSync(nginxRoot, { recursive: true });
    for (const nginx of registration.nginx) {
      copyEntry(nginx, path.join(nginxRoot, path.basename(nginx)));
    }
  }
  for (const tool of registration.releaseTools ?? []) {
    const info = lstatSync(tool);
    const target = path.join(releaseRoot, 'bin', path.basename(tool));
    if (!info.isFile() || info.isSymbolicLink() || existsSync(target)) {
      throw new Error(`发布工具必须是无同名冲突的普通文件：${path.basename(tool)}`);
    }
    copyEntry(tool, target);
  }
  const ciphertext = {};
  for (const [appName, app] of Object.entries(registration.apps)) {
    if (app.environment) ciphertext[appName] = sha256File(app.environment);
  }
  const manifest = {
    schemaVersion: 1,
    product: registration.product,
    apps: Object.keys(registration.apps),
    stage: 'prod',
    releaseId,
    gitRef: ref,
    platform: 'linux-x64',
    entry: registration.entry,
    ciphertext,
  };
  writeFileSync(path.join(releaseRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  assertSafeReleaseFiles(releaseRoot);
  assertLinuxX64NativeModules(releaseRoot);
  writeChecksums(releaseRoot);
  validateRelease(releaseRoot);
  mkdirSync(packageDir, { recursive: true });
  const tarArgs = [
    ...(process.platform === 'darwin' ? ['--no-xattrs'] : []),
    '-czf',
    packagePath,
    '-C',
    releaseRoot,
    '.',
  ];
  run('tar', tarArgs, {
    cwd: gitRoot,
    env: { COPYFILE_DISABLE: '1' },
  });
  return { artifactBase, releaseRoot, packagePath, manifest };
}

export function inspectPackage(packagePath) {
  if (!existsSync(packagePath) || !statSync(packagePath).isFile()) {
    throw new Error(`package 不存在：${packagePath}`);
  }
  const extracted = mkdtempSync(path.join(path.dirname(packagePath), 'df-release-verify-'));
  try {
    run('tar', ['-xzf', packagePath, '-C', extracted]);
    return validateRelease(extracted);
  } finally {
    rmSync(extracted, { recursive: true, force: true });
  }
}

export { run };
