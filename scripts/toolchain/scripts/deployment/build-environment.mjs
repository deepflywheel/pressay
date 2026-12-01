import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const semver = createRequire(new URL('../../../../package.json', import.meta.url))('semver');
const YAML = createRequire(new URL('../../../../package.json', import.meta.url))('yaml');

function readPublishedFeed(url) {
  return execFileSync('curl', ['-fsSL', '--max-time', '15', url], { encoding: 'utf8' });
}

export function resolveBuildEnvironment(registration, { readFeed = readPublishedFeed } = {}) {
  return Object.fromEntries(
    Object.entries(registration.buildEnvFeeds ?? {}).map(([name, url]) => {
      const version = YAML.parse(readFeed(url))?.version;
      if (typeof version !== 'string' || !semver.valid(version)) {
        throw new Error(`发布 feed 缺少合法 version：${url}`);
      }
      return [name, version];
    }),
  );
}
