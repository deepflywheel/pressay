import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { codeRoot, localEnvironment } from './local-environment.mjs';
import { preflightDevScript } from '../development/dev-host/index.mjs';
const args = process.argv.slice(2);
const stripArgSeparator = args[0] === '--strip-arg-separator';
if (stripArgSeparator) args.shift();
let command = args.shift();
if (command === '--script') {
  const script = args.shift();
  const manifest = JSON.parse(fs.readFileSync(path.join(codeRoot, 'package.json'), 'utf8'));
  command = manifest.dfLocalScripts?.[script];
  // Host checks for this machine's OS (toolchain, Docker, reserved ports...), before anything starts.
  if (!(await preflightDevScript(script))) process.exit(1);
  // A local override could reintroduce an AWS profile or session token after SOPS injection.
  if (
    !process.env.DF_PRESSAY_PRIVATE_ROOT &&
    ['dev', 'dev:stream', 'dev:server'].includes(script)
  ) {
    try {
      process.loadEnvFile(path.join(codeRoot, '.env.local'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
if (typeof command !== 'string' || !command) throw new Error('缺少产品命令');
if (stripArgSeparator && args[0] === '--') args.shift();
const quote =
  process.platform === 'win32'
    ? (value) => '"' + value.replaceAll('"', '\\"') + '"'
    : (value) => "'" + value.replaceAll("'", "'\\''") + "'";
command += args.map((value) => ' ' + quote(value)).join('');
const child = spawn(command, { shell: true, stdio: 'inherit', env: localEnvironment() });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
