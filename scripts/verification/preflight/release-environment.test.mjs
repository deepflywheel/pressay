import { expect, test } from 'vitest';
import { runPreflight } from '../../distribution/transaction/preflight.mjs';
import {
  assertWindowsHostAddress,
  authorizedHuorongException,
  judgeApprovedEnvironment,
  judgeWindowsReleaseEnvironment,
  localPortCheck,
  releaseEnvironmentChecks,
  windowsClipboardProofPowerShell,
  windowsHostChecks,
  windowsProcessProofPowerShell,
} from './release-environment.mjs';

const sshHost = (host) => ({
  kind: 'ssh',
  label: `SSH ${host}`,
  declaration: { kind: 'ssh', host, user: 'runner', port: 22 },
});

const fakeSession = ({
  processes = [],
  securityServices = [],
  clipboard = { openBy: null },
} = {}) => {
  const calls = [];
  return {
    calls,
    async assertInteractiveSession() {
      calls.push('interactive');
    },
    async run(script, options) {
      calls.push(options.interactive ? 'clipboard' : 'processes');
      return {
        stdout: options.interactive
          ? `DF_WINDOWS_CLIPBOARD:${JSON.stringify(clipboard)}`
          : `DF_WINDOWS_RELEASE_ENV:${JSON.stringify({ processes, securityServices })}`,
      };
    },
    async close() {
      calls.push('close');
    },
  };
};

test('执行机声明写死 IP 时直接失败，mDNS 名放行', () => {
  expect(() => assertWindowsHostAddress({ kind: 'ssh', host: '192.168.50.230' })).toThrow(
    /写死了 IP/u,
  );
  expect(() => assertWindowsHostAddress({ kind: 'ssh', host: 'fe80::1' })).toThrow(/写死了 IP/u);
  expect(() => assertWindowsHostAddress({ kind: 'ssh', host: 'winhost.local' })).not.toThrow();
  expect(() => assertWindowsHostAddress({ kind: 'parallels', host: '10.0.0.1' })).not.toThrow();
});

test('执行机上的 Claude、Docker Desktop、WSL/msrdc、第三方安全软件与被占用的剪贴板都逐项报出原因与修法', () => {
  const problems = judgeWindowsReleaseEnvironment({
    processes: [
      { name: 'claude', id: 11 },
      { name: 'claude', id: 21 },
      { name: 'Docker Desktop', id: 12 },
      { name: 'vmmemWSL', id: 13 },
      { name: 'msrdc', id: 14 },
      { name: 'HipsTray', id: 15 },
      { name: 'explorer', id: 16 },
    ],
    securityServices: ['sysdiag'],
    clipboard: { openBy: 'msrdc(14)' },
  });
  const text = problems.map((item) => `${item.problem} ${item.fix}`).join('\n');
  for (const expected of [
    'claude ×2',
    'Docker Desktop(12)',
    'vmmemWSL(13)',
    'msrdc(14)',
    'HipsTray(15)',
    'sysdiag',
    '剪贴板正被 msrdc(14)',
    'wsl --shutdown',
  ])
    expect(text).toContain(expected);
  expect(text).not.toContain('explorer');
  expect(problems.every((item) => item.fix)).toBe(true);
  expect(judgeWindowsReleaseEnvironment({ processes: [], clipboard: { openBy: null } })).toEqual(
    [],
  );
  expect(judgeWindowsReleaseEnvironment({ processes: [] })[0].problem).toMatch(/剪贴板状态/u);
});

test('执行机探针脚本：进程在 SSH 会话里列，剪贴板在交互会话里连续采样', () => {
  const processes = windowsProcessProofPowerShell();
  for (const name of ['claude', 'Docker Desktop', 'vmmemWSL', 'msrdc', 'HipsTray'])
    expect(processes).toContain(`'${name}'`);
  expect(processes).toContain('DF_WINDOWS_RELEASE_ENV:');
  const clipboard = windowsClipboardProofPowerShell();
  expect(clipboard).toContain('GetOpenClipboardWindow');
  expect(clipboard).toContain('DF_WINDOWS_CLIPBOARD:');
});

test('本机开发栈端口被占用时报出端口与占用进程，空闲时通过', async () => {
  const busy = localPortCheck({
    ports: [10040, 10041],
    inUse: async (port) => port === 10041,
    holder: () => 'node(4242)',
  });
  await expect(busy.run()).rejects.toThrow(/10041 ← node\(4242\)/u);
  await expect(busy.run()).rejects.not.toThrow(/10040/u);
  const free = localPortCheck({ ports: [10040], inUse: async () => false });
  await expect(free.run()).resolves.toBeUndefined();
});

test('执行机不可达时数秒内失败，不再打开会话等 SSH 重试', async () => {
  let opened = false;
  const checks = windowsHostChecks({
    resolve: async () => sshHost('winhost.local'),
    resolveName: async () => {
      throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    },
    open: async () => {
      opened = true;
      return fakeSession();
    },
  });
  const started = Date.now();
  const report = await runPreflight(checks);
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(opened).toBe(false);
  expect(report.failures.map((item) => item.problem)).toEqual([
    'winhost.local 无法解析：ENOTFOUND',
    '执行机不可达，未检查进程与剪贴板',
  ]);
});

test('执行机可达且干净时通过；有干扰进程时列出全部问题并关闭会话', async () => {
  const reachable = {
    resolve: async () => sshHost('winhost.local'),
    resolveName: async () => [
      { address: 'fe80::1', family: 6 },
      { address: '192.0.2.10', family: 4 },
    ],
    connect: async (address) => {
      if (address !== '192.0.2.10') throw new Error(`${address} 不应先于 IPv4 尝试`);
    },
  };
  const clean = fakeSession();
  expect(
    (await runPreflight(windowsHostChecks({ ...reachable, open: async () => clean }))).failures,
  ).toEqual([]);
  expect(clean.calls).toEqual(['interactive', 'processes', 'clipboard', 'close']);

  const dirty = fakeSession({ processes: [{ name: 'msrdc', id: 9 }] });
  const report = await runPreflight(windowsHostChecks({ ...reachable, open: async () => dirty }));
  expect(report.failures).toHaveLength(1);
  expect(report.failures[0].problem).toMatch(/msrdc\(9\).*wsl --shutdown/u);
  expect(dirty.calls.at(-1)).toBe('close');
});

test('只在发布范围含 Windows 时检查执行机，本机端口始终检查', () => {
  const names = (platforms) => releaseEnvironmentChecks(platforms).map((check) => check.name);
  expect(names(['macos'])).toEqual(['本机开发栈端口空闲']);
  expect(names(['windows'])).toHaveLength(3);
  expect(names(null)).toHaveLength(3);
});

test('本轮火绒运行例外必须精确匹配本机、产品、范围、计划和时限，换提交立即失效', () => {
  const head = 'a'.repeat(40);
  const plan = {
    id: 'aaaaaaaaaaaa-bbbbbbbbbbbb',
    head,
    version: '1.8.1',
    selection: 'windows,android',
  };
  const approval = {
    approved: true,
    rule: 'huorong-running',
    node: 'test',
    head,
    plan: plan.id,
    version: plan.version,
    approvedAt: '2026-12-25T02:39:22Z',
  };
  const identity = {
    platform: 'win32',
    host: 'test.local',
    node: 'test',
    head,
    platforms: 'android,windows',
    now: Date.parse(approval.approvedAt),
  };
  expect(authorizedHuorongException(plan, approval, identity)).toBe(true);
  for (const change of [
    { head: 'b'.repeat(40) },
    { node: 'other' },
    { host: 'other.local' },
    { platforms: 'windows' },
    { now: identity.now + 86400000 },
  ])
    expect(authorizedHuorongException(plan, approval, { ...identity, ...change })).toBe(false);
  for (const change of [{ plan: 'other' }, { approved: false }, { version: '1.8.2' }])
    expect(authorizedHuorongException(plan, { ...approval, ...change }, identity)).toBe(false);
});
test('火绒例外保留原始报告，仍拒绝其他防护程序、WSL 与剪贴板占用', () => {
  const proof = {
    processes: [
      { name: 'HipsTray', id: 1 },
      { name: '360Tray', id: 2 },
      { name: 'msrdc', id: 3 },
    ],
    securityServices: ['sysdiag'],
    clipboard: { openBy: 'busy' },
  };
  const log = [];
  const errors = judgeApprovedEnvironment(proof, true, (line) => log.push(line));
  expect(log.join('')).toContain('HipsTray');
  expect(errors).toHaveLength(3);
  for (const token of ['360Tray', 'msrdc', 'busy']) expect(JSON.stringify(errors)).toContain(token);
  expect(judgeApprovedEnvironment(proof, false)).toEqual(judgeWindowsReleaseEnvironment(proof));
});
