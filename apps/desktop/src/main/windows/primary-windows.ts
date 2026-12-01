import { nativeTheme, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron';

import { darkColors, lightColors } from '../../shared/discord-colors.generated.js';
import { isHostNeutralRuntime } from '../runtime/runtime-profile.js';

/** Command+H only collapses these regular main windows; the floating layer is not included in this collection. */
const MAIN_WINDOW_KEYS = ['hub', 'login', 'onboarding'] as const;
type PrimaryWindowKey = (typeof MAIN_WINDOW_KEYS)[number];

/**
 * Presentation interface of the regular window.
 *
 * `show()` and `focus()` will activate the entire application, taking the keyboard focus away from the window that the user is currently working on.
 * This is precisely the root cause that makes automation impossible to work with simultaneously once it starts running. The host-neutral setting has been changed to only display without activation.
 * The capsule and notification are panel-type floating layers, which do not activate applications and do not follow this path.
 */
export function revealApplicationWindow(window: BrowserWindow, takeForeground: boolean): void {
  if (isHostNeutralRuntime()) {
    if (!window.isVisible()) window.showInactive();
    return;
  }
  window.show();
  if (takeForeground) window.focus();
}

/** The initial background color of non-transparent windows is set to HeroUI `background`, which follows the system color scheme (as specified in the product constitution "System Appearance"). This prevents the window from appearing white or black immediately upon opening. */
function windowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? darkColors.background : lightColors.background;
}

export class PrimaryWindows {
  /** Initiation wiring injection, window layer does not directly read account status. */
  private onboardingPending: () => boolean = () => false;

  constructor(
    private readonly get: (key: PrimaryWindowKey) => BrowserWindow | null,
    private readonly create: (
      key: PrimaryWindowKey,
      options: BrowserWindowConstructorOptions,
    ) => BrowserWindow,
  ) {}

  hide(): void {
    for (const key of MAIN_WINDOW_KEYS) {
      const window = this.get(key);
      if (window?.isVisible()) window.hide();
    }
  }

  /** The condition “Bootstrap has not completed yet” is applied here. After that, `openHub` becomes the only entrance to the main window, along with any associated gateways. */
  gateHubBehindOnboarding(pending: () => boolean): void {
    this.onboardingPending = pending;
  }

  /**
   * Open the main window. When the boot process is not completed, only the boot window is displayed: startup, Dock, tray, menu, deep link, and notification actions all pass through here.
   * The gate is placed at the entrance, and the newly added entrances will not fail to block.
   * No `route` - Just revert to: The currently open main window remains on the same page, and the new window appears on the homepage.
   */
  openHub(route?: string): BrowserWindow {
    if (this.onboardingPending()) return this.openOnboarding();
    const existing = this.get('hub');
    if (existing) {
      if (route) existing.webContents.send('windows:hub-route-requested', route);
      revealApplicationWindow(existing, true);
      return existing;
    }

    // Window geometry not saved (storage root directory list does not contain it): Opens centered at the default size each time.
    const window = this.create('hub', {
      width: 1040,
      height: 720,
      minWidth: 900,
      minHeight: 620,
      show: false,
      backgroundColor: windowBackgroundColor(),
      ...(process.platform === 'darwin'
        ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 20, y: 22 } }
        : { titleBarStyle: 'default' as const }),
    });

    window.once('ready-to-show', () => {
      revealApplicationWindow(window, false);
      window.webContents.send('windows:hub-route-requested', route ?? '/home');
    });
    return window;
  }

  openUpdateDialog(): void {
    const window = this.get('hub') ?? this.get('onboarding') ?? this.get('login') ?? this.openHub();
    revealApplicationWindow(window, true);
    const request = () => window.webContents.send('windows:hub-route-requested', '/check-update');
    if (window.webContents.isLoadingMainFrame())
      window.webContents.once('did-finish-load', request);
    else request();
  }

  openLogin(): BrowserWindow {
    return this.openEntryWindow('login');
  }

  openOnboarding(): BrowserWindow {
    return this.openEntryWindow('onboarding');
  }

  private openEntryWindow(key: 'login' | 'onboarding'): BrowserWindow {
    const existing = this.get(key);
    if (existing) {
      revealApplicationWindow(existing, true);
      return existing;
    }

    const window = this.create(key, {
      width: 1040,
      height: 720,
      minWidth: 940,
      minHeight: 660,
      ...(process.platform === 'darwin'
        ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 20, y: 26 } }
        : { titleBarStyle: 'default' as const }),
      closable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      backgroundColor: windowBackgroundColor(),
    });
    window.once('ready-to-show', () => revealApplicationWindow(window, false));
    return window;
  }
}
