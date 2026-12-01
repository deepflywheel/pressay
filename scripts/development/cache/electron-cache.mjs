import os from 'node:os';
import path from 'node:path';

// Fixed native caching before product coverage of XDG; the same path is used for user coverage and nested entries.
export function electronToolCaches(
  source = process.env,
  { platform = process.platform, home = os.homedir(), temporary = os.tmpdir() } = {},
) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const absolute = platform === 'win32' ? path.win32.isAbsolute : path.posix.isAbsolute;
  const value = (key) =>
    Object.entries(source).find(
      ([name, value]) => name.toUpperCase() === key.toUpperCase() && value,
    )?.[1];
  const local = value('LOCALAPPDATA');
  const xdg = value('XDG_CACHE_HOME');
  const electronDefault =
    platform === 'darwin'
      ? join(home, 'Library/Caches/electron')
      : platform === 'win32'
        ? join(local || join(home, 'AppData/Local'), 'electron/Cache')
        : join(xdg || join(home, '.cache'), 'electron');
  const systemUser =
    platform === 'win32' &&
    (value('USERNAME')?.trim().toLowerCase() === 'system' ||
      local?.toLowerCase().includes('\\windows\\system32\\'));
  const builderDefault =
    platform === 'darwin'
      ? join(home, 'Library/Caches/electron-builder')
      : platform === 'win32'
        ? !local || systemUser
          ? join(temporary, 'electron-builder-cache')
          : join(local, 'electron-builder/Cache')
        : join(xdg && absolute(xdg) ? xdg : join(home, '.cache'), 'electron-builder');
  const electron = value('electron_config_cache') || value('ELECTRON_CACHE') || electronDefault;
  return {
    ELECTRON_CACHE: electron,
    electron_config_cache: electron,
    ELECTRON_BUILDER_CACHE: value('ELECTRON_BUILDER_CACHE') || builderDefault,
  };
}

// @electron/get Does not read the ELECTRON_CACHE; packaging and downloading require explicit access to the same native cache.
export function bindElectronDownloadCache(config, source = process.env) {
  const download = config.electronDownload ?? {};
  if (download.cache == null && download.cacheRoot == null) {
    config.electronDownload = {
      ...download,
      cache: electronToolCaches(source).electron_config_cache,
    };
  }
}
