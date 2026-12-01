import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function prepareDevMacLauncher(directory) {
  const source = fileURLToPath(new URL('./dev-mac-launcher.c', import.meta.url));
  const digest = createHash('sha256')
    .update(readFileSync(source))
    .update(process.arch)
    .digest('hex')
    .slice(0, 16);
  const output = path.join(directory, `dev-launcher-${digest}`);
  if (existsSync(output)) return output;
  mkdirSync(directory, { recursive: true });
  const temporary = `${output}.${process.pid}`;
  try {
    execFileSync('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', source, '-o', temporary], {
      stdio: 'inherit',
    });
    renameSync(temporary, output);
  } finally {
    rmSync(temporary, { force: true });
  }
  return output;
}
