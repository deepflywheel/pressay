import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Only the Bundler native download sub-directory is accessible; extensions, configurations, plugins, and installation results remain private.
export function prepareBundlerDownloadCache(home, source = process.env) {
  const shared = path.resolve(
    source.DF_BUNDLER_DOWNLOAD_CACHE_ROOT ||
      source.BUNDLE_USER_CACHE ||
      path.join(source.BUNDLE_USER_HOME || path.join(os.homedir(), '.bundle'), 'cache'),
  );
  const cache = path.join(home, 'cache');
  if (shared === path.resolve(cache) || shared.startsWith(path.resolve(home) + path.sep))
    throw new Error('Bundler 下载缓存不得位于产品私有 home');
  fs.mkdirSync(cache, { recursive: true });
  for (const name of ['compact_index', 'gems']) {
    const target = path.join(shared, name),
      link = path.join(cache, name);
    fs.mkdirSync(target, { recursive: true });
    const stat = fs.lstatSync(link, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      if (fs.realpathSync(link) !== fs.realpathSync(target))
        throw new Error(`Bundler 缓存链接指向其他位置：${link}`);
      continue;
    }
    if (stat) fs.renameSync(link, `${link}.previous-${randomUUID()}`);
    try {
      fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      if (error.code !== 'EEXIST' || fs.realpathSync(link) !== fs.realpathSync(target)) throw error;
    }
  }
  return {
    DF_BUNDLER_DOWNLOAD_CACHE_ROOT: shared,
    BUNDLE_USER_CACHE: cache,
    BUNDLE_GLOBAL_GEM_CACHE: 'true',
    BUNDLE_USER_CONFIG: path.join(home, 'config'),
    BUNDLE_USER_PLUGIN: path.join(home, 'plugin'),
    BUNDLE_APP_CONFIG: path.join(home, 'app-config'),
    BUNDLE_PATH: path.join(home, 'install'),
    BUNDLE_DISABLE_SHARED_GEMS: 'true',
  };
}
