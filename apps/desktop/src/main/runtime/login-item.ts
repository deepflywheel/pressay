import type { Settings } from 'electron';

/**
 * Login initiation.
 *
 * No "Launched by Log-in" query for Windows log-in items (`wasOpenedAtLogin` only available on macOS).
 * Only one fixed parameter can be included in the startup parameters of the Run item. If no parameter is provided, each startup will be treated as a manual user start, and the main window will open as usual.
 * The login item for macOS 13+ is SMAppService: `openAsHidden` is invalid and does not accept startup parameters.
 */
export const LOGIN_LAUNCH_ARG = '--launched-at-login';

export function loginItemSettings(platform: NodeJS.Platform, openAtLogin: boolean): Settings {
  return platform === 'win32' ? { openAtLogin, args: [LOGIN_LAUNCH_ARG] } : { openAtLogin };
}

export function wasLaunchedAtLogin(
  platform: NodeJS.Platform,
  argv: readonly string[],
  readLoginItem: () => { readonly wasOpenedAtLogin?: boolean },
): boolean {
  if (platform === 'win32') return argv.includes(LOGIN_LAUNCH_ARG);
  return readLoginItem().wasOpenedAtLogin === true;
}
