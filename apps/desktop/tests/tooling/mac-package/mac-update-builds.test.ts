import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { runMacUpdateBuilds } from '../../../scripts/mac-package/mac-update-builds.mjs';

const fixture = `
const fs = require('node:fs'), path = require('node:path');
const [directory, lane, fail] = process.argv.slice(1);
fs.writeFileSync(path.join(directory, lane), String(process.pid));
const deadline = Date.now() + 3000;
const timer = setInterval(() => {
  if (Date.now() > deadline) process.exit(10);
  if (!fs.existsSync(path.join(directory, lane === 'old' ? 'new' : 'old'))) return;
  if (fail === 'yes') process.exit(lane === 'old' ? 7 : 0);
  if (fail === 'peer') return;
  clearInterval(timer);
  fs.writeFileSync(path.join(directory, lane + '-complete'), 'passed');
}, 10);
`;

it('两版真实子进程重叠执行，并保留各自输出', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-update-pair-'));
  try {
    await runMacUpdateBuilds(
      ['old', 'new'].map((lane) => ({
        phase: lane,
        command: process.execPath,
        args: ['-e', fixture, directory, lane, 'no'],
      })),
    );
    for (const lane of ['old', 'new'])
      expect(existsSync(path.join(directory, `${lane}-complete`))).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('一版失败取消另一版，等待退出后才返回失败', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-update-failure-'));
  try {
    await expect(
      runMacUpdateBuilds(
        ['old', 'new'].map((lane) => ({
          phase: lane,
          command: process.execPath,
          args: ['-e', fixture, directory, lane, lane === 'old' ? 'yes' : 'peer'],
        })),
      ),
    ).rejects.toThrow('exit=7');
    const peerPid = Number(readFileSync(path.join(directory, 'new'), 'utf8'));

    expect(() => process.kill(peerPid, 0)).toThrow();
    expect(existsSync(path.join(directory, 'new-complete'))).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('串行对照必须等旧版结束才启动新版', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-update-serial-'));
  const script = `const fs=require('node:fs');
    const [directory,lane]=process.argv.slice(1);
    if(lane==='new' && !fs.existsSync(directory+'/old-complete')) process.exit(9);
    fs.writeFileSync(directory+'/'+lane+'-complete','done');`;
  try {
    await runMacUpdateBuilds(
      ['old', 'new'].map((lane) => ({
        phase: lane,
        command: process.execPath,
        args: ['-e', script, directory, lane],
      })),
      { concurrency: 1 },
    );

    expect(existsSync(path.join(directory, 'new-complete'))).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('记录失败不能被并行结果汇总吞掉', async () => {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => {
    throw new Error('timing write failed');
  });
  try {
    await expect(
      runMacUpdateBuilds(
        ['old', 'new'].map((phase) => ({ phase, command: process.execPath, args: ['-e', ''] })),
      ),
    ).rejects.toThrow('timing write failed');
  } finally {
    write.mockRestore();
  }
});
