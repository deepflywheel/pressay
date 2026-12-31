import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  spawnSync: spawn,
}));
vi.mock('../toolchain/scripts/verification.mjs', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  assertToolchain: vi.fn(),
  executeVerificationStep: (step: { gateId: string }) => ({
    status: spawn('gate', [step.gateId]).status === 0 ? 'passed' : 'failed',
    exitCode: 0,
  }),
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('APPLE_APP_STORE_RELEASE_APPROVED', '1');
  spawn.mockReset();
  spawn.mockReturnValue({ status: 0, stdout: JSON.stringify({ processingState: 'VALID' }) });
});
afterEach(() => vi.unstubAllEnvs());

it('正式 App Store 发布先核对完整条款再运行生命周期和真机门禁', async () => {
  await import('./publish-ios-app-store.mjs');
  const calls = spawn.mock.calls;

  expect(calls[0][1].slice(0, 2)).toEqual([
    expect.stringMatching(/ios-review\/index\.mjs$/u),
    'submit',
  ]);
  expect(calls.slice(1, 4).map((call) => call[1][0])).toEqual([
    'environment',
    'preflight',
    'ios-ticket-lifecycle',
  ]);
  expect(calls[4][1][0]).toMatch(/verify-ios-physical-device\.mjs$/u);
  expect(calls[5][1]).toEqual([
    fileURLToPath(new URL('./transaction/attestation.mjs', import.meta.url)),
    'check',
    '--platforms',
    'ios',
  ]);
  expect(calls[6][1][1]).toBe('sync');
  expect(calls.some((call) => call[1][0].endsWith('/release-ios.mjs'))).toBe(false);
  expect(calls.some((call) => call[1].includes('submit-review'))).toBe(true);
});

it('条款检查只有风险提示且退出成功时继续正式提审', async () => {
  spawn.mockReturnValue({
    status: 0,
    stdout: JSON.stringify({ processingState: 'VALID' }),
    stderr: '[iOS 风险提示] 2.5.4',
  });
  await import('./publish-ios-app-store.mjs');

  expect(spawn.mock.calls.some((call) => call[1].includes('submit-review'))).toBe(true);
});

it('条款门禁失败时停止正式发布，不构建、不上传、不提交审核', async () => {
  spawn.mockReturnValue({ status: 1 });

  await expect(import('./publish-ios-app-store.mjs')).rejects.toThrow(/执行失败/u);
  expect(spawn).toHaveBeenCalledOnce();
});

it('生命周期门禁失败时不继续真机检查或外部动作', async () => {
  spawn.mockImplementation((_node, [name]) => ({
    status: name === 'ios-ticket-lifecycle' ? 1 : 0,
  }));

  await expect(import('./publish-ios-app-store.mjs')).rejects.toThrow(/ios-ticket-lifecycle/u);
  expect(spawn).toHaveBeenCalledTimes(4);
});

it('产品提审入口只复用已验证的候选', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const publisher = readFileSync(new URL('./publish-ios-app-store.mjs', import.meta.url), 'utf8');

  expect(manifest.dfLocalScripts['publish:app-store']).toBe(
    'node scripts/distribution/publish-ios-app-store.mjs',
  );
  expect(publisher).toContain('APPLE_APP_STORE_RELEASE_APPROVED');
  expect(publisher).not.toContain('retarget-candidate');
  expect(publisher).not.toContain('rename-version');
});

it.each([
  { status: 1, signal: null },
  { status: null, signal: 'SIGTERM' },
  { status: null, error: new Error('spawn failed') },
])('人工确认进程失败或中断时禁止同步商店资料和提交审核（%j）', async (failure) => {
  spawn.mockImplementation((_node, [script]) =>
    script.endsWith('/attestation.mjs') ? failure : { status: 0 },
  );
  await expect(import('./publish-ios-app-store.mjs')).rejects.toThrow(/attestation|spawn failed/u);
  expect(spawn.mock.calls.some(([, [script]]) => script.endsWith('/app-store-connect.mjs'))).toBe(
    false,
  );
});
