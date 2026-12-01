#!/usr/bin/env node
// The content scope of the installation package app.asar includes access control.
//
// The asar version 1.3.1 has integrated the entire desktop project directory (including two Windows helper files, totaling 336 MB).
// The reason is that when platform-level files are only written as exclusions, electron-builder automatically adds `**/*`.
// During runtime, the dist and package.json files within the asar are read-only, along with production dependencies. The native helper functions and encoding libraries use resourcesPath.
// Here, the asar list is checked item by item before afterPack (signing, notarization, and compression). Any out-of-bounds check results in a failure.
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import path from 'node:path';

/** Koffi only retains the precompiled modules for the target platform; macOS universal applications require the same files, so both architectures are retained. */
export const KOFFI_TRIPLETS = Object.freeze({
  darwin: Object.freeze(['darwin_arm64', 'darwin_x64']),
  win32: Object.freeze(['win32_arm64', 'win32_x64']),
});

/** Only serving source code development and E2E Profile resources. */
const DEV_ONLY_DIST_FILES = new Set(['dist/assets/appIconDev.png', 'dist/assets/appIconE2E.png']);
/** The Koffi runtime only requires build/koffi/<triplet>/koffi.node; these directories are used only for compiling from the source code. */
const KOFFI_SOURCE_DIRS = ['src/', 'vendor/', 'doc/'];
const REQUIRED_ENTRIES = ['package.json', 'dist/main/index.js'];

/** Read the asar header index and return the relative paths and sizes of all files (including unpacked ones). */
export function readAsarEntries(asarPath) {
  const fd = openSync(asarPath, 'r');
  try {
    // Chromium Pickle: [4][Header pickle length] + Header pickle: [Load length][JSON bytes][JSON].
    const prefix = Buffer.alloc(16);
    if (readSync(fd, prefix, 0, 16, 0) !== 16) throw new Error(`asar 头部不完整：${asarPath}`);
    const jsonSize = prefix.readUInt32LE(12);
    const json = Buffer.alloc(jsonSize);
    if (readSync(fd, json, 0, jsonSize, 16) !== jsonSize)
      throw new Error(`asar 头部索引不完整：${asarPath}`);
    const entries = [];
    const walk = (node, prefixPath) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        const entryPath = prefixPath ? `${prefixPath}/${name}` : name;
        if (child.files) walk(child, entryPath);
        else if (!child.link)
          entries.push({
            path: entryPath,
            size: Number(child.size ?? 0),
            unpacked: child.unpacked === true,
          });
      }
    };
    walk(JSON.parse(json.toString('utf8')), '');
    return entries;
  } finally {
    closeSync(fd);
  }
}

function koffiViolation(relative, triplets) {
  if (KOFFI_SOURCE_DIRS.some((dir) => relative.startsWith(dir)))
    return 'Koffi 源码与头文件不进入安装包';
  if (!relative.startsWith('build/')) return null;
  const triplet = relative.split('/')[2];
  return relative.startsWith('build/koffi/') && triplets.includes(triplet)
    ? null
    : '不属于目标平台的 Koffi 预编译模块';
}

function entryViolation(entryPath, platform) {
  if (entryPath.endsWith('.map')) return 'source map 不进入安装包';
  if (entryPath === 'package.json') return null;
  if (entryPath.startsWith('dist/'))
    return DEV_ONLY_DIST_FILES.has(entryPath) ? '开发与 E2E Profile 资源不进入安装包' : null;
  if (entryPath.startsWith('node_modules/koffi/'))
    return koffiViolation(entryPath.slice('node_modules/koffi/'.length), KOFFI_TRIPLETS[platform]);
  if (entryPath.startsWith('node_modules/')) return null;
  return '不在安装包白名单内（仅允许 package.json、dist/ 与生产依赖）';
}

/** Return all out-of-bounds items and missing items; an empty array indicates passing. */
export function asarScopeViolations(entries, platform) {
  if (!KOFFI_TRIPLETS[platform]) throw new Error(`asar 范围门禁不支持平台：${platform}`);
  const violations = [];
  for (const entry of entries) {
    const reason = entryViolation(entry.path, platform);
    if (reason) violations.push({ path: entry.path, size: entry.size, reason });
  }
  const present = new Set(entries.map((entry) => entry.path));
  const required = [
    ...REQUIRED_ENTRIES,
    ...KOFFI_TRIPLETS[platform].map(
      (triplet) => `node_modules/koffi/build/koffi/${triplet}/koffi.node`,
    ),
  ];
  for (const entryPath of required) {
    if (!present.has(entryPath))
      violations.push({ path: entryPath, size: 0, reason: '安装包缺少运行必需文件' });
  }
  return violations;
}

export function assertAsarScope(asarPath, platform) {
  const violations = asarScopeViolations(readAsarEntries(asarPath), platform);
  if (violations.length === 0) return;
  const bytes = violations.reduce((sum, item) => sum + item.size, 0);
  // Summarize by directory, with volume in descending order, and expose the largest source of out-of-bounds first.
  const groups = new Map();
  for (const item of violations) {
    const parts = item.path.split('/');
    const depth = parts[0] === 'node_modules' ? (parts[1]?.startsWith('@') ? 4 : 3) : 2;
    const key = `${parts.slice(0, Math.min(depth, parts.length)).join('/')}（${item.reason}）`;
    const group = groups.get(key) ?? { count: 0, size: 0 };
    group.count += 1;
    group.size += item.size;
    groups.set(key, group);
  }
  const ranked = [...groups.entries()].sort((a, b) => b[1].size - a[1].size);
  const lines = ranked
    .slice(0, 20)
    .map(([key, group]) => `  - ${(group.size / 1e6).toFixed(1)} MB / ${group.count} 项  ${key}`);
  throw new Error(
    `app.asar 内容越界：${violations.length} 项，合计 ${(bytes / 1e6).toFixed(1)} MB（${asarPath}）\n${lines.join('\n')}` +
      (ranked.length > 20 ? `\n  …其余 ${ranked.length - 20} 组略` : ''),
  );
}

/** afterPack entry: Locate the app.asar file in the packaging directory and verify it. */
export function assertPackagedAsarScope(context) {
  const resources =
    context.packager.getResourcesDir?.(context.appOutDir) ??
    (context.electronPlatformName === 'darwin'
      ? path.join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          'Contents',
          'Resources',
        )
      : path.join(context.appOutDir, 'resources'));
  const asarPath = path.join(resources, 'app.asar');
  if (!existsSync(asarPath)) throw new Error(`打包目录缺少 app.asar：${asarPath}`);
  assertAsarScope(asarPath, context.electronPlatformName);
}
