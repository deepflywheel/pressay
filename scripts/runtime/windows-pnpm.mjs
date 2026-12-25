import { existsSync } from 'node:fs';
import path from 'node:path';

// Windows 不把发布参数拼入 shell。优先沿用当前 pnpm，其次查找 npm 安装的入口。
export function windowsPnpm(args) {
  const inherited = process.env.npm_execpath;
  if (
    inherited &&
    path.isAbsolute(inherited) &&
    /^pnpm\.c?js$/iu.test(path.basename(inherited)) &&
    existsSync(inherited)
  )
    return [process.execPath, [inherited, ...args]];
  for (const dir of (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter((item) => path.isAbsolute(item))) {
    const cli = path.join(dir, 'node_modules/pnpm/bin/pnpm.cjs');
    if (existsSync(cli)) return [process.execPath, [cli, ...args]];
    const exe = path.join(dir, 'pnpm.exe');
    if (existsSync(exe)) return [exe, args];
  }
  throw new Error('请通过 pnpm 启动发布，或安装可直接调用的 pnpm');
}
