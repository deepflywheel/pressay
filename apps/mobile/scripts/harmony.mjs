// Local macOS workflow. Keep DevEco's Java and SDK out of the Android shell.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';

const mobile = path.resolve(import.meta.dirname, '..');
const root = path.resolve(mobile, '../..');
const project = path.join(mobile, 'harmony');
const profile = path.join(project, 'build-profile.json5');
// The stock local profile emits an unsigned debug HAP for the emulator.
// Never fall back to a stale signed output from another build.
const unsigned =
  !fs.existsSync(path.join(project, '.sign/sign-config.json5')) &&
  fs.existsSync(profile) &&
  /signingConfigs["']?\s*:\s*\[\s*\]/.test(fs.readFileSync(profile, 'utf8'));
const hap = path.join(
  project,
  'entry/build/default/outputs/default',
  unsigned ? 'entry-default-unsigned.hap' : 'entry-default-signed.hap',
);
const out = path.join(root, 'artifacts/mobile/harmony');
const app = 'com.deepflywheel.pressay';
const action = process.argv[2];
const env = process.env;
const home = env.DEVECO_HOME || '/Applications/DevEco-Studio.app/Contents';
const sdk = env.DEVECO_SDK_HOME || path.join(home, 'sdk');
const vm = env.PRESSAY_HVD || 'PressayPhone';
const port = Number(env.PRESSAY_HDC_PORT || 14540);
if (!Number.isInteger(port) || port < 10000 || port > 16555)
  throw Error('Invalid emulator HDC port');
const target = '127.0.0.1:' + port;
const tools = path.join(home, 'tools');
// The Android SDK also ships an emulator executable on case-insensitive macOS.
const emulator = path.join(tools, 'emulator/Emulator');
const connector = path.join(sdk, 'default/openharmony/toolchains/hdc');
env.DEVECO_SDK_HOME = sdk;
env.JAVA_HOME = path.join(home, 'jbr/Contents/Home');
env.PATH = [
  path.join(sdk, 'default/openharmony/toolchains'),
  ...['ohpm/bin', 'hvigor/bin'].map((d) => path.join(tools, d)),
  env.PATH,
  path.join(tools, 'node/bin'),
].join(':');
const run = (bin, args, opts = {}) =>
  execFileSync(bin, args, { cwd: root, encoding: 'utf8', stdio: 'inherit', ...opts });
const read = (bin, ...args) =>
  run(bin, args, { stdio: 'pipe', timeout: 15000, maxBuffer: 8 * 1024 * 1024 }).trim();
const hdc = (...args) => read(connector, '-t', target, ...args);
const shell = (...args) => hdc('shell', ...args);
function doctor() {
  const missing = [];
  for (const bin of ['pnpm', 'cmake', 'ninja', emulator, connector, 'ohpm', 'hvigorw']) {
    try {
      console.log(read('/usr/bin/which', bin));
    } catch {
      missing.push(bin);
    }
  }
  for (const file of [
    path.join(env.JAVA_HOME, 'bin/java'),
    path.join(sdk, 'default/openharmony/native/build/cmake/ohos.toolchain.cmake'),
    profile,
  ]) {
    if (!fs.existsSync(file)) missing.push(file);
  }
  if (missing.length) throw Error('Missing: ' + missing.join(', '));
  console.log('Debug output:', path.basename(hap));
  console.log('Emulators:', read(emulator, '-list'), 'HDC:', read(connector, 'list', 'targets'));
}
// Emscripten uses Python structural pattern matching. On macOS the first
// python3 can still be Apple's 3.9 even when a newer python is installed.
function wasmPython() {
  for (const bin of env.EMSDK_PYTHON ? [env.EMSDK_PYTHON] : ['python3', 'python']) {
    try {
      return read(
        bin,
        '-c',
        'import sys; sys.exit(1) if sys.version_info < (3,10) else print(sys.executable)',
      );
    } catch {
      // Try the next interpreter.
    }
  }
  throw Error('Set EMSDK_PYTHON to Python 3.10 or later for the word-count build');
}
function build() {
  doctor();
  run('pnpm', ['--filter', '@pressay/mobile^...', '--sort', '--if-present', 'run', 'build'], {
    env: { ...env, EMSDK_PYTHON: wasmPython() },
  });
  run(process.execPath, ['scripts/build-librime.mjs', 'ohos'], { cwd: mobile });
  run(
    process.execPath,
    ['scripts/build-rime-schema.mjs', '--copy-to', 'harmony/entry/src/main/resources/rawfile/rime'],
    { cwd: mobile },
  );
  run(process.execPath, ['apps/mobile/scripts/verification/test-harmony.mjs']);
  if (!fs.statSync(hap).size) throw Error('Empty debug HAP');
}
function connected() {
  return read(connector, 'list', 'targets').split(/\s+/).includes(target);
}
function connectApi() {
  const port = 'tcp:10040';
  const reverse = () =>
    hdc('fport', 'ls')
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .find(([device, from, , kind]) => device === target && from === port && kind === '[Reverse]');
  const existing = reverse();
  if (existing && existing[2] !== port)
    throw Error('Device port 10040 already forwarded elsewhere');
  if (!existing) hdc('rport', port, port);
  if (reverse()?.[2] !== port) throw Error('Could not connect emulator to local API on port 10040');
}
async function start() {
  if (!connected()) {
    const log = fs.openSync(path.join(out, 'emulator.log'), 'a');
    const child = spawn(emulator, ['-start', vm, '-hdcport', String(port)], {
      detached: true,
      stdio: ['ignore', log, log],
    });
    fs.closeSync(log);
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
  }
  const deadline = Date.now() + 180000;
  do {
    try {
      if (connected() && shell('param', 'get', 'bootevent.boot.completed') === 'true') {
        break;
      }
    } catch {
      /* HDC reconnects during boot. */
    }
    await wait(2000);
  } while (Date.now() < deadline);
  if (Date.now() >= deadline) throw Error('Boot timeout: check ' + path.join(out, 'emulator.log'));
  connectApi();
  console.log('Ready:', target);
}
function install() {
  const result = run(connector, ['-t', target, 'install', '-r', hap], {
    stdio: 'pipe',
    timeout: 180000,
  });
  console.log(result);
  if (!/install.*success/i.test(result) || /\[Fail\]/i.test(result))
    throw Error('Install not confirmed');
}
function launch() {
  const result = shell('aa', 'start', '-a', 'EntryAbility', '-b', app);
  console.log(result);
  if (!/success/i.test(result)) throw Error('Launch failed');
}
function debug(verb) {
  const result = shell('aa', verb, '-b', app);
  console.log(result);
  if (!result.includes(verb + ' app debug successfully')) throw Error('Debugger command failed');
}
function logs() {
  const pid = shell('pidof', app).split(/\s+/)[0];
  if (!/^\d+$/.test(pid)) throw Error('Pressay is not running');
  return shell('hilog', '-x', '-P', pid);
}
function capture() {
  const dir = fs.mkdtempSync(path.join(out, 'capture-'));
  console.log('Evidence:', dir);
  function pull(command, name) {
    const remote = '/data/local/tmp/pressay-' + path.basename(dir) + '-' + name;
    const local = path.join(dir, name);
    try {
      shell('uitest', command, ...(command === 'dumpLayout' ? ['-b', app] : []), '-p', remote);
      hdc('file', 'recv', remote, local);
      return fs.readFileSync(local);
    } finally {
      try {
        shell('rm', '-f', remote);
      } catch {
        /* Preserve the original error. */
      }
    }
  }
  if (action !== 'screenshot') {
    const tree = JSON.parse(pull('dumpLayout', 'layout.json').toString());
    if (action === 'inspect') return;
    const foreground = shell('aa', 'dump', '-a')
      .split('AbilityRecord ID #')
      .some(
        (record) =>
          record.includes('bundle name [' + app + ']') &&
          record.includes('main name [EntryAbility]') &&
          record.includes('state #FOREGROUND'),
      );
    if (!foreground) throw Error('Pressay is not in the foreground');
    const expected = env.PRESSAY_EXPECT_TEXT;
    function matches(node) {
      return node.attributes?.text === expected || node.children?.some(matches);
    }
    if (expected && !matches(tree)) throw Error('Expected UI text not found: ' + expected);
  }
  const png = pull('screenCap', 'screen.png');
  if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || png.length < 1000)
    throw Error('Invalid screenshot');
  if (action !== 'screenshot') {
    fs.writeFileSync(path.join(dir, 'hilog.txt'), logs());
    run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', path.join(dir, 'screen.png')]);
    console.log('Smoke check complete. Inspect screen.png and layout.json before visual approval.');
  }
}
async function main() {
  process.umask(0o077);
  fs.mkdirSync(out, { recursive: true });
  if (action === 'doctor') return doctor();
  const locks = [];
  try {
    for (const lock of [
      path.join(out, 'workflow.lock'),
      path.join(os.homedir(), '.pressay-hdc-' + port + '.lock'),
    ]) {
      fs.mkdirSync(lock);
      locks.push(lock);
      fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    }
    if (action === 'build' || action === 'dev') build();
    if (action === 'build') return;
    if (action === 'stop') return run(emulator, ['-stop', vm]);
    if (['start', 'dev', 'install', 'test', 'debug'].includes(action)) await start();
    if (action === 'start') return;
    if (action === 'install' || action === 'dev') install();
    if (action === 'install') return;
    if (action === 'debug') {
      launch();
      return debug('attach');
    }
    if (action === 'detach') return debug('detach');
    if (action === 'logs') return console.log(logs());
    if (['test', 'dev'].includes(action)) {
      launch();
      await wait(4000);
    } else if (!['inspect', 'screenshot'].includes(action)) throw Error('Unknown action');
    capture();
  } finally {
    for (const lock of locks.reverse()) {
      fs.unlinkSync(path.join(lock, 'pid'));
      fs.rmdirSync(lock);
    }
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
