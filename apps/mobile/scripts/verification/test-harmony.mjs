import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

const mobile = path.resolve(import.meta.dirname, '../..');
const harmony = path.join(mobile, 'harmony');
const native = Boolean(process.env.DEVECO_SDK_HOME);
const output = native
  ? path.join(harmony, 'entry/src/main/resources/rawfile')
  : path.resolve(mobile, '../../artifacts/mobile/harmony');
const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });

mkdirSync(output, { recursive: true });
for (const [entry, name] of [
  ['index.js', 'bundle.harmony.js'],
  ['index.keyboard.js', 'keyboard.harmony.js'],
]) {
  const file = path.join(output, name);
  rmSync(file, { force: true });
  run(
    'pnpm',
    [
      'exec',
      'react-native',
      'bundle-harmony',
      '--dev',
      'false',
      '--config',
      'metro.harmony.config.js',
      '--entry-file',
      entry,
      '--bundle-output',
      file,
      '--assets-dest',
      path.join(output, 'assets'),
    ],
    mobile,
  );
  // Some versions of the Harmony CLI log Metro errors without a nonzero exit.
  if (!existsSync(file) || !statSync(file).size)
    throw new Error('Missing HarmonyOS bundle for ' + entry);
}

if (native) {
  run('ohpm', ['install', '--all'], harmony);
  run(
    'hvigorw',
    [
      '--mode',
      'module',
      '-p',
      'module=entry@default',
      '-p',
      'product=default',
      '-p',
      'buildMode=debug',
      'assembleHap',
      '--no-daemon',
    ],
    harmony,
  );
  // Check the packaged target, including any profile overrides. AppGallery rejects "default".
  const info = JSON.parse(
    readFileSync(path.join(harmony, 'entry/build/default/outputs/default/pack.info'), 'utf8'),
  );
  const entry = info.packages.find((item) => item.moduleType === 'entry');
  if (entry?.deviceType?.length !== 1 || entry.deviceType[0] !== 'phone')
    throw new Error('The HarmonyOS entry HAP must explicitly target phone');
} else {
  console.log(
    '[harmony] Both JS bundles built. Native HAP not executed: DEVECO_SDK_HOME is unset.',
  );
}
