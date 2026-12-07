import { APP_VERSION } from '../app-version.js';
import type { CapsulePresentation, CaptureState } from '../../shared/ipc-contract.js';
import { recordingStore } from '../storage/recording-store.js';
import { fileRecovery } from '../voice/file-recovery.js';
import { DICTIONARY_CAPACITY, DICTIONARY_MANUAL_TERM_MAX_LENGTH } from '@pressay/contracts';
import { type AlertId } from '../../shared/alerts.js';
import { app, BrowserWindow, ipcMain } from 'electron';
import { z } from 'zod';

import { INVOKE_CHANNELS, SEND_CHANNELS, type InvokeChannel } from '../../shared/ipc-channels.js';
import { accountStore } from '../account/account-store.js';
import { desktopNotifications } from '../notifications/desktop-notifications.js';
import { authStore } from '../account/auth-store.js';
import { dictionaryStore } from '../dictionary/dictionary-store.js';
import { historyFeedback } from '../history/history-feedback.js';
import { historyStore } from '../storage/history-store.js';
import { ownerEpoch } from '../storage/local-data.js';
import { nativeHelper } from '../system/native-helper.js';
import { permissionMonitor } from '../system/permission-monitor.js';
import { settingsEvents } from '../settings/settings-view.js';
import { validateShortcut } from '../shortcuts/shortcut-validation.js';
import { shortcutEngine } from '../shortcuts/shortcut-runtime.js';
import { windowManager } from '../windows/window-manager.js';
import { hostGateway } from '../system/host-gateway.js';
import { registerAccountHandlers } from './account.js';
import { registerOnboardingHandlers } from './onboarding.js';
import { registerSettingsHandlers } from './settings.js';
import { requireHub } from './senders.js';
import { registerUpdateHandlers } from './updates.js';
import { registerVoiceHandlers } from './voice.js';

export type RegisterInvokeHandler = (
  channel: InvokeChannel,
  handler: (event: Electron.IpcMainInvokeEvent, ...args: never[]) => unknown,
) => void;

/**
 * IPC registration.
 *
 * After registration, it will be verified that each channel in `INVOKE_CHANNELS` actually has a handler.
 * The unregistered error is thrown directly at startup, instead of waiting for the user to click that button and then discovering that "nothing happened".
 */
export function registerIpcHandlers(onSignedIn?: () => void): void {
  const registered = new Set<InvokeChannel>();
  const handle: RegisterInvokeHandler = (channel, handler) => {
    registered.add(channel);
    ipcMain.handle(channel, handler as never);
  };

  /* ------------------------------- app ------------------------------- */
  handle('app:get-version', () => APP_VERSION);
  handle('app:restart', () => {
    app.relaunch();
    app.exit(0);
  });
  handle('app:open-external', (_event, url: string) => {
    if (url.startsWith('https://') || url.startsWith('http://'))
      return hostGateway.openExternal(url);
    return undefined;
  });
  handle('app:quit', () => app.quit());

  registerAccountHandlers(handle, onSignedIn);

  registerSettingsHandlers(handle);

  /* --------------------------- permissions --------------------------- */
  handle('permissions:get', () => permissionMonitor.current());
  handle('permissions:request-accessibility', () => permissionMonitor.requestAccessibility());
  handle('permissions:request-microphone', () => permissionMonitor.requestMicrophone());
  handle('permissions:open-settings', async ({ sender }, rawPane: unknown) => {
    const pane = z.enum(['accessibility', 'microphone']).parse(rawPane);
    const onboarding = windowManager.get('onboarding');
    const needsGuide = pane === 'accessibility' && onboarding?.webContents === sender;
    await permissionMonitor.openSettings(pane);
    if (needsGuide && !permissionMonitor.current().accessibility) {
      await windowManager.openAccessibilityGuide(
        onboarding,
        () => permissionMonitor.current().accessibility,
      );
    }
  });
  ipcMain.on('permissions:drag-application', ({ sender, senderFrame }) => {
    if (senderFrame === sender.mainFrame && !permissionMonitor.current().accessibility) {
      windowManager.dragAccessibilityApplication(sender);
    }
  });
  handle('permissions:refresh-accessibility', () => permissionMonitor.refreshAccessibility());
  handle('permissions:repair-accessibility', () => permissionMonitor.repairAccessibility());

  registerVoiceHandlers(handle);

  registerOnboardingHandlers(handle);

  /* ----------------------------- history ----------------------------- */
  handle('history:list', ({ sender }, rawLimit: unknown) => {
    requireHub(sender);
    const limit = z.number().int().safe().optional().parse(rawLimit);
    return historyStore.listForRenderer(limit);
  });
  handle('history:remove', async ({ sender }, rawId: unknown) => {
    requireHub(sender);
    const id = z.string().min(1).parse(rawId);
    const entry = historyStore.find(id);
    const recordingId = entry?.recordingId ?? entry?.id;
    const guard = ownerEpoch.guard();
    if (recordingId && z.guid().safeParse(recordingId).success && recordingStore.get(recordingId)) {
      await fileRecovery.remove(recordingId);
      if (!guard.valid()) return;
    }
    historyStore.remove(id);
  });
  handle('history:copy', (_event, text: string) => hostGateway.writeClipboard(text));
  // Feedback is initiated only from the historical page: The attached records, environment, and recordings are all retrieved by the main process itself. The page only provides identity and text information.
  handle('history:send-feedback', (event, request: unknown) => {
    requireHub(event.sender);
    return historyFeedback.submit(request);
  });

  /* ---------------------------- dictionary ---------------------------- */
  // Dictionary entry also too complex: Here, the value received from the rendering process is stored. The shape of the word must match the shape of the id.
  // Boundary decision-making, cannot wait until the storage layer to use `.trim()` to test the type.
  const DICTIONARY_ID = z.string().min(1).max(64);
  const DICTIONARY_WORD = z
    .string()
    .min(1)
    .max(DICTIONARY_MANUAL_TERM_MAX_LENGTH * 2);

  handle('dictionary:list', () => dictionaryStore.list());
  handle('dictionary:add', (_event, rawWord: unknown) =>
    dictionaryStore.add(DICTIONARY_WORD.parse(rawWord)),
  );
  handle('dictionary:remove', (_event, rawId: unknown) =>
    dictionaryStore.remove(DICTIONARY_ID.parse(rawId)),
  );
  handle('dictionary:remove-many', (_event, rawIds: unknown) =>
    dictionaryStore.forget(z.array(DICTIONARY_ID).max(DICTIONARY_CAPACITY).parse(rawIds)),
  );
  handle('dictionary:update', (_event, rawId: unknown, rawPatch: unknown) =>
    dictionaryStore.update(
      DICTIONARY_ID.parse(rawId),
      z
        .object({ word: DICTIONARY_WORD.optional(), pinned: z.boolean().optional() })
        .strict()
        .parse(rawPatch),
    ),
  );

  /* ----------------------------- windows ----------------------------- */
  handle('windows:open-hub', (_event, route?: string) => {
    windowManager.openHub(route ?? '/home');
  });
  handle('windows:close-self', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  handle('windows:open-onboarding', () => {
    windowManager.openOnboarding();
  });
  // "Window is content": The capsule is anchored at the bottom of the screen, and the notification is anchored above the capsule. Both should be set to the reported size for the window.
  ipcMain.on('windows:resize-surface', (event, width: number, height: number) => {
    if (windowManager.isCapsule(event.sender)) windowManager.resizeSurface(width, height);
    else if (windowManager.isTranslationSetup(event.sender))
      windowManager.resizeTranslationSetup(width, height);
    else if (windowManager.isAlert(event.sender)) windowManager.resizeAlert(width, height);
  });
  ipcMain.on('windows:report-capsule-presentation', (event, presentation: CapsulePresentation) => {
    if (!windowManager.isCapsule(event.sender)) return;
    windowManager.reportCapsulePresentation(presentation);
  });

  // Only the audio rendering engine knows about the audio capture, and the capsule window and guide practice pages display the waveform and status through this forwarding mechanism.
  const captureStateSchema = z
    .object({
      level: z.number().finite(),
      activity: z.number().finite().optional(),
      capturing: z.boolean(),
    })
    .strict() satisfies z.ZodType<CaptureState>;
  ipcMain.on('capsule:report-capture', (event, state: unknown) => {
    if (!windowManager.isAudio(event.sender)) return;
    const parsed = captureStateSchema.safeParse(state);
    if (!parsed.success) return;
    windowManager.send('capsule', 'capsule:capture-changed', parsed.data);
    windowManager.send('onboarding', 'capsule:capture-changed', parsed.data);
  });

  /* ------------------------------ updates ------------------------------ */
  registerUpdateHandlers(handle);

  /* ------------------------------ alerts ------------------------------ */
  handle('alerts:get', () => desktopNotifications.current());
  handle('alerts:run-action', (_event, action: never, alertId: AlertId, instanceId: string) =>
    desktopNotifications.runAction(action, alertId, instanceId),
  );
  // The close signal from the rendering layer is always from the **user**. Use `dismissByUser` to handle the blocking prompt. Remember this point.
  // But it only applies pressure until the user actually presses the voice shortcut next time.
  handle('alerts:dismiss', (_event, alertId: AlertId, instanceId: string) =>
    desktopNotifications.dismissByUser(alertId, instanceId),
  );

  /* ----------------------------- keyboard ----------------------------- */
  handle(
    'keyboard:validate-binding',
    (_event, field: Parameters<typeof validateShortcut>[0], binding: unknown) =>
      validateShortcut(field, binding),
  );
  handle('keyboard:start-capture', async () => {
    await nativeHelper.setKeyCaptureMode(true).catch(() => undefined);
    shortcutEngine.startCapture();
  });
  handle('keyboard:stop-capture', async () => {
    shortcutEngine.stopCapture();
    await nativeHelper.setKeyCaptureMode(false).catch(() => undefined);
  });

  assertCoverage(registered);
}

function assertCoverage(registered: ReadonlySet<InvokeChannel>): void {
  const missing = INVOKE_CHANNELS.filter((channel) => !registered.has(channel));
  if (missing.length > 0) {
    throw new Error(`以下 IPC 通道声明了但没有注册 handler：${missing.join(', ')}`);
  }
  const unhandledSends = SEND_CHANNELS.filter((channel) => ipcMain.listenerCount(channel) === 0);
  if (unhandledSends.length > 0) {
    throw new Error(`以下 IPC 通道声明了但没有监听者：${unhandledSends.join(', ')}`);
  }
}

/** Unified status broadcasting wiring on the main process side. */
export function wireStateBroadcasts(): void {
  authStore.on('changed', (snapshot) => windowManager.broadcast('auth:state-changed', snapshot));
  authStore.on('local-cleanup-changed', (status: typeof authStore.localCleanupStatus) =>
    windowManager.broadcast('auth:local-cleanup-changed', status),
  );
  settingsEvents.on('changed', (settings) => windowManager.broadcast('settings:changed', settings));

  // The same criteria as at startup: do not compress if account preferences cannot be read (null for history-store.applyRetention).
  accountStore.on('changed', () =>
    historyStore.applyRetention(accountStore.storedPreferences()?.historyRetention ?? null),
  );
  permissionMonitor.on('changed', (state) => {
    if (state.accessibility) windowManager.close('accessibility-guide');
    windowManager.broadcast('permissions:changed', state);
  });
  historyStore.on('changed', () => windowManager.broadcast('history:changed'));
  dictionaryStore.on('changed', () => windowManager.broadcast('dictionary:changed'));
  nativeHelper.on('keys', (keys: string[]) =>
    windowManager.broadcast('keyboard:keys-changed', keys),
  );
  shortcutEngine.on('captured', (binding) => windowManager.broadcast('keyboard:captured', binding));
}
