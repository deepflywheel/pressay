import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createBoundedNdjsonFileWriter,
  isNdjsonFamilyFile,
  pruneDirectoryFiles,
} from './ndjson.js';

function makeDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'diagnostics-node-'));
}

test('writes sanitized lines and rejects records the hook refuses', () => {
  const dir = makeDir();
  const writer = createBoundedNdjsonFileWriter({
    dir,
    fileName: 'events.ndjson',
    sanitize: (record) =>
      (record as { ok?: boolean }).ok ? { kept: true } : null,
  });
  writer.write({ ok: true });
  writer.write({ ok: false });
  const lines = fs
    .readFileSync(writer.filePath, 'utf8')
    .trim()
    .split('\n');
  assert.deepEqual(lines, ['{"kept":true}']);
});

test('applies restrictive directory and file modes', { skip: process.platform === 'win32' }, () => {
  const dir = path.join(makeDir(), 'prodlog');
  const writer = createBoundedNdjsonFileWriter({
    dir,
    fileName: 'support.ndjson',
    sanitize: () => ({ kept: true }),
  });
  writer.write({});
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(writer.filePath).mode & 0o777, 0o600);
});

test('rotates by size and keeps at most maxFiles', () => {
  const dir = makeDir();
  const writer = createBoundedNdjsonFileWriter({
    dir,
    fileName: 'events.ndjson',
    maxFileBytes: 64,
    maxFiles: 2,
    sanitize: (record) => record as object,
  });
  for (let index = 0; index < 12; index += 1) {
    writer.write({ padding: 'x'.repeat(32), index });
  }
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['events.1.ndjson', 'events.ndjson']);
});

test('prunes expired files on write once the throttle interval passes', () => {
  const dir = makeDir();
  const stale = path.join(dir, 'events.1.ndjson');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(stale, '{}\n');
  const past = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(stale, past, past);
  const writer = createBoundedNdjsonFileWriter({
    dir,
    fileName: 'events.ndjson',
    maxAgeMs: 30 * 60 * 1000,
    pruneIntervalMs: 1,
    sanitize: (record) => record as object,
  });
  assert.ok(!fs.existsSync(stale));
  writer.write({});
  assert.ok(fs.existsSync(writer.filePath));
});

test('pruneDirectoryFiles enforces maxFiles keeping the newest', () => {
  const dir = makeDir();
  for (let index = 0; index < 4; index += 1) {
    const file = path.join(dir, `dump-${index}.dmp`);
    fs.writeFileSync(file, 'x');
    const when = new Date(Date.now() - (4 - index) * 1000);
    fs.utimesSync(file, when, when);
  }
  pruneDirectoryFiles(dir, {
    maxFiles: 2,
    filter: (name) => name.endsWith('.dmp'),
  });
  const kept = fs.readdirSync(dir).sort();
  assert.deepEqual(kept, ['dump-2.dmp', 'dump-3.dmp']);
});

test('family matcher only accepts the rotation family', () => {
  assert.ok(isNdjsonFamilyFile('events.ndjson', 'events.ndjson'));
  assert.ok(isNdjsonFamilyFile('events.3.ndjson', 'events.ndjson'));
  assert.ok(!isNdjsonFamilyFile('other.ndjson', 'events.ndjson'));
  assert.ok(!isNdjsonFamilyFile('events.ndjson.bak', 'events.ndjson'));
});
