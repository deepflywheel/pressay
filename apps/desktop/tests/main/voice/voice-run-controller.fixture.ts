import type { EventEmitter } from 'node:events';
import { publicKey } from '../../support/context-keys.js';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, expect, onTestFinished, vi } from 'vitest';
import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS, type DictationContext } from '@pressay/contracts';
import { VoiceRunLifetime } from '@pressay/speech-client';
import { VoiceAsrDiagnostics } from '../../../src/main/voice/voice-asr-diagnostics.js';
import type { DeliveryResult, VoiceRunState } from '../../../src/shared/ipc-contract.js';

vi.mock('../../../src/main/telemetry/client-event-outbox/index.js', () => ({
  clientEventOutbox: {
    enqueue: async (body: unknown) =>
      apiClient.recordClientEvent(await authStore.accessToken(), body as { name: string }),
  },
}));

/** The editable semantics of the two-end helper differ (Windows ternary, macOS's false cannot be determined): Cases involving it explicitly fix the platform. */
function onPlatform(platform: NodeJS.Platform): void {
  const original = process.platform;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  onTestFinished(() => {
    Object.defineProperty(process, 'platform', { value: original, configurable: true });
  });
}

const recordingStore = vi.hoisted(() => ({
  audioDurationMs: vi.fn(() => null as number | null),
  begin: vi.fn(),
  discardTransient: vi.fn(),
  remove: vi.fn(),
  get: vi.fn(),
  seal: vi.fn(),
  interrupt: vi.fn(),
  markNoSpeech: vi.fn(),
  markCancelled: vi.fn(),
}));
const fileRecovery = vi.hoisted(() => ({
  recover: vi.fn(),
  cancel: vi.fn(),
  abandon: vi.fn(async () => undefined),
}));
vi.mock('../../../src/main/storage/recording-store.js', () => ({ recordingStore }));
vi.mock('../../../src/main/voice/file-recovery.js', () => ({
  fileRecovery,
  isFileRecoveryNetworkFailure: (error: unknown) =>
    (error as { network?: boolean } | null)?.network === true,
}));

const recordAppActivity = vi.hoisted(() => vi.fn());
const checkUpdatesSilently = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../../src/main/updates/update-service.js', () => ({
  updateService: { checkSilently: checkUpdatesSilently },
}));
vi.mock('../../../src/main/telemetry/activity-events.js', () => ({ recordAppActivity }));

let onboardingWindow: { isFocused(): boolean } | null = { isFocused: () => true };
/** Hub Window Substitution: Two entry points for writing data to the own window, using only the focus, destruction state, and page. */
interface FakeTextWindow {
  isFocused(): boolean;
  isDestroyed(): boolean;
  webContents: {
    mainFrame: {
      ipc: EventEmitter;
      send: ReturnType<typeof vi.fn<(channel: string, requestId: number, length: number) => void>>;
    };
    insertText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
  };
}
let hubWindow: FakeTextWindow | null = null;
const windowManager = {
  broadcast: vi.fn(),
  send: vi.fn(),
  ensureSurfaces: vi.fn(),
  whenAlertVisible: vi.fn(async (_id: string) => performance.now()),
  close: vi.fn(),
  openLogin: vi.fn(),
  openHub: vi.fn(),
  openTranslationSetup: vi.fn(),
  get: vi.fn((key: string) =>
    key === 'onboarding' ? onboardingWindow : key === 'hub' ? hubWindow : null,
  ),
};
const desktopNotifications = {
  clearRunScoped: vi.fn(),
  noteDictateAttempt: vi.fn(),
  noteNetworkDemand: vi.fn(),
  noteNetworkChanged: vi.fn(),
  noteRunInProgress: vi.fn(),
  noteQuota: vi.fn(),
  noteQuotaCapabilityBlocked: vi.fn(),
  noteVoiceActivity: vi.fn(),
  showFinishing: vi.fn(),
  dismissFinishing: vi.fn(),
  dismissInstance: vi.fn(),
  showHoldHint: vi.fn(),
  dismissHoldHint: vi.fn(),
  showMicrophoneBusy: vi.fn(),
  showQuotaExhausted: vi.fn(),
  showRunKeptInHistory: vi.fn(),
  showRunFailed: vi.fn(),
  showRunTruncated: vi.fn(),
  showRawDelivered: vi.fn(),
  showInsertedDelivery: vi.fn(),
  noteSpeechFallback: vi.fn(),
  notePartialDelivery: vi.fn(),
  noteRealtimeQuotaAfterDelivery: vi.fn(),
  showSpeechResumed: vi.fn(),
  showSpeechReconnecting: vi.fn(),
  dismissSpeechReconnecting: vi.fn(),
  showDeliveryCopied: vi.fn(),
  showDeliveryBlocked: vi.fn(),
  showCommandModeResultCopied: vi.fn(() => 'practice-result-copied'),
  showCommandModeResultBlocked: vi.fn(() => 'practice-result-blocked'),
  showSignedOut: vi.fn(),
  showVoiceInputUnverified: vi.fn(),
};
function expectNoNotice(): void {
  for (const [name, show] of Object.entries(desktopNotifications)) {
    if (name.startsWith('show')) expect(show).not.toHaveBeenCalled();
  }
}

const historyStore = {
  append: vi.fn((_entry: unknown) => true),
  // Delegates to `append`, so tests keep asserting on one mock; a rejected append counts as a replayed duplicate.
  appendEntry: vi.fn((entry: unknown): 'inserted' | 'duplicate' =>
    historyStore.append(entry) ? 'inserted' : 'duplicate',
  ),
  markCopied: vi.fn(),
  list: vi.fn(() => []),
};
const nativeHelper = {
  captureClock: vi.fn<() => Promise<{ atTicks: number; clockId: string }>>(),
  cancelInsertion: vi.fn(),
  dictationContext: vi.fn(
    async (_phase?: string, _target?: string): Promise<DictationContext | null> => null,
  ),
  insertText: vi.fn(
    async (): Promise<{
      inserted: boolean;
      reason: string | null;
      observationTargetId?: string;
    }> => ({
      inserted: true,
      reason: null,
    }),
  ),
  focusContext: vi.fn(async () => ({})),
  selectedText: vi.fn(async (): Promise<string | null> => null),
  selectionSnapshot: vi.fn(
    async (): Promise<{
      text: string | null;
      reason: string | null;
      role: string | null;
      axStatus: number | null;
    }> => {
      const text = await nativeHelper.selectedText();
      return { text, reason: text ? null : 'empty', role: null, axStatus: null };
    },
  ),
};
const apiClient = {
  createFileVoiceRun: vi.fn(async () => ({
    ok: true as const,
    data: {
      runId: 'file-text-run',
      channelPath: '/ws/speech/runs/file-text-run',
      ticket: 'file-ticket',
      providerGrant: null,
    },
  })),
  createVoiceRun: vi.fn(async (_token?: string, _avoidProvider?: 'soniox') => ({
    ok: true as const,
    data: {
      runId: 'wire-run-current',
      channelPath: '/ws/speech/runs/wire-run-current',
      ticket: 'ticket-1',
      providerGrant: {
        version: 1 as const,
        provider: 'soniox' as const,
        model: 'stt-rt-v5',
        region: 'us' as const,
        credentialSecret: 's'.repeat(32),
        websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
        expiresAt: '2099-01-01T00:00:00.000Z',
        maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
      },
    },
  })),
  command: vi.fn(
    async (
      _token: string,
      _body: { text: string; instruction: string },
      _signal?: AbortSignal,
    ): Promise<
      | {
          ok: true;
          data: {
            requestId: string;
            text: string;
            wordCount: number;
            delivery: 'replace' | 'insert';
          };
        }
      | {
          ok: false;
          status: number;
          code?: string;
          action:
            | 'reauth'
            | 'wait_quota'
            | 'retry_later'
            | 'fix_input'
            | 'network'
            | 'report_defect';
          message?: string;
          transportFailure?: 'timeout' | 'cancelled';
        }
    > => ({
      ok: true,
      data: { requestId: 'req-1', text: '改写后的文字。', wordCount: 6, delivery: 'replace' },
    }),
  ),
  voiceWebSocketUrl: vi.fn(() => 'wss://pressay.invalid/ws?ticket=ticket-1'),
  // Parameters must be explicitly declared: no parameter piles will cause `mock.calls` to degenerate into an empty tuple.
  // In assertion, if the event body is taken according to `[, body]`, it results in a type error (i.e., the event name cannot be obtained).
  recordClientEvent: vi.fn(async (_token: string, _body: { name: string }) => ({
    ok: true as const,
  })),
};
const authStore = {
  speechFilesEnabled: true,
  signedIn: true,
  get isSignedIn() {
    return this.signedIn;
  },
  accessToken: vi.fn(async () => 'access-token'),
  // Out-of-network identical snapshot: reads by owner and token at once; similar to beforeEach
  // ownerGuard dummy is the same as owner. The dictionary learning network protection function runs under the default template.
  accessTokenSnapshot: vi.fn(async () => ({ token: 'access-token', userId: 'owner-test' })),
  invalidateSession: vi.fn(() => {
    authStore.signedIn = false;
  }),
  syncUser: vi.fn(async () => undefined),
  updatePreferences: vi.fn(async () => ({ ok: true as const })),
  snapshot: vi.fn(() => ({
    quota: {
      wordsUsedThisPeriod: 1,
      wordsLimitPerPeriod: 1,
      periodEndsAt: QUOTA_PERIOD_ENDS_AT,
      noticeLevel: 'exhausted' as const,
    },
  })),
};
const QUOTA_PERIOD_ENDS_AT = '2026-08-24T00:00:00.000Z';
const voiceChannelWarmSlot = {
  coolingProvider: vi.fn(),
  noteFailure: vi.fn(),
  beginFormalRun: vi.fn(),
  claim: vi.fn((avoidProvider?: 'soniox') =>
    apiClient.createVoiceRun('access-token', avoidProvider),
  ),
  resumeAfterRun: vi.fn(),
};
const logger = {
  log: vi.fn(),
  event: vi.fn(),
  rootTrace: vi.fn(() => ({
    traceId: 'a'.repeat(32),
    spanId: 'b'.repeat(16),
    traceFlags: 1,
  })),
};
/** Account preferences and device preferences are divided into two parts; only the fields that the controller will read are listed here. */
const settings = {
  outputLanguage: 'auto',
  translationLanguages: [] as string[],
  lastTranslationLanguage: null as string | null,
  spokenLanguages: [] as string[],
  microphoneDeviceId: null as string | null,
  interactionSounds: true,
  muteBackgroundAudio: false,
};
let interfaceLocale: 'en-US' | 'zh-CN' | 'zh-TW' = 'en-US';

const clipboard = vi.hoisted(() => ({ writeText: vi.fn() }));
vi.mock('electron', () => ({ clipboard }));
vi.mock('../../../src/main/windows/window-manager.js', () => ({ windowManager }));
vi.mock('../../../src/main/notifications/desktop-notifications.js', () => ({
  desktopNotifications,
}));
vi.mock('../../../src/main/api/api-client.js', () => ({ apiClient }));
vi.mock('../../../src/main/account/auth-store.js', () => ({ authStore }));
vi.mock('../../../src/main/voice/voice-channel-warm-slot.js', () => ({ voiceChannelWarmSlot }));
vi.mock('../../../src/main/storage/history-store.js', () => ({ historyStore }));
vi.mock('../../../src/main/diagnostics/logger.js', () => ({ logger }));
const outputMute = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  afterRestore: vi.fn((play: () => void) => play()),
}));
vi.mock('../../../src/main/system/dictation-output-mute.js', () => ({
  DictationOutputMute: class {
    start = outputMute.start;
    stop = outputMute.stop;
    afterRestore = outputMute.afterRestore;
  },
}));
vi.mock('../../../src/main/system/native-helper.js', () => ({ nativeHelper }));
const dictionaryStore = {
  injection: vi.fn(() => []),
  noteUsage: vi.fn(),
  noteTaskUsage: vi.fn(),
  list: vi.fn(() => []),
  dirty: vi.fn(() => []),
  // The transactions in the unit test simply run the work; the once-written-disposed discipline is maintained by the dictionary-store's own test cases.
  transaction: vi.fn(async (work: () => Promise<unknown> | unknown) => work()),
};
vi.mock('../../../src/main/dictionary/dictionary-store.js', () => ({ dictionaryStore }));
const dictionaryObservation = { open: vi.fn(async () => undefined), close: vi.fn() };
vi.mock('../../../src/main/dictionary/dictionary-observation.js', () => ({
  dictionaryObservation,
}));
vi.mock('../../../src/main/dictionary/dictionary-sync.js', () => ({
  dictionarySync: { request: vi.fn(async () => undefined) },
}));
vi.mock('../../../src/main/account/account-store.js', () => ({
  accountStore: {
    preferences: vi.fn(() => settings),
    get: () => ({ encryptionPublicKey: publicKey }),
  },
}));
vi.mock('../../../src/main/storage/device-store.js', () => ({
  deviceStore: { get: vi.fn(() => settings), update: vi.fn() },
}));
vi.mock('../../../src/main/settings/settings-view.js', () => ({
  resolveInterfaceLocale: () => interfaceLocale,
}));

const saveTranslationPreferences = vi.fn();
vi.mock('../../../src/main/voice/translation-preferences.js', () => ({
  saveTranslationPreferences,
}));
const { voiceRunController } = await import('../../../src/main/voice/voice-run-controller.js');
const { ownerEpoch } = await import('../../../src/main/storage/local-data.js');

interface ControllerInternals {
  inputMode: 'dictation' | 'translation' | 'command';
  runOutputLanguage: string;
  setInputMode(mode: 'translation'): void;
  commandDelivery: 'replace' | 'insert' | undefined;
  buildRunConfig(): { mode: string; outputLanguage: string };
  context: DictationContext | null;
  sentContext: { runId: string; context: DictationContext } | null;
  contextSupplementRunId: string | null;
  state: VoiceRunState;
  startedAt: number;
  stoppedAt: number;
  stopPressAt: number | null;
  deliveryTiming: {
    runId: string;
    pressedAt: number;
    completedAt?: number | Promise<number | null>;
  } | null;
  asrDiagnostics: VoiceAsrDiagnostics;
  finalTiming: { runId: string; asrFinishedAt: number | null } | null;
  finalReceivedAt: number;
  lifetime: VoiceRunLifetime;
  draftReceivedCount: number;
  lastDraftReceivedAt: number;
  lastDraftKey: string | null;
  recoverySnapshot: {
    runId: string;
    serverRunId: string | null;
    rawText: string;
    runText: string;
    durationMs: number;
    quality: 'raw_recovery';
  } | null;
  refiningReported: boolean;
  firstTranscriptReported: boolean;
  firstSentenceReported: boolean;
  refineTimer: NodeJS.Timeout | null;
  captureDeadlineTimer: NodeJS.Timeout | null;
  lingerTimer: NodeJS.Timeout | null;
  pendingStop: boolean;
  suppressedRunId: string | null;
  authorizedDurationMs: number | null;
  gestureTiming: { pressAtTicks: number; eventAtTicks: number; clockId: string } | null;
  capturingReady: boolean;
  armingPreflightPassed: boolean;
  readyFeedbackRunId: string | null;
  armingFailure: { message: string; retryable: boolean } | null;
  armingPreflight: Promise<boolean> | null;
  practice: {
    run: { runId: string; practiceId: string; target: 'editable' | 'readonly' } | null;
    readonly selection: string | null;
    noticeId: string | null;
  };
  session: {
    initialSelectionEmpty?: boolean;
    runId: string;
    target: {
      id: string;
      appBundleId: string;
      appName: string | null;
      appPid: number | null;
      windowId: string | null;
      observedAt: number;
    } | null;
    boundAt: number;
  } | null;
  activeDelivery: { outcome: RunOutcome; cancelled: boolean; injecting: boolean } | null;
  ownerGuard: { ownerId: string | null; valid(): boolean } | null;
  selection: string | null;
  activeRewriteAbort: AbortController | null;
  deliver(outcome: RunOutcome): Promise<DeliveryResult>;
}

/** Controller-private delivery entrance: The path taken after the final draft arrives, directly driven by unit tests. */
interface RunOutcome {
  inputMode?: 'dictation' | 'translation' | 'command';
  delivery?: 'replace' | 'insert';
  readonly runId: string | null;
  readonly serverRunId: string | null;
  readonly text: string;
  readonly durationMs: number;
  readonly detectedLanguage: string | null;
  readonly wordCount?: number;
}

const controller = voiceRunController as unknown as ControllerInternals;

const startTarget = {
  id: 'target-start',
  appBundleId: 'com.example.start',
  appName: '起始应用',
  appPid: 42_424_242,
  windowId: 'window-start',
  observedAt: 0,
};

const startFocusRaw = {
  appName: '起始应用',
  appBundleId: 'com.example.start',
  appPid: 42_424_242,
  windowId: 'window-start',
  focusTargetId: 'target-start',
  editable: true,
  secure: false,
};

function currentSession(): ControllerInternals['session'] {
  return (voiceRunController as unknown as ControllerInternals).session;
}

function idleState(): VoiceRunState {
  return { phase: 'idle', mode: 'dictation', confirmed: false, runId: null, failureKind: null };
}

function activeState(patch: Partial<VoiceRunState> = {}): VoiceRunState {
  return {
    phase: 'sustained',
    mode: 'dictation',
    confirmed: true,
    runId: 'run-current',
    failureKind: null,
    ...patch,
  };
}

function outcome(text: string, overrides: Partial<RunOutcome> = {}): RunOutcome {
  return {
    runId: 'run-current',
    serverRunId: 'wire-run-current',
    text,
    durationMs: 4_200,
    detectedLanguage: 'zh',
    ...overrides,
  };
}

function deliver(text: string, overrides: Partial<RunOutcome> = {}): Promise<DeliveryResult> {
  return controller.deliver(outcome(text, overrides));
}

function recovery(overrides: Partial<NonNullable<ControllerInternals['recoverySnapshot']>> = {}) {
  return {
    runId: 'run-current',
    serverRunId: 'wire-run-current',
    rawText: '已经说出的原文',
    runText: '已经形成的文字。',
    durationMs: 2_400,
    quality: 'raw_recovery' as const,
    ...overrides,
  };
}

async function flushPromises(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
}

function setOnboardingWindow(value: typeof onboardingWindow): void {
  onboardingWindow = value;
}

function setHubWindow(value: typeof hubWindow): void {
  hubWindow = value;
}

function setInterfaceLocale(value: typeof interfaceLocale): void {
  interfaceLocale = value;
}

export function setupVoiceRunControllerTest(): void {
  beforeEach(() => {
    voiceRunController.setOnboardingPracticeActive(false);
    vi.useFakeTimers();
    interfaceLocale = 'en-US';
    voiceRunController.translationSetup.cancel();
    vi.clearAllMocks();
    controller.inputMode = 'dictation';
    Object.assign(controller, {
      armingChannel: null,
      preparedChannelTicket: null,
      initialContext: null,
      commandContext: undefined,
      quotaAwareRun: false,
      quotaBackupRun: false,
      quotaContinuationTicket: undefined,
      quotaContinuationRequest: undefined,
    });
    controller.commandDelivery = undefined;
    controller.runOutputLanguage = 'auto';
    onboardingWindow = { isFocused: () => true };
    hubWindow = null;
    voiceRunController.setOnboardingShortcutDemoActive(false);
    nativeHelper.insertText.mockReset();
    nativeHelper.focusContext.mockReset().mockResolvedValue(startFocusRaw);
    nativeHelper.dictationContext.mockReset().mockResolvedValue(null);
    controller.context = null;
    controller.sentContext = null;
    controller.contextSupplementRunId = null;
    controller.state = activeState();
    controller.startedAt = performance.now() - 1_000;
    controller.stoppedAt = 0;
    controller.stopPressAt = null;
    controller.deliveryTiming = null;
    controller.finalTiming = null;
    controller.asrDiagnostics = new VoiceAsrDiagnostics();
    controller.finalReceivedAt = 0;
    controller.lifetime = new VoiceRunLifetime();
    controller.draftReceivedCount = 0;
    controller.lastDraftReceivedAt = 0;
    controller.lastDraftKey = null;
    controller.recoverySnapshot = null;
    controller.refiningReported = false;
    controller.firstTranscriptReported = false;
    controller.firstSentenceReported = false;
    controller.refineTimer = null;
    controller.captureDeadlineTimer = null;
    controller.lingerTimer = null;
    controller.pendingStop = false;
    controller.suppressedRunId = null;
    controller.capturingReady = false;
    controller.armingPreflightPassed = false;
    controller.readyFeedbackRunId = null;
    controller.armingFailure = null;
    controller.armingPreflight = null;
    controller.inputMode = 'dictation';
    controller.practice.run = null;
    controller.practice.noticeId = null;
    controller.session = {
      runId: 'run-current',
      target: startTarget,
      boundAt: Date.now(),
      initialSelectionEmpty: true,
    };
    controller.activeDelivery = null;
    // The landing edge has been changed to fail-closed: the guard is null, meaning no landing. By default, a valid substitute is provided.
    // The behavior of the owner's changes can be seen in tests/main/account-isolation.test.ts.
    controller.ownerGuard = { ownerId: 'owner-test', valid: () => true };
    settings.translationLanguages = [];
    controller.selection = null;
    controller.activeRewriteAbort = null;
    nativeHelper.selectedText.mockResolvedValue(null);
    authStore.signedIn = true;
    settings.interactionSounds = true;
    settings.muteBackgroundAudio = false;
  });

  afterEach(() => {
    for (const [, body] of apiClient.recordClientEvent.mock.calls) {
      expect(body).not.toHaveProperty('durationMs');
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
}

export {
  type FakeTextWindow,
  type RunOutcome,
  activeState,
  apiClient,
  authStore,
  checkUpdatesSilently,
  clipboard,
  controller,
  currentSession,
  deliver,
  desktopNotifications,
  dictionaryObservation,
  dictionaryStore,
  expectNoNotice,
  fileRecovery,
  flushPromises,
  historyStore,
  idleState,
  logger,
  nativeHelper,
  onPlatform,
  outputMute,
  ownerEpoch,
  recordAppActivity,
  recordingStore,
  recovery,
  saveTranslationPreferences,
  setHubWindow,
  setInterfaceLocale,
  setOnboardingWindow,
  settings,
  startFocusRaw,
  startTarget,
  voiceChannelWarmSlot,
  voiceRunController,
  windowManager,
};
