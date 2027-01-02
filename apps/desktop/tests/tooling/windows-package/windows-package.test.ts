import { expectSourceToContain } from '../../../../../tests/support/source-matching';
import {
  existsSync,
  readdirSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';
import {
  assertProbeBusyAcknowledgement,
  assertProbeBusyPaste,
  assertProbeTargetReady,
  probeBusyTrace,
  protocolSubject,
} from '../../native/protocol/windows-helper-protocol.mjs';

import { signWithRetry } from '../../../scripts/windows-package/sign-windows.mjs';
import {
  assessWindowsSignature,
  MICROSOFT_REDISTRIBUTABLE_SIGNER,
} from '../../../scripts/windows-package/verify-windows-signatures.mjs';
import {
  windowsBuilderEnvironment,
  withoutWindowsAppsAliases,
} from '../../../scripts/windows-package/windows-native-steps.mjs';
import { windowsTestPreparationArguments } from '../../../scripts/windows-package/windows-package-provenance.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('Windows 分发包', () => {
  it('pressay-rf-2026-11-05-clipboard：Windows 门禁必须先运行真实剪贴板恢复矩阵，再由独立 STA 监护探针', () => {
    const runner = readFileSync(
      path.join(appRoot, 'scripts/verification/run-windows-helper-probe.mjs'),
      'utf8',
    );
    const supervisor = readFileSync(
      path.join(appRoot, 'scripts/verification/windows-helper-supervisor.ps1'),
      'utf8',
    );

    expect(runner).toContain('windows-clipboard-guard.ps1');
    expect(runner).toContain('tests/host/windows/clipboard-guard.test.ps1');
    expect(runner).toContain('windows-helper-supervisor.ps1');
    expect(runner).toContain('-NonInteractive -STA');
    expect(supervisor).toContain('tests\\host\\windows\\clipboard-guard.test.ps1');
    expect(supervisor.match(/Invoke-ClipboardGuardedProcess/g)).toHaveLength(2);
    expect(supervisor).toContain('if ($testCode -ne 0)');
    expect(supervisor.indexOf('tests\\host\\windows\\clipboard-guard.test.ps1')).toBeLessThan(
      supervisor.indexOf('scripts\\verification\\windows-helper-probe.mjs'),
    );
  });
  // The pre-check for release is performed with a Windows-host lock. At this time, the child process inherits the lock, not a bare call. The bare call is covered by the default access control that only holds a worktree lock.
  const windowsHostLockInherited = (() => {
    if (process.platform !== 'darwin') return false;
    const listed = spawnSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' });
    if (listed.status !== 0) return false;
    const processes = new Map(
      listed.stdout.split('\n').flatMap((line) => {
        const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
        return match
          ? [[Number(match[1]), { parent: Number(match[2]), command: match[3] ?? '' }] as const]
          : [];
      }),
    );
    for (let pid = process.ppid, hops = 0; pid > 1 && hops < 64; hops += 1) {
      const ancestor = processes.get(pid);
      if (!ancestor) return false;
      if (
        ancestor.command.startsWith('/usr/bin/lockf -k ') &&
        ancestor.command.includes('deepflywheel-pressay-global-windows-host.lock ')
      )
        return true;
      pid = ancestor.parent;
    }
    return false;
  })();
  it.skipIf(process.platform !== 'darwin' || windowsHostLockInherited)(
    '裸调用跨机 helper 编译在进入 Windows 通道前拒绝',
    () => {
      const result = spawnSync(
        process.execPath,
        [path.join(appRoot, 'scripts/native-build/build-native-helper.mjs'), '--windows'],
        { cwd: appRoot, encoding: 'utf8', timeout: 30_000 },
      );

      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('缺少资源锁');
    },
    45_000,
  );

  it('真实写入前必须确认测试进程焦点与忙目标握手，不把其他窗口或未阻塞状态当作就绪', () => {
    const context = { appPid: 42, focusTargetId: '42:1.2.3' };

    expect(assertProbeTargetReady(context, 42)).toBe(context.focusTargetId);
    for (const invalid of [
      null,
      {},
      { ...context, appPid: 43 },
      { ...context, focusTargetId: '43:1' },
    ]) {
      expect(() => assertProbeTargetReady(invalid, 42)).toThrow('测试目标尚未取得');
    }
    const ack = { pid: 42, entered: true, active: true, focused: true };

    expect(() => assertProbeBusyAcknowledgement(ack, 42)).not.toThrow();
    for (const invalid of [
      null,
      {},
      { ...ack, pid: 43 },
      { ...ack, entered: false },
      { ...ack, active: false },
      { ...ack, focused: false },
    ]) {
      expect(() => assertProbeBusyAcknowledgement(invalid, 42)).toThrow('忙目标尚未');
    }
  });
  it('忙目标必须在阻塞时收键并在恢复后读取，拒绝没有真正经过忙碌的迟到粘贴', () => {
    const trace = {
      pid: 42,
      resumed: true,
      elapsedMs: 2000,
      readCompletedMs: 2050,
      keys: [{ key: 'V', control: true, queuedMs: 100, elapsedMs: 2030 }],
    };

    expect(() => assertProbeBusyPaste(trace, 42)).not.toThrow();
    for (const invalid of [
      null,
      { ...trace, pid: 43 },
      { ...trace, resumed: false },
      { ...trace, readCompletedMs: 1900 },
      { ...trace, keys: [] },
      { ...trace, keys: [{ ...trace.keys[0], queuedMs: 2100 }] },
      { ...trace, keys: [{ ...trace.keys[0], queuedMs: Infinity }] },
    ]) {
      expect(() => assertProbeBusyPaste(invalid, 42)).toThrow('忙目标没有证明');
    }
  });
  it('仅历史来源只读校验可指定 HEAD，准备与真实验收始终使用当前候选', () => {
    const current = 'b'.repeat(40),
      source = 'a'.repeat(40);

    expect(windowsTestPreparationArguments([], current)).toEqual({ phase: 'all', head: current });
    for (const phase of ['prepare', 'check', 'verify']) {
      expect(windowsTestPreparationArguments(['--phase', phase], current)).toEqual({
        phase,
        head: current,
      });
    }

    expect(
      windowsTestPreparationArguments(['--phase', 'check', '--head', source], current),
    ).toEqual({ phase: 'check', head: source });
    for (const phase of ['prepare', 'verify', 'all']) {
      expect(() =>
        windowsTestPreparationArguments(['--phase', phase, '--head', source], current),
      ).toThrow('仅只读 check');
    }
    for (const head of ['short', '--draft', '', '../outside']) {
      expect(() =>
        windowsTestPreparationArguments(['--phase', 'check', '--head', head], current),
      ).toThrow('完整 HEAD');
    }
  });
  it('忙目标诊断只保留本轮窗口的有限元数据，剔除正文与任意 JSON 字段', () => {
    const key = {
      key: 'V',
      control: true,
      alt: false,
      shift: false,
      resumed: true,
      elapsedMs: 2010,
      queuedMs: 100,
    };
    const trace = {
      pid: 42,
      entered: true,
      active: true,
      focused: true,
      resumed: true,
      elapsedMs: 2000,
      readCompletedMs: 2020,
      text: 'private-content',
      keys: [{ ...key, text: 'private-content' }, ...Array(20).fill(key)],
    };
    const result = probeBusyTrace(trace, 42);
    if (!result.available) throw new Error('本轮测试窗口应有诊断');

    expect(result).toMatchObject({
      available: true,
      pid: 42,
      elapsedMs: 2000,
      readCompletedMs: 2020,
    });
    expect(result.keys).toHaveLength(16);
    expect(result.keys[0]).toEqual(key);
    expect(JSON.stringify(result)).not.toContain('private-content');
    expect(probeBusyTrace(trace, 43)).toEqual({ available: false });
    expect(probeBusyTrace(null, 42)).toEqual({ available: false });
    expect(
      probeBusyTrace(
        { ...trace, elapsedMs: Infinity, resumed: 'private-content', keys: [{ key: 'password' }] },
        42,
      ),
    ).toMatchObject({ elapsedMs: null, resumed: null, keys: [{ key: null }] });
  });
  it('固定为 x64/ARM64 Universal NSIS、版本化文件名与架构对应 helper', () => {
    const config = readFileSync(path.join(appRoot, 'electron-builder.yml'), 'utf8');
    const manifest = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    expect(config).toContain('target: nsis');
    expect(config).toContain('arch: [x64, arm64]');
    expect(config).toContain('Pressay-${version}-windows.${ext}');
    expect(config).not.toContain('Pressay-${version}-windows-${arch}.${ext}');
    expect(config).toContain('native/windows-helper/win-${arch}/pressay-windows-helper.exe');
    expect(config).toContain('buildUniversalInstaller: true');
    expect(config).toContain('compression: store');
    expect(config).toContain('include: build-resources/installer.nsh');
    expect(config).toContain('url: https://pressay.ai/releases/desktop/windows');
    // Host-only orchestration: Building, signing, and verification all occur on the execution machine itself.
    expect(manifest.scripts['package:win']).toBe(
      'pnpm run version:verify && pnpm run locales:release && node ./scripts/windows-package/package-windows.mjs',
    );
    // The signature preflight can only be executed by the executor after precise output cleanup;
    // The outer layer runs once first, leaving old installer/manifest false evidence in case of credential failures.
    expect(manifest.scripts['package:win']).not.toContain(
      'node ./scripts/windows-package/windows-signing-preflight.mjs',
    );
  });

  it('卸载回收运行期注册表写入：协议键与登录项', () => {
    const installer = readFileSync(path.join(appRoot, 'build-resources/installer.nsh'), 'utf8');

    expect(installer).toContain('DeleteRegKey HKCU "Software\\Classes\\pressay"');
    // The default name of the Run value for app.setLoginItemSettings is AppUserModelID.
    // When the main process starts, setAppUserModelId(profile.identifier) is performed, and for the official version, it is appId.
    expect(installer).toContain(
      'DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "ai.pressay.desktop"',
    );
    expect(installer).toContain(
      'DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run" "ai.pressay.desktop"',
    );
  });

  it('Universal NSIS 固定使用安装器可解码的内嵌归档过滤器', () => {
    const source = readFileSync(
      path.join(appRoot, 'scripts/windows-package/windows-release-build.mjs'),
      'utf8',
    );
    const steps = readFileSync(
      path.join(appRoot, 'scripts/windows-package/windows-native-steps.mjs'),
      'utf8',
    );

    expect(source).toContain("'--config',\n    'electron-builder.yml'");
    expect(source).toContain("'--win'");
    expect(source).toContain("'--x64'");
    expect(source).toContain("'--arm64'");
    expect(source).toContain('env: windowsBuilderEnvironment(process.env)');
    expect(steps).toContain("ELECTRON_BUILDER_7Z_FILTER: 'BCJ'");
    expect(windowsBuilderEnvironment({ PATH: 'C:\\Windows' }).ELECTRON_BUILDER_7Z_FILTER).toBe(
      'BCJ',
    );
  });

  it('正式安装器在执行机本机构建与签名，宿主只同步 HEAD、跑探针并取回', () => {
    const hostSource = readFileSync(
      path.join(appRoot, 'scripts/windows-package/package-windows.mjs'),
      'utf8',
    );
    const releaseSource = readFileSync(
      path.join(appRoot, 'scripts/windows-package/windows-release-build.mjs'),
      'utf8',
    );
    const publishSource = readFileSync(
      path.resolve(appRoot, '../../scripts/distribution/publish-release.mjs'),
      'utf8',
    );

    // 1.0.1 Incident: The electron-builder on the host cannot obtain the execution machine certificate store, resulting in the first PE being unable to sign.
    expect(hostSource).toContain('assertWindowsCoordinator();');
    expect(hostSource).not.toContain('electron-builder');
    expect(hostSource).toContain('syncWindowsBuildCheckout(session, {');
    expect(hostSource).toContain(
      "'scripts/runtime/product-command.mjs', 'install', '--skip-test-machine-prep'",
    );
    expect(hostSource).toContain('apps/desktop/scripts/windows-package/windows-release-build.mjs');
    expect(hostSource).toContain('testSigning: false,');
    expect(hostSource).toContain('writeWindowsReleaseReceipt({ head, manifest: built.manifest })');
    expect(hostSource).toContain('assertWindowsReleaseReceipt({ head })');

    expect(releaseSource).toContain("process.platform !== 'win32'");
    // Node 24 runs electron-builder.cmd without a shell, resulting in an EINVAL error. It should be run through the CLI.
    expect(releaseSource).toContain('resolveWindowsBuilderNode(),\n  [\n    electronBuilderCli,');
    expect(releaseSource).not.toContain('electron-builder.cmd');
    expect(releaseSource).toContain('buildWindowsSources()');
    expect(releaseSource).toContain(
      "step('Authenticode 验签', ['scripts/windows-package/verify-windows-signatures.mjs'])",
    );
    expect(releaseSource).toContain("assertCurrentWindowsPackage('production')");
    // Release transactions only acknowledge the retrievals of candidate HEADs determined by the executor, and do not re-calculate the source summary on the host.
    expectSourceToContain(publishSource, 'assertWindowsReleaseReceipt({head})');
    expect(publishSource).not.toContain('assertCurrentWindowsPackage');
  });

  it('执行机构建进程去掉 WindowsApps 执行别名，其余 PATH 原样保留', () => {
    // The execution alias of the shop version of pwsh is suspended in non-interactive sessions. The certificate enumeration of electron-builder failed, resulting in cscInfo being empty.
    const original = [
      'C:\\Program Files\\nodejs',
      'C:\\Users\\Omniverse\\AppData\\Local\\Microsoft\\WindowsApps',
      'C:\\Users\\Omniverse\\AppData\\Local\\Microsoft\\WindowsApps\\',
      'C:\\Program Files\\PowerShell\\7',
      '',
      'C:\\Windows\\System32',
    ].join(';');

    expect(withoutWindowsAppsAliases(original)).toBe(
      'C:\\Program Files\\nodejs;C:\\Program Files\\PowerShell\\7;C:\\Windows\\System32',
    );
    // The environment variable name on Windows is Path; keep the original key name and do not create a separate PATH so that the child process sees two versions.
    const environment = windowsBuilderEnvironment({ Path: original, CI: '1' });

    expect(environment['Path']).toBe(withoutWindowsAppsAliases(original));
    expect(environment).not.toHaveProperty('PATH');
    expect(environment['CI']).toBe('1');
  });

  it('离线安装器在执行机本机构建与签名，宿主只同步 HEAD、持有证书并跑探针', () => {
    const hostSource = readFileSync(
      path.join(appRoot, '../../scripts/distribution/packaging/package-windows-test.mjs'),
      'utf8',
    );
    const nativeSource = readFileSync(
      path.join(appRoot, 'scripts/windows-package/windows-native-build.mjs'),
      'utf8',
    );
    const signSource = readFileSync(
      path.join(appRoot, 'scripts/windows-package/sign-windows-test.mjs'),
      'utf8',
    );
    const manifest = JSON.parse(readFileSync(path.join(appRoot, '../../package.json'), 'utf8')) as {
      dfLocalScripts: Record<string, string>;
    };

    // Host no longer packs for Windows: Does not use electron-builder, does not install payloads on the host.
    expect(hostSource).not.toContain('electron-builder/out/cli/cli.js');
    expect(hostSource).not.toContain("'/usr/bin/ditto'");
    expect(hostSource).toContain('syncWindowsBuildCheckout(session, {');
    expect(hostSource).toContain(
      "'scripts/runtime/product-command.mjs', 'install', '--skip-test-machine-prep'",
    );
    expect(hostSource).toContain('apps/desktop/scripts/windows-package/windows-native-build.mjs');
    expect(hostSource).toContain('hostFiles: Object.fromEntries');
    expect(hostSource).toContain("phase === 'all' || phase === 'prepare'");
    expect(hostSource).toContain("phase !== 'check'");
    expect(hostSource).toContain('prepared.head !== expectedHead');
    expect(hostSource).not.toContain('scripts/agent-delivery/pressay-preflight.mjs');
    expect(hostSource).toContain('-DeleteKey');
    expect(hostSource).toContain('sentinel = await prepareLegacySubjectSentinel()');
    expect(hostSource).toContain('await assertCertificateExists(sentinel)');
    expect(hostSource).toContain('prepareCertificate(certificateIdentity)');
    expect(manifest.dfLocalScripts['package:win:offline-test']).toBe(
      'pnpm --filter @pressay/desktop run version:verify && node scripts/distribution/packaging/package-windows-test.mjs',
    );

    expectSourceToContain(nativeSource, "process.platform !== 'win32'");
    expectSourceToContain(nativeSource, 'buildWindowsSources();');
    expectSourceToContain(nativeSource, '...windowsBuilderEnvironment(process.env)');
    expectSourceToContain(nativeSource, "assertCurrentWindowsPackage('offline-test')");
    expectSourceToContain(
      nativeSource,
      "'tar.exe', ['-a', '-c', '-f', windowsTestX64PayloadArchive",
    );
    // Native Signing: Directly calls the native signtool on Windows, eliminating the need for individual PE round-trips to the host.
    expect(signSource).toContain("process.platform === 'win32'");
    expect(signSource).toContain('resolveLocalSignTool(packager)');
    // Execution engine only supports desktop dependencies: macOS hooks in shared configurations must not use statically imported official Sharp or Apple keychain.
    const beforePack = readFileSync(
      path.join(appRoot, 'scripts/mac-package/before-pack-macos.mjs'),
      'utf8',
    );

    expect(beforePack).not.toMatch(/^import\s/mu);
  });

  it('当前源码 Universal NSIS 同次产出的 x64 Electron payload 必须在客机真实启动', () => {
    const packageSource = readFileSync(
      path.join(appRoot, 'scripts/windows-package/windows-native-build.mjs'),
      'utf8',
    );
    const provenanceSource = readFileSync(
      path.join(appRoot, 'scripts/windows-package/windows-package-provenance.mjs'),
      'utf8',
    );
    const probeSource = readFileSync(
      path.join(appRoot, 'scripts/windows-package/run-windows-package-probe.mjs'),
      'utf8',
    );
    const testConfig = readFileSync(
      path.join(appRoot, 'electron-builder.windows-test.mjs'),
      'utf8',
    );

    expect(packageSource).toContain("'-C', windowsTestPackageRoot, 'win-unpacked'");
    expect(packageSource).toContain(
      'buildWindowsCandidate(packageVersion, windowsTestPackageRoot)',
    );
    expect(packageSource).toContain(
      'buildWindowsCandidate(windowsTestUpdateVersion, windowsTestUpdateRoot)',
    );
    expect(testConfig).toContain('PRESSAY_WINDOWS_TEST_VERSION');
    expect(testConfig).toContain('PRESSAY_WINDOWS_TEST_OUTPUT');
    expect(testConfig).toContain('config.extraMetadata');
    expect(provenanceSource).toContain('x64PayloadSha256');
    expect(provenanceSource).toContain('updateInstallerSha256');
    expect(provenanceSource).toContain('updateMetadataSha256');
    expect(provenanceSource).toContain('updateBlockmapSha256');
    expect(provenanceSource).toContain('Windows x64 payload 已被替换或篡改');
    expect(probeSource).toContain('if ((Get-PEMachine $x64App) -ne 0x8664)');
    expect(probeSource).toContain('Start-Process -FilePath $x64App');
    expect(probeSource).toContain("Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:x64-payload-ok'");
    expect(probeSource).toContain(
      "Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:update-feed-verified'",
    );
    expect(probeSource).toContain('downloaded_update_installer_feed_sha512_mismatch');
    expect(probeSource).toContain("@('/S', '--updated', '--force-run')");
    expect(probeSource.match(/WaitForExit\(120000\)/gu)).toHaveLength(2);
    expect(probeSource).toContain("Write-Stage 'PRESSAY_WINDOWS_PACKAGE_STAGE:update-restarted'");
    // The pre-release version of ProductVersion is represented as four numbers, with both the new and old candidates having the same number; only the FileVersion string contains a complete SemVer.
    expect(probeSource).toContain('.VersionInfo.FileVersion.Trim()');
    expect(probeSource).not.toContain('VersionInfo.ProductVersion');
    // A ownership script generator that converts timeout recovery into directly testable behaviors.
    // It is confirmed that the real entrance consumes it, and PID/Recovery/Prohibition Glob is exhausted in dedicated tests.
    expect(probeSource).toContain(
      'windowsPackageTimeoutRecoveryScript({ probeId, pid: pid ?? null })',
    );
    expect(probeSource).toContain('session.powershellFile(staging.guestPath(probeScriptName), {');
    expect(probeSource).toContain('interactive: true,');
    expect(probeSource).toContain('timeoutMs: 480_000,');
    expect(probeSource).toContain('readGuestProgress(session, probeId)');
    expect(probeSource).toContain('test_signature_invalid:$($Path):$(');
    expect(probeSource).not.toContain('$Path:$(');
    expect(probeSource).toContain('guest_precondition_contains_pressay_installation');
    // When there is already a per-machine installation on the execution machine, NSIS will upgrade it locally. The access control system must reject the current installation instead of overwriting the user's official installation.
    // The explicit per-user installation is performed for the first time. Uninstallation entries are matched according to the "Pressay <version>" actually written in the electron-builder.
    expect(probeSource).toContain('guest_precondition_contains_per_machine_pressay_installation');
    expect(probeSource).toContain("@('/S', '/currentuser')");
    expect(probeSource).toContain("DisplayName -match '^Pressay( [0-9]|$)'");
    expect(probeSource).toContain('HKEY_LOCAL_MACHINE\\Software\\WOW6432Node');
    expect(probeSource).not.toContain("DisplayName -eq 'Pressay'");
    expect(probeSource).toContain('uninstall_registry_residue');
    expect(probeSource).toContain("'uninstall protocol cleanup'");
    expect(probeSource).toContain('$productDataMoved');
    expect(probeSource).toContain('$protocolBackedUp');
  });

  it('缺少可信签名时拒绝打包，并覆盖全部 PE', () => {
    const config = readFileSync(path.join(appRoot, 'electron-builder.yml'), 'utf8');
    const manifest = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    expect(config).toContain('forceCodeSigning: true');
    expect(config).toContain(
      'certificateSubjectName: Beijing Deep Flywheel Technology Development Co., Ltd.',
    );
    expect(config).toContain('signingHashAlgorithms: [sha256]');
    expect(config).toContain('rfc3161TimeStampServer: http://time.certum.pl');
    expect(config).toMatch(/signExts:\s+[\s\S]*- \.exe\s+[\s\S]*- \.dll/);
    expect(config).toContain('sign: scripts/windows-package/sign-windows.mjs');
    expect(manifest.scripts['package:win']).toContain('package-windows.mjs');
    expect(
      readFileSync(path.join(appRoot, 'scripts/windows-package/windows-release-build.mjs'), 'utf8'),
    ).toContain("'scripts/windows-package/verify-windows-signatures.mjs'");
  });

  it('Windows 打包先锁定当前 SimplySign 会话中的唯一 RSA 证书', () => {
    const packageSource = readFileSync(
      path.join(appRoot, 'scripts/windows-package/windows-release-build.mjs'),
      'utf8',
    );
    const preflightSource = readFileSync(
      path.join(appRoot, 'scripts/windows-package/windows-signing-preflight.mjs'),
      'utf8',
    );

    expectSourceToContain(packageSource, 'await prepareSignedWindowsPackageBuild({');
    expectSourceToContain(packageSource, '}, resolveWindowsSigningCertificate);');
    expectSourceToContain(
      packageSource,
      '--config.win.signtoolOptions.certificateSha1=${certificate.thumbprint}',
    );
    expect(preflightSource).toContain('Cert:\\\\CurrentUser\\\\My -CodeSigningCert');
    expect(preflightSource).toContain('SimplySignDesktop');
    expect(preflightSource).toContain('hasPrivateKey');
    expect(preflightSource).toContain('/RSA/i');
    // The private key probe must be located in the process architecture supported by the provider: the x86 PowerShell constants are held by the windows-host channel.
    expect(preflightSource).toContain('POWERSHELL_X86_EXECUTABLE');
    expect(
      readFileSync(
        path.resolve(appRoot, '../../scripts/toolchain/scripts/windows-host/powershell.mjs'),
        'utf8',
      ),
    ).toContain("'C:\\\\Windows\\\\SysWOW64\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe'");
    expect(preflightSource).toContain("process.arch === 'arm64'");
    expect(preflightSource).not.toContain('@deepflywheel.com');
  });

  it('正式产物在执行机本机用 Windows 原生信任库逐个验签', () => {
    const source = readFileSync(
      path.join(appRoot, 'scripts/windows-package/verify-windows-signatures.mjs'),
      'utf8',
    );

    expect(source).toContain('Get-AuthenticodeSignature');
    expect(source).toContain("process.platform !== 'win32'");
    expect(source).not.toContain('openWindowsHost(');
    expect(source).not.toContain('osslsigncode');
    expect(source).toContain("['verify', '/pa', binary]");
    expect(source).toContain('resolveLocalSignTool()');
  });

  it('签名判定：微软再分发组件必须带有效内嵌签名，其余 PE 必须是公司 RSA 内嵌签名且带时间戳', () => {
    const company = {
      Status: 'Valid',
      SignatureType: 'Authenticode',
      Subject:
        'CN=Beijing Deep Flywheel Technology Development Co., Ltd., O=Beijing Deep Flywheel Technology Development Co., Ltd.',
      PublicKeyOid: '1.2.840.113549.1.1.1',
      HasTimestamp: true,
    };
    const neverEmbedded = () => {
      throw new Error('只有微软组件才核对内嵌签名');
    };

    expect(assessWindowsSignature('Pressay.exe', company, neverEmbedded)).toBe(company.Subject);

    // 1.0.1 Incident: The executor misjudged Microsoft components based on the system Catalog (SignatureType=Catalog), as the old logic misjudged them as failed.
    const catalog = {
      ...company,
      SignatureType: 'Catalog',
      Subject: 'CN=Microsoft Windows, O=Microsoft Corporation, L=Redmond',
      HasTimestamp: false,
    };

    expect(assessWindowsSignature('d3dcompiler_47.dll', catalog, () => true)).toBe(
      MICROSOFT_REDISTRIBUTABLE_SIGNER,
    );
    // Distribution to other machines requires an embedded signature: It will fail if the Catalog hits but the embedded signature does not hold.
    expect(() => assessWindowsSignature('dxil.dll', catalog, () => false)).toThrow(
      '内嵌微软签名未通过',
    );

    expect(() =>
      assessWindowsSignature('a.dll', { ...company, Status: 'NotSigned' }, neverEmbedded),
    ).toThrow('不是 Valid');
    expect(() =>
      assessWindowsSignature('a.dll', { ...company, SignatureType: 'Catalog' }, neverEmbedded),
    ).toThrow('不是文件内嵌');
    expect(() =>
      assessWindowsSignature(
        'a.dll',
        { ...company, PublicKeyOid: '1.2.840.10045.2.1' },
        neverEmbedded,
      ),
    ).toThrow('RSA');
    expect(() =>
      assessWindowsSignature('a.dll', { ...company, HasTimestamp: false }, neverEmbedded),
    ).toThrow('时间戳');
    expect(() =>
      assessWindowsSignature('a.dll', { ...company, Subject: 'CN=Someone Else' }, neverEmbedded),
    ).toThrow('不是公司');
  });

  it('显式签署 electron-builder 默认遗漏的 extraResources helper', () => {
    const config = readFileSync(path.join(appRoot, 'electron-builder.yml'), 'utf8');
    const source = readFileSync(
      path.join(appRoot, 'scripts/windows-package/after-pack-windows.mjs'),
      'utf8',
    );

    expect(config).toContain('afterPack: scripts/after-pack.mjs');
    expect(readFileSync(path.join(appRoot, 'scripts/after-pack.mjs'), 'utf8')).toContain(
      "from './windows-package/after-pack-windows.mjs'",
    );
    expect(source).toContain('resources/native/pressay-windows-helper.exe');
    expect(source).toContain('context.packager.signIf(helper)');
    expect(source).toContain('if (!signed)');
  });

  it('Windows helper 为 x64 与 ARM64 分别发布', () => {
    const source = readFileSync(
      path.join(appRoot, 'scripts/native-build/build-native-helper.mjs'),
      'utf8',
    );

    expectSourceToContain(source, "? ['x64', 'arm64']");
    expectSourceToContain(source, ': [currentWindowsArchitecture()]');
    expectSourceToContain(source, 'for (const architecture of architectures)');
    expectSourceToContain(source, 'const runtime = `win-${architecture}`');
    expectSourceToContain(source, "'--artifacts-path', artifacts");
    expectSourceToContain(source, "'-p:EnableWindowsTargeting=true'");
    expectSourceToContain(source, 'openWindowsHost(');
    expectSourceToContain(source, "$env:LOCALAPPDATA 'Microsoft\\\\dotnet\\\\dotnet.exe'");
    expectSourceToContain(source, "session.createStaging('pressay-windows-helper')");
    expectSourceToContain(
      source,
      'await staging.pull(`output/${runtime}/pressay-windows-helper.exe`, windowsBinary)',
    );
    expect(source).not.toContain('prlctl');
  });

  it('本机 helper 探测和每次远程发布都保留独立 .NET 目录，禁止向用户 PATH 添加临时工具路径', () => {
    const source = readFileSync(
      path.join(appRoot, 'scripts/native-build/build-native-helper.mjs'),
      'utf8',
    );
    const probe = source.indexOf("await cacheNativeBuild('helper')");
    expect(probe).toBeGreaterThan(0);
    const setup = source.slice(0, probe);
    expectSourceToContain(
      setup,
      "const windowsTarget = process.platform === 'win32' || process.argv.includes('--windows')",
    );
    expectSourceToContain(
      setup,
      "if (windowsTarget) { process.env.DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = '0'",
    );
    expectSourceToContain(
      setup,
      "process.env.DOTNET_CLI_HOME ||= path.join(desktopArtifacts, 'windows-helper/dotnet')",
    );

    const staging = source.indexOf("session.createStaging('pressay-windows-helper')");
    const publish = source.indexOf('& $dotnet @(', staging);
    expect(staging).toBeGreaterThan(probe);
    expect(publish).toBeGreaterThan(staging);
    const remote = source.slice(staging, publish);
    expect(remote).toContain("$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = '0'");
    expect(remote).toContain(
      "$env:DOTNET_CLI_HOME = ${powerShellQuote(staging.guestPath('artifacts/dotnet'))}",
    );
  });

  it('Windows Dev 只构建本机架构，发布才显式构建全部架构', () => {
    const source = readFileSync(
      path.join(appRoot, 'scripts/native-build/build-native-helper.mjs'),
      'utf8',
    );
    const manifest = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    expect(manifest.scripts['build:native']).not.toContain('--windows');
    expect(
      readFileSync(path.join(appRoot, 'scripts/windows-package/windows-native-steps.mjs'), 'utf8'),
    ).toContain("'scripts/native-build/build-native-helper.mjs', '--windows'");
    expect(source).toContain("process.arch === 'x64' || process.arch === 'arm64'");
    expect(source).toContain('buildWindowsHelpers(windowsArchitectures)');
  });

  it('微软出厂签名的再分发组件保留原签名：离线探针与生产校验同一判据', () => {
    // d3dcompiler_47.dll comes with the Electron package, signed by Microsoft upon installation; sigtool reports success for it.
    // However, it will not replace the signer. Requesting our signature will only keep the access control red without any security benefits.
    const probe = readFileSync(
      path.join(appRoot, 'scripts/windows-package/run-windows-package-probe.mjs'),
      'utf8',
    );

    expect(probe).toContain("$signature.Status -eq 'Valid'");
    expect(probe).toContain("-like 'CN=Microsoft Windows, O=Microsoft Corporation*'");
    // Exceptions must be compared with the signers of this round first, otherwise they will never be processed.
    expect(probe.indexOf("'CN=Microsoft Windows, O=Microsoft Corporation*'")).toBeLessThan(
      probe.indexOf('throw "test_signer_invalid:$Path"'),
    );

    const verifier = readFileSync(
      path.join(appRoot, 'scripts/windows-package/verify-windows-signatures.mjs'),
      'utf8',
    );

    expect(verifier).toContain(
      "subject.startsWith('CN=Microsoft Windows, O=Microsoft Corporation')",
    );
    expect(verifier.indexOf('isMicrosoftWindowsSigner(signature.Subject)')).toBeLessThan(
      verifier.indexOf('return assertCompanySigner(binary, signature.Subject)'),
    );
    // Exceptions only take effect after the Authenticode status is set to Valid, and no invalid signatures are allowed.
    expect(verifier.indexOf("signature.Status !== 'Valid'")).toBeLessThan(
      verifier.indexOf('isMicrosoftWindowsSigner(signature.Subject)'),
    );
  });

  it('正式签名只在执行机本机：本机 signtool 用 SimplySign 签，不经宿主往返', () => {
    const source = readFileSync(
      path.join(appRoot, 'scripts/windows-package/sign-windows.mjs'),
      'utf8',
    );

    expect(source).toContain("process.platform !== 'win32'");
    // signtool is used first with the execution machine's built-in tools, and then switched to electron-builder for downloading necessary files as needed. It does not scan the cache directory that may already exist.
    expect(source).toContain('resolveLocalSignTool(packager)');
    expect(source).toContain('configuration.computeSignToolArgs(true)');
    expect(source).not.toContain('openWindowsHost');
    expect(source).not.toContain('Caches');
    const sibling = readFileSync(
      path.join(appRoot, 'scripts/windows-package/sign-windows-test.mjs'),
      'utf8',
    );

    expect(sibling).toContain('resolveLocalSignTool(packager)');
    expect(sibling).not.toContain('Caches');
    const signtool = readFileSync(
      path.join(appRoot, 'scripts/windows-package/windows-signtool.mjs'),
      'utf8',
    );

    expect(signtool).toContain('Get-Command signtool.exe');
    expect(signtool).toContain("'Windows Kits\\\\10\\\\bin'");
    expect(signtool).toContain('packager.signingManager.value');
    expect(signtool).toContain("'app-builder-lib/out/toolsets/windows'");
  });

  it('SimplySign 批量签名的瞬时失败退避重试，五次仍失败才报错', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    const statuses = [1, 1, 0];
    let calls = 0;
    await signWithRetry(() => statuses[calls++] ?? 0, { sleep });

    expect(calls).toBe(3);
    expect(waits).toEqual([3_000, 6_000]);

    waits.length = 0;
    calls = 0;

    await expect(
      signWithRetry(
        () => {
          calls += 1;
          return 1;
        },
        { sleep },
      ),
    ).rejects.toThrow('signtool 失败：1');
    expect(calls).toBe(5);
    expect(waits).toEqual([3_000, 6_000, 9_000, 12_000]);
  });

  it('Windows helper 归一虚拟键盘通用修饰键与反序 AltGr', () => {
    const source = readFileSync(
      path.join(appRoot, 'native/windows-helper/KeyboardMonitor.cs'),
      'utf8',
    );

    expect(source).toContain('var identity = NormalizeIdentity(value)');
    expect(source).toContain('extended ? 0xA3u : 0xA2u');
    expect(source).toContain('extended ? 0xA5u : 0xA4u');
    expect(source).toContain('value.ScanCode == 0x36 || extended ? 0xA1u : 0xA0u');
    expect(source).toContain('>= 0xA0 and <= 0xA5 => new KeyIdentity');
    expect(source).toContain('0x12 when key.Extended => "RightAlt"');
    expect(source).toContain('0x11 when key.Extended => "RightControl"');
    expect(source).toContain('0x10 when key.Extended => "RightShift"');
    expect(source).toContain('0xA4 => "LeftAlt"');
    expect(source).toContain('0xA2 => "LeftControl"');
    expect(source).toContain('0xA0 => "LeftShift"');
    expect(source).toContain('0x5B => "LeftWindows"');
    expect(source).toContain('0x5C => "RightWindows"');
    expect(source).toContain('pressed.Any(IsRightAlt)');
    expect(source).toContain('__PressayOtherKey__');
    expect(source).toContain('capturedBindingKeys.Contains(name) || name == "Escape"');
    expect(source).toContain('reverseAltGr');
    expect(source).not.toContain('TraceModifier');
    expect(source).toContain('Win32.IsPressaySyntheticInput(value)');
    expect(source).toContain('SelfTestModifierNormalization()');

    const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
    const win32 = readFileSync(path.join(appRoot, 'native/windows-helper/Win32.cs'), 'utf8');

    expect(win32).toContain('PressaySyntheticInputMarker');
    expect(win32).toContain('ExtraInfo = PressaySyntheticInputMarker');
    expect(win32).toContain('value.ExtraInfo == PressaySyntheticInputMarker');
    expect(program).toContain('--self-test-keyboard');
    expect(program).toContain('result.Passed ? 0 : 1');
  });

  it('Windows 只吞完整快捷键，不完整前缀按原顺序回放', () => {
    const monitor = readFileSync(
      path.join(appRoot, 'native/windows-helper/KeyboardMonitor.cs'),
      'utf8',
    );
    const win32 = readFileSync(path.join(appRoot, 'native/windows-helper/Win32.cs'), 'utf8');

    expect(monitor).not.toContain('bindingPrefixTimer');
    expect(monitor).toContain('BindingDisposition.IncompletePrefix');
    expect(monitor).toContain('BindingDisposition.Complete');
    expect(monitor).toContain('FlushBufferedAsPassthrough');
    expect(monitor).toContain('ShortcutIsolationPolicy');
    expect(monitor).toContain('SetCaptureMode');
    expect(win32).toContain('ReplayKeyboardEvents');
    expect(win32).toContain('PressaySyntheticInputMarker');
  });

  it('引导容器观察原生按键给左栏键帽回执，练习页接管语音快捷键但不进入快捷键录制模式', () => {
    const container = readFileSync(path.join(appRoot, 'src/renderer/onboarding/app.tsx'), 'utf8');
    const practice = readFileSync(
      path.join(appRoot, 'src/renderer/onboarding/practice-step.tsx'),
      'utf8',
    );
    const practiceEdit = readFileSync(
      path.join(appRoot, 'src/renderer/onboarding/practice-edit-step.tsx'),
      'utf8',
    );

    expect(container).toContain('keyboard.onKeysChanged(setPressedKeys)');
    expect(practice).toContain('api.onboarding.setPracticeActive(true,');
    expect(practiceEdit).toContain('api.onboarding.setPracticeActive(true,');
    for (const source of [container, practice, practiceEdit]) {
      expect(source).not.toContain('keyboard.startCapture()');
    }
  });

  it('Windows 图标是仓库输入，不依赖打包机临时文件', () => {
    expect(existsSync(path.join(appRoot, 'build-resources/icon.ico'))).toBe(true);
  });

  it('helper 覆盖主进程依赖的全部协议命令', () => {
    const source = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
    for (const command of [
      'permissions',
      'request-accessibility',
      'request-microphone',
      'open-privacy-settings',
      'watch-keys',
      'stop-keys',
      'reset-keys',
      'configure-key-monitor',
      'set-key-capture-mode',
      'check-key-binding',
      'insert-text',
      'cancel-insert',
      'context',
    ]) {
      expect(source).toContain(`case "${command}"`);
    }
  });

  it('系统栏判断先把 Electron 高 DPI 近似框归一到 Win32 显示器矩形', () => {
    const source = readFileSync(path.join(appRoot, 'native/windows-helper/SystemBar.cs'), 'utf8');

    expect(source).toContain('var display = NativeDisplayRect(approximateDisplay);');
    expect(source).toContain('MonitorFromRect(ref approximate, MonitorDefaultToNearest)');
    expect(source).toContain('GetMonitorInfo(monitor, ref information)');
    expect(source.indexOf('var display = NativeDisplayRect(approximateDisplay);')).toBeLessThan(
      source.indexOf('state = Occupies(display);'),
    );
  });

  it('Windows UIA 使用无窗口 MTA，钩子与剪贴板保留 STA，管道独立写入', () => {
    const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
    const protocol = readFileSync(
      path.join(appRoot, 'native/windows-helper/HelperProtocol.cs'),
      'utf8',
    );

    expect(program).toContain('thread.SetApartmentState(ApartmentState.MTA)');
    const probe = readFileSync(
      path.join(appRoot, 'scripts/verification/windows-helper-probe.mjs'),
      'utf8',
    );

    expect(probe).toContain("ping.commandApartment !== 'MTA' || ping.clipboardApartment !== 'STA'");
    expect(program).toContain('OnHookThread(KeyboardMonitor.Shared.Start)');
    expect(protocol).toContain('ConcurrentQueue<WriteItem>');
    expect(protocol).toContain('pressay-protocol-writer');
    expect(protocol).not.toContain('lock (WriteLock)');
  });

  it('Windows 文本交付优先走经典编辑控件的同步剪贴板消息', () => {
    const injector = readFileSync(
      path.join(appRoot, 'native/windows-helper/TextInjector.cs'),
      'utf8',
    );
    const win32 = readFileSync(path.join(appRoot, 'native/windows-helper/Win32.cs'), 'utf8');

    expect(injector).toContain('TrySendClipboardMessage(Win32.WmPaste, target, active)');
    expect(injector).toContain('SendChord((ushort)Win32.VkControl, VkV)');
    expect(win32).toContain('Contains("EDIT", StringComparison.OrdinalIgnoreCase)');
    expect(win32).toContain('SendMessageTimeout(');
  });

  it('Windows helper 的目标内容读取仅包含 T_press 与新增正文注入前的选区，且只住在 Selection.cs', () => {
    const focus = readFileSync(path.join(appRoot, 'native/windows-helper/FocusContext.cs'), 'utf8');
    const selection = readFileSync(
      path.join(appRoot, 'native/windows-helper/Selection.cs'),
      'utf8',
    );
    const injector = readFileSync(
      path.join(appRoot, 'native/windows-helper/TextInjector.cs'),
      'utf8',
    );
    const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');

    // There is no ability to read the main content in the delivery metadata path.
    for (const forbidden of [
      'GetText(',
      'selectedText',
      'textBeforeCursor',
      'windowTitle',
      'GetWindowText',
    ]) {
      expect(focus, `FocusContext.cs 不得包含 ${forbidden}`).not.toContain(forbidden);
    }
    // The selection only reads the selection through UIA TextPattern, without reading the entire control value. There is no need for composite copying or retrieval.
    expect(selection).toContain('GetSelection()');
    expect(selection).toContain('GetText(-1)');
    expect(selection).not.toContain('DocumentRange');
    expect(selection).not.toContain('WmCopy');
    // When obtaining the document-level TextPattern, only selected areas are allowed: areas outside the selected area, control values, clipboard, and composite keys must not appear.
    for (const forbidden of [
      'GetVisibleRanges',
      'RangeFromPoint',
      'RangeFromChild',
      'GetCaretRange',
      'ValuePattern',
      'Clipboard',
      'SendInput',
      'keybd_event',
    ]) {
      expect(selection, `Selection.cs 不得包含 ${forbidden}`).not.toContain(forbidden);
    }

    expect(selection).toContain('EditableFocusEvidence.Secure');
    // When the focus element does not have a TextPattern, it searches upwards for the closest ancestor that does have it (Chromium text selection, delivery「selection interface」).
    expect(selection).toContain('NearestTextPatternAncestor(element)');
    expect(selection).toContain('Current.ProcessId != processId');
    // Chromium exposes editable elements truthfully: there are no editable elements that are explicitly read-only.
    expect(focus).toContain('current.FrameworkId == ChromiumFrameworkId');
    // The entrance to the read selection area only has one `selection` command; the injection path does not read the selection area.
    expect(program.match(/SelectionReader\.Snapshot\(\)/g)).toHaveLength(2);
    expect(program).toContain('case "selection":');
    expect(injector).not.toContain('SelectedText');
    expect(injector).not.toContain('WmCopy');
    // Transfer content does not go into clipboard history.
    expect(injector).toContain('CanIncludeInClipboardHistory');
  });

  /*
   * The target reading and intermediate text are considered to be pasted and received.
   * The old implementation restores after 400ms: If the target is busy, Ctrl+V will paste the original clipboard after the busy state, indicating a successful operation.
   */
  it('Windows 中转正文延迟渲染，还原只排在目标读取之后，超时不还原', () => {
    const injector = readFileSync(
      path.join(appRoot, 'native/windows-helper/TextInjector.cs'),
      'utf8',
    );
    const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
    const body = (signature: string): string => {
      const start = injector.indexOf(signature);
      expect(start, signature).toBeGreaterThan(-1);
      const next = injector.indexOf('\n    private static ', start + signature.length);
      return injector.slice(start, next === -1 ? undefined : next);
    };

    expect(injector).toContain('Win32.DeclareDeferredClipboardFormat(Win32.CfUnicodeText)');
    // Owner message is transferred via a hidden form; results are returned asynchronously, and the command thread does not wait.
    expect(program).toContain('TextInjector.HandleClipboardMessage(ref m)');
    expect(program).toContain('outcome => HelperProtocol.Result(id, new');
    // Reader reports results: Reading the signal only proves that someone has read it. It is necessary to distinguish whether it is the target or a bypass program that read it ahead.
    // Only the target’s data is considered for processing: Devices that perform bypass reading (such as msrdc in WSLg) cannot access the actual content of the document. The format is preserved for later rendering purposes.
    // Measurement: msrdc comes within a few milliseconds after each change. If treated as a target, it will be marked as "written" without the text actually being entered into the input box.
    const renderCase = injector.slice(injector.indexOf('case Win32.WmRenderFormat:'));
    const skip = renderCase.indexOf('!allowedReaders.Contains(readerProcess)');

    expect(skip).toBeGreaterThan(-1);
    expect(skip).toBeLessThan(renderCase.indexOf('Read(paste);'));
    expect(injector).toContain('paste.TargetProcessIds = Win32.ForegroundProcessIds();');

    // Only after successful communication is considered as read: The reader's session may have ended (1418). First, mark it as read to clear it later.
    // The submitted text has been received, but the recipient's retries only resulted in empty text, while the delivery was reported as successful. During the submission process, the synchronization callback was blocked by the Rendering component.
    const render = injector.slice(
      injector.indexOf('case Win32.WmRenderFormat:'),
      injector.indexOf('case Win32.WmRenderAllFormats:'),
    );
    const setText = render.indexOf('rendered = Win32.SetClipboardText(paste.Text)');

    expect(setText).toBeGreaterThan(render.indexOf('paste.Rendering = true'));
    expect(render.indexOf('if (!rendered)')).toBeGreaterThan(setText);
    expect(render.indexOf('Read(paste);')).toBeGreaterThan(render.indexOf('if (!rendered)'));
    expect(body('private static void Released(')).toContain('if (paste.Rendering) return;');
    expect(injector).toContain('case Win32.WmRenderAllFormats:');

    expect(body('private static void Read(')).toContain('ScheduleRestore(paste.Archived)');
    expect(body('internal static void Insert(')).not.toContain('ScheduleRestore(');
    const timedOut = body('private static void TimedOut(');

    expect(timedOut).toContain('paste.Settle(false, "paste_not_consumed")');
    expect(timedOut).not.toContain('Restore');
    expect(timedOut).toContain('deferred != paste || Win32.GetClipboardOwner() != owner');
    expect(body('private static void Released(')).toContain(
      'paste.Settle(false, "clipboard_protected")',
    );
    expect(program).toContain('clipboardCopied = outcome.Reason == "paste_not_consumed"');
    expect(render).toMatch(
      /var allowedReaders = paste\.State == PasteState\.Waiting\s*\? paste\.TargetProcessIds\s*: Win32\.ForegroundProcessIds\(\);/,
    );
    expect(render).toContain(
      'reader.ProcessId is uint readerProcess && !allowedReaders.Contains(readerProcess)',
    );
    const archive = body('private static DataObject? TakeUserArchive(');
    expect(archive).toContain('if (previous.State != PasteState.Abandoned)');
    expect(archive).not.toContain('deferred = null');
    expect(archive).not.toContain('previous.Settle(');
    // If the user's content is replaced by a third party during the grace period, the new content of the user will take precedence.
    expect(body('private static void ScheduleRestore(')).toContain(
      'Win32.GetClipboardOwner() != owner',
    );
  });

  it('执行机上跑的 PowerShell 脚本只用 ASCII：Windows PowerShell 5.1 按 ANSI 代码页读无 BOM 脚本', () => {
    // Non-ASCII comments can prevent Windows PowerShell 5.1 from parsing the target script before injection.
    const scriptsDirectory = path.join(appRoot, 'scripts', 'verification');
    const scripts = readdirSync(scriptsDirectory).filter((name) => name.endsWith('.ps1'));

    expect(scripts.length).toBeGreaterThan(0);
    for (const name of scripts) {
      const source = readFileSync(path.join(scriptsDirectory, name), 'utf8');
      const nonAscii = [...source].find((char) => (char.codePointAt(0) ?? 0) > 0x7f);
      expect(nonAscii, `${name} 含非 ASCII 字符`).toBeUndefined();
    }
  });

  it('Windows 持有剪贴板的界面线程不做 UIA 查询：目标来取正文时它总是空着', () => {
    // MacOS testing: When the target card is requesting the text from the helper, the focus query on the same thread waits for a full timeout, with a delay of 0.5 to 1.3 seconds on the screen.
    // The UIA reading in Windows is all done in the command reading thread; the thread that retrieves hidden windows (OnHookThread) only handles keyboard hooks and writing.
    const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
    const injector = readFileSync(
      path.join(appRoot, 'native/windows-helper/TextInjector.cs'),
      'utf8',
    );
    const hookThreadCalls = [...program.matchAll(/OnHookThread\(([\s\S]*?)\);/g)].map(
      (match) => match[1] ?? '',
    );

    expect(hookThreadCalls.length).toBeGreaterThan(0);
    for (const call of hookThreadCalls) {
      for (const reader of [
        'FocusContext',
        'FieldReader',
        'DictationContextReader',
        'SelectionReader',
        'AutomationElement',
      ]) {
        expect(call, `OnHookThread 不得调用 ${reader}`).not.toContain(reader);
      }
    }

    expect(injector).not.toContain('AutomationElement');
    expect(injector).not.toContain('FocusContext');
  });

  it('Windows UIA 的可选 Legacy 证据缺失时仍继续标准编辑能力判定', () => {
    const focus = readFileSync(path.join(appRoot, 'native/windows-helper/FocusContext.cs'), 'utf8');
    const legacyLookup = focus.indexOf('AutomationProperty.LookupById(propertyId)');
    const missingLegacy = focus.indexOf('if (property is null) return null;', legacyLookup);
    const valuePattern = focus.indexOf('TryGetCurrentPattern(ValuePattern.Pattern');
    const textEditPattern = focus.indexOf('UiaTextEditPatternId', valuePattern);

    expect(legacyLookup).toBeGreaterThan(-1);
    expect(missingLegacy).toBeGreaterThan(legacyLookup);
    expect(valuePattern).toBeGreaterThan(-1);
    expect(textEditPattern).toBeGreaterThan(valuePattern);
    expect(focus.indexOf('if (current.IsPassword)')).toBeLessThan(valuePattern);
    expect(focus).not.toContain('ChatGPT');
  });
});

describe('Windows signtool 来源', () => {
  it('执行机探测输出按标记解析，缺失即回退 bundled', async () => {
    const { parseHostSignTool, hostSignToolDiscoveryScript } =
      await import('../../../scripts/windows-package/windows-signtool.mjs');

    expect(
      parseHostSignTool(
        'noise\nPRESSAY_SIGNTOOL:C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.26100.0\\x64\\signtool.exe\n',
      ),
    ).toBe('C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.26100.0\\x64\\signtool.exe');
    expect(parseHostSignTool('PRESSAY_SIGNTOOL_MISSING')).toBeNull();
    expect(() => parseHostSignTool('PRESSAY_SIGNTOOL:relative\\signtool.exe')).toThrow('路径无效');
    expect(() => parseHostSignTool('nothing')).toThrow('没有返回标记');
    const script = hostSignToolDiscoveryScript();

    expect(script).toContain('Get-Command signtool.exe');
    expect(script).toContain('Sort-Object { [version]$_.Name } -Descending');
    expect(script).toContain("@('arm64', 'x64')");
  });
});

it('按平台过滤Koffi二进制，Windows显式签署录音编码DLL', async () => {
  const { default: prepare } = await import(
    new URL('../../../scripts/windows-package/after-pack-windows.mjs', import.meta.url).href
  );
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-codec-package-'));
  try {
    const config = readFileSync(path.join(appRoot, 'electron-builder.yml'), 'utf8');

    expect(config).toContain(
      '!node_modules/koffi/build/koffi/{freebsd_*,openbsd_*,linux_*,musl_*,win32_*}/**/*',
    );
    expect(config).toContain(
      '!node_modules/koffi/build/koffi/{darwin_*,freebsd_*,openbsd_*,linux_*,musl_*,win32_ia32}/**/*',
    );
    const native = path.join(root, 'resources/native');
    mkdirSync(native, { recursive: true });
    for (const name of ['pressay-windows-helper.exe', 'pressay-opusenc.dll'])
      writeFileSync(path.join(native, name), 'fixture');
    const signIf = vi.fn().mockResolvedValue(true);
    const context = {
      appOutDir: root,
      electronPlatformName: 'win32',
      arch: 1,
      packager: { signIf },
    };
    await prepare(context);

    expect(signIf.mock.calls.map((call) => path.basename(call[0]))).toEqual([
      'pressay-windows-helper.exe',
      'pressay-opusenc.dll',
    ]);
    signIf.mockResolvedValue(false);

    await expect(prepare(context)).rejects.toThrow('Authenticode');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('Windows 协议适配保留写作新增的空选区保护参数', async () => {
  const request = vi.fn(async () => ({ inserted: false, reason: 'target_changed' }));
  await protocolSubject(request).insertText('新正文', {
    expectedTargetId: 'target-42',
    requireEmptySelection: true,
  });

  expect(request).toHaveBeenCalledWith('insert-text', {
    text: '新正文',
    expectedTargetId: 'target-42',
    requireEmptySelection: true,
  });
});

it('Windows 备份失败、任何格式不可读或备份期间剪贴板更新时不得清空原内容或再次复制', () => {
  const source = readFileSync(path.join(appRoot, 'native/windows-helper/TextInjector.cs'), 'utf8');
  const archive = source.slice(
    source.indexOf('private static DataObject? ArchiveClipboard()'),
    source.indexOf('private static bool TryRestoreClipboard'),
  );
  expect(archive).toContain('if (Win32.IsClipboardEmpty(owner)) return null');
  expect(archive).toContain(
    '?? throw new InvalidOperationException("clipboard_format_unavailable")',
  );
  expect(archive).not.toContain('catch');
  expect(archive).toContain('stream.CopyTo(copy)');
  expect(archive).toContain('image.Clone()');
  expect(source).toMatch(
    /if \(backup is null \|\| !CanCommit\(\)\)[\s\S]*?"clipboard_protected"[\s\S]*?return;/,
  );
  expect(source).toMatch(
    /OpenClipboardWithRetry\(owner\)[\s\S]*?GetClipboardSequenceNumber\(\) != sequence \|\| !Win32.EmptyClipboard\(\)/,
  );
  expect(source).toContain('if (replaced) RestoreClipboard(archived)');
});

it('Windows 备份后在 MTA 重验控件与选区，STA 交付前再次检查时限、取消和焦点，经典控件超时不再发快捷键', () => {
  const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
  const injector = readFileSync(
    path.join(appRoot, 'native/windows-helper/TextInjector.cs'),
    'utf8',
  );
  const backup = program.indexOf('TextInjector.Prepare(');
  const selection = program.indexOf('SelectionReader.Snapshot()', backup);
  const validate = program.indexOf('FocusContext.FocusedTargetIdentity()', selection);
  const post = program.indexOf('TextInjector.Insert(');
  expect(backup).toBeGreaterThan(-1);
  expect(selection).toBeGreaterThan(backup);
  expect(validate).toBeGreaterThan(selection);
  expect(post).toBeGreaterThan(validate);
  expect(program).toContain('PendingInserts.ContainsKey(id)');
  expect(program).toContain('start.ElapsedMilliseconds < deadline - now');
  expect(injector).toContain('active() && Win32.CurrentPasteTarget() == target');
  expect(injector).toMatch(
    /Win32.IsClassicEdit\(target.Focus\)\s*\? !Win32.TrySendClipboardMessage[\s\S]*?: !CanCommit\(\) \|\| !Win32.SendChord/,
  );
});

it('Windows accepts only an ownerless OLE metadata pair as empty when native formats remain', () => {
  const win32 = readFileSync(path.join(appRoot, 'native/windows-helper/Win32.cs'), 'utf8');
  expect(win32).toContain('count != 2 || GetClipboardOwner() != IntPtr.Zero');
  expect(win32).toContain('RegisterClipboardFormat("DataObject")');
  expect(win32).toContain('RegisterClipboardFormat("Ole Private Data")');
  expect(win32).toContain(
    'IsClipboardFormatAvailable(dataObject) && IsClipboardFormatAvailable(privateData)',
  );
});

it('Windows rechecks held modifiers before posting and requires stable focus for unattributed reads', () => {
  const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
  const injector = readFileSync(
    path.join(appRoot, 'native/windows-helper/TextInjector.cs'),
    'utf8',
  );
  const win32 = readFileSync(path.join(appRoot, 'native/windows-helper/Win32.cs'), 'utf8');
  expect(program).toMatch(
    /Win32\.PasteModifierHeld\(\)[\s\S]*Thread\.Sleep\(60\)[\s\S]*FocusContext\.Snapshot\(\)[\s\S]*TextInjector\.Insert\(/,
  );
  expect(win32).toMatch(
    /bool SendChord\([\s\S]*if \(PasteModifierHeld\(\)\) return false;[\s\S]*return SendKeyboardInputs/,
  );
  expect(injector).toMatch(
    /reader\.ProcessId is null[\s\S]*Win32\.CurrentPasteTarget\(\) != paste\.Target[\s\S]*Win32\.SetClipboardText/,
  );
});

it('Chromium group editors need a single explicitly writable selection, after protected and read-only checks', () => {
  const focus = readFileSync(path.join(appRoot, 'native/windows-helper/FocusContext.cs'), 'utf8');
  expect(focus).toMatch(
    /current\.IsPassword[\s\S]*Current\.IsReadOnly[\s\S]*current\.ControlType == ControlType\.Group[\s\S]*ranges\.Length == 1 && Equals\(ranges\[0\]\.GetAttributeValue\(TextPattern\.IsReadOnlyAttribute\), false\)/,
  );
});

it('RichEdit recovery requires a stable plain dictation caret and verifies the undoable edit without reading text', () => {
  const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
  const win32 = readFileSync(path.join(appRoot, 'native/windows-helper/Win32.cs'), 'utf8');
  expect(program).toMatch(
    /archive is null && originalSequence != 0[\s\S]*!requireEmptySelection && expectedSelection is null[\s\S]*Win32.HasProtectionMarker\(\)[\s\S]*Win32.GetClipboardSequenceNumber\(\) == originalSequence[\s\S]*Win32.InsertAtRichEditCaret[\s\S]*return;/,
  );
  const direct = win32.slice(
    win32.indexOf('internal static bool InsertAtRichEditCaret'),
    win32.indexOf('internal static bool TrySendClipboardMessage'),
  );
  expect(direct).toMatch(
    /selection >> 16 != caret[\s\S]*!Writable\(\)[\s\S]*CurrentPasteTarget\(\) != target \|\| !active\(\)[\s\S]*replaceSelection, \(UIntPtr\)1, text[\s\S]*Read\(getLength\) == length \+ text.Length && Read\(getSelection\)/,
  );
  expect(direct).not.toMatch(/GetWindowText|GetClipboardData|SendChord|EmptyClipboard/);
});

it('only the initial context can wait for a Chromium host to expose its writable descendant', () => {
  const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
  const focus = readFileSync(path.join(appRoot, 'native/windows-helper/FocusContext.cs'), 'utf8');
  expect(program.match(/settleChromium: true/g)).toHaveLength(1);
  expect(program).toMatch(
    /case "context":\s+HelperProtocol.Result\(id, FocusContext.Snapshot\(settleChromium: true\)/,
  );
  expect(focus).toMatch(
    /!element.TryGetCurrentPattern\(ValuePattern.Pattern[\s\S]*!element.TryGetCurrentPattern\(TextPattern.Pattern[\s\S]*Thread.Sleep\(80\)[\s\S]*refreshed.Current.ProcessId == element.Current.ProcessId[\s\S]*EvidenceForElement\(refreshed\) == EditableFocusEvidence.Editable[\s\S]*Win32.CurrentPasteTarget\(\) == original && Win32.LastInputTick\(\) == tick/,
  );
});

it('keeps clipboard restoration alive but avoids invalidating a backup during a bounded handoff', () => {
  const source = readFileSync(path.join(appRoot, 'native/windows-helper/TextInjector.cs'), 'utf8');
  expect(source).toMatch(
    /Win32.GetClipboardOwner\(\) == owner\)\s*\{[\s\S]*inherited.HandoffUntil = Environment.TickCount64 \+ 200;\s*return inherited.Archived/,
  );
  expect(source).toContain(
    'Environment.TickCount64 < pending.HandoffUntil && DateTime.UtcNow < restoreDeadline',
  );
  expect(source).toContain('Win32.GetClipboardSequenceNumber() != backup.Sequence');
});

it('keeps an anonymous read available until restoration and revalidates the restored sequence on the worker', () => {
  const program = readFileSync(path.join(appRoot, 'native/windows-helper/Program.cs'), 'utf8');
  const source = readFileSync(path.join(appRoot, 'native/windows-helper/TextInjector.cs'), 'utf8');
  expect(source).toMatch(
    /paste.ReaderApp is "none" or "unknown"[\s\S]*pending.AnonymousRead = new\(TaskCreationOptions.RunContinuationsAsynchronously\)/,
  );
  expect(source).toContain('pending.AnonymousRead?.TrySetResult(restoredSequence)');
  expect(source).toContain('Finish(Win32.GetClipboardSequenceNumber())');
  expect(program).toMatch(
    /OnHookThread\(TextInjector.PendingAnonymousRead\);[\s\S]*!priorRead.Wait\(800\)[\s\S]*!Active\(\) \|\| !ValidWindow\(\)[\s\S]*priorRead.Result != Win32.GetClipboardSequenceNumber\(\)[\s\S]*TextInjector.Prepare\([\s\S]*archive\?\.Sequence != originalSequence[\s\S]*TextInjector.Insert\(/,
  );
});
