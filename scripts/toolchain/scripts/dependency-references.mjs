import path from 'node:path';
const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const groups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const slash = (value) => value.split(path.sep).join('/');
export function sourceDependencyNames(manifest) {
  return [
    ...new Set(
      groups.flatMap((group) =>
        Object.entries(manifest[group] ?? {})
          .filter(
            ([, spec]) => !String(spec).startsWith('file:') && !String(spec).startsWith('link:'),
          )
          .map(([name]) => name),
      ),
    ),
  ];
}

export function publishedReferences(directory, manifest, root = repositoryRoot) {
  return groups.flatMap((group) =>
    Object.entries(manifest[group] ?? {}).flatMap(([name, spec]) => {
      if (!String(spec).startsWith('file:')) return [];
      const target = slash(path.relative(root, path.resolve(root, directory, spec.slice(5))));
      return /^packages\/[^/]+\/releases\//u.test(target) ? [{ name, file: target }] : [];
    }),
  );
}
