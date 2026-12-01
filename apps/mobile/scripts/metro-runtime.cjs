const RUNTIME_PACKAGES = Object.freeze([
  'react',
  'react-native',
  'react-native-reanimated',
  'react-native-worklets',
]);

function createRuntimeResolver(appEntry) {
  return (context, moduleName, platform) => {
    const singleton = RUNTIME_PACKAGES.some(
      (name) => moduleName === name || moduleName.startsWith(`${name}/`),
    );
    return context.resolveRequest(
      singleton ? { ...context, originModulePath: appEntry } : context,
      moduleName,
      platform,
    );
  };
}

function assertRuntimeSingletons(sources, label) {
  const instances = new Map(RUNTIME_PACKAGES.map((name) => [name, new Set()]));
  for (const source of sources) {
    const normalized = source.replaceAll('\\', '/');
    const marker = '/node_modules/';
    const offset = normalized.lastIndexOf(marker);
    if (offset < 0) continue;
    const name = normalized.slice(offset + marker.length).split('/')[0];
    instances.get(name)?.add(normalized.slice(0, offset + marker.length + name.length));
  }
  for (const [name, roots] of instances) {
    if (roots.size > 1)
      throw new Error(
        `${label}: ${name} contains multiple runtime instances:\n${[...roots].join('\n')}`,
      );
    if ((name === 'react' || name === 'react-native') && roots.size !== 1) {
      throw new Error(`${label}: required runtime ${name} is missing`);
    }
  }
  return Object.fromEntries([...instances].map(([name, roots]) => [name, roots.size]));
}

module.exports = { RUNTIME_PACKAGES, createRuntimeResolver, assertRuntimeSingletons };
