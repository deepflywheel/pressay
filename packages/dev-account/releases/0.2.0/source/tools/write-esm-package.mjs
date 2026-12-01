#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const targetDirArg = process.argv[2];
const moduleType = process.argv[3] ?? 'module';

if (!targetDirArg) {
  console.error(
    'Usage: node ./scripts/write-esm-package.mjs <target-dir> [module|commonjs]'
  );
  process.exit(1);
}

if (moduleType !== 'module' && moduleType !== 'commonjs') {
  console.error(`Unsupported module type: ${moduleType}`);
  process.exit(1);
}

const targetDir = path.resolve(process.cwd(), targetDirArg);
fs.mkdirSync(targetDir, { recursive: true });
fs.writeFileSync(
  path.join(targetDir, 'package.json'),
  `${JSON.stringify({ type: moduleType })}\n`
);
