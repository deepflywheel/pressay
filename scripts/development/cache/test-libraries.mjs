// Cache only immutable test link inputs. Build trees, project files, application
// binaries, signing state and test results are never imported.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function fingerprint(file) {
  const info = fs.lstatSync(file);
  if (info.isFile()) return digest(fs.readFileSync(file));
  if (!info.isDirectory()) throw Error('Expected regular files in ' + file);
  return digest(
    JSON.stringify(
      fs
        .readdirSync(file)
        .sort()
        .map((name) => [name, fingerprint(path.join(file, name))]),
    ),
  );
}

export function nativeIdentity(inputs) {
  const flags = [
    'CC',
    'CXX',
    'CFLAGS',
    'CXXFLAGS',
    'CPPFLAGS',
    'LDFLAGS',
    'DEVELOPER_DIR',
    'SDKROOT',
    'CMAKE_TOOLCHAIN_FILE',
    'CMAKE_GENERATOR',
  ];
  return {
    arch: process.arch,
    platform: process.platform,
    node: process.version,
    cmake: execFileSync('cmake', ['--version'], { encoding: 'utf8' }),
    environment: flags.map((name) => [name, process.env[name]]),
    inputs: [import.meta.filename, ...inputs].map(fingerprint),
  };
}

function copy(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
}

export function withLibraries(
  identity,
  files,
  build,
  root = path.join(homedir(), '.cache/deepflywheel/pressay-ci/libraries'),
) {
  const key = digest(JSON.stringify(identity));
  const entry = path.join(root, key);
  const snapshot = path.join(entry, 'files');
  const proof = path.join(entry, 'proof.json');
  const manifest = (paths) => JSON.stringify({ key, hashes: paths.map(fingerprint) });
  const slots = (dir) => files.map((_, i) => path.join(dir, String(i)));
  if (fs.existsSync(proof)) {
    try {
      const expected = fs.readFileSync(proof, 'utf8');
      if (manifest(slots(snapshot)) === expected) {
        files.forEach((file, i) => {
          fs.rmSync(file, { force: true, recursive: true });
          copy(path.join(snapshot, String(i)), file);
        });
        if (manifest(files) === expected) {
          console.log('[test-libraries] hit', identity.name);
          return;
        }
      }
    } catch (error) {
      console.warn('[test-libraries] rejected', error.message);
    }
  }
  build();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(root, '.publish-'));
  try {
    const staged = path.join(stage, 'files');
    files.forEach((file, i) => copy(file, path.join(staged, String(i))));
    fs.writeFileSync(path.join(stage, 'proof.json'), manifest(slots(staged)));
    try {
      fs.renameSync(stage, entry);
      console.log('[test-libraries] stored', identity.name);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
