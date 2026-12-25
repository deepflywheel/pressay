#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const vitest = path.join(appRoot, 'node_modules', 'vitest', 'vitest.mjs');

function collect(config) {
  const result = spawnSync(process.execPath, [vitest, 'list', '--config', config], {
    cwd: appRoot,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`Vitest 收集失败（${config}）：\n${result.stdout}${result.stderr}`);
  }
  return new Set(
    result.stdout
      .split('\n')
      .map((line) => line.split(' > ', 1)[0]?.trim().replaceAll('\\', '/'))
      .filter((file) => file?.endsWith('.test.ts')),
  );
}

export function assertDesktopTestCollection(ordinary, host) {
  if (ordinary.size === 0) throw new Error('默认 Vitest 没有收集到任何测试文件');
  if (host.size === 0) throw new Error('Host Vitest 没有收集到任何测试文件');

  const hostInOrdinary = [...ordinary].filter((file) => file.startsWith('tests/host/'));
  const ordinaryInHost = [...host].filter((file) => !file.startsWith('tests/host/macos/'));
  if (hostInOrdinary.length > 0 || ordinaryInHost.length > 0) {
    throw new Error(
      [
        `默认配置误收 Host：${hostInOrdinary.join(', ') || '<无>'}`,
        `Host 配置误收默认测试：${ordinaryInHost.join(', ') || '<无>'}`,
      ].join('\n'),
    );
  }

  if (!ordinary.has('tests/guards/host-neutral.test.ts')) {
    throw new Error('默认配置没有收集宿主中立边界守卫');
  }
  if (!host.has('tests/host/macos/helper-contract.host.test.ts')) {
    throw new Error('Host 配置没有收集真实 helper 契约');
  }

  console.log(
    `[pressay] Vitest 收集边界通过：默认 ${ordinary.size} 文件，Host ${host.size} 文件。`,
  );
}

if (import.meta.main) {
  const canReuse =
    process.argv.includes('--if-needed') &&
    process.env.DF_PRESSAY_DESKTOP_COLLECTION_PREPARED === '1';
  if (canReuse) console.log('[pressay] 复用产品预检的桌面测试收集结果。');
  else assertDesktopTestCollection(collect('vitest.config.ts'), collect('vitest.host.config.ts'));
}
