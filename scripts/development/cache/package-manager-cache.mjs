import os from 'node:os';
import path from 'node:path';

// Before covering XDG, the fixed tool used native user-level caching; nested entries used resolved paths.
export function packageManagerCaches(
  source = process.env,
  { platform = process.platform, home = os.homedir() } = {},
) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const value = (key) =>
    Object.entries(source).find(
      ([name, value]) => name.toUpperCase() === key.toUpperCase() && value,
    )?.[1];
  const local = value('LOCALAPPDATA');
  const data =
    value('PNPM_HOME') ||
    (value('XDG_DATA_HOME')
      ? join(value('XDG_DATA_HOME'), 'pnpm')
      : platform === 'darwin'
        ? join(home, 'Library/pnpm')
        : platform === 'win32'
          ? local
            ? join(local, 'pnpm')
            : join(home, '.pnpm')
          : join(home, '.local/share/pnpm'));
  const cache = value('XDG_CACHE_HOME')
    ? join(value('XDG_CACHE_HOME'), 'pnpm')
    : platform === 'darwin'
      ? join(home, 'Library/Caches/pnpm')
      : platform === 'win32'
        ? local
          ? join(local, 'pnpm-cache')
          : join(home, '.pnpm-cache')
        : join(home, '.cache/pnpm');
  const state = value('XDG_STATE_HOME')
    ? join(value('XDG_STATE_HOME'), 'pnpm')
    : platform === 'win32'
      ? local
        ? join(local, 'pnpm-state')
        : join(home, '.pnpm-state')
      : join(home, '.local/state/pnpm');
  return {
    PNPM_CONFIG_STORE_DIR:
      value('PNPM_CONFIG_STORE_DIR') || value('npm_config_store_dir') || join(data, 'store'),
    PNPM_CONFIG_CACHE_DIR: value('PNPM_CONFIG_CACHE_DIR') || value('npm_config_cache_dir') || cache,
    PNPM_CONFIG_STATE_DIR: value('PNPM_CONFIG_STATE_DIR') || value('npm_config_state_dir') || state,
    npm_config_cache:
      value('npm_config_cache') ||
      (platform === 'win32'
        ? join(local || join(home, 'AppData/Local'), 'npm-cache')
        : join(home, '.npm')),
    COREPACK_HOME:
      value('COREPACK_HOME') ||
      join(
        value('XDG_CACHE_HOME') ||
          local ||
          join(home, platform === 'win32' ? 'AppData/Local' : '.cache'),
        'node/corepack',
      ),
  };
}
