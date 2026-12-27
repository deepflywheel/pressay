import { HUB_SHORTCUTS } from '../../shared/hub-shortcuts.js';
import { Menu } from 'electron';

import { getRuntimeProfile } from '../runtime/runtime-profile.js';
import { windowManager } from '../windows/window-manager.js';

import { hostGateway } from '../system/host-gateway.js';
import { resolveInterfaceLocale } from '../settings/settings-view.js';
import { localizedWebUrl, t } from '../../shared/i18n.js';

/**
 * Application menu.
 *
 * Most items use "role" to have localized copy and standard shortcut keys provided by the system.
 * Only Pressay's own entry point needs to be written by hand. The role in the Edit menu is necessary—
 * Without them, the Cmd+C/V/A actions in the rendering layer do not work on macOS.
 */
export function setupApplicationMenu(): void {
  if (process.platform === 'win32') {
    Menu.setApplicationMenu(null);
    return;
  }
  const profile = getRuntimeProfile();
  const productName = profile.displayName;
  const locale = resolveInterfaceLocale();
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: productName,
        submenu: [
          { role: 'about', label: t(locale, 'menu.about', { product: productName }) },
          { type: 'separator' },
          {
            label: t(locale, 'menu.settings'),
            accelerator: `Command+${HUB_SHORTCUTS['/settings']}`,
            click: () => windowManager.openHub('/settings'),
          },
          { label: t(locale, 'menu.onboarding'), click: () => windowManager.openOnboarding() },
          // The backend is already conducting automatic checks. This item is provided as an exit for those who prefer to know now.
          ...(profile.allowsUpdater
            ? [
                {
                  label: t(locale, 'menu.check_updates'),
                  click: () => windowManager.openUpdateDialog(),
                },
              ]
            : []),
          { type: 'separator' },
          { role: 'services', label: t(locale, 'menu.services') },
          { type: 'separator' },
          // Do not use hide role: Command+H only collapses the regular main window, while the capsule and workspace remain in place.
          {
            label: t(locale, 'menu.hide_main_windows'),
            accelerator: 'Command+H',
            click: () => windowManager.hideMainWindows(),
          },
          { role: 'hideOthers', label: t(locale, 'menu.hide_others') },
          { role: 'unhide', label: t(locale, 'menu.show_all') },
          { type: 'separator' },
          { role: 'quit', label: t(locale, 'menu.quit', { product: productName }) },
        ],
      },
      {
        label: t(locale, 'menu.edit'),
        submenu: [
          { role: 'undo', label: t(locale, 'menu.undo') },
          { role: 'redo', label: t(locale, 'menu.redo') },
          { type: 'separator' },
          { role: 'cut', label: t(locale, 'menu.cut') },
          { role: 'copy', label: t(locale, 'menu.copy') },
          { role: 'paste', label: t(locale, 'menu.paste') },
          { role: 'selectAll', label: t(locale, 'menu.select_all') },
        ],
      },
      {
        label: t(locale, 'menu.window'),
        submenu: [
          { role: 'minimize', label: t(locale, 'menu.minimize') },
          { role: 'close', label: t(locale, 'menu.close') },
          { type: 'separator' },
          {
            label: t(locale, 'menu.home'),
            accelerator: `Command+${HUB_SHORTCUTS['/home']}`,
            click: () => windowManager.openHub('/home'),
          },
          {
            label: t(locale, 'menu.history'),
            accelerator: `Command+${HUB_SHORTCUTS['/history']}`,
            click: () => windowManager.openHub('/history'),
          },
          {
            label: t(locale, 'menu.dictionary'),
            accelerator: `Command+${HUB_SHORTCUTS['/dictionary']}`,
            click: () => windowManager.openHub('/dictionary'),
          },
          { type: 'separator' },
          { role: 'front', label: t(locale, 'menu.bring_all_front') },
        ],
      },
      {
        label: t(locale, 'menu.help'),
        submenu: [
          {
            label: t(locale, 'menu.website'),
            click: () => void hostGateway.openExternal(localizedWebUrl(locale)),
          },
          {
            label: t(locale, 'menu.help_center'),
            click: () => void hostGateway.openExternal(localizedWebUrl(locale, '/help')),
          },
        ],
      },
    ]),
  );
}
