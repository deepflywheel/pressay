import { contextBridge, ipcRenderer } from 'electron';

import {
  EDITABLE_FOCUS_PROBE_REPLY,
  EDITABLE_FOCUS_PROBE_REQUEST,
} from '../shared/ipc-channels.js';
import { DESKTOP_BRIDGE_KEY, type DesktopBridge } from '../shared/ipc-contract.js';

/**
 * Preload。
 *
 * Expose only named APIs, do not expose bare `ipcRenderer` to the rendering layer—otherwise, contextIsolation
 * Only formality remains: any injected script can call any main process channel.
 * Each method here corresponds to the channels declared in ipc-channels.ts.
 */

type RendererListener = (...args: unknown[]) => void;
const rendererListeners = new Map<string, Set<RendererListener>>();
const rendererDispatchers = new Map<
  string,
  (event: Electron.IpcRendererEvent, ...args: unknown[]) => void
>();

/**
 * Each IPC channel only has one dispatcher registered on the ipcRenderer.
 *
 * Multiple visible blocks of the Hub will read the settings simultaneously; call the settings directly for each React hook.
 * ipcRenderer.on will exceed the 10 listener limit of EventEmitter, and it's difficult to distinguish between normal concurrency and issues.
 * Real leak. Here, the preload has a unified fan-out, and each component still receives a subscription that can be precisely canceled.
 */
function subscribe<TArgs extends unknown[]>(
  channel: string,
  listener: (...args: TArgs) => void,
): () => void {
  const wrapped: RendererListener = (...args) => listener(...(args as TArgs));
  const listeners = rendererListeners.get(channel) ?? new Set<RendererListener>();
  if (listeners.size === 0) {
    const dispatcher = (_event: Electron.IpcRendererEvent, ...args: unknown[]): void => {
      for (const current of rendererListeners.get(channel) ?? []) current(...args);
    };
    rendererDispatchers.set(channel, dispatcher);
    ipcRenderer.on(channel, dispatcher);
  }
  listeners.add(wrapped);
  rendererListeners.set(channel, listeners);
  return () => {
    const current = rendererListeners.get(channel);
    current?.delete(wrapped);
    if (current?.size) return;
    rendererListeners.delete(channel);
    const dispatcher = rendererDispatchers.get(channel);
    if (dispatcher) ipcRenderer.off(channel, dispatcher);
    rendererDispatchers.delete(channel);
  };
}

const bridge: DesktopBridge = {
  app: {
    getPlatform: () => process.platform,
    getVersion: () => ipcRenderer.invoke('app:get-version'),
    restart: () => ipcRenderer.invoke('app:restart'),
    copyCommunityCode: (png) => ipcRenderer.invoke('app:copy-community-code', png),
    openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
    quit: () => ipcRenderer.invoke('app:quit'),
  },

  auth: {
    getState: () => ipcRenderer.invoke('auth:get-state'),
    startBrowserLogin: (method) => ipcRenderer.invoke('auth:start-browser', method),
    requestLoginCode: (email) => ipcRenderer.invoke('auth:request-login-code', email),
    verifyLoginCode: (code) => ipcRenderer.invoke('auth:verify-login-code', code),
    cancelLogin: () => ipcRenderer.invoke('auth:cancel-login'),
    signOut: () => ipcRenderer.invoke('auth:sign-out'),
    deletionAuth: (method, code) => ipcRenderer.invoke('auth:deletion-auth', method, code),
    requestDeletionCode: () => ipcRenderer.invoke('auth:request-deletion-code'),
    deleteAccount: (code) => ipcRenderer.invoke('auth:delete-account', code),
    getLocalCleanup: () => ipcRenderer.invoke('auth:get-local-cleanup'),
    retryLocalCleanup: () => ipcRenderer.invoke('auth:retry-local-cleanup'),
    onLocalCleanupChanged: (listener) => subscribe('auth:local-cleanup-changed', listener),
    updateSpeechProvider: (provider) => ipcRenderer.invoke('auth:update-speech-provider', provider),
    onBrowserFailed: (listener) => subscribe('auth:browser-failed', listener),
    onStateChanged: (listener) => subscribe('auth:state-changed', listener),
  },

  speech: {
    getProviders: () => ipcRenderer.invoke('speech:get-providers'),
  },

  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch),
    onChanged: (listener) => subscribe('settings:changed', listener),
  },

  feedback: {
    onSound: (listener) => subscribe('feedback:sound', listener),
  },

  audio: {
    reportInputs: (devices) => ipcRenderer.send('audio:report-inputs', devices),
  },

  permissions: {
    get: () => ipcRenderer.invoke('permissions:get'),
    requestAccessibility: () => ipcRenderer.invoke('permissions:request-accessibility'),
    requestMicrophone: () => ipcRenderer.invoke('permissions:request-microphone'),
    openSettings: (pane) => ipcRenderer.invoke('permissions:open-settings', pane),
    dragApplication: () => ipcRenderer.send('permissions:drag-application'),
    refreshAccessibility: () => ipcRenderer.invoke('permissions:refresh-accessibility'),
    repairAccessibility: () => ipcRenderer.invoke('permissions:repair-accessibility'),
    onChanged: (listener) => subscribe('permissions:changed', listener),
  },

  recordings: {
    list: () => ipcRenderer.invoke('recordings:list'),
    listPlayable: () => ipcRenderer.invoke('recordings:list-playable'),
    recover: (id, retry) => ipcRenderer.invoke('recordings:recover', id, retry === true),
    remove: (id) => ipcRenderer.invoke('recordings:remove', id),
    onChanged: (listener) => subscribe('recordings:changed', listener),
  },
  voice: {
    captureClock: (runId) => ipcRenderer.invoke('voice:capture-clock', runId),
    appendRecording: (runId, sequence, frame) =>
      ipcRenderer.invoke('voice:recording-audio', runId, sequence, frame),
    sealRecording: (runId, complete, frames, samples) =>
      ipcRenderer.invoke('voice:recording-seal', runId, complete, frames, samples),
    cancelFileRecovery: (runId) => ipcRenderer.invoke('voice:file-cancel', runId),
    prepareFileRecovery: (runId) => ipcRenderer.invoke('voice:file-prepare', runId),
    retryFile: (runId) => ipcRenderer.invoke('voice:file-retry', runId),
    recoverFile: (runId) => ipcRenderer.invoke('voice:file-recover', runId),
    onRecordingConfirmed: (listener) => subscribe('voice:recording-confirmed', listener),
    openChannel: (avoidProvider) => ipcRenderer.invoke('voice:open-channel', avoidProvider),
    reconnectChannel: (runId) => ipcRenderer.invoke('voice:reconnect-channel', runId),
    openSpeech: (request) => ipcRenderer.invoke('voice:speech-open', request),
    sendSpeechAudio: (runId, frame, offset) =>
      ipcRenderer.send('voice:speech-audio', runId, frame, offset),
    finishSpeech: (runId, timeoutMs) => ipcRenderer.invoke('voice:speech-finish', runId, timeoutMs),
    abortSpeech: (runId) => ipcRenderer.send('voice:speech-abort', runId),
    onSpeechEvent: (listener) => subscribe('voice:speech-event', listener),
    reportCapturing: (runId, timing) => ipcRenderer.send('voice:report-capturing', runId, timing),
    reportTranscript: (runId, text) => ipcRenderer.send('voice:report-transcript', runId, text),
    reportSentence: (runId) => ipcRenderer.send('voice:report-sentence', runId),
    reportRecovery: (snapshot) => ipcRenderer.send('voice:report-recovery', snapshot),
    reportRefining: (runId) => ipcRenderer.send('voice:report-refining', runId),
    reportAsrFinished: (runId) => ipcRenderer.send('voice:report-asr-finished', runId),
    reportForcedStop: (runId, reason) =>
      ipcRenderer.send('voice:report-forced-stop', runId, reason),
    reportResult: (payload) => ipcRenderer.send('voice:report-result', payload),
    reportFailure: (runId, message, retryable, kind) =>
      ipcRenderer.send('voice:report-failure', runId, message, retryable, kind),
    reportRuntime: (runId, diagnostic) =>
      ipcRenderer.send('voice:report-runtime', runId, diagnostic),
    stop: () => ipcRenderer.send('voice:stop'),
    cancel: () => ipcRenderer.send('voice:cancel'),
    getState: () => ipcRenderer.invoke('voice:get-state'),
    onStateChanged: (listener) => subscribe('voice:state-changed', listener),
    onAnnouncement: (listener) => subscribe('voice:announce', listener),
    onPrepareRequested: (listener) => subscribe('voice:prepare-requested', listener),
    requestContextSupplement: (runId) => ipcRenderer.send('voice:context-request', runId),
    selectTranslationLanguage: (runId, language) =>
      ipcRenderer.invoke('voice:select-translation-language', runId, language),
    onTranslationLanguageUpdated: (listener) =>
      subscribe('voice:translation-language-updated', listener),
    onContextUpdated: (listener) => subscribe('voice:context-updated', listener),
    onStartRequested: (listener) => subscribe('voice:start-requested', listener),
    onStopRequested: (listener) => subscribe('voice:stop-requested', listener),
    onCancelRequested: (listener) => subscribe('voice:cancel-requested', listener),
  },

  history: {
    list: (limit) => ipcRenderer.invoke('history:list', limit),
    remove: (id) => ipcRenderer.invoke('history:remove', id),
    copy: (text) => ipcRenderer.invoke('history:copy', text),
    sendFeedback: (request) => ipcRenderer.invoke('history:send-feedback', request),
    onChanged: (listener) => subscribe('history:changed', listener),
  },

  dictionary: {
    list: () => ipcRenderer.invoke('dictionary:list'),
    add: (word) => ipcRenderer.invoke('dictionary:add', word),
    remove: (id) => ipcRenderer.invoke('dictionary:remove', id),
    removeMany: (ids) => ipcRenderer.invoke('dictionary:remove-many', ids),
    update: (id, patch) => ipcRenderer.invoke('dictionary:update', id, patch),
    onChanged: (listener) => subscribe('dictionary:changed', listener),
  },

  onboarding: {
    getSurveyEnabled: () => ipcRenderer.invoke('onboarding:get-survey-enabled'),
    setShortcutDemoActive: (active) =>
      ipcRenderer.send('onboarding:set-shortcut-demo-active', active),
    setPracticeActive: (active, target, practiceId, expectedMode) =>
      ipcRenderer.send('onboarding:set-practice-active', active, target, practiceId, expectedMode),
    reportPracticeDelivered: (runId, blocked) =>
      ipcRenderer.send('onboarding:practice-delivered', runId, blocked),
    onPracticeResult: (listener) => subscribe('onboarding:practice-result', listener),
    onPracticeWrongMode: (listener) => subscribe('onboarding:practice-wrong-mode', listener),
    onPracticeHint: (listener) => subscribe('onboarding:practice-hint', listener),
    reportPracticeSelection: (selection) =>
      ipcRenderer.send('onboarding:report-practice-selection', selection),
    answerSurvey: (reply) => ipcRenderer.send('onboarding:answer-survey', reply),
  },

  translationSetup: {
    get: () => ipcRenderer.invoke('translation-setup:get'),
    select: (requestId, language) =>
      ipcRenderer.invoke('translation-setup:select', requestId, language),
    cancel: (requestId) => ipcRenderer.invoke('translation-setup:cancel', requestId),
  },

  windows: {
    openHub: (route) => ipcRenderer.invoke('windows:open-hub', route),
    closeSelf: () => ipcRenderer.invoke('windows:close-self'),
    completeOnboarding: () => ipcRenderer.invoke('windows:complete-onboarding'),
    openOnboarding: () => ipcRenderer.invoke('windows:open-onboarding'),
    resizeSurface: (width, height) => ipcRenderer.send('windows:resize-surface', width, height),
    onSurfaceRevalidateRequested: (listener) => subscribe('surface:revalidate', listener),
    reportCapsulePresentation: (presentation) =>
      ipcRenderer.send('windows:report-capsule-presentation', presentation),
    onHubRouteRequested: (listener) => subscribe('windows:hub-route-requested', listener),
    onEditableFocusProbeRequested: (listener) => subscribe(EDITABLE_FOCUS_PROBE_REQUEST, listener),
    replyEditableFocusProbe: (requestId, verdict) =>
      ipcRenderer.send(EDITABLE_FOCUS_PROBE_REPLY, requestId, verdict),
  },

  capsule: {
    reportCapture: (state) => ipcRenderer.send('capsule:report-capture', state),
    onCaptureChanged: (listener) => subscribe('capsule:capture-changed', listener),
    onDiagnosticStateRequested: (listener) =>
      subscribe('capsule:diagnostic-state-requested', listener),
  },

  updates: {
    get: () => ipcRenderer.invoke('updates:get'),
    check: () => ipcRenderer.invoke('updates:check'),
    checkSilently: () => ipcRenderer.invoke('updates:check-silently'),
    setDialogOpen: (open) => ipcRenderer.invoke('updates:set-dialog-open', open),
    install: () => ipcRenderer.invoke('updates:install'),
    onChanged: (listener) => subscribe('updates:changed', listener),
  },

  admission: {
    get: () => ipcRenderer.invoke('admission:get'),
    dismissRecommended: () => ipcRenderer.invoke('admission:dismiss-recommended'),
    onChanged: (listener) => subscribe('admission:changed', listener),
  },

  alerts: {
    hold: (id, held) => ipcRenderer.invoke('alerts:hold', id, held),
    get: () => ipcRenderer.invoke('alerts:get'),
    runAction: (action, alertId, instanceId) =>
      ipcRenderer.invoke('alerts:run-action', action, alertId, instanceId),
    dismiss: (alertId, instanceId) => ipcRenderer.invoke('alerts:dismiss', alertId, instanceId),
    onChanged: (listener) => subscribe('alerts:changed', listener),
    onLeave: (listener) => subscribe('alerts:leave', listener),
  },

  keyboard: {
    onKeysChanged: (listener) => subscribe('keyboard:keys-changed', listener),
    startCapture: () => ipcRenderer.invoke('keyboard:start-capture'),
    validateBinding: (field, binding) =>
      ipcRenderer.invoke('keyboard:validate-binding', field, binding),
    stopCapture: () => ipcRenderer.invoke('keyboard:stop-capture'),
    onCaptured: (listener) => subscribe('keyboard:captured', listener),
  },
};

contextBridge.exposeInMainWorld(DESKTOP_BRIDGE_KEY, bridge);
