import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  app,
  BrowserWindow,
  nativeTheme,
  screen,
  type BrowserWindowConstructorOptions,
} from 'electron';

import type { FloatingBarAlert } from '../../shared/alerts.js';
import { darkColors, lightColors } from '../../shared/discord-colors.generated.js';
import { getRuntimeProfile } from '../runtime/runtime-profile.js';
import { RUNTIME_PROFILE_QUERY_PARAMETER } from '../../shared/runtime-profile.js';
import type { CapsulePresentation } from '../../shared/ipc-contract.js';
import {
  NOTICE_FADE_MS,
  NOTICE_SURFACE_INSET_PX,
  PILL_COMPLETE_TOTAL_MS,
} from '../../shared/surface-motion.js';
import { logger } from '../diagnostics/logger.js';
import { hostGateway } from '../system/host-gateway.js';
import { nativeHelper } from '../system/native-helper.js';
import {
  anchoredSurfaceX,
  CAPSULE_HIT_SIZE,
  capsuleAlertBounds,
  desktopNoticeBounds,
  SURFACE_BOTTOM_GAP,
  surfaceAnchorFrame,
} from './surface-geometry.js';
import {
  attachSurfaceRendererRecovery,
  reconcileSurfaceOnLoad,
} from './surface-renderer-lifecycle.js';
import { alertRevealMode, alertRevealDelayMs, type AlertRevealMode } from './alert-choreography.js';
import { preventWindowActivation } from './panel-activation.js';
import { ACCESSIBILITY_GUIDE_HEIGHT, presentAccessibilityGuide } from './accessibility-guide.js';
import { PrimaryWindows, revealApplicationWindow } from './primary-windows.js';

/**
 * Window management.
 *
 * Each window entrance uses a separate renderer and shares a common preload. There are three standard windows: Hub, Login, and Guide.
 * Two floating panels: The capsule appears only during the run and never takes control of the keyboard. The notification is placed above the capsule.
 * There is another resident, invisible audio rendering engine that handles the microphone and voice pipeline.
 * The product does not have an editing area, nor a standby surface.
 */

/** Runtime facts of the complete WindowKey set; the type is derived from it, and they cannot branch apart. */
export const WINDOW_KEYS = [
  'hub',
  'login',
  'onboarding',
  'accessibility-guide',
  'capsule',
  'audio',
  'alert',
  'translation',
] as const;

export type WindowKey = (typeof WINDOW_KEYS)[number];

/**
 * auth Unbind the exemption list for clearing the room:
 * Only the login window does not carry account information—it is the destination after logging out.
 */
const AUTH_CLEAR_EXEMPT_WINDOW_KEYS = ['login'] as const satisfies readonly WindowKey[];

/**
 * Windows that must be destroyed when logging out/session expires: Derived from the complete set of WindowKeys, explicitly exempted.
 * Instead of a handwritten list. The handwritten list once missed a window, allowing the oral text of the previous account to be entered and survive.
 * Added default cleanup list for new windows: Exemptions for unmarked destruction will also destroy an empty window, but reverse exemptions will not occur again.
 */
export const ACCOUNT_CONTENT_WINDOW_KEYS: readonly WindowKey[] = WINDOW_KEYS.filter(
  (key) => !(AUTH_CLEAR_EXEMPT_WINDOW_KEYS as readonly WindowKey[]).includes(key),
);

const rendererRoot = path.dirname(fileURLToPath(import.meta.url));

/** Each entry corresponds to an HTML file; the same path as the vite dev server under dev. */
const ENTRY_FILES: Record<WindowKey, string> = {
  hub: 'hub.html',
  login: 'login.html',
  onboarding: 'onboarding.html',
  'accessibility-guide': 'accessibility-guide.html',
  capsule: 'capsule.html',
  audio: 'audio.html',
  alert: 'alert.html',
  translation: 'translation.html',
};

/** The initial size of the floating layer is effective only before the rendering layer reports the actual content size for the first time. */
const CAPSULE_INITIAL_SIZE = CAPSULE_HIT_SIZE;
const ALERT_INITIAL_SIZE = { width: 320, height: 96 };
/** The audio renderer is never displayed; the size is only a required placeholder for BrowserWindow. */
const AUDIO_WINDOW_SIZE = { width: 1, height: 1 } as const;

/**
 * The floating layer is a floating tool panel, not a system status window: it is above the regular host window, but must give way to others.
 * Dock, taskbar, system menu, modal panel, and input method candidate window.
 */
const SURFACE_WINDOW_LEVEL = 'floating' as const;
/**
 * Electron 39 on Windows will move the floating status bar to the taskbar after `SetWindowPos`.
 * The result HWND discards `WS_EX_TOPMOST` as well, and the normal window can cover the surface the next time it is activated.
 * The pop-up-menu is the first file that does not follow the behind-taskbar branch; Pressay still operates within the workArea.
 * Appears above the taskbar and does not continuously occupy the Z-order. The temporarily displayed system UI that appears later still remains above naturally.
 */
const WINDOWS_SURFACE_WINDOW_LEVEL = 'pop-up-menu' as const;
type SurfaceRelativeLevel = 0 | 1 | 2 | 3;

/**
 * Converge the floating layer to the floating tool panel file.
 *
 * The hidden windows in Windows may only retain the pinned status within Electron after `showInactive()`.
 * There is a native HWND, but no `WS_EX_TOPMOST`. Explicit re-platforming through normal steps is required to restore the state.
 * The system window is actually activated; it only executes when the creation, visibility, and presentation state converge, without continuously competing for the Z-order.
 * The input method candidate window and the system's temporary UI can still naturally cover Pressay.
 *
 * `relativeLevel` Only effective on macOS; the display order within the Windows family is maintained sequentially.
 */
function setSurfaceWindowLevel(window: BrowserWindow, relativeLevel: SurfaceRelativeLevel): void {
  if (process.platform === 'win32') {
    window.setAlwaysOnTop(false);
    window.setAlwaysOnTop(true, WINDOWS_SURFACE_WINDOW_LEVEL);
    return;
  }
  window.setAlwaysOnTop(true, SURFACE_WINDOW_LEVEL, relativeLevel);
}

/**
 * The native show in Windows may still perform a style synchronization after the current call stack returns, after the last one has dropped.
 * `WS_EX_TOPMOST` Clear. Only review the boundary transition from hidden to visible with a delay, without using a persistent timer to preempt the leveling process.
 */
function settleSurfaceWindowLevelAfterReveal(
  window: BrowserWindow,
  relativeLevel: SurfaceRelativeLevel,
): void {
  if (process.platform !== 'win32') return;
  setImmediate(() => {
    if (window.isDestroyed() || !window.isVisible()) return;
    setSurfaceWindowLevel(window, relativeLevel);
  });
}

/** Display but do not preempt the keyboard; the window converges immediately after being visible, and a review is performed once the native Windows show is completed. */
function showSurfaceInactive(window: BrowserWindow, relativeLevel: SurfaceRelativeLevel): void {
  const wasVisible = window.isVisible();
  if (!wasVisible) window.showInactive();
  setSurfaceWindowLevel(window, relativeLevel);
  if (!wasVisible) settleSurfaceWindowLevelAfterReveal(window, relativeLevel);
}

function preloadPath(): string {
  return path.join(rendererRoot, 'preload.cjs');
}

function runtimeProfileIconPath(): string | null {
  const iconFileName = getRuntimeProfile().iconFileName;
  return iconFileName ? path.join(rendererRoot, '..', 'assets', iconFileName) : null;
}

function baseWebPreferences(): Electron.WebPreferences {
  return {
    preload: preloadPath(),
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: false,
  };
}

class WindowManager {
  private readonly windows = new Map<WindowKey, BrowserWindow>();
  private readonly primary = new PrimaryWindows(
    (key) => this.get(key),
    (key, options) => this.create(key, { ...options, webPreferences: baseWebPreferences() }),
  );
  private readonly accessibilityDragItems = new WeakMap<Electron.WebContents, Electron.Item>();

  /** Multiple surface windows will receive the entire application hide event simultaneously, with restoration scheduled only once. */
  private applicationHideRecoveryTimer: NodeJS.Timeout | null = null;
  private surfaceDisplayId: number | null = null;
  /** The edge of the system bar used during the last positioning; 'undefined' indicates it has not been positioned yet. */
  private surfaceSystemBarTop: number | null | undefined;
  /** The display geometry subscription is only available once; the screen module must be accessible after the app is ready. */
  private displayMetricsWatched = false;
  /**
   * The visible form of the capsule at this moment is reported by the capsule renderer.
   *
   * It is derived only from its idempotence: `idle`, which means there are no capsules on the screen. The rendering layer has a completed rhythm for capturing the image.
   * The main process hides the window only after it says "exit completed", without guessing when the animation ends.
   */
  private capsulePresentation: CapsulePresentation = 'idle';
  /** The moment of capsule entry completion: The final state notification will only appear on the screen after the progress reaches `motion-pill-complete`. */
  private capsuleCompleteAt = 0;
  /**
   * The current prompt instance is latched when it first appears on the screen; it is re-evaluated only when another instance is changed, and does not participate in the calculation of landing points.
   */
  private alertRevealMode: AlertRevealMode | null = null;
  private alertRevealTimer: NodeJS.Timeout | null = null;
  /** Exit in progress: The window remains visible until it fades out after exiting the rendering layer (`motion-fade`), and any new notifications will be canceled during this period. */
  private alertLeaveTimer: NodeJS.Timeout | null = null;
  /** Current prompt instance; the semantic presentation, except for the text, is derived from the contract by id. */
  private alertPresentation: FloatingBarAlert | null = null;
  private alertVisibleAt: { instanceId: string; at: number } | null = null;
  private alertVisibilityWaiters = new Map<string, (at: number | null) => void>();

  /** The delivery is considered complete only after the size and completion are confirmed, and the window is actually displayed. */
  whenAlertVisible(instanceId: string): Promise<number | null> {
    if (this.alertVisibleAt?.instanceId === instanceId)
      return Promise.resolve(this.alertVisibleAt.at);
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), 20_000);
      const finish = (at: number | null): void => {
        clearTimeout(timer);
        this.alertVisibilityWaiters.delete(instanceId);
        resolve(at);
      };
      this.alertVisibilityWaiters.set(instanceId, finish);
    });
  }
  /**
   * The current prompt determines whether to allow the screen to be displayed, decided by the prompt center:
   * Reply and teaching are available at any time; generally hidden in passive state during standby, displayed during idle time according to the desktop update rules when updates are ready.
   */
  private alertOnScreen = false;
  private alertSize = { ...ALERT_INITIAL_SIZE };
  /**
   * Has the rendering layer ever reported dimensions for this specific prompt?
   *
   * If it doesn't report, it's not displayed or shown: In the frame where the window size lags behind the content, the user sees a prompt that is cut off by half.
   * `ALERT_INITIAL_SIZE` Is just a placeholder used when creating windows; its size is not equal to that of any actual prompt.
   */
  private alertSizeMeasured = false;
  /**
   * "Current prompt is actually on screen" latest fact, only storing the latest value, no queuing.
   *
   * Delivery is asynchronous (see `notifyAlertSurfaceVisibility`). Two rapid switches are performed independently.
   * The boolean value at that moment; the latecomer will rewrite the conclusion back to the past tense. Only this field is read-only for callbacks.
   */
  private alertSurfaceVisible: boolean | null = null;
  private capsuleSize: { width: number; height: number } = { ...CAPSULE_INITIAL_SIZE };

  get(key: WindowKey): BrowserWindow | null {
    const window = this.windows.get(key);
    return window && !window.isDestroyed() ? window : null;
  }

  /** All surviving window broadcast events. The rendering layer decides whether to take them into account or not. */
  broadcast(channel: string, ...args: unknown[]): void {
    for (const window of this.windows.values()) {
      if (!window.isDestroyed()) window.webContents.send(channel, ...args);
    }
  }

  /**
   * Send a message to a window.
   *
   * When the window is just created and the page has not yet been fully loaded, the message sent by `webContents.send` will disappear out of nowhere.
   * No errors or retries were reported; the behavior was "nothing happened when the shortcut key was pressed". Therefore, this is a one-time occurrence for the caller.
   * `did-finish-load`: Let each call point handle the judgment itself; sooner or later, one will be missed.
   */
  send(key: WindowKey, channel: string, ...args: unknown[]): void {
    const window = this.get(key);
    if (!window) return;
    if (window.webContents.isLoading()) {
      window.webContents.once('did-finish-load', () => {
        if (!window.isDestroyed()) window.webContents.send(channel, ...args);
      });
      return;
    }
    window.webContents.send(channel, ...args);
  }

  /**
   * MacOS Command+H semantics: Hides the main window, returns focus to the previous application, and keeps the floating layer in place.
   * app.hide/show is performed within the same call, used only to properly transition the main window to the active state; the previously hidden main window
   * Will not be brought back by show, current surface is not activated for recovery, no visible hidden state is generated.
   */
  hideMainWindows(): void {
    this.close('accessibility-guide');
    this.primary.hide();
    if (process.platform !== 'darwin') return;
    app.hide();
    app.show();
    this.applySurfacePresentation();
  }

  close(key: WindowKey): void {
    const window = this.get(key);
    if (!window) return;
    this.windows.delete(key);
    window.destroy();
  }

  closeAll(): void {
    if (this.applicationHideRecoveryTimer) {
      clearTimeout(this.applicationHideRecoveryTimer);
      this.applicationHideRecoveryTimer = null;
    }
    for (const key of [...this.windows.keys()]) this.close(key);
  }

  gateHubBehindOnboarding(pending: () => boolean): void {
    this.primary.gateHubBehindOnboarding(pending);
  }

  openHub(route?: string): BrowserWindow {
    return this.primary.openHub(route);
  }

  openUpdateDialog(): void {
    this.primary.openUpdateDialog();
  }

  openLogin(): BrowserWindow {
    return this.primary.openLogin();
  }

  openOnboarding(): BrowserWindow {
    return this.primary.openOnboarding();
  }

  async openAccessibilityGuide(
    onboarding: BrowserWindow,
    isAuthorized: () => boolean,
  ): Promise<void> {
    if (process.platform !== 'darwin' || !app.isPackaged || onboarding.isDestroyed()) return;
    const existing = this.get('accessibility-guide');
    if (existing) return;
    // Drag the running application bundle, so moved or renamed copies keep their own system identity.
    const file = path.resolve(process.execPath, '../../..');
    if (path.extname(file).toLowerCase() !== '.app') return;
    const icon = await app.getFileIcon(file).catch(() => null);
    if (
      !icon ||
      icon.isEmpty() ||
      onboarding.isDestroyed() ||
      !onboarding.isVisible() ||
      isAuthorized() ||
      this.get('accessibility-guide')
    )
      return;

    const guide = this.create('accessibility-guide', {
      width: 440,
      height: ACCESSIBILITY_GUIDE_HEIGHT,
      frame: false,
      type: 'panel',
      show: false,
      acceptFirstMouse: true,
      resizable: false,
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors
        ? darkColors.background
        : lightColors.background,
      webPreferences: baseWebPreferences(),
    });
    this.accessibilityDragItems.set(guide.webContents, { file, icon });
    this.applyAllSpaces(guide);
    presentAccessibilityGuide(guide, onboarding, {
      readSettingsWindow: () => nativeHelper.settingsWindowBounds(guide.isFocused()),
      workAreaFor: (bounds) => screen.getDisplayMatching(bounds).workArea,
    });
  }

  dragAccessibilityApplication(sender: Electron.WebContents): void {
    const guide = this.get('accessibility-guide');
    if (guide?.webContents !== sender || !guide.isVisible()) return;
    const item = this.accessibilityDragItems.get(sender);
    if (item) sender.startDrag(item);
  }

  /* ---------------------------- Floating Layer ---------------------------- */

  /**
   * Surface created as process is created: Audio renderer is persistent and invisible, capsules and notifications appear and disappear as needed.
   *
   * "Stepping aside is a geometric fact, not a runtime state: the capsule window is only as large as its content, and the rendering layer handles it accordingly."
   * `windows:resize-surface` Report your own external dimensions, and the main process will set the bounds accordingly.
   * The capsule window is not visible on the screen during standby, and `setIgnoreMouseEvents` does not appear in the code library.
   */
  ensureSurfaces(): void {
    this.ensureAudio();
    this.ensureCapsule();
    this.ensureAlert();
    this.watchDisplayMetrics();
    // Every path that passes through here (start, gesture, completion of guidance) is automatically toggled once.
    // When the surface gets stuck in incorrect display, any gesture can fix it, rather than waiting for a specific exit.
    this.applySurfacePresentation();
  }

  /**
   * Windows may rearrange the position of the owner window and the floating layer when the regular windows in the same process are blurred; this occurs after the application switching is completed.
   * Re-define the true family relationship once more. Only the Z-order is changed here; the focus is not taken away. The user remains in the new host application.
   */
  reassertSurfaceWindowLevelsAfterApplicationBlur(): void {
    this.scheduleSurfaceWindowLevelReconciliation();
  }

  /** After all the current round of show synchronization is completed, then proceed with the finalization based on the actual family relationships in Windows. */
  private scheduleSurfaceWindowLevelReconciliation(): void {
    if (process.platform !== 'win32') return;
    setImmediate(() => {
      this.reassertVisibleSurfaceWindowLevels();
    });
  }

  /** Declarations are ordered from high to low; notifications explicitly restore the internal order of the family at the end. */
  private reassertVisibleSurfaceWindowLevels(): void {
    const surfaces = [
      ['alert', 3],
      ['translation', 3],
      ['capsule', 1],
    ] as const satisfies ReadonlyArray<readonly [WindowKey, SurfaceRelativeLevel]>;
    for (const [key, relativeLevel] of surfaces) {
      const window = this.get(key);
      if (window?.isVisible()) setSurfaceWindowLevel(window, relativeLevel);
    }
    this.raiseAlertWithinFamily();
  }

  /**
   * Sound capture renderer: The host for microphones, provider channels, and organized pipelines.
   *
   * It is a window that never appears: no screen space is occupied, yet it constantly runs its own renderer.
   * Thus, the audio channel can be preheated in one place, without the need to split the voice pipeline into two processes for synchronization.
   * Its abnormal exit means this run failed: The main process started a new renderer first.
   * The controller will then handle the unified failure entry point—recent text has been frozen in the main process for each revision.
   */
  private ensureAudio(): BrowserWindow {
    const existing = this.get('audio');
    if (existing) return existing;

    const window = this.create('audio', {
      ...AUDIO_WINDOW_SIZE,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: {
        ...baseWebPreferences(),
        // The invisible window will be throttled by Chromium by default; the audio capture callback cannot be downmixed.
        backgroundThrottling: false,
      },
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return;
      if (!window.isDestroyed()) window.webContents.reload();
      void import('../voice/voice-run-controller.js').then(({ voiceRunController }) => {
        voiceRunController.reportRendererFailure();
      });
    });
    return window;
  }

  private ensureCapsule(): BrowserWindow {
    const existing = this.get('capsule');
    if (existing) return existing;

    const window = this.create('capsule', {
      ...CAPSULE_INITIAL_SIZE,
      ...(process.platform === 'darwin'
        ? { type: 'panel' as const, enableLargerThanScreen: true }
        : {}),
      frame: false,
      /*
       * The borderless window still has the Titled mask by default, but the title bar is hidden: that hidden area covers about 28px of the top of the window.
       * A capsule with a height of 34px and two buttons is located inside. Clicking on it will activate the title bar path instead of the page.
       * The shape of the capsule is determined by its own clip-path. There is no need for system rounded corners; it should be Borderless directly.
       */
      roundedCorners: false,
      // The capsule is in the shape of a pill, only as large as its own external rectangle; the transparent pixels at the four corners are closely attached to the capsule's body.
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      // The capsule does not enter the keyboard focus chain; "Clicking does not activate the application" is not covered by this mechanism. See preventWindowActivation below.
      focusable: false,
      /*
       * In macOS, the first click on a non-key window is defaulted to only activating the window, without being delivered to the page.
       * The two buttons are alternative names for the existing exit option; the first click must lead to it. This option simply "clicks to reach the next page".
       * Orthogonal to activation: Without it, no click can be received; with it, the application is still activated.
       */
      acceptFirstMouse: true,
      skipTaskbar: true,
      show: false,
      webPreferences: baseWebPreferences(),
    });

    setSurfaceWindowLevel(window, 1);
    this.applyAllSpaces(window);
    window.setFullScreenable(false);
    // Clicking the two buttons does not activate Pressay: Neither `type: 'panel'` nor `focusable: false` works.
    // Only the "Prevent Activation" tag of WindowServer can be applied, and the tag is applied by the native module (panel-activation.ts).
    preventWindowActivation(window);
    this.attachAlertToSurfaceGeometry(window);
    reconcileSurfaceOnLoad(window, () => this.applySurfacePresentation());
    return window;
  }

  /**
   * The system recalculates the notification drop point when the system anchor changes; only screen facts are read, not the real-time boundaries of capsules.
   *
   * Hang on to the window's own geometric events, rather than each call to bounds: Call points will be added, and geometric events will not be missed.
   */
  private attachAlertToSurfaceGeometry(window: BrowserWindow): void {
    const follow = (): void => this.positionAlert();
    window.on('move', follow);
    window.on('resize', follow);
  }

  /**
   * Visible across spaces and full screen. `skipTransformProcessType: true` cannot be omitted:
   * Otherwise, Electron will elevate the process from accessory to regular, the Dock icon will flash, and the focus will be taken by the regular process.
   */
  private applyAllSpaces(window: BrowserWindow): void {
    if (process.platform !== 'darwin') return;
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    window.setHiddenInMissionControl(true);
  }

  /**
   * Custom Command+H only hides the regular main window; this will continue to block system scripts or future code that might accidentally trigger app.hide().
   * The normal display and hide of the single window can also cause it to hide, so it's better to delay the check using app.isHidden() to distinguish whether the entire application is hidden.
   */
  private scheduleApplicationHideRecovery(): void {
    if (process.platform !== 'darwin' || this.applicationHideRecoveryTimer) return;
    this.applicationHideRecoveryTimer = setTimeout(() => {
      this.applicationHideRecoveryTimer = null;
      if (!app.isHidden()) return;
      logger.event('warn', {
        eventName: 'desktop.surface.application_hide.recovered',
      });
      app.show();
      this.applySurfacePresentation();
    }, 0);
  }

  /**
   * Converging presentation state to window facts:
   * The capsule is only reported as non-idle in the rendering layer; the notification is only present when the prompt center allows it to be displayed and the size has been measured.
   * Even if the capsule is not present, it will still be positioned according to the standard capsule geometry. Positioning and display are done together, and the system can self-heal in cases of redundancy.
   */
  private applySurfacePresentation(): void {
    const capsule = this.get('capsule');
    if (capsule) {
      this.positionSurface();
      if (this.capsulePresentation !== 'idle') showSurfaceInactive(capsule, 1);
      else if (capsule.isVisible()) capsule.hide();
    }

    const presentation = this.alertPresentation;
    const showAlert = presentation !== null && this.alertOnScreen;
    const alert = showAlert ? this.ensureAlert() : this.get('alert');
    if (alert) {
      // Measure first, then display: The size is not determined until it is confirmed. The `resizeAlert` will adjust again after receiving the report.
      if (showAlert && this.alertSizeMeasured && this.alertRevealReady(presentation)) {
        this.cancelAlertLeave();
        this.positionAlert();
        showSurfaceInactive(alert, 3);
        this.raiseAlertWithinFamily();
      } else if (alert.isVisible()) {
        // Replace the frame with a new one or complete the shooting: The frame with the old size and old focus point cannot be shown; hide it directly. Only after removing it can the fade-out and exit be performed.
        if (showAlert) alert.hide();
        else this.beginAlertLeave();
      }
    }

    // The short-time reminder only starts timing when the notification window is actually visible; passive reminders that are not displayed on the screen do not consume time.
    const surfaceVisible = presentation === null ? true : Boolean(showAlert && alert?.isVisible());
    this.scheduleSurfaceWindowLevelReconciliation();
    this.notifyAlertSurfaceVisibility(surfaceVisible);
    if (
      presentation &&
      surfaceVisible &&
      this.alertVisibleAt?.instanceId !== presentation.instanceId
    ) {
      const at = performance.now();
      this.alertVisibleAt = { instanceId: presentation.instanceId, at };
      this.alertVisibilityWaiters.get(presentation.instanceId)?.(at);
    }
  }

  /**
   * The final state notification retains the timing for progress completion; it only locks the presentation timing and does not participate in geometric positioning.
   */
  private alertRevealReady(presentation: FloatingBarAlert): boolean {
    if (this.alertRevealMode !== null) return true;
    const mode = alertRevealMode(presentation, this.capsulePresentation);
    const delay = alertRevealDelayMs(
      mode,
      this.capsulePresentation,
      Date.now() - this.capsuleCompleteAt,
    );
    if (delay === 0) {
      this.alertRevealMode = mode;
      return true;
    }
    this.clearAlertRevealTimer();
    // The capsule hasn't been reported as completed yet; we'll wait for its report. Even if the report never comes, we can't swallow the final state notice. Let's settle the matter by completing the process.
    this.alertRevealTimer = setTimeout(() => {
      this.alertRevealTimer = null;
      const current = this.alertPresentation ?? presentation;
      this.alertRevealMode = alertRevealMode(current, this.capsulePresentation);
      this.applySurfacePresentation();
    }, delay ?? PILL_COMPLETE_TOTAL_MS);
    return false;
  }

  private clearAlertRevealTimer(): void {
    if (!this.alertRevealTimer) return;
    clearTimeout(this.alertRevealTimer);
    this.alertRevealTimer = null;
  }

  /** Remove: First fade out the rendering layer (`alerts:leave`), and after the fade-out duration, hide the window; don't guess when the animation will end. */
  private beginAlertLeave(): void {
    if (this.alertLeaveTimer) return;
    this.send('alert', 'alerts:leave');
    this.alertLeaveTimer = setTimeout(() => {
      this.alertLeaveTimer = null;
      const window = this.get('alert');
      if (window?.isVisible()) window.hide();
      this.applySurfacePresentation();
    }, NOTICE_FADE_MS);
  }

  private cancelAlertLeave(): void {
    if (!this.alertLeaveTimer) return;
    clearTimeout(this.alertLeaveTimer);
    this.alertLeaveTimer = null;
  }

  /**
   * Notify the prompt center whether the current prompt is actually on the screen.
   *
   * The direction must be reversed: desktop-notifications static import. This module (which should broadcast and display examples).
   * If we import again statically here, it will create a cycle. Use delayed import to break this edge: When we get to this point
   * Desktop-notifications are already in the module cache. `import()` only retrieves the cache once; it will not be loaded again.
   */
  private notifyAlertSurfaceVisibility(visible: boolean): void {
    if (this.alertSurfaceVisible === visible) return;
    this.alertSurfaceVisible = visible;
    void import('../notifications/desktop-notifications.js').then(({ desktopNotifications }) => {
      // Read fields instead of parameters: Late callbacks must not rewrite conclusions back to the past tense (see field notes).
      desktopNotifications.noteSurfaceVisible(this.alertSurfaceVisible === true);
    });
  }

  /**
   * Reposition the notification window to the top of the family on Windows.
   *
   * The third parameter of `setAlwaysOnTop(flag, level, relativeLevel)` is only implemented for macOS;
   * All windows on Windows are located in the same TOPMOST band, and their order is completely determined by the most recent Z-order adjustment.
   * MacOS directly returns—the relativeLevel there is valid, and the unnecessary moveTop would instead remove the notification.
   * In the system level, dragging and rearranging belongs to self-created regression.
   */
  private raiseAlertWithinFamily(): void {
    if (process.platform !== 'win32') return;
    const alert = this.get('alert');
    if (alert?.isVisible()) alert.moveTop();
  }

  private translationReturningFocus = false;

  isTranslationSetup(sender: Electron.WebContents): boolean {
    return this.get('translation')?.webContents.id === sender.id;
  }

  openTranslationSetup(onCancel: () => void): void {
    this.close('translation');
    this.translationReturningFocus = false;
    const window = this.create('translation', {
      width: 384,
      height: 240,
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: true,
      skipTaskbar: true,
      show: false,
      webPreferences: baseWebPreferences(),
    });
    setSurfaceWindowLevel(window, 3);
    this.applyAllSpaces(window);
    preventWindowActivation(window);
    attachSurfaceRendererRecovery('translation', window);
    window.once('closed', onCancel);
    window.on('blur', () => {
      if (!this.translationReturningFocus && !window.isDestroyed() && window.isVisible())
        onCancel();
    });
    // Not displayed before the first measurement; the Renderer reports the content after the external size is reported, and then it is displayed once the position is set.
  }

  hideTranslationSetup(): void {
    // The native event sequence of hide and blur varies by platform. The focus is actively returned first, and successful selection cannot be considered as a cancellation.
    this.translationReturningFocus = true;
    this.get('translation')?.hide();
  }

  showTranslationSetup(): void {
    this.translationReturningFocus = false;
    const window = this.get('translation');
    if (window) revealApplicationWindow(window, true);
  }

  resizeTranslationSetup(width: number, height: number): void {
    const window = this.get('translation');
    if (!window || !Number.isFinite(width) || !Number.isFinite(height)) return;
    const display = hostGateway.surfaceDisplay();
    const frame = surfaceAnchorFrame(display, process.platform, hostGateway.systemBarTop());
    const host = {
      x: anchoredSurfaceX(frame, display.workArea, CAPSULE_HIT_SIZE.width),
      y: frame.y + frame.height - SURFACE_BOTTOM_GAP - CAPSULE_HIT_SIZE.height,
      ...CAPSULE_HIT_SIZE,
    };
    window.setBounds(
      capsuleAlertBounds(
        host,
        {
          width: Math.max(1, Math.min(Math.ceil(width), display.workArea.width)),
          height: Math.max(1, Math.min(Math.ceil(height), display.workArea.height)),
        },
        display.workArea,
      ),
    );
    if (!window.isVisible()) this.showTranslationSetup();
  }

  isAudio(sender: Electron.WebContents): boolean {
    return this.get('audio')?.webContents.id === sender.id;
  }

  isCapsule(sender: Electron.WebContents): boolean {
    return this.get('capsule')?.webContents.id === sender.id;
  }

  isAlert(sender: Electron.WebContents): boolean {
    return this.get('alert')?.webContents.id === sender.id;
  }

  /**
   * auth Unbind the cleanup companion action: Window destruction only clears the renderer.
   * The presentation cache reserved for the main process by the window must be reset together—the capsule form belongs to the previous account's run.
   */
  resetAccountScopedWindowState(): void {
    this.translationReturningFocus = false;
    this.capsulePresentation = 'idle';
    this.alertPresentation = null;
    this.alertSizeMeasured = false;
    this.alertRevealMode = null;
    this.clearAlertRevealTimer();
    this.cancelAlertLeave();
  }

  /* Notification Layer --------------------------- */

  /**
   * The complete instance of the hint is the only fact of positioning and re-measurement; `onScreen` is determined by the hint center based on the gear and
   * Run status judgment, the window layer no longer replicates that rule.
   */
  setAlertPresentation(presentation: FloatingBarAlert | null, onScreen: boolean): void {
    const previousInstanceId = this.alertPresentation?.instanceId ?? null;
    const nextInstanceId = presentation?.instanceId ?? null;
    this.alertPresentation = presentation;
    this.alertOnScreen = onScreen;
    if (previousInstanceId !== nextInstanceId) {
      this.alertSizeMeasured = false;
      this.alertRevealMode = null;
      this.clearAlertRevealTimer();
      if (presentation) {
        this.ensureAlert();
        this.send('alert', 'surface:revalidate');
      }
    }
    this.applySurfacePresentation();
  }

  /** The visible state reported by the capsule renderer; `idle` indicates that the exit is complete, and the window disappears accordingly. */
  reportCapsulePresentation(presentation: CapsulePresentation): void {
    if (this.capsulePresentation === presentation) return;
    this.capsulePresentation = presentation;
    if (presentation === 'complete') this.capsuleCompleteAt = Date.now();
    this.applySurfacePresentation();
  }

  resizeAlert(width: number, height: number): void {
    this.alertSize = {
      width: Math.max(1, Math.ceil(width)),
      height: Math.max(1, Math.ceil(height)),
    };
    this.alertSizeMeasured = true;
    this.applySurfacePresentation();
  }

  private positionAlert(): void {
    const window = this.get('alert');
    if (!window) return;
    const display = hostGateway.surfaceDisplay();
    const frame = surfaceAnchorFrame(display, process.platform, hostGateway.systemBarTop());
    window.setBounds(
      desktopNoticeBounds(frame, this.alertSize, display.workArea, NOTICE_SURFACE_INSET_PX),
    );
  }

  private ensureAlert(): BrowserWindow {
    const existing = this.get('alert');
    if (existing) return existing;

    const window = this.create('alert', {
      ...ALERT_INITIAL_SIZE,
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
      frame: false,
      // The bubble has an opaque background and rounded corners, while the window itself is transparent; it follows the same morphological rules as the capsule.
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      // Similar to capsules, it can be added to the keyboard/screen reader focus chain, but the display only uses showInactive().
      // The prompt itself does not take the keyboard focus away from what is currently being edited.
      focusable: true,
      skipTaskbar: true,
      show: false,
      webPreferences: baseWebPreferences(),
    });

    // Top-tier within the family: The notification must cover the surface of the own entity, but still be below the system's modal UI.
    setSurfaceWindowLevel(window, 3);
    this.applyAllSpaces(window);
    window.setFullScreenable(false);
    return window;
  }

  /** The capsule renderer reports the expected external dimensions; position and size are submitted in a single setBounds operation. */
  resizeSurface(width: number, height: number): void {
    this.capsuleSize = {
      width: Math.max(1, Math.ceil(width)),
      height: Math.max(1, Math.ceil(height)),
    };
    // Equal size but different placement: Once a window is clamped to the wrong position by the system, it cannot be corrected. The placement must be idempotent and self-healing.
    this.positionSurface();
    this.positionAlert();
  }

  /**
   * Centered at the bottom, falling on the display where the anchor point is located (The anchor is a delivery target, not a cursor).
   *
   * The bottom edge now occupies the side that was previously occupied by the Dock/Taskbar. The Dock/Taskbar is paused at its upper edge due to automatic hiding or other reasons.
   * If not in view, it falls to the physical bottom edge. For macOS, the horizontal center is based on the physical screen; for Windows, it is based on the available working area.
   * Three Runtime Profiles share the same focus point, and users cannot drag them.
   */
  private positionSurface(): void {
    const window = this.get('capsule');
    if (!window) return;
    const display = hostGateway.surfaceDisplay();
    const { workArea } = display;
    const systemBarTop = hostGateway.systemBarTop();
    const frame = surfaceAnchorFrame(display, process.platform, systemBarTop);
    const { width, height } = this.capsuleSize;
    const x = anchoredSurfaceX(frame, workArea, width);
    const bottom = frame.y + frame.height - SURFACE_BOTTOM_GAP;
    window.setBounds({ x, y: Math.floor(bottom - height), width, height });
    this.surfaceDisplayId = display.id;
    this.surfaceSystemBarTop = systemBarTop;
  }

  /**
   * Multi-monitor: Move the floating layer when the anchor monitor changes.
   * Anchor facts are maintained and written to hostGateway by surface-anchor polling; only conclusions are consumed here.
   * The same polling also causes the system bar to appear or disappear: When the Dock is displaced or retracted, the bottom edge changes accordingly, and it must be repositioned immediately.
   */
  syncSurfacesToAnchor(): void {
    const display = hostGateway.surfaceDisplay();
    const systemBarTop = hostGateway.systemBarTop();
    if (display.id === this.surfaceDisplayId && systemBarTop === this.surfaceSystemBarTop) return;
    // Convergence instead of window-by-window transfer: Migration also includes self-healing of currently invisible surface features.
    this.applySurfacePresentation();
    this.send('translation', 'surface:revalidate');
    this.surfaceDisplayId = display.id;
    this.surfaceSystemBarTop = systemBarTop;
  }

  /* --------------------------- Internal --------------------------- */

  /**
   * Changing the geometry on the same screen requires relaying the data again. Anchor point polling only updates the window when the anchor point screen ID changes, regardless of resolution changes.
   * The system bar's height is not visible. The subscription is placed here instead of in the constructor: The screen module needs to wait until the app is ready.
   */
  private watchDisplayMetrics(): void {
    if (this.displayMetricsWatched) return;
    this.displayMetricsWatched = true;
    screen.on('display-metrics-changed', () => {
      this.positionSurface();
      this.positionAlert();
      this.send('translation', 'surface:revalidate');
    });
  }

  private create(key: WindowKey, options: BrowserWindowConstructorOptions): BrowserWindow {
    const profile = getRuntimeProfile();
    const profileIcon = runtimeProfileIconPath();
    const window = new BrowserWindow({
      ...options,
      title: profile.displayName,
      ...(profileIcon ? { icon: profileIcon } : {}),
    });
    this.windows.set(key, window);

    if (key === 'capsule' || key === 'audio') {
      attachSurfaceRendererRecovery(key, window);
      window.on('hide', () => this.scheduleApplicationHideRecovery());
    }

    const entry = ENTRY_FILES[key];
    const devServerUrl = process.env['VITE_DEV_SERVER_URL'];
    if (devServerUrl) {
      const url = new URL(entry, devServerUrl);
      url.searchParams.set(RUNTIME_PROFILE_QUERY_PARAMETER, profile.kind);
      void window.loadURL(url.toString());
    } else {
      void window.loadFile(path.join(rendererRoot, '..', 'renderer', entry), {
        query: { [RUNTIME_PROFILE_QUERY_PARAMETER]: profile.kind },
      });
    }

    // The static <title> in HTML is only responsible for fallback in the browser; the desktop title must follow the Profile.
    window.on('page-title-updated', (event) => {
      event.preventDefault();
      window.setTitle(profile.displayName);
    });

    // Any window.open and external links are handled by the system browser; no new windows are opened within the application.
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://') || url.startsWith('http://'))
        void hostGateway.openExternal(url);
      return { action: 'deny' };
    });

    window.on('closed', () => this.windows.delete(key));
    return window;
  }
}

export const windowManager = new WindowManager();
