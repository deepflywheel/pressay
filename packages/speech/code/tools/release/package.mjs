import fs from 'node:fs';
import path from 'node:path';
import {
  closure,
  readJson,
  run,
  sha256,
  sourceSnapshot,
  releaseDirectory,
  historicalReleasePaths,
} from './model.mjs';

const cleanConditions = (value) =>
  Array.isArray(value)
    ? value.map(cleanConditions)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => key !== 'deepflywheel-source')
            .map(([key, v]) => [key, cleanConditions(v)]),
        )
      : value;

function copyPackage(library, destination, bundled) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of library.manifest.files ?? []) {
    if (path.isAbsolute(entry) || entry.split('/').includes('..') || /[*?]/u.test(entry))
      throw new Error(`files 必须为相对精确路径：${entry}`);
    const source = path.join(library.directory, entry);
    if (!fs.existsSync(source)) throw new Error(`发布资源缺失：${source}`);
    fs.cpSync(fs.realpathSync(source), path.join(destination, entry), {
      recursive: true,
      dereference: true,
      filter: (file) =>
        !file.split(path.sep).includes('node_modules') &&
        !/\.(?:test|spec)\.(?:[cm]?[jt]s|d\.ts)(?:\.map)?$|\.tsbuildinfo$/u.test(file),
    });
  }
  const allowed = [
    'name',
    'version',
    'description',
    'license',
    'type',
    'main',
    'module',
    'types',
    'typings',
    'exports',
    'imports',
    'bin',
    'engines',
    'os',
    'cpu',
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
    'peerDependenciesMeta',
  ];
  const manifest = cleanConditions(
    Object.fromEntries(
      allowed
        .filter((key) => library.manifest[key] !== undefined)
        .map((key) => [key, library.manifest[key]]),
    ),
  );
  for (const group of ['dependencies', 'optionalDependencies']) {
    for (const name of Object.keys(manifest[group] ?? {})) {
      const internal = bundled.find((p) => p.name === name);
      if (internal) manifest[group][name] = internal.version;
      else if (/^(?:workspace|file|link):/u.test(manifest[group][name]))
        throw new Error(`包中含本地依赖：${name}`);
    }
  }
  fs.writeFileSync(
    path.join(destination, 'package.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

export function stagePackage(library, all, destination, { root }) {
  const dependencies = closure(library, all, { root }).filter((p) => p.name !== library.name);
  const manifest = copyPackage(library, destination, dependencies);
  // npm bundledDependencies retains the module boundaries of internal packages and d.ts; third-party dependencies are still resolved by the consumer lockfile.
  for (const dependency of dependencies) {
    const target = path.join(destination, 'node_modules', dependency.name);
    const archive =
      dependency.archive ??
      path.join(releaseDirectory(root, dependency.slug, dependency.version), 'package.tgz');
    fs.mkdirSync(target, { recursive: true });
    run('tar', ['-xzf', archive, '--strip-components=1', '-C', target]);
    // Internal dependencies are flattened in the outer package to avoid repeated embedding of the same release version.
    fs.rmSync(path.join(target, 'node_modules'), { recursive: true, force: true });
    const frozen = readJson(path.join(target, 'package.json'));
    delete frozen.bundledDependencies;
    delete frozen.bundleDependencies;
    fs.writeFileSync(path.join(target, 'package.json'), `${JSON.stringify(frozen, null, 2)}\n`);
    for (const [name, spec] of Object.entries({
      ...frozen.dependencies,
      ...frozen.optionalDependencies,
    })) {
      if (dependencies.some((p) => p.name === name)) continue;
      manifest.dependencies ??= {};
      if (manifest.dependencies[name] && manifest.dependencies[name] !== spec)
        throw new Error(`内部依赖第三方版本冲突，需独立适配：${name}`);
      manifest.dependencies[name] = spec;
    }
  }
  if (dependencies.length) {
    manifest.dependencies ??= {};
    for (const dependency of dependencies)
      manifest.dependencies[dependency.name] = dependency.version;
    manifest.bundledDependencies = dependencies.map((p) => p.name);
  }
  fs.writeFileSync(
    path.join(destination, 'package.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

export function entrypoints(manifest) {
  const exports = manifest.exports ?? { '.': { import: manifest.main, types: manifest.types } };
  const leaves = (value, mode) =>
    typeof value === 'string'
      ? value
      : value && typeof value === 'object'
        ? leaves(value[mode] ?? value.node ?? value.default ?? value.import, mode)
        : null;
  return Object.entries(exports).map(([key, value]) => ({
    specifier: manifest.name + (key === '.' ? '' : key.slice(1)),
    import: leaves(value, 'import'),
    require: value?.require,
    types: value?.types,
  }));
}

export function verifyPackage({ root, archive, manifest, directory, log }) {
  const consumer = path.join(directory, 'consumer');
  fs.mkdirSync(consumer, { recursive: true });
  const peers = Object.fromEntries(
    Object.entries(manifest.peerDependencies ?? {}).map(([name, spec]) => [name, spec]),
  );
  const typescript = readJson(new URL('../../package.json', import.meta.url)).devDependencies
    .typescript;
  fs.writeFileSync(
    path.join(consumer, 'package.json'),
    JSON.stringify({
      private: true,
      type: 'module',
      dependencies: { [manifest.name]: `file:${archive}`, ...peers },
      devDependencies: {
        typescript,
        '@types/node': '^24.10.1',
        ...(peers.react ? { '@types/react': '^19.0.0', '@types/react-dom': '^19.0.0' } : {}),
      },
    }),
  );
  fs.writeFileSync(path.join(consumer, 'pnpm-workspace.yaml'), 'packages: []\nallowBuilds: {}\n');
  run('pnpm', ['install', '--ignore-scripts', '--config.confirmModulesPurge=false'], {
    cwd: consumer,
    log,
  });
  const entries = entrypoints(manifest);
  const script = entries
    .filter((entry) => entry.import && !entry.import.endsWith('.json'))
    .map((entry) => `await import(${JSON.stringify(entry.specifier)});`)
    .join('\n');
  fs.writeFileSync(path.join(consumer, 'smoke.mjs'), script);
  run('node', ['smoke.mjs'], { cwd: consumer, log });
  const cjs = entries
    .filter((entry) => entry.require)
    .map((entry) => `require(${JSON.stringify(entry.specifier)});`)
    .join('\n');
  if (cjs) {
    fs.writeFileSync(path.join(consumer, 'smoke.cjs'), cjs);
    run('node', ['smoke.cjs'], { cwd: consumer, log });
  }
  fs.writeFileSync(
    path.join(consumer, 'smoke.ts'),
    entries
      .filter((entry) => entry.types)
      .map(
        (entry, i) =>
          `import * as entry${i} from ${JSON.stringify(entry.specifier)}; void entry${i};`,
      )
      .join('\n'),
  );
  run(
    'pnpm',
    [
      'exec',
      'tsc',
      '--noEmit',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      '--target',
      'ES2023',
      '--skipLibCheck',
      'false',
      'smoke.ts',
    ],
    { cwd: consumer, log },
  );
  for (const entry of entries) {
    for (const file of [entry.import, entry.require, entry.types].filter(Boolean)) {
      if (!fs.existsSync(path.join(consumer, 'node_modules', manifest.name, file)))
        throw new Error(`公开入口缺失：${file}`);
    }
  }
  const installed = fs.realpathSync(path.join(consumer, 'node_modules', manifest.name));
  if (!installed.startsWith(consumer + path.sep)) throw new Error('隔离验证错误地连接源码');
  return {
    install: true,
    esm: true,
    cjs: !!cjs,
    types: true,
    entries: entries.map((p) => p.specifier),
  };
}

export function publish({ root, library, all }) {
  const destination = releaseDirectory(root, library.slug, library.version);
  if (fs.existsSync(destination)) throw new Error(`版本已存在，禁止覆盖：${destination}`);
  const packageDirectory = path.dirname(destination);
  const priorVersions = fs.existsSync(packageDirectory) ? fs.readdirSync(packageDirectory) : [];
  if (
    !priorVersions.length &&
    !run('git', ['log', '--format=%H', 'HEAD', '--', packageDirectory], { cwd: root }) &&
    library.version !== '0.1.0'
  )
    throw new Error('首次发布必须使用 0.1.0');
  if (
    run(
      'git',
      [
        'log',
        '--format=%H',
        'HEAD',
        '--',
        ...historicalReleasePaths(root, library.slug, library.version),
      ],
      { cwd: root },
    )
  )
    throw new Error(`版本目录已在历史中使用：${destination}`);
  const ref = run('git', ['rev-parse', 'HEAD'], { cwd: root });
  const input = closure(library, all, { root });
  for (const p of input.filter((p) => !p.frozen)) {
    if (
      run('git', ['status', '--porcelain', '--untracked-files=all', '--', p.directory], {
        cwd: root,
      }) ||
      sourceSnapshot(root, p) !== sourceSnapshot(root, p, ref)
    )
      throw new Error(`${p.name} 源码未提交`);
  }
  const evidence = path.join(root, 'packages', library.slug, 'artifacts/release', library.version);
  fs.mkdirSync(evidence, { recursive: true });
  const log = path.join(evidence, 'verification.log');
  fs.writeFileSync(log, '');
  const temporary = fs.mkdtempSync(path.join(evidence, 'verification-'));
  try {
    for (const p of input.filter((p) => !p.frozen))
      run('pnpm', ['run', 'verify'], { cwd: p.directory, log });
    const stage = path.join(temporary, 'package');
    const manifest = stagePackage(library, all, stage, { root });
    const packed = JSON.parse(
      run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', temporary], {
        cwd: stage,
        log,
      }),
    );
    const archive = path.join(temporary, packed[0].filename);
    const verification = verifyPackage({ root, archive, manifest, directory: temporary, log });
    for (const p of input.filter((p) => !p.frozen))
      if (sourceSnapshot(root, p) !== sourceSnapshot(root, p, ref))
        throw new Error('验证期间源码改变');
    const record = {
      name: library.name,
      version: library.version,
      sourceCommit: ref,
      sourceSha256: sourceSnapshot(root, library, ref),
      sha256: sha256(fs.readFileSync(archive)),
      bundled: Object.fromEntries(
        input.filter((p) => p.name !== library.name).map((p) => [p.name, p.version]),
      ),
      verification: { ...verification, logSha256: sha256(fs.readFileSync(log)) },
    };
    fs.mkdirSync(destination, { recursive: true });
    fs.copyFileSync(archive, path.join(destination, 'package.tgz'));
    fs.writeFileSync(
      path.join(destination, 'release.json'),
      `${JSON.stringify(record, null, 2)}\n`,
    );
    const notes =
      library.version === '0.1.0'
        ? '首次仓内不可变发布，公开能力沿用来源提交。'
        : run('git', ['log', '-1', '--format=%s', ref, '--', library.directory], { cwd: root });
    fs.writeFileSync(
      path.join(destination, 'CHANGELOG.md'),
      `# ${library.name} ${library.version}\n\n${notes}\n`,
    );
    process.stdout.write(`发布 ${library.name}@${library.version} sha256=${record.sha256}\n`);
    return record;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
