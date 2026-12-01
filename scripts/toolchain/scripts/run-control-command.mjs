#!/usr/bin/env node
import { productPaths, productProcessEnvironment } from './product-integration.mjs';

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const gitRoot = path.resolve(import.meta.dirname, '../../..');
const productNames = new Set(['pressay']);

const [product, artifactPath, productScript, ...scriptArgs] = process.argv.slice(2);

if (!productNames.has(product) || !artifactPath || !productScript) {
  console.error(
    'Usage: run-control-command.mjs <product> <artifact-path> <product-script> [...args]',
  );
  process.exit(2);
}

const normalizedArtifactPath = path.posix.normalize(artifactPath);
if (
  normalizedArtifactPath === '..' ||
  normalizedArtifactPath.startsWith('../') ||
  path.posix.isAbsolute(normalizedArtifactPath)
) {
  console.error(`Invalid artifact path: ${artifactPath}`);
  process.exit(2);
}

const productRoot = path.join(gitRoot, productPaths(product, gitRoot).code);
const productPackagePath = path.join(productRoot, 'package.json');
const productPackage = JSON.parse(fs.readFileSync(productPackagePath, 'utf8'));

if (!Object.hasOwn(productPackage.scripts ?? {}, productScript)) {
  console.error(`Unknown ${product} script: ${productScript}`);
  process.exit(2);
}

const artifactDir = path.join(
  gitRoot,
  productPaths(product, gitRoot).artifacts,
  normalizedArtifactPath,
);
const summaryPath = path.join(artifactDir, 'summary.json');
const startedAt = new Date();

fs.mkdirSync(artifactDir, { recursive: true });

function writeSummary(fields) {
  const summary = {
    schemaVersion: 1,
    product,
    artifactPath: path.relative(gitRoot, artifactDir).split(path.sep).join('/'),
    productScript,
    startedAt: startedAt.toISOString(),
    ...fields,
  };
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
}

writeSummary({ status: 'running' });

const executable = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const child = spawn(executable, ['--dir', productRoot, 'run', productScript, ...scriptArgs], {
  cwd: productRoot,
  env: {
    ...productProcessEnvironment(product, process.env, gitRoot),
    DF_MG_COMMAND_ARTIFACTS_DIR: artifactDir,
  },
  stdio: 'inherit',
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!child.killed) {
      child.kill(signal);
    }
  });
}

child.on('error', (error) => {
  writeSummary({
    status: 'failed',
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    error: error.message,
  });
  console.error(error.message);
  process.exitCode = 1;
});

child.on('close', (code, signal) => {
  writeSummary({
    status: code === 0 ? 'succeeded' : 'failed',
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    exitCode: code,
    signal,
  });
  console.log(`[human-control-surface] result: ${path.relative(gitRoot, summaryPath)}`);
  process.exitCode = code ?? 1;
});
