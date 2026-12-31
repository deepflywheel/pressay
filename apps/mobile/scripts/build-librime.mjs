#!/usr/bin/env node
/**
 * Building librime: host rime_deployer, iOS static XCFramework, Android four ABI static libraries,
 * HarmonyOS arm64-v8a static libraries (DevEco NDK; runs on Windows too).
 *
 * Usage: node scripts/build-librime.mjs <host|ios|android|ohos|all>
 *
 * Two hard constraints aligned with `the product behavior`:
 *
 * 1. **Do not fork the upstream source**. No patching, no modification of a single line of librime source code. Simply use the cross-compilation provided by CMake.
 *    Supported (iOS uses `CMAKE_SYSTEM_NAME=iOS`, Android uses the official NDK toolchain file) is driven by it
 *    Own build; dependent CMake parameters copied from upstream `deps.mk`, version from librime's submodule
 *    Lock, we do not select another version.
 * 2. **Solution for never compiling keyboard extension**. Only the engine binary and the `rime_deployer` of the host side are produced here; the solution is...
 *    The compilation of the dictionary was completed during the construction phase using `rime_deployer`. The dictionary source files are not included in the delivery package.
 *
 * The decision to disable logging is intentional: the entire dependency on glog and gflags is removed, saving the user from dealing with the two options that cause the most frustration.
 * Things—binary size and persistent memory. The log has no exit for an input method that does not allow writing to disk.
 *
 * Each sub-command is idempotent: if the result is complete and `stamps/<target>.json` matches this recipe, it will be skipped directly. Access control
 * Duplicate calls only take the time to read the file. The recipe has changed (version, toolchain, ABI, any CMake parameters) or is missing.
 * Stamp: First, clear the build directory and artifacts of the target, then rebuild them to prevent remnants of the old recipe from mixing into the new artifacts.
 */
import {
  prepareGitSource,
  sourceArchive,
} from '../../../scripts/development/cache/native-source-cache.mjs';
import {
  fingerprint,
  nativeIdentity,
  withLibraries,
} from '../../../scripts/development/cache/test-libraries.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { resolveAndroidSdk } from '../../../scripts/toolchain/scripts/platform-testing/android-toolchain.mjs';

const mobileRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = join(mobileRoot, '../..');

export const LIBRIME_TAG = '1.17.0';
export const LIBRIME_COMMIT = '33e78140250125871856cdc5b42ddc6a5fcd3cd4';
const BOOST_VERSION = '1.89.0';
const BOOST_SHA256 = '9de758db755e8330a01d995b0a24d09798048400ac25c03fc5ea9be364b13c93';
const IOS_DEPLOYMENT_TARGET = '16.1';
const ANDROID_ABIS = ['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64'];
// Must be consistent with React Native: Only one copy of libc++ and two separate operator new functions can exist in the same process.
// Error occurred when passing objects across libraries.
const ANDROID_STL = 'c++_shared';

/**
 * Android linking order: librime comes first, dependencies follow; opencc depends on marisa and must come before it.
 * Static libraries are not merged—they are linked individually by CMake in the app, and finally linked with c++_shared.
 */
export const ANDROID_LINK_ORDER = [
  'librime.a',
  'libopencc.a',
  'libmarisa.a',
  'libleveldb.a',
  'libyaml-cpp.a',
];

/** Only four real links for librime are created; glog and googletest are not required due to ENABLE_LOGGING=OFF/BUILD_TEST=OFF. */
const DEPS = [
  { name: 'leveldb', extra: ['-DLEVELDB_BUILD_BENCHMARKS=OFF', '-DLEVELDB_BUILD_TESTS=OFF'] },
  {
    name: 'marisa-trie',
    extra: ['-DBUILD_TESTING=OFF', '-DENABLE_TOOLS=OFF', '-DCMAKE_POSITION_INDEPENDENT_CODE=ON'],
  },
  {
    name: 'opencc',
    extra: ['-DENABLE_GTEST=OFF', '-DENABLE_BENCHMARK=OFF'],
    // The `data` subdirectory of opencc will **run** the newly compiled opencc_dict to generate the dictionary, during cross-compilation.
    // The output is an iOS/Android binary, which will definitely fail the exec on the build machine; `install` depends on `all`.
    // So, the library couldn't be installed at all. It didn't skip the data switch, so I had to create the library target and then manually place the output.
    // No changes have been made to the upstream code. Our solution uses pure Simplified Pinyin, and therefore does not require any conversion data from OpenCC.
    // Do not use the built-in marisa 0.2.6 in opencc; instead, use marisa-trie 0.3.1 to supplement the link with libopencc.a.
    // The layout of Trie/Agent/Keyset/Key/Query used by opencc is consistent in both versions (only the self-written smart pointers have been replaced).
    // std::unique_ptr), marisa also avoided defining two instances with the same name.
    crossTarget: 'libopencc',
    place: (buildDir, sourceDir, prefix) => {
      copyInto(join(buildDir, 'src/libopencc.a'), join(prefix, 'lib/libopencc.a'));
      copyInto(join(sourceDir, 'src'), join(prefix, 'include/opencc'), { headersOnly: true });
      copyInto(
        join(buildDir, 'src/opencc_config.h'),
        join(prefix, 'include/opencc/opencc_config.h'),
      );
    },
  },
  {
    name: 'yaml-cpp',
    extra: [
      '-DYAML_CPP_BUILD_CONTRIB=OFF',
      '-DYAML_CPP_BUILD_TESTS=OFF',
      '-DYAML_CPP_BUILD_TOOLS=OFF',
    ],
  },
];

const LIBRIME_FLAGS = [
  '-DBUILD_TEST=OFF',
  '-DBUILD_SAMPLE=OFF',
  '-DBUILD_DATA=OFF',
  '-DENABLE_LOGGING=OFF',
  '-DENABLE_EXTERNAL_PLUGINS=OFF',
];

const IOS_SLICES = [
  { sdk: 'iphoneos', archs: 'arm64' },
  { sdk: 'iphonesimulator', archs: 'arm64;x86_64' },
];

function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: 'inherit', ...options });
}

function capture(command, args) {
  // The symbol table generated by llvm-nm for librime.a is several MB in size. The default maxBuffer setting of 1 MB causes the child process to fail with ENOBUFS.
  return execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
  });
}

function which(command) {
  try {
    if (process.platform === 'win32')
      return capture('where.exe', [command + '.exe'])
        .trim()
        .split(/\r?\n/u)[0]
        .replaceAll('\\', '/');
    return capture('which', [command]).trim() || undefined;
  } catch {
    return undefined;
  }
}

function artifactsRoot() {
  const root = join(repoRoot, 'artifacts/mobile/librime');
  mkdirSync(root, { recursive: true });
  const resolved = realpathSync(root);
  const product = realpathSync(repoRoot);
  if (!resolved.startsWith(product + sep))
    throw new Error('librime 源码与编译目录必须属于当前产品 worktree');
  return resolved;
}

function copyInto(from, to, { headersOnly = false } = {}) {
  if (headersOnly) {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
      if (!name.endsWith('.h') && !name.endsWith('.hpp')) continue;
      copyFileSync(join(from, name), join(to, name));
    }
    return;
  }
  mkdirSync(join(to, '..'), { recursive: true });
  copyFileSync(from, to);
}

export async function fetchSources(artifacts) {
  const srcDir = join(artifacts, 'src');
  mkdirSync(srcDir, { recursive: true });
  const librime = join(srcDir, 'librime');
  await prepareGitSource(
    { url: 'https://github.com/rime/librime.git', commit: LIBRIME_COMMIT },
    librime,
  );
  const boostDirName = `boost_${BOOST_VERSION.replaceAll('.', '_')}`;
  const boostRoot = join(srcDir, boostDirName);
  const tarball = await sourceArchive(
    {
      url: `https://archives.boost.io/release/${BOOST_VERSION}/source/${boostDirName}.tar.gz`,
      sha256: BOOST_SHA256,
      version: BOOST_VERSION,
    },
    { legacy: [join(srcDir, 'boost.tar.gz')] },
  );
  if (!existsSync(boostRoot)) run('tar', ['-xzf', tarball, '-C', srcDir]);
  return { librime, boostRoot };
}

/** Ninja: Give priority to the one on the PATH, otherwise use the one provided by the Android SDK. */
function resolveNinja() {
  const onPath = which('ninja');
  if (onPath) return onPath;
  try {
    const cmakeRoot = join(resolveAndroidSdk(), 'cmake');
    for (const version of readdirSync(cmakeRoot).sort().reverse()) {
      const bundled = join(cmakeRoot, version, 'bin/ninja');
      if (existsSync(bundled)) return bundled;
    }
  } catch {
    // Explicit error message displayed when Android SDK is not available.
  }
  throw new Error('找不到 ninja；请 `brew install ninja` 或安装 Android SDK 的 CMake 组件。');
}

function cmakeStep({ source, buildDir, prefix, platform, shared, extra, target }) {
  return {
    source,
    buildDir,
    target,
    args: [
      ...platform,
      // Several dependencies still declare a minimum version below 3.5, which CMake 4 rejects by default; the upstream does not have this issue because
      // Their CI stops at CMake 3.x. Here, a relaxed strategy version is adopted, rather than modifying the dependent CMakeLists.
      '-DCMAKE_POLICY_VERSION_MINIMUM=3.5',
      `-DBUILD_SHARED_LIBS=${shared ? 'ON' : 'OFF'}`,
      '-DCMAKE_BUILD_TYPE=Release',
      `-DCMAKE_INSTALL_PREFIX=${prefix}`,
      `-DCMAKE_PREFIX_PATH=${prefix}`,
      ...extra,
    ],
  };
}

function runStep(step, ninja, cmake = 'cmake') {
  // -Wno-deprecated Only suppresses warnings such as "cmake_minimum_required declared upstream and NDK is too old" at each step.
  // A few dozen lines of hints do not affect the final product, so they are not counted towards the recipe.
  run(cmake, [
    step.source,
    '-B',
    step.buildDir,
    '-G',
    'Ninja',
    `-DCMAKE_MAKE_PROGRAM=${ninja}`,
    '-Wno-deprecated',
    ...step.args.map((arg) => (process.platform === 'win32' ? arg.replaceAll('\\', '/') : arg)),
  ]);
  run(cmake, ['--build', step.buildDir, '--target', step.target]);
  step.place?.();
}

/**
 * Depends on four steps + one step with librime. For cross-compilation (iOS/Android), opencc only creates the library target and manually places it.
 * The opencc_dict on the host is a local binary; if it runs, proceed with the install.
 */
function planSteps({
  sources,
  prefix,
  platform,
  suffix,
  cross,
  shared,
  librimeExtra,
  librimeTarget,
}) {
  const steps = DEPS.map(({ name, extra, crossTarget, place }) => {
    const sourceDir = join(sources.librime, 'deps', name);
    const buildDir = join(sourceDir, `build-${suffix}`);
    const target = cross && crossTarget ? crossTarget : 'install';
    const step = cmakeStep({
      source: sourceDir,
      buildDir,
      prefix,
      platform,
      shared,
      extra,
      target,
    });
    if (cross && place) step.place = () => place(buildDir, sourceDir, prefix);
    return step;
  });
  steps.push(
    cmakeStep({
      source: sources.librime,
      buildDir: join(sources.librime, `build-${suffix}`),
      prefix,
      platform,
      shared,
      extra: [...librimeExtra, ...LIBRIME_FLAGS, `-DBOOST_ROOT=${sources.boostRoot}`],
      target: librimeTarget,
    }),
  );
  return steps;
}

/** Xcode and various SDK versions: Upgrading Xcode will cause the SDK paths in the old CMake cache to become invalid, which must be counted as a change. */
function appleToolchain(sdks) {
  return {
    xcode: capture('xcodebuild', ['-version']).trim().split('\n').join(' '),
    sdks: Object.fromEntries(
      sdks.map((sdk) => [sdk, capture('xcrun', ['--sdk', sdk, '--show-sdk-version']).trim()]),
    ),
  };
}

// Xcode exports an iPhone SDKROOT to every build phase. OpenCC and rime_deployer
// execute on the build Mac even when the keyboard itself targets a simulator.
export function hostCmakePlatform(platform = process.platform) {
  return [
    '-DCMAKE_POSITION_INDEPENDENT_CODE=ON',
    ...(platform === 'darwin' ? ['-DCMAKE_OSX_SYSROOT=macosx'] : []),
  ];
}

function hostToolchain() {
  if (process.platform === 'darwin') return appleToolchain(['macosx']);
  return { compiler: capture('c++', ['--version']).split('\n')[0] };
}

function recipeDigest(steps) {
  const recipe = steps.map(({ source, buildDir, args, target }) => ({
    source,
    buildDir,
    args,
    target,
  }));
  return createHash('sha256').update(JSON.stringify(recipe)).digest('hex').slice(0, 16);
}

/**
 * Idempotent shell: if the stamps are consistent and all products are present, skip the process; if the stamps are consistent but some products are missing, incrementally build them from the original build directory.
 * If the stamp is missing or inconsistent, clear `cleanPaths` first before rebuilding: CMake cache will be used as the toolchain when building the directory.
 * Details (for example, the multi-architecture build of the iOS emulator includes the SDK path with a version number in CMAKE_APPLE_ARCH_SYSROOTS.)
 * After the Xcode upgrade, that path no longer exists. Old build directories with unknown sources cannot be used for incremental updates.
 */
function ensureTarget(
  artifacts,
  { name, stamp, outputs, cleanPaths, build, libraries, steps, ninja },
) {
  const stampFile = join(artifacts, 'stamps', `${name}.json`);
  let identity;
  if (
    libraries &&
    process.env.DF_BUILD_CACHE !== 'off' &&
    process.env.DF_PRESSAY_TEST_LIBRARIES === '1' &&
    process.platform === 'darwin'
  ) {
    const recipe = JSON.stringify(
      steps.map(({ source, buildDir, args, target }) => ({ source, buildDir, args, target })),
    ).replaceAll(artifacts, '<artifacts>');
    identity = {
      name,
      ...nativeIdentity([import.meta.filename, realpathSync(ninja)]),
      stamp: { ...stamp, recipe },
      boost: BOOST_SHA256,
    };
  }
  // A test-only import must never satisfy a device, distribution or release stamp.
  const receipt = () =>
    JSON.stringify(
      identity ? { test: identity, outputs: libraries.map(fingerprint) } : stamp,
      null,
      2,
    ) + '\n';
  const previous = existsSync(stampFile) ? readFileSync(stampFile, 'utf8') : undefined;
  const complete =
    outputs.every((file) => existsSync(file)) &&
    (!identity || libraries.every((file) => existsSync(file)));
  if (previous && complete && previous === receipt()) {
    console.log(`[librime] ${name}：产物与 stamp 一致，跳过。`);
    return false;
  }
  if (identity || previous !== receipt()) {
    console.log(
      `[librime] ${name}：${previous === undefined ? '没有 stamp' : '配方或工具链已变'}，清理旧构建后重建。`,
    );
    for (const path of cleanPaths) rmSync(path, { recursive: true, force: true });
  }
  rmSync(stampFile, { force: true });
  const started = Date.now();
  if (identity) withLibraries(identity, libraries, build);
  else build();
  const missing = outputs.filter((file) => !existsSync(file));
  if (missing.length > 0) throw new Error(`${name} 构建结束但缺少产物：\n${missing.join('\n')}`);
  mkdirSync(join(artifacts, 'stamps'), { recursive: true });
  writeFileSync(stampFile, receipt());
  console.log(`[librime] ${name}：完成，用时 ${((Date.now() - started) / 1000).toFixed(0)} 秒。`);
  return true;
}

/**
 * Host-side solution compiler.
 *
 * `ime` If it is required to "only deploy during the build process and never compile the keyboard extension", then someone must be on the build machine.
 * Compilation—The `rime_deployer` that comes with librime is the official tool for this task, so we won't write one ourselves.
 *
 * It will only be added by librime's CMake during `BUILD_SHARED_LIBS=ON` (see upstream top level).
 * `if(BUILD_SHARED_LIBS) add_subdirectory(tools)`), so the host version is a dynamic library; it doesn't go into
 * The delivery package does not affect the static libraries used in the mobile version. The version must be the same as that of the mobile version; otherwise, the generated .bin file will not work during runtime.
 * The tabular format does not match, and that kind of error will only result in 'no candidates' on the actual machine.
 */
function buildHost(artifacts, sources, ninja) {
  const prefix = join(artifacts, 'dist/host');
  const steps = planSteps({
    sources,
    prefix,
    // Host build does not cross-compile: It only produces rime_deployer, runs on this machine, and does not go into the delivery package.
    platform: hostCmakePlatform(),
    suffix: 'host',
    cross: false,
    shared: true,
    librimeExtra: [],
    librimeTarget: 'rime_deployer',
  });
  const deployer = join(sources.librime, 'build-host/bin/rime_deployer');
  // The librime dynamic library that rime_deployer depends on is also under the build-host directory; it is also linked during the host testing.
  const library = join(
    sources.librime,
    'build-host/lib',
    process.platform === 'darwin' ? 'librime.dylib' : 'librime.so',
  );
  ensureTarget(artifacts, {
    name: 'host',
    stamp: {
      librime: LIBRIME_TAG,
      commit: LIBRIME_COMMIT,
      boost: BOOST_VERSION,
      toolchain: hostToolchain(),
      recipe: recipeDigest(steps),
    },
    outputs: [deployer, library],
    cleanPaths: [prefix, ...steps.map((step) => step.buildDir)],
    build: () => steps.forEach((step) => runStep(step, ninja)),
  });
  console.log(`[librime] rime_deployer：${deployer}`);
  return deployer;
}

function buildIos(artifacts, sources, ninja) {
  if (process.platform !== 'darwin') throw new Error('iOS 构建只能在 macOS 上进行。');
  const slices = IOS_SLICES.map((slice) => {
    const prefix = join(artifacts, 'dist', slice.sdk);
    const steps = planSteps({
      sources,
      prefix,
      platform: [
        '-DCMAKE_SYSTEM_NAME=iOS',
        `-DCMAKE_OSX_SYSROOT=${slice.sdk}`,
        `-DCMAKE_OSX_ARCHITECTURES=${slice.archs}`,
        `-DCMAKE_OSX_DEPLOYMENT_TARGET=${IOS_DEPLOYMENT_TARGET}`,
        // In iOS, CMake defaults to treating executable targets as app bundles, while opencc includes its command-line build.
        // Tools, so during the configuration phase, we need to BUNDLE DESTINATION. We don't need any tools at all; just turn them off.
        // Cleaner than patching upstream.
        '-DCMAKE_MACOSX_BUNDLE=OFF',
        // The cross-compiled find_path/find_library is typically placed in the SDK sysroot, making it inaccessible to us when installing dependencies.
        // If you use the FindYamlCpp series of tools from librime, all of them will be completely ineffective. Also add the prefix to the search root.
        // It is allowed to hit outside of the root, so that both the system header of the SDK and the static library we compiled can be used.
        `-DCMAKE_FIND_ROOT_PATH=${prefix}`,
        '-DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=BOTH',
        '-DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=BOTH',
        '-DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=BOTH',
      ],
      suffix: slice.sdk,
      cross: true,
      shared: false,
      librimeExtra: ['-DBUILD_STATIC=ON'],
      librimeTarget: 'install',
    });
    return { ...slice, prefix, steps, merged: join(prefix, 'librime-merged.a') };
  });

  const output = join(artifacts, 'librime.xcframework');
  ensureTarget(artifacts, {
    name: 'ios',
    libraries: [output, ...slices.map((slice) => slice.merged)],
    steps: slices.flatMap((slice) => slice.steps),
    ninja,
    stamp: {
      librime: LIBRIME_TAG,
      commit: LIBRIME_COMMIT,
      boost: BOOST_VERSION,
      deploymentTarget: IOS_DEPLOYMENT_TARGET,
      slices: IOS_SLICES.map(({ sdk, archs }) => `${sdk}:${archs}`),
      toolchain: appleToolchain(IOS_SLICES.map(({ sdk }) => sdk)),
      recipe: recipeDigest(slices.flatMap((slice) => slice.steps)),
    },
    outputs: [join(output, 'Info.plist'), ...slices.map((slice) => slice.merged)],
    cleanPaths: [
      output,
      ...slices.flatMap((slice) => [slice.prefix, ...slice.steps.map((step) => step.buildDir)]),
    ],
    build: () => {
      for (const slice of slices) {
        slice.steps.forEach((step) => runStep(step, ninja));
        // Librime and its four dependencies each generate one .a file; iOS synthesizes them together, so that each consumer does not need to list them separately.
        // Link order. Android keeps the libraries separate. See ANDROID_LINK_ORDER.
        const libDir = join(slice.prefix, 'lib');
        const parts = readdirSync(libDir).filter((name) => name.endsWith('.a'));
        run('libtool', ['-static', '-o', slice.merged, ...parts.map((name) => join(libDir, name))]);
      }
      rmSync(output, { recursive: true, force: true });
      run('xcodebuild', [
        '-create-xcframework',
        ...slices.flatMap(({ prefix, merged }) => [
          '-library',
          merged,
          '-headers',
          join(prefix, 'include'),
        ]),
        '-output',
        output,
      ]);
    },
  });
  console.log(`[librime] XCFramework：${output}`);
  return output;
}

/** The NDK version and minimum API requirements are determined based on the app's Gradle configuration, and are not listed separately here. */
function androidToolchain() {
  const gradle = readFileSync(join(mobileRoot, 'android/build.gradle'), 'utf8');
  const ndkVersion = /ndkVersion\s*=\s*["']([^"']+)["']/u.exec(gradle)?.[1];
  const minSdk = /minSdkVersion\s*=\s*(\d+)/u.exec(gradle)?.[1];
  if (!ndkVersion || !minSdk)
    throw new Error('android/build.gradle 里读不到 ndkVersion 或 minSdkVersion。');
  const ndk = join(resolveAndroidSdk(), 'ndk', ndkVersion);
  const toolchainFile = join(ndk, 'build/cmake/android.toolchain.cmake');
  if (!existsSync(toolchainFile)) {
    throw new Error(
      `找不到 NDK ${ndkVersion}（${ndk}）；请用 sdkmanager "ndk;${ndkVersion}" 安装。`,
    );
  }
  const hostTag = `${process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux'}-x86_64`;
  const llvmNm = join(
    ndk,
    'toolchains/llvm/prebuilt',
    hostTag,
    process.platform === 'win32' ? 'bin/llvm-nm.exe' : 'bin/llvm-nm',
  );
  return { ndk, ndkVersion, toolchainFile, platform: `android-${minSdk}`, llvmNm };
}

/** The engine entry must be defined in the static library; otherwise, the app-side linking will only be reported in the Gradle step, which is too far away from the actual issue. */
function assertRimeApiDefined(llvmNm, library) {
  const symbols = capture(llvmNm, ['--defined-only', '--extern-only', library]);
  if (!/^\S+ T rime_get_api\r?$/mu.test(symbols))
    throw new Error(`${library} 里没有定义 rime_get_api。`);
}

export function androidBuildAbis(value) {
  if (value === undefined) return [...ANDROID_ABIS];
  const selected = value.split(',');
  if (
    selected.some((abi) => !ANDROID_ABIS.includes(abi)) ||
    new Set(selected).size !== selected.length
  )
    throw new Error('Invalid Android ABI selection');
  return selected;
}

function buildAndroid(artifacts, sources, ninja, abis) {
  const toolchain = androidToolchain();
  const androidRoot = join(artifacts, 'android');
  for (const abi of abis) {
    const prefix = join(androidRoot, abi);
    const steps = planSteps({
      sources,
      prefix,
      platform: [
        `-DCMAKE_TOOLCHAIN_FILE=${toolchain.toolchainFile}`,
        `-DANDROID_ABI=${abi}`,
        `-DANDROID_PLATFORM=${toolchain.platform}`,
        `-DANDROID_STL=${ANDROID_STL}`,
        // These .a files that are ultimately linked into the .so files of the app must be position-independent code. The NDK toolchain comes with -g by default.
        // The volume of .a files is more than 90% debug information; it will be stripped during AGP packaging, but crash symbolization still requires it, so it is not stripped here.
        '-DCMAKE_POSITION_INDEPENDENT_CODE=ON',
        // Set the search pattern in the NDK toolchain to ONLY: Only search within the root directory to avoid misuse on the build machine.
        // Host libraries like Homebrew. Maintain this rigor, only using the prefix of dependencies with the Boost header file tree.
        // Registered to find the root, only FindYamlCpp and FindBoost can see them.
        `-DCMAKE_FIND_ROOT_PATH=${prefix};${sources.boostRoot}`,
      ],
      suffix: `android-${abi}`,
      cross: true,
      shared: false,
      librimeExtra: ['-DBUILD_STATIC=ON'],
      librimeTarget: 'install',
    });
    const libraries = ANDROID_LINK_ORDER.map((name) => join(prefix, 'lib', name));
    ensureTarget(artifacts, {
      name: `android-${abi}`,
      libraries: [...libraries, join(prefix, 'include')],
      steps,
      ninja,
      stamp: {
        librime: LIBRIME_TAG,
        commit: LIBRIME_COMMIT,
        boost: BOOST_VERSION,
        ndk: toolchain.ndkVersion,
        abi,
        platform: toolchain.platform,
        stl: ANDROID_STL,
        recipe: recipeDigest(steps),
      },
      outputs: [
        ...libraries,
        join(prefix, 'include/rime_api.h'),
        join(prefix, 'include/rime_levers_api.h'),
      ],
      cleanPaths: [prefix, ...steps.map((step) => step.buildDir)],
      build: () => {
        steps.forEach((step) => runStep(step, ninja));
        assertRimeApiDefined(toolchain.llvmNm, join(prefix, 'lib/librime.a'));
      },
    });
  }
  writeFileSync(join(androidRoot, 'link-order.txt'), `${ANDROID_LINK_ORDER.join('\n')}\n`);
  console.log(`[librime] Android 产物：${androidRoot}/<abi>/{lib,include}`);
  console.log(`[librime] Android 链接顺序：${ANDROID_LINK_ORDER.join(' ')} 之后链 ${ANDROID_STL}`);
  for (const abi of abis) {
    const libDir = join(androidRoot, abi, 'lib');
    const sizes = ANDROID_LINK_ORDER.map(
      (name) => `${name} ${(statSync(join(libDir, name)).size / 1024).toFixed(0)}K`,
    );
    console.log(`[librime]   ${abi}：${sizes.join('，')}`);
  }
  return androidRoot;
}

/**
 * HarmonyOS NDK: `OHOS_NDK_HOME` (…/openharmony/native), else `DEVECO_SDK_HOME` (DevEco's sdk directory), else
 * the default DevEco Studio install. cmake / ninja come with the NDK, so this target also builds on Windows.
 */
function ohosToolchain() {
  const candidates = [
    process.env.OHOS_NDK_HOME,
    process.env.DEVECO_SDK_HOME && join(process.env.DEVECO_SDK_HOME, 'default/openharmony/native'),
    process.platform === 'win32'
      ? 'C:/Program Files/Huawei/DevEco Studio/sdk/default/openharmony/native'
      : '/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/native',
  ].filter(Boolean);
  const ndk = candidates.find((dir) => existsSync(join(dir, 'build/cmake/ohos.toolchain.cmake')));
  if (!ndk)
    throw new Error(
      '找不到 HarmonyOS NDK；请安装 DevEco Studio，或设置 OHOS_NDK_HOME 指向 openharmony/native。',
    );
  const exe = process.platform === 'win32' ? '.exe' : '';
  const version = JSON.parse(readFileSync(join(ndk, 'oh-uni-package.json'), 'utf8')).version;
  return {
    ndk,
    version,
    toolchainFile: join(ndk, 'build/cmake/ohos.toolchain.cmake').replaceAll('\\', '/'),
    cmake: join(ndk, `build-tools/cmake/bin/cmake${exe}`),
    ninja: join(ndk, `build-tools/cmake/bin/ninja${exe}`).replaceAll('\\', '/'),
    llvmNm: join(ndk, `llvm/bin/llvm-nm${exe}`),
  };
}

/** Same libraries and link order as Android; RNOH links c++_shared, so the engine must too. */
const OHOS_ABIS = ['arm64-v8a'];

function buildOhos(artifacts, sources) {
  const toolchain = ohosToolchain();
  const ohosRoot = join(artifacts, 'ohos');
  for (const abi of OHOS_ABIS) {
    const prefix = join(ohosRoot, abi).replaceAll('\\', '/');
    const steps = planSteps({
      sources,
      prefix,
      platform: [
        `-DCMAKE_TOOLCHAIN_FILE=${toolchain.toolchainFile}`,
        `-DOHOS_ARCH=${abi}`,
        `-DOHOS_STL=${ANDROID_STL}`,
        '-DCMAKE_POSITION_INDEPENDENT_CODE=ON',
        `-DCMAKE_FIND_ROOT_PATH=${prefix};${sources.boostRoot.replaceAll('\\', '/')}`,
        // The OHOS toolchain always passes --gcc-toolchain, which clang reports as unused; leveldb builds
        // with -Werror, so silence that one warning instead of patching upstream.
        '-DCMAKE_C_FLAGS=-Wno-unused-command-line-argument',
        '-DCMAKE_CXX_FLAGS=-Wno-unused-command-line-argument',
      ],
      suffix: `ohos-${abi}`,
      cross: true,
      shared: false,
      librimeExtra: ['-DBUILD_STATIC=ON'],
      librimeTarget: 'install',
    });
    const libraries = ANDROID_LINK_ORDER.map((name) => join(prefix, 'lib', name));
    ensureTarget(artifacts, {
      name: `ohos-${abi}`,
      stamp: {
        librime: LIBRIME_TAG,
        commit: LIBRIME_COMMIT,
        boost: BOOST_VERSION,
        ohosNdk: toolchain.version,
        abi,
        stl: ANDROID_STL,
        recipe: recipeDigest(steps),
      },
      outputs: [
        ...libraries,
        join(prefix, 'include/rime_api.h'),
        join(prefix, 'include/rime_levers_api.h'),
      ],
      cleanPaths: [prefix, ...steps.map((step) => step.buildDir)],
      build: () => {
        steps.forEach((step) => runStep(step, toolchain.ninja, toolchain.cmake));
        assertRimeApiDefined(toolchain.llvmNm, join(prefix, 'lib/librime.a'));
      },
    });
  }
  console.log(`[librime] HarmonyOS 产物：${ohosRoot}/<abi>/{lib,include}`);
  return ohosRoot;
}

const COMMANDS = {
  host: [buildHost],
  ios: [buildIos],
  android: [buildAndroid],
  ohos: [buildOhos],
  all: [buildHost, buildIos, buildAndroid],
};

async function main() {
  const command = process.argv[2];
  const builders = COMMANDS[command];
  if (!builders) {
    console.error(`用法：node scripts/build-librime.mjs <${Object.keys(COMMANDS).join('|')}>`);
    process.exitCode = 2;
    return;
  }
  // The HarmonyOS target brings its own cmake / ninja with the NDK.
  const ownsToolchain = command === 'ohos';
  if (!ownsToolchain && !which('cmake')) throw new Error('找不到 cmake；请 `brew install cmake`。');
  const artifacts = artifactsRoot();
  const sources = await fetchSources(artifacts);
  const ninja = ownsToolchain ? undefined : resolveNinja();
  for (const build of builders) {
    if (build === buildAndroid)
      build(
        artifacts,
        sources,
        ninja,
        androidBuildAbis(command === 'android' ? process.argv[3] : undefined),
      );
    else build(artifacts, sources, ninja);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
