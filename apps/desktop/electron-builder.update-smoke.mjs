import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

import { createMacUpdateSmokeConfig } from './scripts/mac-package/mac-update-smoke-config.mjs';

const version = process.env.PRESSAY_UPDATE_SMOKE_VERSION;
const output = process.env.PRESSAY_UPDATE_SMOKE_OUTPUT;
const lane = process.env.PRESSAY_UPDATE_SMOKE_LANE;

if (!output || !path.isAbsolute(output)) {
  throw new Error('PRESSAY_UPDATE_SMOKE_OUTPUT 必须是绝对路径');
}
if (lane !== 'old' && lane !== 'new') throw new Error('PRESSAY_UPDATE_SMOKE_LANE 必须是 old/new');

/**
 * Offline upgrade candidates maintain the same appId, bundle name, signature identity, and hardened runtime as the official package.
 * Squirrel/ShipIt channel; the only difference is that the notarization is disabled and the feed is directed to the passenger machine at 127.0.0.1. Both versions are the same.
 * Current source code generation, verifying "download, same signature replacement, exit, restart" with different version numbers.
 */
const appRoot = path.dirname(fileURLToPath(import.meta.url));
const production = parse(readFileSync(path.join(appRoot, 'electron-builder.yml'), 'utf8'));

export default createMacUpdateSmokeConfig(production, { lane, version, output });
