import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DesktopDeviceFile } from '../storage/device-file.js';
import { app, Menu, nativeImage, Tray } from 'electron';

import { getRuntimeProfile, isHostNeutralRuntime } from '../runtime/runtime-profile.js';
import { windowManager } from '../windows/window-manager.js';

import { listAudioInputs } from '../audio/audio-inputs.js';
import { desktopNotifications } from '../notifications/desktop-notifications.js';
import { authStore } from '../account/auth-store.js';
import { deviceStore } from '../storage/device-store.js';
import { resolveInterfaceLocale } from '../settings/settings-view.js';
import { APP_VERSION } from '../app-version.js';
import { updateService } from '../updates/update-service.js';
import { buildTrayMenuState, type TrayUpdateItem } from './tray-status.js';
import { t } from '../../shared/i18n.js';

/**
 * Menu bar icon.
 *
 * Rebuild the menu each time it pops up instead of calling setContextMenu once:
 * The login status, microphone list, and update status in the menu will all change. The cached menu will display expiration information.
 */
let tray: Tray | null = null;

function trayIcon(): Electron.NativeImage {
  const assetRoot = path.dirname(fileURLToPath(import.meta.url));
  const image = nativeImage.createFromPath(
    path.join(
      assetRoot,
      '..',
      'assets',
      process.platform === 'win32' ? 'trayWindows.png' : 'trayTemplate.png',
    ),
  );
  // The template diagram enables macOS to automatically adapt the menu bar to dark/light colors and highlight states.
  image.setTemplateImage(process.platform === 'darwin');
  return image;
}

function buildMenu(): Menu {
  const settings = deviceStore.get();
  const { signedIn } = authStore.snapshot();
  const profile = getRuntimeProfile();
  const productName = profile.displayName;
  const locale = resolveInterfaceLocale();
  const menuState = buildTrayMenuState(
    locale,
    desktopNotifications.currentPassiveStatus(),
    updateService.current(),
    profile.allowsUpdater,
  );
  const statusItems: Electron.MenuItemConstructorOptions[] = menuState.passiveLabel
    ? [{ label: menuState.passiveLabel, enabled: false }, { type: 'separator' }]
    : [];

  if (!signedIn) {
    return Menu.buildFromTemplate([
      ...statusItems,
      {
        label: t(locale, 'tray.sign_in', { product: productName }),
        click: () => windowManager.openLogin(),
      },
      { type: 'separator' },
      ...(menuState.updateItem ? [electronUpdateMenuItem(menuState.updateItem)] : []),
      {
        label: t(locale, 'menu.quit', { product: productName }),
        accelerator: 'CommandOrControl+Q',
        click: () => app.quit(),
      },
    ]);
  }

  return Menu.buildFromTemplate([
    ...statusItems,
    {
      label: t(locale, 'tray.open', { product: productName }),
      click: () => windowManager.openHub(),
    },
    { label: t(locale, 'menu.history'), click: () => windowManager.openHub('/history') },
    { label: t(locale, 'menu.dictionary'), click: () => windowManager.openHub('/dictionary') },
    { type: 'separator' },
    {
      label: t(locale, 'menu.settings'),
      accelerator: 'CommandOrControl+,',
      click: () => windowManager.openHub('/settings'),
    },
    { label: t(locale, 'tray.microphone'), submenu: microphoneSubmenu(settings) },
    { type: 'separator' },
    { label: t(locale, 'tray.version', { version: APP_VERSION }), enabled: false },
    ...(menuState.updateItem ? [electronUpdateMenuItem(menuState.updateItem)] : []),
    {
      label: t(locale, 'menu.quit', { product: productName }),
      accelerator: 'CommandOrControl+Q',
      click: () => app.quit(),
    },
  ]);
}

/**
 * Microphone selection in the tray.
 *
 * The device list comes from the reporting cache of the sound capture renderer (the main process cannot enumerate media devices);
 * The list is empty when no report has been made or no permission is granted, with only "Automatic Selection" option available.
 * When a saved device is unplugged, there is no option to hide it: it remains selected, and the user decides which one to replace.
 */
function microphoneSubmenu(settings: DesktopDeviceFile): Electron.MenuItemConstructorOptions[] {
  const locale = resolveInterfaceLocale();
  const selectedId = settings.microphoneDeviceId;
  const devices = listAudioInputs();
  const selectedKnown =
    selectedId !== null && devices.some((device) => device.deviceId === selectedId);
  return [
    {
      label: t(locale, 'tray.microphone_auto'),
      type: 'radio',
      checked: selectedId === null,
      click: () => void deviceStore.update({ microphoneDeviceId: null }),
    },
    ...(selectedId !== null && !selectedKnown
      ? [
          {
            label: t(locale, 'tray.microphone_selected'),
            type: 'radio' as const,
            checked: true,
            enabled: false,
          },
        ]
      : []),
    ...devices.map((device) => ({
      label: device.label,
      type: 'radio' as const,
      checked: device.deviceId === selectedId,
      click: () => void deviceStore.update({ microphoneDeviceId: device.deviceId }),
    })),
  ];
}

/**
 * Update items in the tray.
 *
 * The menu is recreated each time it pops up, so what is read here is always the current state.
 * The ongoing checks and downloads are for demonstration purposes only. The options available are "Restart after completion" and "Recheck".
 */
function electronUpdateMenuItem(item: TrayUpdateItem): Electron.MenuItemConstructorOptions {
  return {
    label: item.label,
    enabled: item.enabled,
    ...(item.action === 'install-update'
      ? { click: () => void updateService.install() }
      : item.action === 'check-update'
        ? { click: () => windowManager.openUpdateDialog() }
        : {}),
  };
}

export function setupTray(): void {
  if (tray) return;
  // The menu bar slot is the only resource available throughout the machine: Every time the automation runs, it inserts an icon into the human menu bar.
  // The construction logic of the tray menu is covered by unit tests, and it is not necessary to actually occupy that slot.
  if (isHostNeutralRuntime()) return;
  tray = new Tray(trayIcon());
  const profile = getRuntimeProfile();
  tray.setToolTip(profile.displayName);
  /*
   * The resident menu bar slot belongs to the OS entry:
   * The non-production Profile must have a text label on the slot. Relying solely on tooltips is not sufficient.
   * It requires users to first suspect before hovering, while two slots with the same icon do not trigger suspicion.
   * The identifier here represents the Profile identity, not the prompt status; the tray does not represent the icon for status changes.
   * Refer to the product behavior; there is no conflict between the two.
   */
  if (profile.visualLabel) tray.setTitle(` ${profile.visualLabel}`);
  const popUp = (): void => tray?.popUpContextMenu(buildMenu());
  tray.on('click', popUp);
  tray.on('right-click', popUp);
}

export function destroyTray(): void {
  tray?.destroy();
  tray = null;
}
