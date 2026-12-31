// A snapshot is never passed to Tart directly. Only the stopped, proven
// dependency image may be published. Every checkout gets its own APFS clone.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const parts = ['config.json', 'nvram.bin', 'disk.img'];
const digest = (value) => createHash('sha256').update(value).digest('hex');
const baseName = 'df-macos-e2e-base';
const valid = (value) => /^[a-f0-9]{64}$/u.test(value);

export function imageIdentity(directory) {
  const metadata = parts.map((name) => {
    const file = path.join(directory, name);
    const info = fs.lstatSync(file, { bigint: true });
    if (!info.isFile()) throw Error('Invalid image file: ' + file);
    // Avoid reading a sparse 100 GB disk. Rewrites change the inode or
    // nanosecond change time. The guest proof still runs on every clone.
    return [
      name,
      info.dev,
      info.ino,
      info.size,
      info.mtimeNs,
      info.ctimeNs,
      name === 'disk.img' ? null : digest(fs.readFileSync(file)),
    ];
  });
  return digest(
    JSON.stringify(metadata, (_, value) => (typeof value === 'bigint' ? String(value) : value)),
  );
}

export function recordBase(home, source, original) {
  if (imageIdentity(source) !== original) throw Error('Base image changed during copy');
  const local = imageIdentity(path.join(home, 'vms', baseName));
  fs.writeFileSync(path.join(home, 'e2e-source.json'), JSON.stringify({ original, local }));
}

export function baseIdentity(home) {
  const local = imageIdentity(path.join(home, 'vms', baseName));
  try {
    const record = JSON.parse(fs.readFileSync(path.join(home, 'e2e-source.json'), 'utf8'));
    if (record.local === local && valid(record.original)) return record.original;
  } catch {
    /* Older checkouts can still use their own cache. */
  }
  return local;
}

function clone(source, destination) {
  for (const name of parts)
    execFileSync('/bin/cp', ['-c', path.join(source, name), path.join(destination, name)]);
}

export function transfer(
  action,
  home,
  key,
  proof,
  root = path.join(homedir(), '.cache/deepflywheel/pressay-ci/guests'),
) {
  if (!valid(key)) throw Error('Invalid seed key');
  const entry = path.join(root, key);
  const name = 'df-macos-e2e-cache-' + key.slice(0, 40);
  const vm = path.join(home, 'vms', name);
  if (action === 'publish') {
    if (fs.existsSync(entry)) return;
    const attestation = fs.readFileSync(proof, 'utf8');
    if (
      !attestation.split('\n').includes('full_hash=' + key) ||
      !attestation.split('\n').includes('cache_vm=' + name)
    )
      throw Error('Seed evidence mismatch');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const stage = fs.mkdtempSync(path.join(root, '.seed-'));
    try {
      const before = imageIdentity(vm);
      clone(vm, stage);
      if (before !== imageIdentity(vm)) throw Error('Seed changed while publishing');
      fs.writeFileSync(
        path.join(stage, 'proof.json'),
        JSON.stringify({ key, attestation, identity: imageIdentity(stage) }),
      );
      fs.renameSync(stage, entry);
      // Keep the two newest published snapshots. Local VM disks are independent.
      const older = fs
        .readdirSync(root)
        .filter((k) => valid(k) && k !== key)
        .map((k) => path.join(root, k))
        .filter((dir) => fs.existsSync(path.join(dir, 'proof.json')))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      for (const dir of older.slice(1)) fs.rmSync(dir, { recursive: true, force: true });
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    return;
  }
  if (action !== 'restore') throw Error('Invalid transfer');
  if (fs.existsSync(vm) || !fs.existsSync(entry)) return;
  const record = JSON.parse(fs.readFileSync(path.join(entry, 'proof.json'), 'utf8'));
  if (record.key !== key || imageIdentity(entry) !== record.identity)
    throw Error('Invalid shared seed');
  const stage = fs.mkdtempSync(vm + '.copy-');
  try {
    clone(entry, stage);
    if (imageIdentity(entry) !== record.identity) throw Error('Seed changed while importing');
    fs.writeFileSync(proof, record.attestation, { flag: 'wx' });
    fs.renameSync(stage, vm);
    console.log('[e2e] Imported verified dependency image');
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [action, key, proof] = process.argv.slice(2);
  if (action === 'identity') console.log(baseIdentity(process.env.TART_HOME));
  else transfer(action, process.env.TART_HOME, key, proof);
}
