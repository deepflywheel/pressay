import { app, dialog } from 'electron';

import { t } from '../../shared/i18n.js';
import { getRuntimeProfile } from './runtime-profile.js';

import { resolveSystemDisplayLocale } from '../system/system-locale.js';

/**
 * Installation location access control.
 *
 * The accessibility permission (TCC) for macOS records the path to the executable file. Users can run it directly by double-clicking from the DMG file.
 * Each mount results in a new path, so the process of "authorization" needs to be repeated for each instance.
 * And what users perceive is just "It was working fine yesterday, but today the shortcut keys are not working anymore", with no one ever being able to find the reason.
 *
 * So here it is: a strict lockdown, no hints. Either move to /Applications or quit.
 * Leaving a third path ("speak about it later") is equivalent to leaving an inevitable recurring failure on the user's machine.
 */

export type InstallLocationDecision =
  /** Location is correct, or this environment may not be applicable (development state, non-macOS). */
  'ok' | 'must-move';

export function decideInstallLocation(environment: {
  packaged: boolean;
  platform: NodeJS.Platform;
  inApplicationsFolder: boolean;
}): InstallLocationDecision {
  // The development state runs in the source code tree, never meeting the conditions; stopping it before packaging will make development impossible.
  if (!environment.packaged) return 'ok';
  if (environment.platform !== 'darwin') return 'ok';
  return environment.inApplicationsFolder ? 'ok' : 'must-move';
}

/**
 * Returning false indicates that the caller should immediately stop the initiation process.
 * Must be called after `app.whenReady()` — the dialog box depends on being ready.
 */
export function enforceInstallLocation(): boolean {
  // isInApplicationsFolder only exists on macOS, so please check it on the platform first.
  const productionPackage = app.isPackaged && getRuntimeProfile().kind === 'production';
  const applicable = process.platform === 'darwin' && productionPackage;
  const decision = decideInstallLocation({
    packaged: productionPackage,
    platform: process.platform,
    inApplicationsFolder: applicable ? app.isInApplicationsFolder() : true,
  });
  if (decision === 'ok') return true;

  // This window was set earlier than expected: `device.json` / `account.json` has not been read yet, and the interface language is unparseable.
  // So, the result normalized in the system language—returning to simplified Chinese means aligning the English and Traditional Chinese users.
  // The first startup encounters an incomprehensible blocking window, and there is no third way out.
  const locale = resolveSystemDisplayLocale();
  const response = dialog.showMessageBoxSync({
    type: 'warning',
    buttons: [t(locale, 'install.move'), t(locale, 'install.quit')],
    defaultId: 0,
    cancelId: 1,
    title: t(locale, 'install.title'),
    message: t(locale, 'install.message'),
    detail: t(locale, 'install.detail'),
  });

  if (response !== 0) {
    app.quit();
    return false;
  }

  // When the relocation is successful, Electron will automatically restart the instance in the new location, and the current process will exit accordingly.
  const moved = safeMoveToApplicationsFolder();
  if (!moved) {
    dialog.showErrorBox(t(locale, 'install.move_failed'), t(locale, 'install.move_failed_detail'));
    app.quit();
  }
  return false;
}

function safeMoveToApplicationsFolder(): boolean {
  try {
    return app.moveToApplicationsFolder({
      // Direct overwrite if the target location already has an application with the same name: The user selects "Move Over".
      // Ask "should we replace it" again, just asking the same question twice.
      conflictHandler: () => true,
    });
  } catch {
    return false;
  }
}
