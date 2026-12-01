import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export { rememberToolchain } from '../../../../scripts/toolchain/scripts/native-toolchain.mjs';

export function macToolchainPaths(kind) {
  let developer =
    process.env.DEVELOPER_DIR || execFileSync('xcode-select', ['-p'], { encoding: 'utf8' }).trim();
  if (developer.endsWith('.app')) developer = path.join(developer, 'Contents/Developer');
  const locate = (command) => {
    if (path.isAbsolute(command)) return command;
    for (const directory of (process.env.PATH || '').split(path.delimiter)) {
      const file = path.join(directory, command);
      if (fs.existsSync(file)) return file;
    }
    throw new Error(`工具链缺少 ${command}`);
  };
  const sdk = path.join(developer, 'Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk');
  const paths = [
    fileURLToPath(import.meta.url),
    fileURLToPath(new URL('./native-build-cache.mjs', import.meta.url)),
    '/usr/bin/xcrun',
    '/usr/bin/xcode-select',
    locate('clang'),
    locate('xcodebuild'),
    path.join(developer, '../version.plist'),
    path.join(sdk, 'SDKSettings.json'),
    path.join(developer, 'Toolchains/XcodeDefault.xctoolchain/usr/bin/clang'),
  ];
  if (kind === 'helper') {
    paths.push(
      locate('swiftc'),
      locate('clang++'),
      path.join(developer, 'Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc'),
      path.join(developer, 'Toolchains/XcodeDefault.xctoolchain/usr/bin/swift-frontend'),
    );
    const headers = path.resolve(path.dirname(process.execPath), '../include/node');
    for (const name of fs.readdirSync(headers).sort())
      if (name.endsWith('.h')) paths.push(path.join(headers, name));
  } else paths.push(locate('cmake'), locate(process.env.CC || 'clang'));
  if (path.isAbsolute(process.env.SDKROOT || ''))
    paths.push(path.join(process.env.SDKROOT, 'SDKSettings.json'));
  return paths;
}
