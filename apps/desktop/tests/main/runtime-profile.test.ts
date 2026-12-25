import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  configureRuntimeProfile,
  resetRuntimeProfileForTesting,
  resolveRuntimeProfile,
} from '../../src/main/runtime/runtime-profile.js';
import {
  PRESSAY_E2E_USER_DATA_ENV,
  resolveRuntimeProfileUserData as resolveE2EUserData,
} from '../../src/main/runtime/profile-data/e2e.js';
import { resolveRuntimeProfileUserData as resolveDevelopmentUserData } from '../../src/main/runtime/profile-data/development.js';
import { resolveRuntimeProfileUserData as resolveProductionUserData } from '../../src/main/runtime/profile-data/production.js';
import {
  PRESSAY_UPDATE_SMOKE_USER_DATA_ENV,
  resolveRuntimeProfileUserData as resolveUpdateSmokeUserData,
  updateSmokeRelaunchBindingName,
} from '../../src/main/runtime/profile-data/update-smoke.js';
import { runtimeProfileFromSearch, runtimeProfileLabel } from '../../src/shared/runtime-profile.js';
import { RUNTIME_PROFILE_DEFINITION as developmentDefinition } from '../../src/shared/runtime-profiles/development.js';
import { RUNTIME_PROFILE_DEFINITION as e2eDefinition } from '../../src/shared/runtime-profiles/e2e.js';
import { RUNTIME_PROFILE_DEFINITION as productionDefinition } from '../../src/shared/runtime-profiles/production.js';

const temporaryDirectories: string[] = [];
const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function temporaryDirectory(prefix = 'pressay-profile-'): string {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  resetRuntimeProfileForTesting();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('桌面 Runtime Profile', () => {
  it('正式版与开发版使用不同名称、identifier 和 userData', () => {
    const appDataDirectory = temporaryDirectory();
    const production = resolveRuntimeProfile({
      appDataDirectory,
      environment: {},
      definition: productionDefinition,
      resolveUserData: resolveProductionUserData,
    });
    const development = resolveRuntimeProfile({
      appDataDirectory,
      environment: {},
      definition: developmentDefinition,
      resolveUserData: resolveDevelopmentUserData,
    });

    expect(production).toMatchObject({
      kind: 'production',
      displayName: 'Pressay',
      identifier: 'ai.pressay.desktop',
      userDataDirectory: path.join(appDataDirectory, 'Pressay'),
      visualLabel: null,
      allowsUpdater: true,
    });
    expect(development).toMatchObject({
      kind: 'development',
      displayName: 'Pressay Dev',
      identifier: 'ai.pressay.desktop.dev',
      userDataDirectory: path.join(appDataDirectory, 'Pressay Dev'),
      visualLabel: 'DEV',
      allowsUpdater: false,
      allowsLoginItem: false,
      deepLinkProtocol: 'pressay-dev',
    });
  });

  it('Profile 来自构建定义，不由 Electron packaged 状态或运行时开关猜测', () => {
    expect(productionDefinition.kind).toBe('production');
    expect(developmentDefinition.kind).toBe('development');
    expect(e2eDefinition.kind).toBe('e2e');
  });

  it('E2E 未显式提供临时 userData 时启动即失败', () => {
    expect(() =>
      resolveRuntimeProfile({
        appDataDirectory: temporaryDirectory(),
        environment: { PRESSAY_E2E: '1' },
        definition: e2eDefinition,
        resolveUserData: resolveE2EUserData,
      }),
    ).toThrow(PRESSAY_E2E_USER_DATA_ENV);
  });

  it('E2E 拒绝临时目录外的路径', () => {
    const appDataDirectory = temporaryDirectory();

    expect(() =>
      resolveRuntimeProfile({
        appDataDirectory,
        environment: {
          PRESSAY_E2E: '1',
          [PRESSAY_E2E_USER_DATA_ENV]: appDataDirectory,
        },
        definition: e2eDefinition,
        resolveUserData: (directory, environment) =>
          resolveE2EUserData(directory, environment, temporaryDirectory('pressay-other-temp-')),
      }),
    ).toThrow('系统临时目录');
  });

  it('更新 smoke 只接受 Application Support 下本轮唯一的数据目录', () => {
    const appDataDirectory = temporaryDirectory('pressay-app-data-');
    const smokeRoot = path.join(appDataDirectory, 'Pressay Update Smoke');
    const smokeDirectory = path.join(smokeRoot, 'run-123');
    const productionDirectory = path.join(appDataDirectory, 'Pressay');
    mkdirSync(smokeDirectory, { recursive: true });
    mkdirSync(productionDirectory);

    expect(
      resolveUpdateSmokeUserData(appDataDirectory, {
        [PRESSAY_UPDATE_SMOKE_USER_DATA_ENV]: smokeDirectory,
      }),
    ).toBe(realpathSync(smokeDirectory));
    expect(() => resolveUpdateSmokeUserData(appDataDirectory, {})).toThrow(
      PRESSAY_UPDATE_SMOKE_USER_DATA_ENV,
    );
    expect(() =>
      resolveUpdateSmokeUserData(appDataDirectory, {
        [PRESSAY_UPDATE_SMOKE_USER_DATA_ENV]: productionDirectory,
      }),
    ).toThrow('Pressay Update Smoke');
  });

  it('更新 smoke 经 ShipIt 重开、启动环境丢失时，按 runner 写入的重启绑定找回本轮数据目录', () => {
    const appDataDirectory = temporaryDirectory('pressay-app-data-');
    const smokeRoot = path.join(appDataDirectory, 'Pressay Update Smoke');
    const smokeDirectory = path.join(smokeRoot, 'run-456');
    mkdirSync(smokeDirectory, { recursive: true });
    const bundle = path.resolve('/Applications/Pressay Update Smoke 4242.app');
    const executable = path.join(bundle, 'Contents/MacOS/Pressay');
    const binding = path.join(smokeRoot, updateSmokeRelaunchBindingName(bundle));

    // Before the runner writes the binding, a relaunch without the variable still fails closed.
    expect(() => resolveUpdateSmokeUserData(appDataDirectory, {}, executable)).toThrow(
      PRESSAY_UPDATE_SMOKE_USER_DATA_ENV,
    );
    writeFileSync(binding, JSON.stringify({ bundle, userDataDirectory: smokeDirectory }));
    expect(resolveUpdateSmokeUserData(appDataDirectory, {}, executable)).toBe(
      realpathSync(smokeDirectory),
    );
    // A binding written for another installed bundle is never borrowed.
    writeFileSync(
      binding,
      JSON.stringify({ bundle: '/Applications/Other.app', userDataDirectory: smokeDirectory }),
    );
    expect(() => resolveUpdateSmokeUserData(appDataDirectory, {}, executable)).toThrow('重启绑定');
    // A binding never widens the accepted location: it must still be a direct run directory.
    writeFileSync(binding, JSON.stringify({ bundle, userDataDirectory: appDataDirectory }));
    expect(() => resolveUpdateSmokeUserData(appDataDirectory, {}, executable)).toThrow(
      'Pressay Update Smoke',
    );
  });

  it('配置入口一次性应用显示名、数据目录和系统 identifier', () => {
    const appDataDirectory = temporaryDirectory();
    const application = {
      isPackaged: false,
      getPath: vi.fn(() => appDataDirectory),
      setPath: vi.fn(),
      setName: vi.fn(),
      setAppUserModelId: vi.fn(),
    };

    const profile = configureRuntimeProfile(application, {});

    expect(application.setName).toHaveBeenCalledWith('Pressay');
    expect(application.setPath).toHaveBeenCalledWith('userData', profile.userDataDirectory);
    expect(application.setAppUserModelId).toHaveBeenCalledWith('ai.pressay.desktop');
  });

  it('正式 Profile 忽略运行时 API override，非正式 Profile 才能使用测试源', () => {
    const apiClient = readFileSync(path.join(desktopRoot, 'src/main/api/api-client.ts'), 'utf8');

    expect(productionDefinition.apiBaseUrl).toBe('https://api.pressay.ai');
    expect(productionDefinition.allowsApiOverride).toBe(false);
    expect(developmentDefinition.allowsApiOverride).toBe(true);
    expect(apiClient).toContain('profile.allowsApiOverride');
  });

  it('正式安装包排除非正式图标，Dev 壳声明独立 identifier', () => {
    const builder = readFileSync(path.join(desktopRoot, 'electron-builder.yml'), 'utf8');
    const shell = readFileSync(
      path.join(desktopRoot, 'scripts/dev/prepare-electron-shell.mjs'),
      'utf8',
    );

    expect(builder).toContain("'!assets/appIconDev.png'");
    expect(builder).toContain("'!assets/appIconE2E.png'");
    expect(shell).toContain("identifier: 'ai.pressay.desktop.dev'");
    expect(shell).toContain("identifier: 'ai.pressay.desktop.e2e'");
  });
});

describe('渲染层 Profile 标识', () => {
  it('构建定义只给非正式 Profile 持久文字标识', () => {
    expect(runtimeProfileLabel()).toBeNull();
    expect(runtimeProfileFromSearch('?runtimeProfile=development')).toBe('production');
    expect(developmentDefinition.visualLabel).toBe('DEV');
    expect(e2eDefinition.visualLabel).toBe('E2E');
  });
});
