import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function releaseDirectories(root) {
  root = fs.realpathSync(root);
  const code = path.join(root);
  const manifests = [path.join(code, 'package.json')];
  for (const group of ['apps', 'packages']) {
    const directory = path.join(code, group);
    if (fs.existsSync(directory))
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const manifest = path.join(directory, entry.name, 'package.json');
        if (entry.isDirectory() && fs.existsSync(manifest)) manifests.push(manifest);
      }
  }
  const releases = new Set();
  for (const file of manifests) {
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const group of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
    ]) {
      for (const spec of Object.values(manifest[group] ?? {})) {
        if (typeof spec !== 'string' || !/^(file|link):/u.test(spec)) continue;
        const target = path.resolve(path.dirname(file), spec.slice(spec.indexOf(':') + 1));
        const relative = path.relative(root, target).split(path.sep).join('/');
        if (
          /^(?:apps|packages)\/[^/]+$/u.test(relative) &&
          fs.existsSync(path.join(target, 'package.json'))
        )
          continue;
        if (
          !spec.startsWith('file:') ||
          !/^packages\/[a-z][a-z0-9-]*\/releases\/[0-9A-Za-z][0-9A-Za-z.+-]*\/package\.tgz$/u.test(
            relative,
          ) ||
          fs.realpathSync(target) !== target
        )
          throw new Error(`客机输入不是锁定发布包：${relative}`);
        releases.add(path.posix.dirname(relative));
      }
    }
  }
  return [...releases].sort();
}

export function mirrorFilters(root) {
  const desktop = '/artifacts/desktop';
  const shared = '/artifacts/shared';
  const rules = new Set([
    '+ /artifacts/',
    `+ ${desktop}/`,
    `+ ${desktop}/dist-e2e/***`,
    `+ ${desktop}/native/`,
    `+ ${desktop}/native/mac-helper/`,
    `+ ${desktop}/native/mac-helper/pressay-mac-helper`,
    `+ ${desktop}/native/mac-panel/`,
    `+ ${desktop}/native/mac-panel/pressay-panel-activation.node`,
    `+ ${desktop}/native/recording-codec/`,
    `+ ${desktop}/native/recording-codec/macos/`,
    `+ ${desktop}/native/recording-codec/macos/libpressay-opusenc.dylib`,
    `+ ${shared}/`,
    `+ ${shared}/packages/`,
    `+ ${shared}/packages/*/`,
    `+ ${shared}/packages/*/dist/***`,
    '- /packages/*/dist/***',
    '- /artifacts/***',
    // rsync does not read Git ignore rules. Keep checked-in app sources and
    // templates, while excluding machine-local settings and unrelated outputs.
    '- *.local',
    '- local.env',
    '- *.key',
    '- *.pem',
    '- *.pfx',
    '- /env/server/dev.env',
    '- /env/server/prod.env',
    '- /apps/*/dist/***',
    '- /apps/mobile/android/.kotlin/***',
    '- /apps/web/.astro/***',
    '+ /apps/***',
    '+ /scripts/***',
    '+ /config/***',
    '+ /patches/',
    '+ /patches/*.patch',
    '+ /tests/***',
    '+ /theme/***',
    '+ /deploy/***',
    '+ /docs/***',
    '+ /env/***',
    ...[
      '.npmrc',
      '.nvmrc',
      '.product-root',
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'turbo.json',
      'repository.json',
      'eslint.config.ts',
      'contracts.conformance.json',
    ].map((file) => `+ /${file}`),
    '+ /packages/',
    '+ /packages/*/',
    '- /packages/*/code/***',
  ]);
  for (const directory of releaseDirectories(root)) {
    const parts = directory.split('/');
    for (let i = 1; i <= parts.length; i++) rules.add(`+ /${parts.slice(0, i).join('/')}/`);
    rules.add(`+ /${directory}/***`);
  }
  rules.add('- /packages/*/releases/***');
  rules.add('+ /packages/***');
  return [...rules, '- *'];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, mode] = process.argv.slice(2);
  if (!root || (mode && mode !== '--releases'))
    throw new Error('用法：desktop-mirror-inputs <仓库根> [--releases]');
  console.log((mode ? releaseDirectories(root) : mirrorFilters(root)).join('\n'));
}
