import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

export function privateInputRelativePath(relativePath, environment = process.env) {
  const locations = JSON.parse(environment.DF_PRESSAY_PRIVATE_PATHS ?? '{}');
  if (Object.hasOwn(locations, relativePath)) return locations[relativePath];
  const [directory, ...parts] = relativePath.split('/');
  return path.posix.join(
    Object.hasOwn(locations, directory) ? locations[directory] : directory,
    ...parts,
  );
}

export function privateInputLogicalPath(relativePath, environment = process.env) {
  const locations = JSON.parse(environment.DF_PRESSAY_PRIVATE_PATHS ?? '{}');
  const entries = Object.entries(locations).sort(
    ([, left], [, right]) => right.length - left.length,
  );
  const mapping = entries.find(
    ([, target]) => relativePath === target || relativePath.startsWith(`${target}/`),
  );
  return mapping ? mapping[0] + relativePath.slice(mapping[1].length) : relativePath;
}

export function privateInput(relativePath, environment = process.env) {
  const root = environment.DF_PRESSAY_PRIVATE_ROOT;
  if (!root) return undefined;
  if (!path.isAbsolute(root)) throw new Error('DF_PRESSAY_PRIVATE_ROOT 必须是绝对路径');
  return path.join(root, privateInputRelativePath(relativePath, environment));
}

export function privateEnvironmentFile(app, stage, environment = process.env) {
  return privateInput(`env/${app}/${stage}.private.env`, environment);
}

export function publicEnvironmentFile(app, stage) {
  return path.join(repositoryRoot, 'env', app, `${stage}.public.env`);
}
