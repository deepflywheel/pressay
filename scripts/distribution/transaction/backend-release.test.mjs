import { test, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { candidateVersion, reusableWebsite, verifyWebsiteCopy } from './backend-release.mjs';
import { digest, releaseScope } from './state.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'pressay-backend-'));
afterEach(() => rmSync(root, { recursive: true, force: true }));
function write(name, body) {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
}
test('backend-only versions have no desktop dependency', () => {
  const set = (app, version) => write('apps/' + app + '/package.json', JSON.stringify({ version }));
  for (const app of ['server', 'admin', 'web']) set(app, '2.0.1');
  const scope = releaseScope('backend');
  expect(candidateVersion(scope, root)).toBe('2.0.1');
  set('desktop', '1.8.3');
  for (const option of ['web', 'backend,macos', 'windows', 'android'])
    expect(candidateVersion(releaseScope(option), root)).toBe('1.8.3');
  set('web', '2.0.0');
  expect(() => candidateVersion(scope, root)).toThrow(/版本一致/);
});
test('only the fresh matching projection is reused and copied bytes are checked', () => {
  const websiteVersions = { macos: '1.8.3', windows: '1.6.0', android: '1.8.1' };
  const backend = {
    websiteVersions,
    releaseRoot: root,
    manifest: { gitRef: 'a' },
    packagePath: write('package', 'tar'),
    sha256: digest('tar'),
  };
  const m = { scope: releaseScope('backend'), backend, head: 'a' };
  expect(reusableWebsite(m, websiteVersions, true)).toBe(true);
  expect(reusableWebsite(m, websiteVersions, false)).toBe(false);
  expect(reusableWebsite(m, { ...websiteVersions, windows: '1.8.2' }, true)).toBe(false);
  expect(
    reusableWebsite({ ...m, scope: releaseScope('backend,android') }, websiteVersions, true),
  ).toBe(false);
  const dir = path.join(root, 'web');
  write('web/index.html', 'ok');
  write(
    'checksums.sha256',
    digest('ok') + '  apps/web/index.html\n' + digest('docs') + '  apps/web/docs/index.html\n',
  );
  verifyWebsiteCopy(m, dir);
  write('web/index.html', 'changed');
  expect(() => verifyWebsiteCopy(m, dir)).toThrow(/不匹配/);
  write('web/index.html', 'ok');
  write('web/extra', 'extra');
  expect(() => verifyWebsiteCopy(m, dir)).toThrow(/不匹配/);
  write('package', 'drift');
  expect(() => verifyWebsiteCopy(m, dir)).toThrow(/聚合包/);
});
