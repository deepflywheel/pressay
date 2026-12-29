import { APP_VERSION } from './app-version.js';
import { startClientEventOutbox } from './telemetry/client-event-outbox/index.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SPEECH_RUN_CHANNEL_ROUTE } from '@pressay/contracts';
import { app, dialog, powerMonitor, session } from 'electron';

import { profileInputCoordinator } from '@runtime-profile-input-coordinator';
import { registerIpcHandlers, wireStateBroadcasts } from './ipc/register.js';
import { configureRuntimeProfile, isHostNeutralRuntime } from './runtime/runtime-profile.js';
import { recordAppActivity } from './telemetry/activity-events.js';
import { dictionaryStore } from './dictionary/dictionary-store.js';
import { desktopNotifications } from './notifications/desktop-notifications.js';
import { setupApplicationMenu } from './shell/app-menu.js';
import { authStore } from './account/auth-store.js';
import {
  findDeepLinkInArgv,
  parseDeepLink,
  parseHandoffTicket,
  type DeepLinkTarget,
} from './runtime/deep-link.js';
import { accountStore } from './account/account-store.js';
import { deviceStore } from './storage/device-store.js';
import { historyStore } from './storage/history-store.js';
import { recordingStore } from './storage/recording-store.js';
import { sweepLegacyRootFiles } from './storage/local-data.js';
import { loginItemSettings, wasLaunchedAtLogin } from './runtime/login-item.js';
import { enforceInstallLocation } from './runtime/install-location.js';
import { wireKeyMonitorDiagnostics } from './system/key-monitor-diagnostics.js';
import { logger } from './diagnostics/logger.js';
import { excludeRecordingDirectoryFromBackup, nativeHelper } from './system/native-helper.js';
import { configureAccountBackupProtection } from './storage/account-sqlite.js';
import { permissionMonitor } from './system/permission-monitor.js';
import { resolveInterfaceLocale, settingsEvents } from './settings/settings-view.js';
import { guardStdio } from './diagnostics/stdio-guard.js';
import { t } from '../shared/i18n.js';
import { dictionarySync } from './dictionary/dictionary-sync.js';
import { shortcutEngine, startShortcutRuntime } from './shortcuts/shortcut-runtime.js';
import { surfaceAnchor } from './windows/surface-anchor.js';
import { destroyTray, setupTray } from './shell/tray.js';
import { baseUrl, CLIENT_HEADER_VALUE, observeSessionRejections } from './api/api-client.js';
import { admissionService } from './updates/admission-service.js';
import { updateService } from './updates/update-service.js';
import { voiceRunController } from './voice/voice-run-controller.js';
import { voiceChannelWarmSlot } from './voice/voice-channel-warm-slot.js';
import { ACCOUNT_CONTENT_WINDOW_KEYS, windowManager } from './windows/window-manager.js';

/**
 * Main process entry.
 *
 * The startup sequence is deliberately designed: first restore the local state (settings, login), then reinitiate the native helper and inter-process communication.
 * Finally, decide which window to open based on whether the login is completed or the guidance has ended.
 * A state where the window is displayed, but the dependent conditions are not yet met.
 */

// Before any startup actions: The inherited stdio may already be broken, and any write operation must not result in an uncaptured exception in Main.
guardStdio();

// Must occur before the first use of single-instance locks, as well as any store/helper/window/IPC.
const runtimeProfile = configureRuntimeProfile(app);
if (runtimeProfile.kind === 'e2e') app.commandLine.appendSwitch('mute-audio');

// Crash dump disabled: No crashReporter is initiated, resulting in no production diagnostics on the user device.

// Single-instance lock: When starting again, brings the existing window to the foreground instead of opening a new one.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  // Use "quit" instead of "exit": "exit" skips the before-quit, helper child process, and tray icon.
  // There's no time to finish. Although the second instance doesn't have any actions, the exit path must be unique.
  app.quit();
}

/** The deep chain received before the ready state is stored first—at this time, the window layer is not ready yet, and no windows can be opened. */
const deepLinkProtocol = runtimeProfile.deepLinkProtocol
  ? `${runtimeProfile.deepLinkProtocol}:`
  : null;
let pendingDeepLink: string | null = deepLinkProtocol
  ? findDeepLinkInArgv(process.argv, deepLinkProtocol)
  : null;
let globalInputWaitTimer: NodeJS.Timeout | null = null;
let globalInputRuntimeStarted = false;
dictionaryStore.on('learned', (changes, undo) => desktopNotifications.showLearning(changes, undo));
dictionaryStore.on('changed', (origin) => {
  if (origin === 'owner') desktopNotifications.clearLearning();
});
let desktopNotificationsWatching = false;
let shuttingDown = false;
/** Last time the wireAuthNavigation cleanup was completed; the website requires waiting for it to finish before saving the new session. */
let accountTeardown: Promise<void> = Promise.resolve();
/** The website is prompting a change of account: after the logout and clearing out the session, no login window will appear, and the user will be redirected to log in with a new account. */
let handoffSwitchInProgress = false;
/** The current confirmation dialog box is open; close the old box when a new replacement takes over (closing is equivalent to canceling, and the old decision is voided). */
let handoffDialog: AbortController | null = null;

// Guide the unfinished account, the main window only shows the guidance; shortcut keys and oral instructions are unaffected.
// Install before registering at any window entrance. The Dock will not miss blocking such early arrivals.
windowManager.gateHubBehindOnboarding(
  () => authStore.isSignedIn && !accountStore.preferences().onboardingCompleted,
);
app.on('browser-window-focus', (_event, window) => {
  if (window === windowManager.get('hub')) void recordAppActivity('foreground');
});

app.on('second-instance', (_event, argv) => {
  // In the cold start phase, the deep chain is a command-line parameter. The second instance will pass the entire argv string to us.
  const url = deepLinkProtocol ? findDeepLinkInArgv(argv, deepLinkProtocol) : null;
  if (url) {
    openDeepLink(url);
    return;
  }
  focusPrimaryWindow();
});

// The macOS sends the deep link through this event when the application is running. It must be registered before it becomes ready:
// When the cold start point link is accessed, the event may arrive before whenReady.
app.on('open-url', (event, url) => {
  if (!deepLinkProtocol && runtimeProfile.kind !== 'e2e') return;
  event.preventDefault();
  openDeepLink(url);
});

app.on('window-all-closed', () => {
  // No exit: The main form of Pressay is a menu bar application that runs in the background.
  // Close the main window to collapse the interface, but the shortcut keys must remain functional.
});

app.on('activate', () => {
  if (authStore.isSignedIn) windowManager.openHub();
  else windowManager.openLogin();
});

// When switching back to Pressay from system settings, immediately reauthorize the main application identity without waiting for the next scheduled check.
app.on('browser-window-focus', () => {
  if (globalInputRuntimeStarted && !permissionMonitor.current().accessibility) {
    void permissionMonitor.refreshAccessibility();
  }
  // Return to Pressay and pull down the words learned from other devices (dictionary trigger point).
  // Refresh the cumulative statistics of the account, and re-send the preference patches that were not delivered last time.
  if (runtimeProfile.syncsAuthUser && authStore.snapshot().signedIn) {
    dictionarySync.onFocus();
    void authStore.syncUser();
    void authStore.flushPendingPreferences();
  }
});

// Windows will rearrange the owner window and floating layers of the same process when Pressay's regular window takes the foreground.
// After the application switch is completed, only the hierarchy is reiterated, and no Pressay window is activated. The user remains in the host application that was just switched.
app.on('browser-window-blur', () => {
  windowManager.reassertSurfaceWindowLevelsAfterApplicationBlur();
});

app.on('before-quit', () => {
  shuttingDown = true;
  if (globalInputWaitTimer) clearInterval(globalInputWaitTimer);
  globalInputWaitTimer = null;
  permissionMonitor.stop();
  desktopNotifications.stopWatching();
  updateService.stop();
  voiceChannelWarmSlot.stop();
  historyStore.stopRetentionSweep();
  surfaceAnchor.stop();
  voiceRunController.setDictationOutputMute(false);
  nativeHelper.stop();
  destroyTray();
  windowManager.closeAll();
  // Merge the device preferences that have not yet been saved in the 200 ms window, and write them down before exiting.
  deviceStore.flush();
});

async function bootstrap(): Promise<void> {
  await app.whenReady();

  // If the location is incorrect, there's no point in continuing: permissions will be lost every time, and the core functionality of the product won't work.
  if (!enforceInstallLocation()) return;

  logger.start();
  logger.log(
    'app',
    `启动 ${APP_VERSION} profile=${runtimeProfile.kind} id=${runtimeProfile.identifier} userData=${runtimeProfile.userDataDirectory}`,
  );

  if (runtimeProfile.deepLinkProtocol) {
    if (process.platform === 'win32' && !app.isPackaged && process.argv[1]) {
      app.setAsDefaultProtocolClient(runtimeProfile.deepLinkProtocol, process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    } else app.setAsDefaultProtocolClient(runtimeProfile.deepLinkProtocol);
  }

  if (process.platform === 'darwin')
    configureAccountBackupProtection(excludeRecordingDirectoryFromBackup);
  // Clean up decommissioned device files, retaining old history that cannot be attributed to specific ownership.
  sweepLegacyRootFiles();
  recordingStore.sweepExpired();
  const device = deviceStore.get();
  admissionService.on('changed', ({ policy }) => {
    if (policy.status === 'unsupported') {
      voiceChannelWarmSlot.stop();
      voiceRunController.cancel();
    } else if (globalInputRuntimeStarted && !shuttingDown) {
      startVoicePrewarm();
    }
  });
  observeSessionRejections((token) => authStore.bindSessionRejection(token));
  admissionService.start();
  const speechOrigin = new URL(baseUrl());
  speechOrigin.protocol = speechOrigin.protocol === 'https:' ? 'wss:' : 'ws:';
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`${speechOrigin.protocol}//*${SPEECH_RUN_CHANNEL_ROUTE.replace(':runId', '*')}`] },
    (details, done) => {
      if (new URL(details.url).origin !== speechOrigin.origin) return done({});
      done({ requestHeaders: { ...details.requestHeaders, 'X-DF-Client': CLIENT_HEADER_VALUE } });
    },
  );
  authStore.restore();
  startClientEventOutbox();
  // The interface language changes each time `device.localeOverride ?? account.locale ?? systemLocale` is parsed. No changes are written to the file.
  // The compression asks for `historyRetention()` instead of `preferences()`: it returns null when the account preferences cannot be read.
  // History row not deleted (history-store.applyRetention); returning to the default contract configuration will automatically delete the history for users with a longer retention period.
  historyStore.applyRetention(accountStore.historyRetention());
  historyStore.startRetentionSweep(
    () => accountStore.historyRetention(),
    () => {
      if (voiceRunController.getState().phase !== 'idle') return;
      recordingStore.sweepExpired();
      recordingStore.reconcileCapacity();
    },
  );

  applyDockVisibility(device.showInDock);
  applyRuntimeDockIcon();
  applyLoginItem(device.launchAtLogin);

  setupApplicationMenu();
  settingsEvents.on('changed', setupApplicationMenu);
  setupTray();
  registerIpcHandlers(routeAfterSignIn);
  wireStateBroadcasts();
  if (runtimeProfile.syncsAuthUser) dictionarySync.wire();
  wireLogging();
  wireAuthNavigation();

  // Register for updates first, then enable the shortcut; the first voice check during startup may trigger an immediate inspection.
  updateService.start();
  const mayStartGlobalInput = await profileInputCoordinator.prepare();
  if (mayStartGlobalInput) await startGlobalInputRuntime();

  // After waking up from sleep and unlocking, the event tap may miss the keyUp.
  // If not reset, it will remain in the state of "assuming that a key is still pressed."
  const stopAudioOnSystemPause = (): void => {
    voiceRunController.setDictationOutputMute(false);
    voiceChannelWarmSlot.stop();
  };
  powerMonitor.on('suspend', stopAudioOnSystemPause);
  powerMonitor.on('lock-screen', stopAudioOnSystemPause);
  powerMonitor.on('resume', () => {
    if (!globalInputRuntimeStarted) return;
    if (runtimeProfile.kind !== 'e2e') {
      voiceChannelWarmSlot.stop();
      startVoicePrewarm();
    }
    void nativeHelper.resetKeys();
    shortcutEngine.invalidate();
  });
  powerMonitor.on('unlock-screen', () => {
    if (!globalInputRuntimeStarted) return;
    if (runtimeProfile.kind !== 'e2e') {
      voiceChannelWarmSlot.stop();
      startVoicePrewarm();
    }
    void nativeHelper.resetKeys();
    shortcutEngine.invalidate();
  });

  openInitialWindow();
  // Create the main window first to prevent hidden pages from being recognized as the "first window" by automation and accessibility technologies.
  // Immediately after, the surface is lifted: the sound capture renderer has completed preheating, and the capsule window is established but not displayed during standby.
  windowManager.ensureSurfaces();

  globalInputWaitTimer = profileInputCoordinator.monitor(!mayStartGlobalInput, {
    start: startGlobalInputRuntime,
    suspend: suspendGlobalInputRuntime,
    isShuttingDown: () => shuttingDown,
  });
  // The local fake session for E2E should not depend on whether the server on the development machine is turned on or off; real authentication synchronization is required.
  // Covered by auth-store unit tests and server contracts. Only the external state of interface automation is isolated here.
  if (runtimeProfile.syncsAuthUser) void authStore.syncUser();

  // Pre-queue deep links are replenished in the window when it is ready.
  const queued = pendingDeepLink;
  pendingDeepLink = null;
  if (queued) openDeepLink(queued);

  // Teaching qualifications are only based on independent completion status; clearing or disabling history prevents old users from being taught again.
  if (globalInputRuntimeStarted && !accountStore.preferences().onboardingCompleted) {
    desktopNotifications.showIdleTip(deviceStore.get().voiceShortcut);
  }
}

async function startGlobalInputRuntime(): Promise<void> {
  if (globalInputRuntimeStarted || shuttingDown) return;
  await nativeHelper.start().catch(() => undefined);
  // Surface anchoring shares the same lifecycle as global input: The anchor points are derived from the helper's window list query.
  surfaceAnchor.start();
  startShortcutRuntime();
  // First obtain the actual permission snapshot, then let the prompt center take action, to avoid the frequent "permission required" prompt every time the system starts up after an upgrade.
  await permissionMonitor.start();
  if (shuttingDown) return;
  globalInputRuntimeStarted = true;
  // The login state and backend of E2E Profile are both tested fixtures; external preheating will treat the fake token as
  // Real 401 and interface automation contamination. The preheating module is covered by independent unit tests and real-life link probes.
  startVoicePrewarm();
  const initialPermissions = permissionMonitor.current();
  logger.log(
    'permissions',
    `初始辅助功能=${String(initialPermissions.accessibility)} 麦克风=${initialPermissions.microphone} 快捷键监听=${String(initialPermissions.keyMonitorRunning)}`,
  );
  if (!desktopNotificationsWatching) {
    desktopNotifications.startWatching();
    desktopNotificationsWatching = true;
  }
}

function startVoicePrewarm(): void {
  if (runtimeProfile.kind !== 'e2e' && admissionService.current().policy.status !== 'unsupported')
    voiceChannelWarmSlot.start();
}

function suspendGlobalInputRuntime(): void {
  if (!globalInputRuntimeStarted) return;
  voiceRunController.cancel();
  voiceChannelWarmSlot.stop();
  permissionMonitor.stop();
  surfaceAnchor.stop();
  nativeHelper.suspend();
  shortcutEngine.invalidate();
  globalInputRuntimeStarted = false;
}

/**
 * The unique point of subscription for logs.
 *
 * The native helper is the most critical part that requires traceability: it manages global key presses, and if there is a failure, the user's shortcut keys will not respond at all.
 * And such failures usually occur when no one is looking at the screen.
 */
function wireLogging(): void {
  nativeHelper.on('log', (message: string) => logger.log('native', message));
  nativeHelper.on('unavailable', (error: Error) =>
    logger.log('native', `不可用：${error.message}`),
  );
  nativeHelper.on('restarted', () => logger.log('native', 'helper 已重启'));
  nativeHelper.on('ready', (pid: number) =>
    logger.log('native', `helper ready pid=${String(pid)}`),
  );
  wireKeyMonitorDiagnostics(nativeHelper, logger);
  permissionMonitor.on(
    'changed',
    (state: { accessibility: boolean; microphone: string; keyMonitorRunning: boolean }) => {
      logger.log(
        'permissions',
        `辅助功能=${String(state.accessibility)} 麦克风=${state.microphone} 快捷键监听=${String(state.keyMonitorRunning)}`,
      );
    },
  );
}

/**
 * Logout, account change, session revoked or rejected by server, account deletion: Unified clearance and return to login page.
 *
 * The authentication status is unified and converged by authStore; the functions for initiating log-out or 401 should not be responsible for clearing the session separately.
 * Otherwise, account synchronization, voice bills, and other interfaces will gradually develop different failure experiences.
 *
 * Unbind is not just navigation: In-transit runs and text operations are completely invalidated, carrying the account
 * All content windows have been destroyed—text, history cache, and draft anti-throttling are all alive in the renderer process.
 * Just a hub can't stop the persistence that comes one second later. Write the text of A into the directory of B. The capsule and the sound capture renderer follow.
 * Rebuilt a completely new empty renderer, the login page opens as usual.
 */
function wireAuthNavigation(): void {
  authStore.on('changed', (snapshot: { signedIn: boolean }) => {
    if (snapshot.signedIn) return;
    handoffDialog?.abort();
    voiceRunController.voidActiveWorkForAuthChange();
    // The payload in the receipt type prompt contains the full text of the previous account; the run field is cleared, and the account field is controlled by each owner.
    desktopNotifications.clearRunScoped();
    // The clearance list is derived from the WindowKey collection (window-manager.ts). Only the login window is exempted from this requirement.
    // The handwritten list missed a window, allowing the previous account's oral text to survive after logging out.
    for (const key of ACCOUNT_CONTENT_WINDOW_KEYS) {
      windowManager.close(key);
    }
    // Window destruction only clears the renderer; the main process retains the rendering cache for window surfaces (capsule shape, current prompt)
    // It must be reset before rebuilding the surface, otherwise the new surface will replay the state of the old account.
    windowManager.resetAccountScopedWindowState();
    // Electron session artifacts (Cookies, Local Storage, Cache) are cleared at each logout/failover path.
    // not just the user clicking to exit. Clearing must occur before creating a new interface after logging in.
    // Fire-and-forget will cause a brand-new renderer to race against cleanup. Pages that land first can access the output of the previous account.
    // Even if the disk error is severe, the login page will still be displayed, and logging out cannot be completed.
    accountTeardown = session.defaultSession
      .clearStorageData()
      .catch(() => undefined)
      .then(() => {
        // The website prompts for account change and logs in with the new account immediately after the clearing process is completed; no login window will be displayed at this time.
        if (!handoffSwitchInProgress) windowManager.openLogin();
        windowManager.ensureSurfaces();
      });
  });
}

/** Location after successful login: If the boot process is incomplete, proceed to the boot screen; otherwise, proceed to the main window. The email, Google, and website trigger the same three paths. */
function routeAfterSignIn(): void {
  windowManager.close('login');
  if (accountStore.preferences().onboardingCompleted) windowManager.openHub('/home');
  else windowManager.openOnboarding();
}

/**
 * Website ticket activation.
 *
 * After conversion, login based on the current state: If not logged in, log in instead, and use the existing routing rules. The same account can only be refreshed once. A confirmation dialog box will appear for the other account.
 * "Switch" will perform the existing logout and clearing before saving the changes. "Continue using" will revoke the new session. If the redemption fails, the local login state will not be changed.
 * The receipt only states the facts: the rights are for Pro, so it says "activated"; if the ticket is invalid, it only states that the link is invalid.
 */
async function completeHandoff(ticket: string): Promise<void> {
  const outcome = await authStore.receiveHandoff(ticket);
  if (!isHostNeutralRuntime()) app.focus({ steal: true });
  const receipt = (): void => {
    if (authStore.snapshot().entitlement?.source === 'pro') desktopNotifications.showProActivated();
  };
  switch (outcome.kind) {
    case 'invalid':
      desktopNotifications.showHandoffExpired();
      if (!authStore.isSignedIn) windowManager.openLogin();
      return;
    case 'signed-in':
      routeAfterSignIn();
      receipt();
      return;
    case 'same-account':
      focusPrimaryWindow();
      receipt();
      return;
    case 'conflict': {
      const locale = resolveInterfaceLocale();
      const values = { incoming: outcome.incoming, current: outcome.current };
      handoffDialog?.abort();
      const dialogControl = new AbortController();
      handoffDialog = dialogControl;
      const { response } = await dialog
        .showMessageBox({
          type: 'question',
          message: t(locale, 'handoff.switch_title'),
          detail: t(locale, 'handoff.switch_body', values),
          buttons: [
            t(locale, 'handoff.switch_confirm', values),
            t(locale, 'handoff.switch_keep', values),
          ],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
          signal: dialogControl.signal,
        })
        .finally(() => {
          if (handoffDialog === dialogControl) handoffDialog = null;
        });
      // The ruling applies only to the handover shown in this box; when it is replaced by a new handover, the store does nothing.
      if (response !== 0) {
        await authStore.resolveHandoff('keep', outcome.handoffId);
        return;
      }
      handoffSwitchInProgress = true;
      let pending;
      try {
        pending = await authStore.resolveHandoff('switch', outcome.handoffId);
        if (!pending) return;
        await accountTeardown;
      } finally {
        handoffSwitchInProgress = false;
      }
      // A rejection of the new session must be able to reopen the login window.
      if (!(await authStore.adoptHandoff(pending))) return;
      routeAfterSignIn();
      receipt();
      return;
    }
  }
}

function openInitialWindow(): void {
  if (!authStore.isSignedIn) {
    windowManager.openLogin();
    return;
  }
  if (!accountStore.preferences().onboardingCompleted) {
    windowManager.openOnboarding();
    return;
  }

  // When the system starts automatically, the main window does not appear; only the capsule remains at the bottom.
  // Users start their computers, not to view our interface.
  if (!wasLaunchedAtLogin(process.platform, process.argv, () => app.getLoginItemSettings())) {
    windowManager.openHub('/home');
  }
  windowManager.ensureSurfaces();
}

/** Deep Chain implementation. Queue up before the window layer appears, and submit after it is ready. */
function openDeepLink(url: string): void {
  if (!app.isReady()) {
    pendingDeepLink = url;
    return;
  }

  let browserCallback = false;
  try {
    const parsed = new URL(url);
    browserCallback =
      parsed.protocol ===
        (deepLinkProtocol ?? (runtimeProfile.kind === 'e2e' ? 'pressay-e2e:' : null)) &&
      parsed.host === 'auth' &&
      parsed.pathname === '/browser';
  } catch {
    /* Invalid link does not trigger any action. */
  }
  if (browserCallback) {
    void authStore
      .receiveBrowserLogin(url)
      .then((accepted) => {
        if (accepted === 'ignored') return;
        if (!isHostNeutralRuntime()) app.focus({ steal: true });
        if (accepted) {
          routeAfterSignIn();
        } else if (!authStore.isSignedIn) {
          windowManager.openLogin();
          windowManager.broadcast('auth:browser-failed');
        }
      })
      .catch(() => {
        if (!authStore.isSignedIn) {
          windowManager.openLogin();
          windowManager.broadcast('auth:browser-failed');
        }
      });
    return;
  }
  const handoffTicket = deepLinkProtocol ? parseHandoffTicket(url, deepLinkProtocol) : null;
  if (handoffTicket) {
    logger.log('deep-link', '收到官网唤起');
    void completeHandoff(handoffTicket);
    return;
  }
  const target = deepLinkProtocol ? parseDeepLink(url, deepLinkProtocol) : null;
  logger.log('deep-link', target ? `收到 ${target.kind} 路由` : '忽略无法识别的链接');
  if (!target) return;

  routeDeepLink(target);
  // The deep link comes from external applications such as browsers. At this moment, we are definitely not on the front end. The `show()` method is not sufficient to bring the window to the user's view.
  // There is no such thing as "users in front of the host neutrality". Seizing the foreground will only take the focus away from those who are actually working.
  if (!isHostNeutralRuntime()) app.focus({ steal: true });
}

function routeDeepLink(target: DeepLinkTarget): void {
  switch (target.kind) {
    case 'auth':
      // Users who have already logged in should not see the login page again, especially if they have double-clicked the button in the email.
      if (authStore.isSignedIn) windowManager.openHub('/home');
      else windowManager.openLogin();
      return;
    case 'onboarding':
      windowManager.openOnboarding();
      return;
    case 'hub':
      windowManager.openHub(target.route);
      return;
  }
}

/** Secondary startup without deep link: Bring the window that the user is currently viewing to the foreground. */
function focusPrimaryWindow(): void {
  if (accountStore.preferences().onboardingCompleted && authStore.isSignedIn)
    windowManager.openHub();
  else if (authStore.isSignedIn) windowManager.openOnboarding();
  else windowManager.openLogin();
}

function applyDockVisibility(showInDock: boolean): void {
  // The Dock icon brings a regular activation strategy: the process becomes a foreground application as soon as it starts.
  // At this moment, no window has been shown, and the focus has been taken away. The host can only be an accessory.
  if (showInDock && !isHostNeutralRuntime()) void app.dock?.show();
  else app.dock?.hide();
}

function applyRuntimeDockIcon(): void {
  if (!runtimeProfile.iconFileName || !app.dock) return;
  const mainRoot = path.dirname(fileURLToPath(import.meta.url));
  app.dock.setIcon(path.join(mainRoot, '..', 'assets', runtimeProfile.iconFileName));
}

function applyLoginItem(launchAtLogin: boolean): void {
  if (!runtimeProfile.allowsLoginItem) return;
  app.setLoginItemSettings(loginItemSettings(process.platform, launchAtLogin));
}

deviceStore.on('changed', (next) => {
  voiceRunController.setDictationOutputMute(next.muteBackgroundAudio);
  applyDockVisibility(next.showInDock);
  applyLoginItem(next.launchAtLogin);
});

if (hasSingleInstanceLock) void bootstrap();
