#!/usr/bin/env node

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertDistributionVersion } from '../../../../scripts/distribution/distribution-version.mjs';
import { fileURLToPath } from 'node:url';

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const config = JSON.parse(
  readFileSync(path.join(mobileRoot, 'store/app-store/config.json'), 'utf8'),
);
assertDistributionVersion(config.version);
const projectPath = path.join(mobileRoot, 'ios/PressayMobile.xcodeproj/project.pbxproj');
const original = readFileSync(projectPath, 'utf8');

const buildMatches = original.match(/CURRENT_PROJECT_VERSION = [^;]+;/g) ?? [];
const versionMatches = original.match(/MARKETING_VERSION = [^;]+;/g) ?? [];
if (buildMatches.length === 0 || versionMatches.length === 0) {
  throw new Error('Xcode 项目缺少 CURRENT_PROJECT_VERSION 或 MARKETING_VERSION');
}

const updated = original
  .replaceAll(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${config.build};`)
  .replaceAll(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${config.version};`);
if (updated !== original) writeFileSync(projectPath, updated);

process.stdout.write(
  `已同步 iOS 版本 ${config.version} build ${config.build}（${versionMatches.length} 个版本配置，${buildMatches.length} 个 build 配置）。\n`,
);
