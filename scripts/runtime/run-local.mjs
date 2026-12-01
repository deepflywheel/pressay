import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { codeRoot, localEnvironment } from './local-environment.mjs';
const args = process.argv.slice(2);
const stripArgSeparator = args[0] === '--strip-arg-separator';
if (stripArgSeparator) args.shift();
let command = args.shift();
if (command === '--script') {
  const manifest = JSON.parse(fs.readFileSync(path.join(codeRoot, 'package.json'), 'utf8'));
  command = manifest.dfLocalScripts?.[args.shift()];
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
