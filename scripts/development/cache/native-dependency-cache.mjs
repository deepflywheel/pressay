import os from 'node:os';
import path from 'node:path';

// Parse and execute the native cache location of the resolver before covering the XDG and temporary directories in the product.
export function nativeDependencyCaches(
  source = process.env,
  {
    platform = process.platform,
    home = os.homedir(),
    temporary = os.tmpdir(),
    username = os.userInfo().username,
  } = {},
) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const value = (key) =>
    Object.entries(source).find(
      ([name, value]) => name.toUpperCase() === key.toUpperCase() && value,
    )?.[1];
  const local = value('LOCALAPPDATA') || join(home, 'AppData/Local');
  const temp =
    platform === 'win32'
      ? value('TMP') || value('TEMP') || temporary
      : value('TMPDIR') || temporary;
  const nodeHeaders =
    value('npm_package_config_node_gyp_devdir') ||
    value('npm_config_devdir') ||
    (platform === 'darwin'
      ? join(home, 'Library/Caches/node-gyp')
      : platform === 'win32'
        ? join(local, 'node-gyp/Cache')
        : join(value('XDG_CACHE_HOME') || join(home, '.cache'), 'node-gyp'));
  return {
    npm_config_devdir: nodeHeaders,
    npm_package_config_node_gyp_devdir: nodeHeaders,
    CP_CACHE_DIR: value('CP_CACHE_DIR') || join(home, 'Library/Caches/CocoaPods'),
    NUGET_PACKAGES: value('NUGET_PACKAGES') || join(home, '.nuget/packages'),
    NUGET_HTTP_CACHE_PATH:
      value('NUGET_HTTP_CACHE_PATH') ||
      (platform === 'win32'
        ? join(local, 'NuGet/v3-cache')
        : join(value('XDG_DATA_HOME') || join(home, '.local/share'), 'NuGet/http-cache')),
    NUGET_SCRATCH:
      value('NUGET_SCRATCH') ||
      join(temp, platform === 'linux' ? `NuGetScratch${username}` : 'NuGetScratch'),
  };
}
