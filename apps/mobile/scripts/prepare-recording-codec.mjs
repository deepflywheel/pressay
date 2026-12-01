import { prepareSourceArchives } from '../../../scripts/development/cache/native-source-cache.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordingCodecBuild } from './mobile-artifacts.mjs';
import { archivePreviousBuild } from './prepare-build-layout.mjs';
const root = fileURLToPath(new URL('../audio/', import.meta.url));
archivePreviousBuild('audio/build');
const vendor = path.join(recordingCodecBuild, 'vendor');
const manifest = JSON.parse(readFileSync(path.join(root, 'codec/sources.json'), 'utf8'));
const sources = Object.entries(manifest).map(([name, source]) => [
  name,
  source.directory,
  source.url,
  source.sha256,
]);
const archives = await prepareSourceArchives(manifest, vendor);
mkdirSync(vendor, { recursive: true });
for (const [name, directory, , hash] of sources) {
  const target = path.join(vendor, directory);
  const marker = path.join(target, '.pressay-source');
  if (existsSync(marker) && readFileSync(marker, 'utf8') === hash) continue;
  const archive = archives[name];
  execFileSync('tar', ['-xzf', archive, '-C', vendor]);
  writeFileSync(marker, hash);
}
const licenses = path.join(recordingCodecBuild, 'licenses');
mkdirSync(licenses, { recursive: true });
writeFileSync(
  path.join(licenses, 'NOTICE.txt'),
  sources
    .map(
      ([, directory]) =>
        `${directory}\n${readFileSync(path.join(vendor, directory, 'COPYING'), 'utf8')}`,
    )
    .join('\n\n'),
);
const platform = process.argv[2];
const sourceOptions = sources.map(
  ([name, directory]) =>
    `-DFETCHCONTENT_SOURCE_DIR_${name.toUpperCase()}=${path.join(vendor, directory)}`,
);
if (platform === 'ios') {
  const sdk = process.env.PLATFORM_NAME;
  if (!['iphoneos', 'iphonesimulator'].includes(sdk)) throw new Error('Unsupported recording SDK');
  const architectures = (process.env.ARCHS || 'arm64').split(/\s+/u).filter(Boolean);
  const outputs = [];
  for (const arch of architectures) {
    const build = path.join(recordingCodecBuild, `${sdk}-${arch}`);
    const configure = [
      '-S',
      path.join(root, 'codec'),
      '-B',
      build,
      ...sourceOptions,
      '-DCMAKE_SYSTEM_NAME=iOS',
      `-DCMAKE_OSX_SYSROOT=${sdk}`,
      `-DCMAKE_OSX_ARCHITECTURES=${arch}`,
      '-DCMAKE_OSX_DEPLOYMENT_TARGET=16.1',
      '-DCMAKE_BUILD_TYPE=Release',
      `-DDF_NODE_EXECUTABLE=${process.execPath}`,
      '-DCMAKE_POLICY_VERSION_MINIMUM=3.5',
    ];
    execFileSync('cmake', configure, { stdio: 'inherit' });
    execFileSync('cmake', ['--build', build, '--target', 'pressay-recording', '--parallel', '4'], {
      stdio: 'inherit',
    });
    const output = path.join(build, 'libpressay-recording-all.a');
    execFileSync('xcrun', [
      'libtool',
      '-static',
      '-o',
      output,
      ...[
        'libpressay-recording.a',
        'libpressay-opusenc.a',
        'libpressay-opusfile.a',
        '_deps/opus-build/libopus.a',
        '_deps/ogg-build/libogg.a',
      ].map((name) => path.join(build, name)),
    ]);
    outputs.push(output);
  }
  const destination = path.join(recordingCodecBuild, sdk);
  mkdirSync(destination, { recursive: true });
  execFileSync('xcrun', [
    'lipo',
    '-create',
    ...outputs,
    '-output',
    path.join(destination, 'libpressay-recording-all.a'),
  ]);
}
if (platform === 'test') {
  const build = path.join(recordingCodecBuild, 'test');
  execFileSync(
    'cmake',
    [
      '-S',
      path.join(root, 'codec'),
      '-B',
      build,
      ...sourceOptions,
      '-DCMAKE_BUILD_TYPE=Release',
      `-DDF_NODE_EXECUTABLE=${process.execPath}`,
      '-DCMAKE_POLICY_VERSION_MINIMUM=3.5',
    ],
    { stdio: 'inherit' },
  );
  execFileSync('cmake', ['--build', build, '--target', 'recording-test', '--parallel', '4'], {
    stdio: 'inherit',
  });
  execFileSync('ctest', ['--test-dir', build, '--output-on-failure'], { stdio: 'inherit' });
}
