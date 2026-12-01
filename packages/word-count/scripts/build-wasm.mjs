import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareSourceArchives } from '../../../scripts/development/cache/native-source-cache.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = fileURLToPath(
  new URL('../../../artifacts/shared/packages/word-count/', import.meta.url),
);
const platform =
  process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : process.platform;
const key = [platform, process.arch].join('-');
const sources = JSON.parse(readFileSync(path.join(root, 'native/emscripten.json'), 'utf8'));
const sdk = sources[key];
if (!sdk) throw new Error('当前构建宿主没有固定版 Emscripten SDK：' + key);

const workspace = path.join(output, 'wasm', key);
const { toolchain } = await prepareSourceArchives(
  { toolchain: sdk },
  path.join(workspace, 'downloads'),
);
const toolchainRoot = path.join(workspace, sdk.sha256);
const upstream = path.join(toolchainRoot, 'install');
const stamp = path.join(toolchainRoot, 'complete');
if (!existsSync(stamp)) {
  mkdirSync(toolchainRoot, { recursive: true });
  execFileSync('cmake', ['-E', 'tar', 'xf', toolchain], { cwd: toolchainRoot, stdio: 'inherit' });
  if (!existsSync(path.join(upstream, 'emscripten')))
    throw new Error('Emscripten SDK 目录布局与声明不符');
  writeFileSync(stamp, sdk.sha256);
}

const llvm = path.join(upstream, 'bin');
const emscripten = path.join(upstream, 'emscripten');
const config = path.join(workspace, '.emscripten');
writeFileSync(
  config,
  [
    'NODE_JS = ' + JSON.stringify(process.execPath),
    'LLVM_ROOT = ' + JSON.stringify(llvm),
    'BINARYEN_ROOT = ' + JSON.stringify(upstream),
    'EMSCRIPTEN_ROOT = ' + JSON.stringify(emscripten),
    '',
  ].join('\n'),
);
const env = { ...process.env, EM_CONFIG: config, EM_CACHE: path.join(workspace, 'em-cache') };
const build = path.join(workspace, 'build');
const options = process.platform === 'win32' ? ['-G', 'Ninja'] : [];
execFileSync(
  'cmake',
  [
    '-S',
    path.join(root, 'native'),
    '-B',
    build,
    ...options,
    '-DCMAKE_BUILD_TYPE=MinSizeRel',
    '-DPRESSAY_WORD_COUNT_NODE=' + process.execPath,
    '-DCMAKE_TOOLCHAIN_FILE=' + path.join(emscripten, 'cmake/Modules/Platform/Emscripten.cmake'),
  ],
  { env, stdio: 'inherit' },
);
execFileSync(
  'cmake',
  [
    '--build',
    build,
    '--target',
    'pressay_word_count_wasm',
    '--parallel',
    String(Math.min(8, availableParallelism())),
  ],
  { env, stdio: 'inherit' },
);
const runtime = readFileSync(path.join(build, 'pressay_word_count_wasm.js'), 'utf8');
if (!runtime.includes('var Module')) throw new Error('Emscripten 输出缺少同步的 Module 实例');
const dist = path.join(output, 'dist');
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(dist, 'wasm-runtime.js'), runtime + '\nexport default Module;\n');
