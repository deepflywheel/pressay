import {
  nativeIdentity,
  withLibraries,
} from '../../../scripts/development/cache/test-libraries.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [platform, destination] = process.argv.slice(2);
if (!['host', 'jvm', 'ios'].includes(platform) || !destination) {
  throw new Error('用法：build-native.mjs <host|jvm|ios> <产物目录>');
}

const source = fileURLToPath(new URL('../native', import.meta.url));
const output = path.resolve(destination);
const build = (directory, flags = []) => {
  execFileSync(
    'cmake',
    [
      '-S',
      source,
      '-B',
      directory,
      '-DCMAKE_BUILD_TYPE=MinSizeRel',
      '-DPRESSAY_WORD_COUNT_NODE=' + process.execPath,
      ...flags,
    ],
    { stdio: 'inherit' },
  );
  execFileSync(
    'cmake',
    [
      '--build',
      directory,
      '--target',
      platform === 'jvm' ? 'pressay_word_count' : 'pressay_word_count_core',
      '--parallel',
      String(Math.min(8, availableParallelism())),
    ],
    { stdio: 'inherit' },
  );
};
if (platform === 'ios') {
  const { PLATFORM_NAME: sdk, ARCHS, IPHONEOS_DEPLOYMENT_TARGET: minimum } = process.env;
  const architectures = ARCHS?.trim().split(/\s+/).filter(Boolean);
  if (!['iphoneos', 'iphonesimulator'].includes(sdk) || !architectures?.length || !minimum) {
    throw new Error('缺少 iOS 构建的 SDK、架构或最低部署版本');
  }
  const libraries = [];
  for (const arch of architectures) {
    const directory = path.join(output, arch);
    const compile = () =>
      build(directory, [
        '-DCMAKE_SYSTEM_NAME=iOS',
        '-DCMAKE_OSX_SYSROOT=' + sdk,
        '-DCMAKE_OSX_ARCHITECTURES=' + arch,
        '-DCMAKE_OSX_DEPLOYMENT_TARGET=' + minimum,
      ]);
    const library = path.join(directory, 'libpressay_word_count_core.a');
    if (
      sdk === 'iphonesimulator' &&
      process.env.DF_BUILD_CACHE !== 'off' &&
      process.env.DF_PRESSAY_TEST_LIBRARIES === '1'
    ) {
      const identity = {
        name: 'ios-word-count',
        sdk,
        arch,
        minimum,
        xcode: execFileSync('xcodebuild', ['-version'], { encoding: 'utf8' }),
        sdkBuild: execFileSync('xcrun', ['--sdk', sdk, '--show-sdk-build-version'], {
          encoding: 'utf8',
        }),
        ...nativeIdentity([
          source,
          import.meta.filename,
          path.join(import.meta.dirname, 'generate-native-data.mjs'),
          path.resolve(source, '../../../scripts/development/cache/native-source-cache.mjs'),
        ]),
      };
      withLibraries(identity, [library], compile);
    } else compile();
    libraries.push(library);
  }
  mkdirSync(output, { recursive: true });
  execFileSync(
    'xcrun',
    ['lipo', '-create', ...libraries, '-output', path.join(output, 'libpressay_word_count_core.a')],
    { stdio: 'inherit' },
  );
} else {
  build(output, platform === 'jvm' ? ['-DPRESSAY_WORD_COUNT_JVM=ON'] : []);
}
