import { describe, expect, it } from 'vitest';
import {
  expectSourceToContain,
  read,
  expectAppearsBefore,
  code,
  sourcesIn,
} from '../support/mobile-source';

describe('移动端发布配置与签名', () => {
  it('Release 原生客户端统一连接独立 API 域名', () => {
    const apiClient = read('src/services/api-client.ts');
    const iosKeyboard = read('ios/PressayKeyboard/KeyboardViewController.swift');
    const androidRuntime = read(
      'android/app/src/main/java/com/deepflywheel/pressay/PressayMobileRuntimeModule.kt',
    );

    for (const source of [apiClient, iosKeyboard, androidRuntime]) {
      expect(source).toContain('https://api.pressay.ai');
    }

    expect(apiClient).not.toMatch(/:\s*'https:\/\/pressay\.ai'/u);
    expect(iosKeyboard).not.toContain('apiBaseURL = "https://pressay.ai"');
    expect(androidRuntime).not.toContain('else "https://pressay.ai"');
    // Keyboard extension Debug reads the development machine address within the host app package; 127.0.0.1 can only appear in the simulator branch.
    // On the actual device, it acts like an iPhone itself, and all event-based operations and dictionary-based candidate selection will fail silently.
    const keyboardDebugBase = code(iosKeyboard)
      .split('private static let apiBaseURL: String? = {')[1]
      .split('}()')[0];

    expect(keyboardDebugBase).toContain('appendingPathComponent("ip.txt")');
    expectAppearsBefore(
      keyboardDebugBase,
      '#if targetEnvironment(simulator)',
      '"http://127.0.0.1:10040"',
    );
    expectAppearsBefore(keyboardDebugBase, '"http://127.0.0.1:10040"', '#else');
  });

  it('被拒审核单原单重提：先把被拒条目标记为已处理，再提交', () => {
    const connect = read('scripts/store/app-store-connect.mjs');
    const submit = connect
      .split('async function submitReview() {')[1]
      .split('async function uploadScreenshot')[0];
    // First find the rejected orders, and create a new order only if none are available for the same version. Do not add new orders to the rejected ones.
    expectAppearsBefore(
      submit,
      "'UNRESOLVED_ISSUES'",
      "request('/v1/reviewSubmissions', {method: 'POST'",
    );

    expect(submit).toContain("item.attributes.state === 'REJECTED'");
    expectAppearsBefore(submit, 'attributes: {resolved: true}', 'attributes: {submitted: true}');
  });

  it('外部 TestFlight 与 App Store 审核使用应用商店审核身份，验证码只从运行时注入', () => {
    const review = JSON.parse(read('store/app-store/review.example.json')) as {
      demoAccountRequired: boolean;
      demoAccount: { name: string; passwordEnv: string };
      notes: string;
    };
    const connect = read('scripts/store/app-store-connect.mjs');

    expect(review.demoAccountRequired).toBe(true);
    expect(review.notes).toContain(review.demoAccount.name);
    expect(review.demoAccount.name).toBe('app-review@example.invalid');
    expect(review.demoAccount.passwordEnv).toBe('PRESSAY_IOS_REVIEW_OTP');
    expect(JSON.stringify(review)).not.toMatch(/"\d{6}"/u);
    expect(connect).toContain("command === 'beta-review'");
    expect(connect).toContain('/betaAppReviewDetails/');
  });

  it('iOS 候选标识来自 App Store 发布配置，Android 保持自己的版本线', () => {
    const config = JSON.parse(read('store/app-store/config.json')) as {
      version: string;
      build: string;
    };
    const packageJson = JSON.parse(read('package.json')) as { version: string };
    const android = read('android/app/build.gradle');
    const androidVersionName = /versionName\s+"([^"]+)"/u.exec(android)?.[1];
    const project = read('ios/PressayMobile.xcodeproj/project.pbxproj');
    const projectVersions = [...project.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map(
      (match) => match[1],
    );
    const projectBuilds = [...project.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/g)].map(
      (match) => match[1],
    );
    const syncScript = read('scripts/store/sync-ios-version.mjs');

    expect(config).not.toHaveProperty('previousVersion');
    expect(config.version).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(packageJson.version).toBe(config.version);
    expect(androidVersionName).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(new Set(projectVersions)).toEqual(new Set([config.version]));
    expect(new Set(projectBuilds)).toEqual(new Set([config.build]));
    expect(syncScript).toContain('CURRENT_PROJECT_VERSION');
    expect(syncScript).toContain('MARKETING_VERSION');
    expect(syncScript).toContain('store/app-store/config.json');
  });

  it('App Store 候选重定向是显式草稿操作，不是发布时旧版本升级', () => {
    const config = JSON.parse(read('store/app-store/config.json')) as Record<string, unknown>;
    const packageJson = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    const connect = read('scripts/store/app-store-connect.mjs');
    const retarget = connect
      .split('async function retargetCandidateVersion() {')[1]
      .split('async function upsertAppInfoLocalization')[0];

    expect(config).not.toHaveProperty('previousVersion');
    expect(packageJson.scripts['store:retarget-candidate']).toBe(
      'node scripts/store/app-store-connect.mjs retarget-candidate',
    );
    expect(packageJson.scripts).not.toHaveProperty('store:rename-version');
    expect(connect).toContain("requireEnv('APP_STORE_SOURCE_CANDIDATE_VERSION')");
    expect(connect).not.toContain('APP_STORE_PREVIOUS_VERSION');
    expect(connect).not.toContain('config.previousVersion');
    expect(connect).not.toContain('正式版本');
    expect(retarget).toContain(
      "target.data[0].attributes.appVersionState !== 'PREPARE_FOR_SUBMISSION'",
    );
    expect(retarget).toContain(
      "source.data[0].attributes.appVersionState !== 'PREPARE_FOR_SUBMISSION'",
    );
    expect(retarget).not.toContain('.attributes.appStoreState');
    expectAppearsBefore(
      retarget,
      "source.data[0].attributes.appVersionState !== 'PREPARE_FOR_SUBMISSION'",
      "method: 'PATCH'",
    );
  });

  it('App Store 签名使用专用钥匙串，并委托产品工具管理证书', () => {
    const target = read('scripts/store/configure-app-store-signing.mjs');
    const signing = read('../../scripts/toolchain/scripts/store-release/apple-signing.mjs');
    const keychain = read(
      '../../scripts/toolchain/scripts/store-release/apple-signing-keychain.mjs',
    );
    const release = read('scripts/store/release-ios.mjs');
    const ensureProfile = signing
      .split('async function ensureProfile(target, certificate) {')[1]
      .split('const certificate = await distributionCertificate();')[0];

    expect(target).toContain('await configureAppleSigning(targets)');
    expect(signing).toContain('ensureDistributionCertificate');
    expect(ensureProfile).toContain('profileIncludesCertificate(profile, certificate)');
    // Both filter[identifier] and filter[name] in App Store Connect use prefix matching: selecting the first item that was the host app.
    // Descriptions files should be moved to com.deepflywheel.pressay.standby, and the old keyboard description files should be deleted.
    expect(signing).not.toContain('bundleIds.data[0]');
    expect(signing).toContain('item.attributes.identifier === target.identifier');
    expect(ensureProfile).toContain('item.attributes.name === target.profileName');
    expect(ensureProfile).not.toContain('profiles.data.find(');
    expect(ensureProfile).not.toContain('of profiles.data');
    // The reused description files must be associated with the App ID of this target. Otherwise, if reused by name, it will use the wrong association.
    expect(ensureProfile).toContain('boundToTarget');
    expect(signing).toContain('async function ensureBundleId(target)');
    expect(signing).toContain("await request('/v1/bundleIds'");
    expect(target).toContain("capabilities: ['APP_GROUPS']");
    expect(target).toContain("requiredEntitlements: ['com.apple.security.application-groups']");
    expect(ensureProfile).toContain('filter[certificateType]=DISTRIBUTION');
    expect(ensureProfile).toContain('profileCertificates.map');
    expectSourceToContain(keychain, "path.join(productRoot, 'artifacts/apple-signing')");
    expect(keychain).not.toContain('.config/deepflywheel/apple-signing');
    expectSourceToContain(keychain, 'mode: 0o600');
    expectSourceToContain(keychain, "'unlock-keychain', '-p', password");
    expectSourceToContain(keychain, "'-S', 'apple-tool:,apple:'");
    expectSourceToContain(keychain, "'find-certificate', '-a', '-p', keychainPath");
    expectSourceToContain(keychain, 'right.expiresAt.getTime() - left.expiresAt.getTime()');
    expectSourceToContain(keychain, '自动签名钥匙串没有有效的 Apple Distribution 身份');
    expect(signing).toContain("from './apple-signing-keychain.mjs'");
    expect(signing).not.toContain('Library/Keychains/login.keychain-db');
    expect(release).toContain('requireAppleDistributionIdentity()');
    expect(release).toContain('CODE_SIGN_IDENTITY=${signing.identity}');
    expect(release).toContain('...appleSigningXcodeArguments()');
    expectSourceToContain(
      keychain,
      'OTHER_CODE_SIGN_FLAGS=--keychain ${JSON.stringify(appleSigningKeychainPath)}',
    );
    expect(release).toContain("systemToolDirectories = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']");
    expectSourceToContain(release, 'env: { ...process.env, PATH: toolPath }');
  });

  it('内部 TestFlight 使用独立入口和放行变量', () => {
    const packageJson = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    const testFlight = read('scripts/store/publish-ios-testflight.mjs');

    expect(packageJson.scripts['ios:testflight']).toBe(
      'node scripts/store/publish-ios-testflight.mjs',
    );
    expect(testFlight).toContain('APPLE_TESTFLIGHT_RELEASE_APPROVED');
    expect(testFlight).toContain("runNode('../build-ios-simulator-qa.mjs')");
    expect(testFlight).not.toContain('verify-ios-physical-device');
    expect(testFlight).toContain("runNode('app-store-connect.mjs', ['testflight'])");
    expect(testFlight).not.toContain('submit-review');
    expect(testFlight).not.toContain('attach-build');
    expect(testFlight).not.toContain('rename-version');
  });

  it('构建标识符只有一个事实源，代码里没有任何硬编码副本', () => {
    const xcconfig = read('ios/Config/Pressay.xcconfig');

    expect(xcconfig).toContain('DF_BUNDLE_PREFIX = com.deepflywheel.pressay');
    expect(xcconfig).toContain('DF_APP_GROUP = group.$(DF_BUNDLE_PREFIX).shared');
    // Personal coverage must be an optional inclusion: CI and the new clone do not have this file, and building cannot be interrupted if it is missing.
    expect(xcconfig).toContain('#include? "Local.xcconfig"');

    // Three instances of the same origin: the entitlement application, the Info.plist leakage, and the code reading all point to the same variable.
    for (const target of ['PressayMobile', 'PressayKeyboard']) {
      expect(read(`ios/${target}/${target}.entitlements`)).toContain(
        '<string>$(DF_APP_GROUP)</string>',
      );
      expect(read(`ios/${target}/Info.plist`)).toContain('<key>DFAppGroup</key>');
    }

    expect(read('ios/PressayMobile/PressayMobile.entitlements')).toContain('applinks:pressay.ai');

    // The fundamental cause of this issue is the scattered literals: there were once 5 source files, 3 entitlements, and 12 occurrences of literals.
    // Create configuration files for each, and when changing the developer account, make modifications in 16 places. The changes should only be made in the editing area.
    // Each submission requires manual selection; missing even one item may result in personal account being written into the repository.
    // Listing files one by one naturally makes the new source files a blind spot, therefore using directory traversal:
    // Adding a new Swift file automatically triggers this process, no one needs to remember to come back and update the list.
    const appGroupSources = [
      ...sourcesIn('ios/PressayKeyboard', ['.swift', '.m']),
      ...sourcesIn('ios/PressayMobile', ['.swift', '.m']),
      ...sourcesIn('ios/Shared', ['.swift']),
    ];

    expect(appGroupSources.length).toBeGreaterThanOrEqual(5);
    for (const file of appGroupSources) {
      expect(read(file)).not.toMatch(/group\.com\.[a-z.]+\.shared/);
    }
    const pbxproj = read('ios/PressayMobile.xcodeproj/project.pbxproj');

    expect(pbxproj).not.toMatch(/PRODUCT_BUNDLE_IDENTIFIER = com\./);
    expect(pbxproj).not.toMatch(/DEVELOPMENT_TEAM = [0-9A-Z]{10};/);
  });

  it('Android 非生产构建拥有独立 applicationId，不复用生产通知身份', () => {
    const gradle = read('android/app/build.gradle');
    // the product behavior: Non-production build identities are appended with a suffix from the main Identifier.
    // When reusing the production applicationId, debug and production installations cannot coexist, and the registration and authorization states of the shared channel are shared.
    const buildTypes = gradle.split('buildTypes {')[1] ?? '';
    for (const [name, suffix] of [
      ['debug', '.dev'],
      ['productionQa', '.qa'],
    ] as const) {
      const block = buildTypes.split(`${name} {`)[1]?.split('\n        }')[0] ?? '';
      expect(block).toContain(`applicationIdSuffix "${suffix}"`);
    }
    // Release refers to the production of the identity itself, without any suffixes.
    const release = buildTypes.split('release {')[1]?.split('\n        }')[0] ?? '';

    expect(release).not.toContain('applicationIdSuffix');
  });
});
