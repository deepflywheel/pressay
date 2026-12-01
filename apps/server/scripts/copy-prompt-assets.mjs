// TSC only compiles TypeScript, writing ESM package markers and runtime prompts separately.
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const packageRoot = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const outputRoot = path.resolve(packageRoot, manifest.dfAppBuild.outputDirectory);
const dist = path.join(outputRoot, 'dist');

// The local Node parses dependencies from the location where the artifact is located. The links are placed outside the dist directory, and the cache and deployment packages only include those from the dist directory.
mkdirSync(outputRoot, { recursive: true });
if (realpathSync.native(outputRoot) !== outputRoot)
  throw new Error('Server 构建输出目录不能经过符号链接');
const bridge = path.join(outputRoot, 'node_modules');
const dependencies = path.join(packageRoot, 'node_modules');
if (!lstatSync(bridge, { throwIfNoEntry: false })) {
  try {
    symlinkSync(
      path.relative(outputRoot, dependencies),
      bridge,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
if (
  !lstatSync(bridge).isSymbolicLink() ||
  path.resolve(outputRoot, readlinkSync(bridge)) !== dependencies
) {
  throw new Error('Server 构建目录的 node_modules 未链接到对应 workspace 应用');
}

if (!process.argv.includes('--prepare')) {
  writeFileSync(path.join(dist, 'package.json'), JSON.stringify({ type: manifest.type }) + '\n');
  for (const name of ['dictation.md', 'command.md']) {
    copyFileSync(path.join(packageRoot, 'src/prompts', name), path.join(dist, 'prompts', name));
  }
}
