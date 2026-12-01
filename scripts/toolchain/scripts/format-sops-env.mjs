#!/usr/bin/env node
import { discoverProducts, productPaths } from './product-integration.mjs';
import { privateInput } from '../../runtime/private-inputs.mjs';

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const checkOnly = process.argv.includes('--check');

function privateFiles() {
  const roots = discoverProducts(repositoryRoot)
    .map((product) => privateInput(productPaths(product.id, repositoryRoot).environment))
    .filter((directory) => directory && existsSync(directory));
  return roots
    .flatMap((directory) =>
      readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .flatMap((app) =>
          readdirSync(path.join(directory, app.name), { withFileTypes: true })
            .filter((entry) => entry.isFile() && entry.name.endsWith('.private.env'))
            .map((entry) => path.join(directory, app.name, entry.name)),
        ),
    )
    .sort();
}

function assignmentLines(source, file) {
  const result = [];
  const seen = new Set();
  for (const line of source.split(/\r?\n/u)) {
    if (!line) continue;
    if (line.startsWith('#')) {
      throw new Error(`${file} 包含会参与 SOPS MAC 的注释；请通过 sops edit 移除后再格式化`);
    }
    const separator = line.indexOf('=');
    if (separator < 1) throw new Error(`${file} 包含非法 dotenv 行`);
    const key = line.slice(0, separator);
    if (seen.has(key)) throw new Error(`${file} 包含重复键：${key}`);
    seen.add(key);
    result.push({ key, line });
  }
  return result;
}

function render(file) {
  const source = readFileSync(file, 'utf8');
  const assignments = assignmentLines(source, file);
  const formatted = `${assignments.map(({ line }) => line).join('\n')}\n`;
  const after = assignmentLines(formatted, file);
  if (
    after.length !== assignments.length ||
    after.some(
      ({ key, line }, index) => key !== assignments[index].key || line !== assignments[index].line,
    )
  ) {
    throw new Error(`${file} 的键顺序或 ciphertext 行发生变化`);
  }
  return { source, formatted };
}

const changed = [];
for (const file of privateFiles()) {
  const { source, formatted } = render(file);
  if (source === formatted) continue;
  changed.push(path.relative(repositoryRoot, file));
  if (!checkOnly) writeFileSync(file, formatted);
}

if (checkOnly && changed.length > 0) {
  throw new Error(`Private ENV 排版不规范：${changed.join(', ')}`);
}

console.log(
  checkOnly
    ? 'Private ENV 排版通过'
    : `Private ENV 排版完成：${changed.length} 个文件；键顺序与 ciphertext 行未改变`,
);
