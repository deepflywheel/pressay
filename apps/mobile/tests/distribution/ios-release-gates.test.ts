import type * as ChildProcessModule from 'node:child_process';
import type * as AppleSigningKeychainModule from '../../../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs';
import type * as FileSystemModule from 'node:fs';
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const probes = vi.hoisted(() => ({
  spawn: vi.fn(),
  exec: vi.fn(),
  review: vi.fn(),
  signing: vi.fn(),
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcessModule>()),
  spawnSync: probes.spawn,
  execFileSync: probes.exec,
}));
vi.mock('../../scripts/store/ios-review/index.mjs', () => ({
  runIosReviewGate: probes.review,
  assertRejectedItems: vi.fn(),
  beginIosArchive: vi.fn(),
  completeIosArchive: vi.fn(),
}));
vi.mock('../../scripts/ensure-librime.mjs', () => ({ ensureLibrime: vi.fn() }));
vi.mock(
  '../../../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs',
  async (importOriginal) => ({
    ...(await importOriginal<typeof AppleSigningKeychainModule>()),
    ensureAppleSigningKeychain: probes.signing,
    requireAppleDistributionIdentity: () => ({
      identity: 'fixture',
      keychainPath: '/fixture/pressay/keychain',
    }),
  }),
);
const originalArgv = [...process.argv];

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('APPLE_APP_STORE_RELEASE_APPROVED', '1');
  probes.spawn.mockReset();
  probes.exec.mockReset();
  probes.review.mockReset();
  probes.signing.mockReset();
  probes.spawn.mockReturnValue({ status: 0, stdout: JSON.stringify({ processingState: 'VALID' }) });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  process.argv = [...originalArgv];
});

it('内部 TestFlight 也在任何构建和上传之前阻断条款失败', async () => {
  vi.stubEnv('APPLE_TESTFLIGHT_RELEASE_APPROVED', '1');
  probes.spawn.mockReturnValue({ status: 1 });

  await expect(import('../../scripts/store/publish-ios-testflight.mjs')).rejects.toThrow(
    /执行失败/u,
  );
  expect(probes.spawn).toHaveBeenCalledOnce();
  expect(probes.spawn.mock.calls[0][1].slice(0, 2)).toEqual([
    expect.stringMatching(/ios-review[\\/]index\.mjs$/u),
    'source',
  ]);
});

it.each(['testflight', 'submit-review'])(
  '直接运行 App Store Connect %s 不能绕过条款检查',
  async (command) => {
    process.argv[2] = command;
    vi.stubEnv(
      'PRESSAY_APP_STORE_REVIEW_FILE',
      fileURLToPath(new URL('./fixtures/app-store-review.json', import.meta.url)),
    );
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    probes.review.mockRejectedValue(new Error('条款不符合'));

    await expect(import('../../scripts/store/app-store-connect.mjs')).rejects.toThrow('条款不符合');
    expect(probes.review).toHaveBeenCalledWith(command === 'testflight' ? 'upload' : 'submit');
    expect(network).not.toHaveBeenCalled();
  },
);

it('直接运行 Archive 上传入口不能绕过条款检查，不触碰签名或 Xcode 上传', async () => {
  process.argv[2] = 'upload';
  probes.review.mockRejectedValue(new Error('条款不符合'));

  await expect(import('../../scripts/store/release-ios.mjs')).rejects.toThrow('条款不符合');
  expect(probes.review).toHaveBeenCalledWith('upload');
  expect(probes.exec.mock.calls.some((call) => ['security', 'xcodebuild'].includes(call[0]))).toBe(
    false,
  );
  expect(probes.signing).not.toHaveBeenCalled();
});

it('iOS 归档将产品内钥匙串交给 Xcode，描述文件经 App Store Connect 取得', async () => {
  process.argv[2] = 'archive';
  vi.doMock('../../../../scripts/toolchain/scripts/store-release/apple-credentials.mjs', () => ({
    resolveAppleApiCredentials: () => ({
      keyPath: '/fixture/key.p8',
      keyId: 'fixture',
      issuer: 'fixture',
    }),
  }));
  try {
    await import('../../scripts/store/release-ios.mjs');
    const call = probes.exec.mock.calls.find((call) => call[0] === 'xcodebuild');
    expect(call).toBeDefined();
    const args = call![1] as string[];
    const signing =
      await import('../../../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs');
    // Xcode 27's xcodebuild rejects the default command line user settings, and cannot accept the -DVTProvisioningProfileSearchPath parameter.
    expect(args.some((arg) => arg.startsWith('-DVT'))).toBe(false);
    expect(args).toContain('-allowProvisioningUpdates');
    expect(args[args.indexOf('-authenticationKeyPath') + 1]).toBe('/fixture/key.p8');
    expect(args).toContain(
      `OTHER_CODE_SIGN_FLAGS=--keychain ${JSON.stringify(signing.appleSigningKeychainPath)}`,
    );
    expect(args.some((arg) => arg.includes('TemporaryStateManager'))).toBe(false);
    const archive = args[args.indexOf('-archivePath') + 1];
    expect(archive).toMatch(/artifacts[\\/]mobile[\\/]ios[\\/]Pressay-/u);
    expect(archive).not.toContain('/products/products/');
  } finally {
    vi.doUnmock('../../../../scripts/toolchain/scripts/store-release/apple-credentials.mjs');
  }
});

it('iOS 导出上传沿用同一产品签名路径且不启用临时钥匙串管理', async () => {
  process.argv[2] = 'upload';
  const exportOptions = '/fixture/ExportOptions.plist';
  vi.stubEnv('DF_PRESSAY_IOS_EXPORT_OPTIONS', exportOptions);
  vi.doMock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof FileSystemModule>();
    return {
      ...actual,
      existsSync: (file: string) => file.endsWith('.xcarchive') || actual.existsSync(file),
    };
  });
  vi.doMock('../../../../scripts/toolchain/scripts/store-release/apple-credentials.mjs', () => ({
    resolveAppleApiCredentials: () => ({
      keyPath: '/fixture/key.p8',
      keyId: 'fixture',
      issuer: 'fixture',
    }),
  }));
  try {
    await import('../../scripts/store/release-ios.mjs');

    expect(probes.signing).toHaveBeenCalledOnce();
    const call = probes.exec.mock.calls.find((call) => call[0] === 'xcodebuild');

    expect(call).toBeDefined();
    const args = call![1] as string[];
    const signing =
      await import('../../../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs');

    expect(args).toContain('-exportArchive');
    expect(args[args.indexOf('-exportOptionsPlist') + 1]).toBe(exportOptions);
    expect(args.some((arg) => arg.startsWith('-DVT'))).toBe(false);
    expect(args).toContain(
      `OTHER_CODE_SIGN_FLAGS=--keychain ${JSON.stringify(signing.appleSigningKeychainPath)}`,
    );
    expect(args.some((arg) => arg.includes('TemporaryStateManager'))).toBe(false);
  } finally {
    vi.doUnmock('node:fs');
    vi.doUnmock('../../../../scripts/toolchain/scripts/store-release/apple-credentials.mjs');
  }
});

it('日常 iOS 验收和内部 TestFlight 不自动触发生命周期测试', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

  expect(pkg.scripts['test:ios:xctest']).toBe('node scripts/verification/test-ios-xctest.mjs');
  for (const removed of ['test:native:host', 'verify:host', 'verify:native'])
    expect(pkg.scripts[removed]).toBeUndefined();
  const testflight = readFileSync(
    new URL('../../scripts/store/publish-ios-testflight.mjs', import.meta.url),
    'utf8',
  );

  expect(testflight).not.toContain('ios-ticket-lifecycle');
});

it('原生验收链的本地脚本均有入口，且保留录音编解码行为测试', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const { mobileNativeChecks } = await import('../../scripts/verification/test-native.mjs');

  expect(pkg.scripts['test:native']).toBe('node scripts/verification/test-native.mjs');
  const nativeScripts = mobileNativeChecks(null);

  expect(nativeScripts).toContain('test:recording-codec');
  for (const name of nativeScripts) expect(pkg.scripts[name], name).toEqual(expect.any(String));

  expect(pkg.scripts['test:recording-codec']).toBe('node scripts/prepare-recording-codec.mjs test');
  const iosSemantics = readFileSync(
    new URL('../../scripts/verification/test-ios-semantics.mjs', import.meta.url),
    'utf8',
  );

  expect(iosSemantics).toContain(
    "['ipc', 'podfile', path.join(mobileRoot, 'tests/fixtures/pod-paths.rb')]",
  );
});

const iosAttestation = fileURLToPath(
  new URL('../../../../scripts/distribution/transaction/attestation.mjs', import.meta.url),
);

it('直接提审通过条款检查后仍须执行真实路径的 iOS 人工确认，失败不访问商店', async () => {
  process.argv[2] = 'submit-review';
  vi.stubEnv(
    'PRESSAY_APP_STORE_REVIEW_FILE',
    fileURLToPath(new URL('./fixtures/app-store-review.json', import.meta.url)),
  );
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  probes.review.mockResolvedValue({});
  probes.spawn.mockReturnValue({ status: 1 });
  await expect(import('../../scripts/store/app-store-connect.mjs')).rejects.toThrow(/attestation/u);
  expect(probes.review).toHaveBeenCalledWith('submit');
  expect(probes.spawn).toHaveBeenCalledExactlyOnceWith(
    process.execPath,
    [iosAttestation, 'check', '--platforms', 'ios'],
    { stdio: 'inherit' },
  );
  expect(network).not.toHaveBeenCalled();
});

it('内部 TestFlight 分发完成后只报告 iOS 待测用例，不进入正式提审', async () => {
  vi.stubEnv('APPLE_TESTFLIGHT_RELEASE_APPROVED', '1');
  await import('../../scripts/store/publish-ios-testflight.mjs');
  const calls = probes.spawn.mock.calls.map(([, args]) => args);
  expect(calls.at(-1)).toEqual([iosAttestation, 'check', '--platforms', 'ios', '--report']);
  expect(calls.filter(([script]) => script === iosAttestation)).toHaveLength(1);
  expect(calls.some((args) => args.includes('testflight'))).toBe(true);
  expect(calls.some((args) => args.includes('submit-review'))).toBe(false);
});
