import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Installation location access control.
 *
 * MacOS: Record accessibility permissions based on the executable file path. Double-clicking from the DMG file results in a different runtime path each time.
 * The authorization fails repeatedly, while the user only experiences "inconsistent shortcut functions". Therefore, this is a hard lockout.
 * There are only two options: "move in" or "exit". Leaving a "let's discuss later" option means leaving the problem unresolved on the machine.
 *
 * It is equally important that it **cannot** be triggered during development: the application should always run within the source code tree during development.
 */
const app = {
  isPackaged: true,
  // The access control settings are set earlier, and the interface language can only come from the system; the system language is provided in the mock.
  getLocale: vi.fn(() => 'en-US'),
  getPreferredSystemLanguages: vi.fn(() => ['en-US']),
  isInApplicationsFolder: vi.fn(() => false),
  moveToApplicationsFolder: vi.fn(() => true),
  quit: vi.fn(),
};
const dialog = {
  showMessageBoxSync: vi.fn((_options: { buttons: string[] }) => 0),
  showErrorBox: vi.fn(),
};

vi.mock('electron', () => ({ app, dialog }));
vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({ kind: 'production' }),
}));

const { decideInstallLocation, enforceInstallLocation } =
  await import('../../src/main/runtime/install-location.js');

beforeEach(() => {
  vi.clearAllMocks();
  app.isPackaged = true;
  app.isInApplicationsFolder.mockReturnValue(false);
  app.moveToApplicationsFolder.mockReturnValue(true);
  dialog.showMessageBoxSync.mockReturnValue(0);
  app.getPreferredSystemLanguages.mockReturnValue(['en-US']);
});

describe('decideInstallLocation', () => {
  it('打包后不在 /Applications 里要搬', () => {
    expect(
      decideInstallLocation({ packaged: true, platform: 'darwin', inApplicationsFolder: false }),
    ).toBe('must-move');
  });

  it('已经在 /Applications 里就放行', () => {
    expect(
      decideInstallLocation({ packaged: true, platform: 'darwin', inApplicationsFolder: true }),
    ).toBe('ok');
  });

  it('开发态应用可以从非标准安装目录启动', () => {
    // During development, the application runs within the source code tree, and if it is stopped, development cannot proceed.
    expect(
      decideInstallLocation({ packaged: false, platform: 'darwin', inApplicationsFolder: false }),
    ).toBe('ok');
  });

  it('非 macOS 不适用——TCC 是 macOS 独有的', () => {
    expect(
      decideInstallLocation({ packaged: true, platform: 'win32', inApplicationsFolder: false }),
    ).toBe('ok');
  });
});

// Enforce reading the actual process.platform; the specific migration process is only meaningful in macOS processes.
describe.skipIf(process.platform !== 'darwin')('enforceInstallLocation', () => {
  it('位置合规时既不弹窗也不打断启动', () => {
    app.isInApplicationsFolder.mockReturnValue(true);

    expect(enforceInstallLocation()).toBe(true);
    expect(dialog.showMessageBoxSync).not.toHaveBeenCalled();
  });

  it('开发态应用从非标准安装目录启动时不显示安装提示', () => {
    app.isPackaged = false;

    expect(enforceInstallLocation()).toBe(true);
    expect(dialog.showMessageBoxSync).not.toHaveBeenCalled();
  });

  it('只给两个选项：搬过去或退出', () => {
    enforceInstallLocation();

    expect(dialog.showMessageBoxSync.mock.calls[0]?.[0]?.buttons).toHaveLength(2);
  });

  /*
   * This window pops up before the settings are displayed, and the interface language can only be the system language.
   * It once had full hardcoded Simplified Chinese: The English user encounters an incomprehensible blocking window the first time they start the program.
   * And it doesn't even mention 'talk about it later'.
   */
  it('按系统语言说话，不退化成简体中文', () => {
    app.getPreferredSystemLanguages.mockReturnValue(['en-GB']);
    app.moveToApplicationsFolder.mockReturnValue(false);

    enforceInstallLocation();

    const options = dialog.showMessageBoxSync.mock.calls[0]?.[0] as unknown as {
      buttons: string[];
      title: string;
      message: string;
      detail: string;
    };
    for (const text of [...options.buttons, options.title, options.message, options.detail]) {
      expect(text).not.toMatch(/\p{Script=Han}/u);
    }

    expect(
      dialog.showErrorBox.mock.calls[0]?.every?.((text: string) => !/\p{Script=Han}/u.test(text)),
    ).toBe(true);
  });

  it('用户选搬迁 → 调 moveToApplicationsFolder，并中止本次启动', () => {
    // After the relocation is successful, Electron will restart an instance from the new location. Currently, this instance must be stopped here.
    expect(enforceInstallLocation()).toBe(false);
    expect(app.moveToApplicationsFolder).toHaveBeenCalled();
    expect(dialog.showErrorBox).not.toHaveBeenCalled();
  });

  it('用户选退出 → 退出，且不搬迁', () => {
    dialog.showMessageBoxSync.mockReturnValue(1);

    expect(enforceInstallLocation()).toBe(false);
    expect(app.moveToApplicationsFolder).not.toHaveBeenCalled();
    expect(app.quit).toHaveBeenCalled();
  });

  it('搬迁失败时告诉用户怎么手动做，而不是默默继续', () => {
    app.moveToApplicationsFolder.mockReturnValue(false);

    expect(enforceInstallLocation()).toBe(false);
    expect(dialog.showErrorBox).toHaveBeenCalled();
    expect(app.quit).toHaveBeenCalled();
  });

  it('moveToApplicationsFolder 抛异常也当失败处理', () => {
    app.moveToApplicationsFolder.mockImplementation(() => {
      throw new Error('权限不足');
    });

    expect(enforceInstallLocation()).toBe(false);
    expect(dialog.showErrorBox).toHaveBeenCalled();
  });
});
