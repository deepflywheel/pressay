import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The compiler must come from the current React Native dependency, not from old Pods caches or other workspaces. */
export function resolveHermesCompiler(mobileRoot, platform = process.platform) {
  const hostBin = { darwin: 'osx-bin', linux: 'linux64-bin', win32: 'win64-bin' }[platform];
  if (!hostBin) throw new Error(`不支持的 Hermes 构建平台：${platform}`);
  const appRequire = createRequire(join(mobileRoot, 'package.json'));
  const reactNativeRequire = createRequire(appRequire.resolve('react-native/package.json'));
  const compilerRoot = dirname(reactNativeRequire.resolve('hermes-compiler/package.json'));
  return join(compilerRoot, 'hermesc', hostBin, platform === 'win32' ? 'hermesc.exe' : 'hermesc');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(resolveHermesCompiler(resolve(import.meta.dirname, '..')));
}
