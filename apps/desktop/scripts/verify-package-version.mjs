#!/usr/bin/env node

import { readFileSync } from 'node:fs';

import { assertPackageVersion } from './update-version.mjs';

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const version = assertPackageVersion(packageJson.version);
process.stdout.write(`[pressay] Desktop package version 合法：${version}\n`);
