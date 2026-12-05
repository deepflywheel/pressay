import { desktopArtifacts } from './desktop-artifacts.mjs';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { parseAst } from 'vite';

const distRoot = path.join(desktopArtifacts, 'dist');
const updateSmoke = process.argv.includes('--update-smoke');
const updateSmokeMarker = 'PRESSAY_UPDATE_SMOKE_USER_DATA_DIR';
const forbiddenFragments = [
  'ai.pressay.desktop.dev',
  'ai.pressay.desktop.e2e',
  'appIconDev.png',
  'appIconE2E.png',
  'PRESSAY_E2E_USER_DATA_DIR',
  ...(updateSmoke ? [] : [updateSmokeMarker]),
  'http://127.0.0.1:10040',
  'runtime-profile-badge',
  'environment-dev',
  'Pressay Dev 已暂停语音快捷键',
  'Dev 界面仍可使用',
  'Could not resolve "bufferutil" imported by "ws"',
  'Could not resolve "utf-8-validate" imported by "ws"',
];
const textExtensions = new Set(['.css', '.html', '.js', '.json', '.map', '.txt']);

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(target) : [target];
  });
}

const files = walk(distRoot);
const violations = [];

for (const file of files) {
  const relativePath = path.relative(distRoot, file);
  for (const fragment of forbiddenFragments) {
    if (relativePath.includes(fragment)) violations.push(`${relativePath}: 文件名包含 ${fragment}`);
  }

  if (!textExtensions.has(path.extname(file)) || statSync(file).size > 20_000_000) continue;
  const contents = readFileSync(file, 'utf8');
  for (const fragment of forbiddenFragments) {
    if (contents.includes(fragment)) violations.push(`${relativePath}: 内容包含 ${fragment}`);
  }
}

// The bundler can split the main entry into several statically imported chunks.
const mainRoot = path.join(distRoot, 'main');
const mainChunks = new Set(
  files.filter((file) => file.startsWith(`${mainRoot}${path.sep}`) && file.endsWith('.js')),
);
const mainImports = [path.join(mainRoot, 'index.js')];
const mainBundle = [];
for (const file of mainImports) {
  if (!mainChunks.delete(file)) continue;
  const source = readFileSync(file, 'utf8');
  mainBundle.push(source);
  for (const statement of parseAst(source).body) {
    const specifier = statement.source?.value;
    if (typeof specifier === 'string' && specifier.startsWith('.')) {
      mainImports.push(path.resolve(path.dirname(file), specifier));
    }
  }
}
for (const productionMarker of ['ai.pressay.desktop', 'https://api.pressay.ai']) {
  if (!mainBundle.some((source) => source.includes(productionMarker))) {
    violations.push(`main bundle: 缺少 production 标记 ${productionMarker}`);
  }
}
if (updateSmoke && !mainBundle.some((source) => source.includes(updateSmokeMarker))) {
  violations.push(`main bundle: 缺少 update-smoke 数据隔离标记 ${updateSmokeMarker}`);
}

const preloadBundle = readFileSync(path.join(distRoot, 'main', 'preload.cjs'), 'utf8');
try {
  // Electron loads `.cjs` using the classic script; it is impossible to detect the white screen caused by ESM/CJS concurrency and overlapping just by looking at the extension.
  new vm.Script(preloadBundle, { filename: 'preload.cjs' });
} catch (error) {
  violations.push(`main/preload.cjs: 不是可执行的 CommonJS（${String(error)}）`);
}

if (violations.length > 0) {
  console.error('Production Profile 产物门禁失败：');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log(`Production Profile 产物门禁通过（${files.length} 个文件）。`);
}
