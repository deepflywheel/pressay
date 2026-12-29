/**
 * Channel name list.
 *
 * Divided into two categories: invoke (request-response) and event (unidirectional broadcast from the main process to the rendering layer).
 * preload: Based on this, the bridge is generated, and the main process uses it to verify the handler coverage.
 * Just modify this one place when adding channels, and both ends will automatically follow up—missing registration will cause an error directly at startup, rather than being noticed only after clicking.
 */

export const INVOKE_CHANNELS = [
  'app:get-version',
  'app:restart',
  'app:copy-community-code',
  'app:open-external',
  'app:quit',

  'auth:get-state',
  'auth:start-browser',
  'auth:request-login-code',
  'auth:verify-login-code',
  'auth:cancel-login',
  'auth:sign-out',
  'auth:deletion-auth',
  'auth:request-deletion-code',
  'auth:delete-account',
  'auth:get-local-cleanup',
  'auth:retry-local-cleanup',
  'auth:update-speech-provider',

  'speech:get-providers',

  'translation-setup:get',
  'translation-setup:select',
  'translation-setup:cancel',

  'settings:get',
  'settings:update',

  'permissions:get',
  'permissions:request-accessibility',
  'permissions:request-microphone',
  'permissions:open-settings',
  'permissions:refresh-accessibility',
  'permissions:repair-accessibility',

  'recordings:list',
  'recordings:list-playable',
  'recordings:recover',
  'recordings:remove',
  'voice:capture-clock',
  'voice:recording-audio',
  'voice:recording-seal',
  'voice:file-retry',
  'voice:file-recover',
  'voice:file-prepare',
  'voice:file-cancel',
  'voice:open-channel',
  'voice:reconnect-channel',
  'voice:speech-open',
  'voice:speech-finish',
  'voice:select-translation-language',
  'voice:get-state',

  'history:list',
  'history:remove',
  'history:copy',
  'history:send-feedback',

  'dictionary:list',
  'dictionary:add',
  'dictionary:remove',
  'dictionary:remove-many',
  'dictionary:update',

  'windows:open-hub',
  'windows:close-self',
  'windows:complete-onboarding',
  'onboarding:get-survey-enabled',
  'windows:open-onboarding',

  'keyboard:validate-binding',
  'keyboard:start-capture',
  'keyboard:stop-capture',

  'admission:get',
  'admission:dismiss-recommended',
  'updates:get',
  'updates:check',
  'updates:check-silently',
  'updates:set-dialog-open',
  'updates:install',

  'alerts:get',
  'alerts:hold',
  'alerts:run-action',
  'alerts:dismiss',
] as const;

/** A channel in the rendering layer that sends data unidirectionally to the main process without requiring a return value. */
export const SEND_CHANNELS = [
  'permissions:drag-application',
  'audio:report-inputs',
  'voice:context-request',
  'voice:report-capturing',
  'voice:report-transcript',
  'voice:report-sentence',
  'voice:report-recovery',
  'voice:report-refining',
  'voice:report-asr-finished',
  'voice:report-forced-stop',
  'voice:report-result',
  'voice:report-failure',
  'voice:report-runtime',
  'voice:speech-audio',
  'voice:speech-abort',
  'voice:stop',
  'voice:cancel',
  'onboarding:set-shortcut-demo-active',
  'onboarding:set-practice-active',
  'onboarding:practice-delivered',
  'onboarding:report-practice-selection',
  'onboarding:answer-survey',
  'windows:resize-surface',
  'windows:report-capsule-presentation',
  'capsule:report-capture',
] as const;

// The response is temporarily listened for by the WebFrameMain where the request originated, and is not registered to the global ipcMain.
export const EDITABLE_FOCUS_PROBE_REPLY = 'windows:editable-focus-probe-reply';
export const EDITABLE_FOCUS_PROBE_REQUEST = 'windows:editable-focus-probe-request';

/** Event broadcasted by the main process to the rendering layer. */
export const EVENT_CHANNELS = [
  'auth:state-changed',
  'auth:local-cleanup-changed',
  'auth:browser-failed',
  'settings:changed',
  'feedback:sound',
  'permissions:changed',
  'recordings:changed',
  'voice:recording-confirmed',
  'voice:state-changed',
  'voice:prepare-requested',
  'voice:context-updated',
  'voice:translation-language-updated',
  'voice:start-requested',
  'voice:stop-requested',
  'voice:cancel-requested',
  'voice:announce',
  'voice:speech-event',
  'surface:revalidate',
  'capsule:diagnostic-state-requested',
  'history:changed',
  'dictionary:changed',
  'windows:hub-route-requested',
  EDITABLE_FOCUS_PROBE_REQUEST,
  'capsule:capture-changed',
  'keyboard:keys-changed',
  'keyboard:captured',
  'onboarding:practice-result',
  'onboarding:practice-hint',
  'onboarding:practice-wrong-mode',
  'alerts:changed',
  'alerts:leave',
  'admission:changed',
  'updates:changed',
] as const;

export type InvokeChannel = (typeof INVOKE_CHANNELS)[number];
export type SendChannel = (typeof SEND_CHANNELS)[number];
export type EventChannel = (typeof EVENT_CHANNELS)[number];
