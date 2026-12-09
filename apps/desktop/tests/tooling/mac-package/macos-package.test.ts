import { expectSourceToContain } from '../../../../../tests/support/source-matching';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  MAC_UPDATE_INPUT_ROOTS,
  macUpdateGitRoot,
  macUpdateSmokeRoot,
} from '../../../scripts/mac-package/mac-update-provenance.mjs';
import { createMacUpdateSmokeConfig } from '../../../scripts/mac-package/mac-update-smoke-config.mjs';
import { assertPackageVersion, nextUpdateVersion } from '../../../scripts/update-version.mjs';
import {
  verifyMacosSignatures,
  type VerificationCommand,
} from '../../../scripts/mac-package/verify-macos-signatures.mjs';

const desktopRoot = path.resolve('.');
const pressayRoot = path.resolve(desktopRoot, '../..');

describe('macOS 正式产物放行', () => {
  const artifacts = {
    appPath: '/package/mac-universal/Pressay.app',
    dmgPath: '/package/Pressay.dmg',
    teamId: 'A1B2C3D4E5',
  };
  const accepted: VerificationCommand = (command, args) => ({
    status: 0,
    stdout: '',
    stderr:
      command === 'spctl'
        ? `${args.at(-1)}: accepted\nsource=Notarized Developer ID\n`
        : args.includes('--display')
          ? 'TeamIdentifier=A1B2C3D4E5\n'
          : '',
  });

  it('App 与 DMG 均通过公司签名、公证票据和 Gatekeeper 后才放行', () => {
    expect(verifyMacosSignatures({ ...artifacts, run: accepted })).toHaveLength(8);
  });

  it.each([artifacts.appPath, artifacts.dmgPath])(
    'Gatekeeper 拒绝 %s 即阻断，不能吞掉退出码',
    (rejected) => {
      expect(() =>
        verifyMacosSignatures({
          ...artifacts,
          run: (command, args) =>
            command === 'spctl' && args.at(-1) === rejected
              ? { status: 3, stdout: '', stderr: 'rejected\nsource=Unnotarized Developer ID\n' }
              : accepted(command, args),
        }),
      ).toThrow('Gatekeeper');
    },
  );

  it('退出成功仍必须明确确认公证身份', () => {
    expect(() =>
      verifyMacosSignatures({
        ...artifacts,
        run: (command, args) =>
          command === 'spctl'
            ? { status: 0, stdout: '', stderr: 'assessments disabled\n' }
            : accepted(command, args),
      }),
    ).toThrow('Notarized Developer ID');
  });

  it('其他团队的有效签名和缺失的装订票据都不能放行', () => {
    for (const failure of ['identity', 'ticket']) {
      expect(() =>
        verifyMacosSignatures({
          ...artifacts,
          run: (command, args) => {
            if (failure === 'identity' && args.includes('--display')) {
              return { status: 0, stdout: '', stderr: 'TeamIdentifier=OTHERTEAM\n' };
            }
            if (failure === 'ticket' && command === 'xcrun') {
              return { status: 65, stdout: '', stderr: 'ticket not found' };
            }
            return accepted(command, args);
          },
        }),
      ).toThrow();
    }
  });
});

describe('macOS 免交互签名', () => {
  it('升级候选与客户端版本契约一致，按补丁号递增', () => {
    const production = parse(readFileSync(path.join(desktopRoot, 'electron-builder.yml'), 'utf8'));
    const version = '1.0.9';

    expect(assertPackageVersion(version)).toBe(version);
    expect(nextUpdateVersion(version)).toBe('1.0.10');
    expect(nextUpdateVersion('1.0.0')).toBe('1.0.1');
    for (const candidate of [version, nextUpdateVersion(version)]) {
      const config = createMacUpdateSmokeConfig(production, {
        lane: 'old',
        version: candidate,
        output: '/tmp/pressay-beta',
      });
      expect(config.extraMetadata.version).toBe(candidate);
      expect(config.mac.publish.channel).toBe('latest');
      expect(config.dmg.artifactName).toContain(candidate);
    }
    for (const invalid of ['1.0', 'oops', '1.0.0-beta.1', '1.0.0+build', '01.0.0', 'v1.0.0']) {
      expect(() => nextUpdateVersion(invalid)).toThrow();
      expect(() =>
        createMacUpdateSmokeConfig(production, {
          lane: 'old',
          version: invalid,
          output: '/tmp/pressay-beta',
        }),
      ).toThrow();
    }
  });
  it('所有正式打包入口都先验证专用 Keychain，DMG 签名也锁定同一 Keychain', () => {
    const packageJson = JSON.parse(
      readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'),
    ) as {
      scripts: Record<string, string>;
    };
    const builder = readFileSync(path.join(desktopRoot, 'electron-builder.yml'), 'utf8');
    const beforePack = readFileSync(
      path.join(desktopRoot, 'scripts/mac-package/before-pack-macos.mjs'),
      'utf8',
    );
    const finalizeDmg = readFileSync(
      path.join(pressayRoot, 'scripts/distribution/packaging/finalize-dmg.mjs'),
      'utf8',
    );
    const publisher = readFileSync(
      path.join(pressayRoot, 'scripts/distribution/publish-release.mjs'),
      'utf8',
    );
    const keychain = readFileSync(
      path.join(pressayRoot, 'scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs'),
      'utf8',
    );

    expect(packageJson.scripts['package:mac']?.split(' && ').slice(0, 6)).toEqual([
      'pnpm run version:verify',
      'pnpm run locales:release',
      'node ./scripts/mac-package/mac-package-output.mjs',
      "node ../../scripts/distribution/transaction/clean-build.mjs '@pressay/desktop^...'",
      'node ../../scripts/distribution/signing/unlock-signing-keychain.mjs',
      'pnpm run build',
    ]);
    expect(packageJson.scripts['package:mac:update-smoke']).toMatch(/^pnpm run version:verify &&/);
    expect(builder).toContain('beforePack: scripts/mac-package/before-pack-macos.mjs');
    expect(beforePack).toContain('verifyDeveloperIdSigning()');
    // Rewriting the traced background PNG during packaging will dirty the candidate workspace. The official package only uses the submitted background.
    expect(beforePack).not.toContain('generate-dmg-artwork');
    expect(beforePack).toContain('process.env.CSC_KEYCHAIN = signing.keychainPath');
    expectSourceToContain(finalizeDmg, 'verifyDeveloperIdSigning()');
    expectSourceToContain(finalizeDmg, "'--keychain', signing.keychainPath");
    expectSourceToContain(finalizeDmg, 'verifyMacosSignatures({');
    expect(publisher).toContain('verifyMacosSignatures({');
    expect(publisher.indexOf('verifyMacosSignatures({')).toBeLessThan(
      publisher.indexOf('const versionDir ='),
    );
    expect(keychain).toContain("'set-key-partition-list'");
    expect(keychain).toContain("'unlock-keychain', '-p', password");
    expect(keychain).toContain("'--keychain', identity.keychainPath");
  });

  it('升级 smoke 从生产配置派生，只覆盖版本、输出、离线 feed、发布动作与隔离数据解析器', () => {
    const production = parse(readFileSync(path.join(desktopRoot, 'electron-builder.yml'), 'utf8'));
    const old = createMacUpdateSmokeConfig(production, {
      lane: 'old',
      version: '0.8.0',
      output: '/tmp/pressay-old',
    });
    const fresh = createMacUpdateSmokeConfig(production, {
      lane: 'new',
      version: '0.8.1',
      output: '/tmp/pressay-new',
    });

    for (const candidate of [old, fresh]) {
      expect(candidate.appId).toBe(production.appId);
      expect(candidate.productName).toBe(production.productName);
      expect(candidate.files).toEqual(production.files);
      expect(candidate.beforePack).toBe(production.beforePack);
      expect(candidate.mac.identity).toBe(production.mac.identity);
      expect(candidate.mac.hardenedRuntime).toBe(true);
      expect(candidate.mac.entitlements).toBe(production.mac.entitlements);
      expect(candidate.mac.protocols).toEqual(production.mac.protocols);
      expect(candidate.mac.extraResources).toEqual(production.mac.extraResources);
      expect(candidate.dmg.contents).toEqual(production.dmg.contents);
      expect(candidate.mac.notarize).toBe(false);
      expect(candidate.mac.timestamp).toBe('none');
      expect(candidate.mac.publish.url).toBe('http://127.0.0.1:48219');
    }

    expect(old.mac.target).toEqual([
      { target: 'dmg', arch: ['universal'] },
      { target: 'zip', arch: ['universal'] },
    ]);
    expect(fresh.mac.target).toEqual([{ target: 'zip', arch: ['universal'] }]);
    expect(old.extraMetadata.version).toBe('0.8.0');
    expect(fresh.extraMetadata.version).toBe('0.8.1');
  });

  it('升级 smoke 产物写在 Pressay 仓库自己的 artifacts 下，与安装用例输出同根', () => {
    expect(macUpdateGitRoot).toBe(pressayRoot);
    expect(macUpdateSmokeRoot).toBe(path.join(pressayRoot, 'artifacts/desktop/update-smoke'));
  });

  it('升级来源绑定生产配置、派生器、打包器与真实 DMG 安装用例', () => {
    expect(MAC_UPDATE_INPUT_ROOTS).toEqual(
      expect.arrayContaining([
        'electron-builder.yml',
        'electron-builder.update-smoke.mjs',
        'build-resources/icon.icns',
        'build-resources/entitlements.mac.plist',
        'scripts/mac-package/mac-update-provenance.mjs',
        'scripts/mac-package/mac-update-input.mjs',
        'scripts/mac-package/mac-update-smoke-config.mjs',
        'scripts/mac-package/package-mac-update-smoke.mjs',
        'scripts/verify-package-version.mjs',
        'e2e/mac-packaged-update.smoke.spec.ts',
        '../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs',
      ]),
    );

    const e2e = readFileSync(
      path.join(desktopRoot, 'e2e/mac-packaged-update.smoke.spec.ts'),
      'utf8',
    );

    expect(e2e).toContain('manifest.schemaVersion !== 2');
    expect(e2e).toContain("execFileSync('hdiutil', [");
    expect(e2e).toContain("'attach'");
    expect(e2e).toContain("readlinkSync(applicationsLink) !== '/Applications'");
    expect(e2e).toContain("execFileSync('ditto', [mountedBundle, bundle])");

    const runner = readFileSync(
      path.join(desktopRoot, 'scripts/mac-package/run-mac-update-smoke.mjs'),
      'utf8',
    );

    expect(runner).not.toContain('/Volumes/My Shared Files');
    expect(runner).toContain("path.join(appRoot, 'dist-update-smoke-input')");
    expect(runner).toContain(
      'if (args.length) stageFrozenMacUpdateInput(inputRoot, stagedArtifacts)',
    );
    expect(runner).toContain('else renameSync(stagedArtifacts, inputRoot)');
    expect(runner).toContain('PRESSAY_UPDATE_SMOKE_ROOT=${guestArtifacts}');
    expect(runner).toContain('resolveE2ERoute()');
    expect(runner).toContain('PRESSAY_UPDATE_SMOKE_ROOT=${inputRoot}');

    const vite = readFileSync(path.join(desktopRoot, 'vite.config.ts'), 'utf8');

    expect(vite).toContain("mode === 'update-smoke'");
    expect(vite).toContain('runtime/profile-data/update-smoke.ts');

    const profileArtifact = readFileSync(
      path.join(desktopRoot, 'scripts/verify-production-profile-artifact.mjs'),
      'utf8',
    );

    expect(profileArtifact).toContain("process.argv.includes('--update-smoke')");
    expect(profileArtifact).toContain('PRESSAY_UPDATE_SMOKE_USER_DATA_DIR');
  });
});

it('universal合包允许Koffi按架构目录携带相同原生模块', () => {
  const config = readFileSync(path.join(desktopRoot, 'electron-builder.yml'), 'utf8');

  expect(config).toContain("x64ArchFiles: '**/node_modules/koffi/build/koffi/darwin_*/koffi.node'");
});
