import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { clientPlatforms, fileDigest, productRoot, readJSON } from './state.mjs';
import { isDeepStrictEqual } from 'node:util';
import semver from 'semver';

const backendOnly = (scope) => scope.backend && !clientPlatforms.some((p) => scope[p]);

export function candidateVersion(scope, root = productRoot) {
  const version = (app) => readJSON(path.join(root, 'apps', app, 'package.json')).version;
  if (!backendOnly(scope)) return version('desktop');
  const server = version('server');
  if (!semver.valid(server) || version('admin') !== server || version('web') !== server)
    throw Error('仅后端发布要求 Server、Admin 和 Web 版本一致');
  return server;
}

// Only use a website from this invocation of the verified aggregate build.
// Its separate docs subtree is not part of the final client download projection.
export function reusableWebsite(m, versions, fresh) {
  return Boolean(
    fresh && backendOnly(m.scope) && isDeepStrictEqual(versions, m.backend.websiteVersions),
  );
}

export function verifyWebsiteCopy(m, source) {
  const { releaseRoot, manifest, packagePath, sha256 } = m.backend;
  if (manifest.gitRef !== m.head || fileDigest(packagePath) !== sha256)
    throw Error('聚合包与候选不一致');
  const prefix = 'apps/web/';
  const expected = new Map();
  for (const line of readFileSync(path.join(releaseRoot, 'checksums.sha256'), 'utf8').split('\n')) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match?.[2].startsWith(prefix)) continue;
    const name = match[2].slice(prefix.length);
    if (!name.startsWith('docs/')) expected.set(name, match[1]);
  }
  const files = [];
  function collect(dir) {
    for (const entry of readdirSync(path.join(source, dir))) {
      const name = path.posix.join(dir, entry);
      const stat = lstatSync(path.join(source, name));
      if (stat.isDirectory()) collect(name);
      else if (stat.isFile()) files.push(name);
      else throw Error('官网构建包含链接或特殊文件');
    }
  }
  collect('');
  if (
    !expected.has('index.html') ||
    files.length !== expected.size ||
    files.some((name) => expected.get(name) !== fileDigest(path.join(source, name)))
  )
    throw Error('官网产物与聚合包不匹配');
}
