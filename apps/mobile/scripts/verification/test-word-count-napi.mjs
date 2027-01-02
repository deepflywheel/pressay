import { strictEqual } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const mobile = path.resolve(import.meta.dirname, '../..');
const wordCount = path.resolve(mobile, '../../packages/word-count');
const library = path.resolve(mobile, '../../artifacts/shared/packages/word-count/native/host');
const temp = mkdtempSync(path.join(tmpdir(), 'pressay-napi-'));
const require = createRequire(import.meta.url);
try {
  execFileSync(
    process.execPath,
    [path.join(wordCount, 'scripts/build-native.mjs'), 'host', library],
    { stdio: 'inherit' },
  );
  const addon = path.join(temp, 'count.node');
  execFileSync(
    'c++',
    [
      '-std=c++17',
      ...(process.platform === 'darwin'
        ? ['-bundle', '-undefined', 'dynamic_lookup']
        : ['-shared', '-fPIC']),
      '-I',
      path.resolve(path.dirname(process.execPath), '../include/node'),
      '-I',
      path.join(wordCount, 'native/include'),
      '-I',
      path.join(mobile, 'harmony/entry/src/main/cpp/pressay'),
      path.join(mobile, 'tests/parity/word-count.cpp'),
      path.join(library, 'libpressay_word_count_core.a'),
      '-o',
      addon,
    ],
    { stdio: 'inherit' },
  );
  const count = require(addon);
  const cases = require('@pressay/word-count/fixtures/cases.json').countWords;
  for (const { name, text, expected } of cases) strictEqual(count(text), expected, name);
  console.log('HarmonyOS word count fixtures passed:', cases.length);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
