import { desktopArtifacts } from '../desktop-artifacts.mjs';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheNativeBuild } from './native-build-cache.mjs';

if (await cacheNativeBuild('codec')) process.exit(0);
import {
  codecArchiveDirectory,
  prepareCodecArchives,
  windowsCodecToolchain,
} from './recording-codec-toolchain.mjs';

const root = fileURLToPath(new URL('../../native/recording-codec/', import.meta.url));
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
if (!windows && !mac && process.platform !== 'linux')
  throw new Error('Unsupported recording codec platform');
const architectures = windows ? ['x64', 'arm64'] : ['universal'];
const sourceManifest = path.join(root, 'sources.json');
const sources = JSON.parse(readFileSync(sourceManifest, 'utf8'));
const downloadDirectory = codecArchiveDirectory(fileURLToPath(new URL('../../', import.meta.url)));
const { cmake, generator, installationPath } = windows
  ? windowsCodecToolchain()
  : { cmake: 'cmake' };
await prepareCodecArchives(sources, downloadDirectory);
for (const arch of architectures) {
  const build = path.join(
    desktopArtifacts,
    'native/recording-codec',
    windows ? `win-${arch}` : mac ? 'macos' : `linux-${process.arch}`,
  );
  const output = path.join(
    build,
    windows ? 'pressay-opusenc.dll' : mac ? 'libpressay-opusenc.dylib' : 'libpressay-opusenc.so',
  );
  // Do not reuse the CMake working directory that may be bound to an old compiler or old path; the source archive is kept separately.
  if (process.env.DF_NATIVE_BUILD_SOURCE === '1' || process.env.DF_BUILD_CACHE === 'off')
    rmSync(build, { recursive: true, force: true });
  mkdirSync(build, { recursive: true });
  const configure = [
    '-S',
    root,
    '-B',
    build,
    '-DCMAKE_BUILD_TYPE=Release',
    `-DDF_NODE_EXECUTABLE=${process.execPath}`,
    `-DPRESSAY_CODEC_DOWNLOAD_DIR=${downloadDirectory}`,
  ];
  if (windows) {
    configure.push(
      '-G',
      generator,
      `-DCMAKE_GENERATOR_INSTANCE=${installationPath}`,
      '-A',
      arch === 'x64' ? 'x64' : 'ARM64',
    );
  } else if (mac)
    configure.push('-DCMAKE_OSX_ARCHITECTURES=arm64;x86_64', '-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0');
  execFileSync(cmake, configure, { stdio: 'inherit' });
  execFileSync(
    cmake,
    ['--build', build, '--config', 'Release', '--target', 'pressay-opusenc', '--parallel', '4'],
    { stdio: 'inherit' },
  );
  if (windows) copyFileSync(path.join(build, 'Release', 'pressay-opusenc.dll'), output);
  else if (mac) execFileSync('codesign', ['--force', '--sign', '-', output], { stdio: 'inherit' });
}
