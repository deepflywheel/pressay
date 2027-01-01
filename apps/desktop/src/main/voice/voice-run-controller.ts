import {
  beginSpeechTrace,
  freezeSpeechTrace,
  latestAttempt,
  startAttempt,
  withTicketTrace,
} from '../diagnostics/speech-trace.js';
import { defaultTranslationTarget } from '../../shared/translation-target.js';
import {
  CLIENT_ASR_DIAGNOSTICS_SCHEMA,
  RUN_DIAGNOSTICS_SCHEMA,
  OUTPUT_LANGUAGE_SCHEMA,
  resolveSpokenLanguages,
  SPEECH_FALLBACK_MAX_REALTIME_WAIT_MS,
  SPEECH_FLOW_CONNECT_TIMEOUT_MS,
  SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS,
  SPEECH_FLOW_STREAM_RECONNECT_NOTICE_MS,
  SPEECH_FLOW_TICKET_TIMEOUT_MS,
  SPEECH_FALLBACK,
  speechRealtimeDeadlineMs,
} from '@pressay/contracts';
import { saveTranslationPreferences } from './translation-preferences.js';
import { TranslationSetup } from './translation-setup.js';
import { clientEventOutbox } from '../telemetry/client-event-outbox/index.js';
import { recordingStore } from '../storage/recording-store.js';
import { fileRecovery, isFileRecoveryNetworkFailure } from './file-recovery.js';
import type {
  CreateSpeechRunResponse,
  DictationContext,
  EncryptedContext,
  UsageQuota,
} from '@pressay/contracts';
import { encryptContext } from '../storage/encrypt-context.js';
import { VoiceRunLifetime } from '@pressay/speech-client';
import { trimContextSelection, writingContext } from './dictation-context.js';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import {
  isTerminalRunPhase,
  API_ERROR_CODE_SCHEMA,
  COMMAND_TEXT_MAX_LENGTH,
  COMMAND_INSTRUCTION_MAX_LENGTH,
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS,
  SPEECH_FLOW_REFINE_TIMEOUT_MS,
  type CommandRequestBody,
  type CreateClientEventBody,
  type ClientEventFailureReason,
  type SpeechClientGrant,
  type SpeechProvider,
  type SpeechRunConfig,
} from '@pressay/contracts';
import { type HistoryEntry, type OwnerGuard } from '@pressay/local-storage';
import type { DevlogTraceContext } from '@deepflywheel/devlog';

import { countWords } from '@pressay/word-count';

import { APP_VERSION } from '../app-version.js';
import { updateService } from '../updates/update-service.js';
import { apiErrorMessageKey, type MessageKey } from '../../shared/i18n.js';
import type {
  ApiFailureAction,
  DesktopInputMode,
  DeliveryOutcome,
  DeliveryResult,
  FeedbackSound,
  OnboardingPracticeTarget,
  VoiceChannelReconnect,
  VoiceCaptureTiming,
  VoiceCaptureClock,
  VoiceStopRequest,
  VoiceChannelTicket,
  VoiceFileTicket,
  VoiceFailureKind,
  VoiceForcedStopReason,
  VoiceRecoverySnapshot,
  VoiceRunResult,
  VoiceRuntimeDiagnostic,
  VoiceRunPhase,
  VoiceRunState,
} from '../../shared/ipc-contract.js';
import { VoicePractice } from '../onboarding/voice-practice.js';
import { windowManager } from '../windows/window-manager.js';

import { desktopNotifications } from '../notifications/desktop-notifications.js';
import { admissionService } from '../updates/admission-service.js';
import { apiClient } from '../api/api-client.js';
import { ticketStatsOf } from '../api/ticket-stats.js';
import { authStore } from '../account/auth-store.js';
import { reportApiDefect } from '../api/client-action.js';
import {
  deliveryBlockReason,
  parseFocusObservation,
  type FocusTargetSnapshot,
} from './focus-target.js';
import { recordVoiceHistory } from '../history/voice-history.js';
import { ownerEpoch } from '../storage/local-data.js';
import { logger } from '../diagnostics/logger.js';
import { DictationOutputMute } from '../system/dictation-output-mute.js';
import { nativeHelper } from '../system/native-helper.js';
import { recordAppActivity } from '../telemetry/activity-events.js';
import { accountStore } from '../account/account-store.js';
import { deviceStore } from '../storage/device-store.js';
import { resolveInterfaceLocale } from '../settings/settings-view.js';
import { dictionaryStore } from '../dictionary/dictionary-store.js';
import { speechStreamHost } from './speech-stream-host.js';
import type { ShortcutGestureTiming } from '../shortcuts/shortcut-engine.js';
import { voiceChannelWarmSlot, type VoiceTicketSource } from './voice-channel-warm-slot.js';
import { VoiceAsrDiagnostics } from './voice-asr-diagnostics.js';
import { VoiceDelivery, type DeliveryAttempt, type RunOutcome } from './voice-delivery.js';

/**
 * Arranger of voice run.
 *
 * Responsibility Boundary: The main process is responsible for "when to start and where the results will be ultimately written to". The audio renderer is responsible for the execution.
 * "Sound Capture, Real-time Transcription View", the main process uniformly supports provider connections.
 * The original audio is directly transmitted to the provider via the local IPC, without going through the Pressay Server.
 *
 * The product has only one path: click to confirm, then click to stop, and finally paste the final draft into the initiating application.
 * No editing area, no second destination; automatic writing fails, uniformly copied and prompted to paste manually.
 */

const IDLE_STATE: VoiceRunState = {
  phase: 'idle',
  mode: 'dictation',
  confirmed: false,
  runId: null,
  failureKind: null,
};

const ERROR_LINGER_MS = 4_000;
/**
 * Successfully selected dwell time (the checkbox is briefly displayed at the final state and then removed).
 * Just a receipt, not a status that requires user interaction, so it is significantly shorter than a failed stay.
 */
const SUCCESS_LINGER_MS = 1_200;
/**
 * Main only blocks the audio capture process when it gets stuck; phase-by-phase timeouts are first adjudicated by the Renderer.
 * "Sustained" does not mean that the double connection is ready. When stopping, it is still necessary to cover tasks such as ticket replacement, connection establishment, and finalizing the budget."
 * This period starts from the first entry into refining and cannot be extended indefinitely due to refining or subsequent notifications.
 */
const REFINE_WATCHDOG_TIMEOUT_MS =
  SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS +
  SPEECH_FALLBACK_MAX_REALTIME_WAIT_MS +
  SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS +
  SPEECH_FLOW_REFINE_TIMEOUT_MS +
  SPEECH_FALLBACK.fileGrantTimeoutMs + // Complete。
  // Authorization allows retries until a real-time deadline, and subsequent individual identifications still have an independent and complete budget.
  SPEECH_FALLBACK.fileRequestTimeoutMs +
  SPEECH_FLOW_TICKET_TIMEOUT_MS +
  SPEECH_FLOW_CONNECT_TIMEOUT_MS +
  2_000;

/**
 * Delivery State → Name of the reported event.
 *
 * Only `inserted` was "written into the target application". `clipboard` was not a failure: The text is already in the clipboard.
 * The capsule also sent a "copied" receipt. Users can get it by simply pasting it—if it is recorded as a failure, the number of failures with a straight success rate will appear higher than it actually is.
 * Drown the category where the actual delivery fails. `blocked` indicates that neither the target nor the clipboard has completed the delivery.
 * Local history may still contain results.
 */
type RunTerminalName = Extract<CreateClientEventBody, { mode: 'dictation' | 'command' }>['name'];
const EDITABLE_DELIVERY_EVENT: Record<Exclude<DeliveryOutcome, 'aborted'>, RunTerminalName> = {
  inserted: 'run_editable_inserted',
  clipboard: 'run_editable_clipboard',
  blocked: 'run_editable_failed',
};

function deliveryTerminalName(result: DeliveryResult): RunTerminalName {
  if (result.outcome === 'aborted')
    throw new Error('cancelled delivery has no delivery terminal event');
  if (result.outcome === 'inserted') return EDITABLE_DELIVERY_EVENT.inserted;
  if (result.outcome === 'blocked' && result.historyStored) {
    return result.nonEditable ? 'run_non_editable_history' : 'run_editable_history';
  }
  if (result.nonEditable) {
    return result.outcome === 'clipboard'
      ? 'run_non_editable_clipboard'
      : 'run_non_editable_failed';
  }
  return EDITABLE_DELIVERY_EVENT[result.outcome];
}

function deliveryFailureReason(result: DeliveryResult): ClientEventFailureReason | undefined {
  if (result.outcome !== 'blocked' || result.historyStored) return undefined;
  if (result.reason === 'delivery-in-flight') return 'delivery_in_flight';
  if (result.reason === 'clipboard-write-failed') return 'clipboard_write_failed';
  return 'unknown';
}

function productFailureReason(failure: VoiceFailure): ClientEventFailureReason {
  const { kind, action, transportFailure, status } = failure;
  if (action === 'reauth' || kind === 'unauthorized') return 'authentication_failed';
  if (action === 'wait_quota' || kind === 'quota_exhausted') return 'quota_exhausted';
  if (transportFailure === 'timeout' || status === 408 || status === 504) return 'timeout';
  if (action === 'retry_later' || (status ?? 0) >= 500) return 'service_unavailable';
  if (failure.reason) return failure.reason;
  if (kind === 'microphone_denied') return 'microphone_permission_denied';
  if (kind === 'microphone_busy' || kind === 'microphone_missing') return 'microphone_unavailable';
  if (kind === 'capture_failed' || kind === 'recording_failed') return 'capture_failed';
  if (kind === 'connection_failed') return 'network_unavailable';
  if (kind === 'audio_encoding_failed') return 'audio_encoding_failed';
  if (kind === 'upstream_unavailable') return 'service_unavailable';
  if (kind === 'command_instruction_unclear') return 'command_failed';
  return 'unknown';
}

/**
 * Initial target of a single run: Freeze the initiating application without locking any windows or input fields.
 * It belongs to and only belongs to the run identified by `runId` (as indicated in delivery「Write Location」): The binding is checked for duplicates by runId.
 * Deliverables are accessible by runId, and other runs cannot see them—the concept of "one run, one goal" is maintained without relying on remembering to clean up for every final state path.
 */
interface RunSession {
  readonly initialSelectionEmpty: boolean;
  readonly runId: string;
  readonly target: FocusTargetSnapshot | null;
  readonly boundAt: number;
}

/** Results and local command details upon completion of a single run. */
class VoiceRunController {
  private readonly outputMute = new DictationOutputMute();
  private feedbackGeneration = 0;
  private readonly delivery: VoiceDelivery = new VoiceDelivery({
    recordHistory: (outcome, status, appName) => this.recordHistory(outcome, status, appName),
    markDeliveryTime: (runId, at) => this.markDeliveryTime(runId, at),
    isTimingRun: (runId) => this.deliveryTiming?.runId === runId,
    isOnboardingPracticeRun: (runId) => this.practice.ownsRun(runId),
    setPracticeNotice: (noticeId) => this.practice.setNotice(noticeId),
    getStartKeyPressedAt: () => this.startKeyPressedAt,
  });
  private readonly practice: VoicePractice = new VoicePractice({
    hasFocus: () => windowManager.get('onboarding')?.isFocused() ?? false,
    cancelRun: (runId) => {
      if (this.state.runId !== runId) return;
      this.activeRewriteAbort?.abort();
      this.activeRewriteAbort = null;
      this.cancel();
    },
    dismissNotice: (noticeId) => desktopNotifications.dismissInstance(noticeId),
    copyFallback: (outcome) => this.delivery.copyFallback(outcome, 'target-unwritable', null),
  });
  // A translation press without a target has no audio candidate to carry its origin.
  // undefined means no such press, null means it began outside a practice.
  private setupPageId: string | null | undefined;
  readonly translationSetup = new TranslationSetup(() => {
    this.arm(undefined, 'translation');
    void this.start();
  });
  private context: DictationContext | null = null;
  /**
   * The last context sent to the model in this round, for use when writing historical lines.
   * Save separately from `context`: In case of failure or other termination states, `context` will be cleared first, and then the text will be preserved. This snapshot must remain valid until the entire history row is written.
   * With runId: Only one run is allowed during the usage period. The next arm will clear the previous run's context, preventing it from being mixed with the new run.
   */
  private sentContext: {
    readonly runId: string;
    readonly context: EncryptedContext | null;
  } | null = null;
  private contextSupplementRunId: string | null = null;
  private state: VoiceRunState = IDLE_STATE;
  private startedAt = 0;
  private startKeyPressedAt: string | undefined;
  private stoppedAt = 0;
  private stopPressAt: number | null = null;
  private asrDiagnostics = new VoiceAsrDiagnostics();
  private latestServerRunId: string | null = null;
  private quotaContinuationTicket: string | undefined;
  /** Idempotent keys are fixed by the source ticket: Retry hits the server replay after the response is lost. */
  private quotaContinuationRequest:
    | { readonly from: string; readonly requestId: string }
    | undefined;
  private activeProvider: SpeechProvider | null = null;
  private quotaAwareRun = false;
  private quotaBeforeRun: UsageQuota | null = null;
  private quotaBackupRun = false;

  /** File recovery failed due to inability to connect to the service: The subsequent "Service Unavailable" indicates a connection failure. */
  private fileNetworkFailureRunId: string | null = null;
  private refineTimeoutRunId: string | null = null;

  /**
   * Authorization retry window for automatic file recovery: Until the real-time branch hard deadline.
   * Fixed to stop at the first instance; no stop button moment (such as time limit or system stop) is considered, so it will end sooner from now on.
   */
  private fileRecoveryOptions(runId: string): { grantRetryForMs: number } {
    const stoppedAt =
      this.deliveryTiming?.runId === runId ? this.deliveryTiming.pressedAt : performance.now();
    const deadline =
      stoppedAt + speechRealtimeDeadlineMs(recordingStore.audioDurationMs(runId) ?? 0);
    return { grantRetryForMs: Math.max(0, Math.round(deadline - performance.now())) };
  }

  private beginFileAsr(): void {
    this.fileNetworkFailureRunId = null;
    this.asrDiagnostics.metrics.begin(
      Boolean(this.manualRun),
      this.quotaBackupRun ? 'quota' : 'unavailable',
    );
    this.asrDiagnostics.beginFile(this.state.runId);
  }

  private fileAsrReporter(runId: string) {
    const owner = this.ownerGuard;
    return (...args: Parameters<VoiceAsrDiagnostics['reportFile']>): void => {
      if (
        this.state.runId !== runId ||
        !owner?.valid() ||
        this.asrDiagnostics.frozen ||
        isTerminalRunPhase(this.state.phase)
      )
        return;
      const metrics = this.asrDiagnostics.metrics;
      const pending = metrics.data.attempts?.at(-1);
      if (
        pending &&
        !pending.result &&
        pending.step === 'request' &&
        (args[1] || args[0] === 'complete')
      ) {
        const row = latestAttempt(runId, 'file_request')?.row;
        const code = row?.status;
        if (row?.provider) metrics.data.fileProvider = row.provider;
        metrics.transport(
          code === 429
            ? 'rate_limited'
            : code === 401 || code === 403
              ? 'authentication'
              : code && code >= 500
                ? 'provider_unavailable'
                : code && code >= 400
                  ? 'rejected'
                  : row?.error === 'ENOTFOUND' || row?.error === 'EAI_AGAIN'
                    ? 'dns'
                    : row?.error === 'tls_error'
                      ? 'tls'
                      : args[1] === 'timeout'
                        ? 'timeout'
                        : args[1] === 'cancelled'
                          ? 'cancelled'
                          : row?.error
                            ? 'unknown'
                            : undefined,
          code,
        );
      }
      this.asrDiagnostics.reportFile(...args);
      if (args[1] === 'recording_invalid' || args[1] === 'recording_empty')
        this.invalidRecordingRun = runId;
      if (args[0] === 'prepare' && args[1])
        latestAttempt(runId, 'file_prepare')?.end(
          args[1] === 'cancelled' ? 'cancelled' : 'invalid_input',
        );
      // Timing includes local preparation. Only a validated recording reaching the grant
      // stage starts a remote attempt, and realtime can still win before that point.
    };
  }

  private finalTiming: {
    runId: string;
    serverRunId: string | null;
    stopSentToFinalReceivedMs: number | null;
    stopSentAt: number | null;
    asrFinishedAt: number | null;
    finalReceivedAt: number | null;
  } | null = null;
  private deliveryTiming: {
    runId: string;
    pressedAt: number;
    completedAt?: number | Promise<number | null>;
  } | null = null;
  private lingerTimer: NodeJS.Timeout | null = null;
  /** The main process is in the state of 'owner'; even if the audio renderer crashes, the refining must be converged to the final state. */
  private refineTimer: NodeJS.Timeout | null = null;
  /** Confirmed privacy hard limit; Node/Main timing is not affected by the backend throttling of the hidden Renderer. */
  private captureDeadlineTimer: NodeJS.Timeout | null = null;
  /** Has the pre-recorded audio received the first frame? Only record facts before confirmation, without initiating formal recording of the UI. */
  private capturingReady = false;
  /** Secure input pre-check passed; only when the first sample and confirmation are both valid can the pre-recorded voice be played. */
  private armingPreflightPassed = false;
  /** Duplicate the run for preparing the receipt to avoid duplicate playback of the two race conditions: ticket readiness and the first sample. */
  private readyFeedbackRunId: string | null = null;
  /** The pre-recording microphone error will be displayed only after official confirmation; clicking still requires silence. */
  private armingFailure: VoiceFailure | null = null;
  private armingChannel: ReturnType<VoiceRunController['openChannelUrl']> | null = null;
  private preparedChannelTicket: VoiceChannelTicket | null = null;
  private initialContext: Promise<void> | null = null;
  /** Security input metadata check, conducted in parallel with pre-recording and ticket collection. */
  private armingPreflight: Promise<boolean> | null = null;
  private firstAudioFrameReported = false;
  private firstTranscriptReported = false;
  private firstSentenceReported = false;
  private refiningReported = false;
  /**
   * The latest visible text copy of the audio renderer.
   * When the renderer is the source of the fault, there is no further recourse; freezing by runId also prevents delayed IPC messages from entering the next round.
   */
  private recoverySnapshot: VoiceRecoverySnapshot | null = null;
  /** Throttling of the "Reconnecting" prompt after the provider flow is disconnected; continues, terminates, or ends upon running. */
  private speechReconnectNoticeTimer: NodeJS.Timeout | null = null;
  /** Client receives the final draft at the local time; used exclusively for subsequent delivery breakdown. */
  private finalReceivedAt = 0;
  /** Claim the final state before asynchronous writing or instruction execution; late results of the same run cannot trigger a second delivery. */
  private lifetime = new VoiceRunLifetime();
  /**
   * Record this request when the end button is pressed at stage `starting`.
   *
   * From pressing the button to actually starting the recording, there are several steps such as changing the ticket and connecting the channel.
   * It is entirely possible for the user to finish speaking and release the shortcut key during this period. It turns out that this request will be directly discarded.
   * The performance is that "the recording cannot be stopped", or when it stops, it reports "no content heard".
   */
  private pendingStop = false;
  private stopBoundary: VoiceStopRequest | null = null;
  /** Authorization recording duration calculated from native button clock, used for the rendering layer to trim samples after removing loose keys. */
  private authorizedDurationMs: number | null = null;
  /**
   * This round has been aborted: It only indicates "Do not send out", not "Terminate".
   *
   * Abort immediate settlement: No new upstream work will be initiated. The existing draft snapshot will be archived on the spot and returned to standby.
   * The marker is retained until the next run begins, to absorb any failures or final states that occur late in this run.
   *
   * Record by runId instead of a boolean: The abort flag belongs only to that specific run. Leaks across runs will cause...
   * The next time, the screen will not display as expected, and there is no obvious indication of the bug.
   */
  private suppressedRunId: string | null = null;
  /** Monotonic clock evidence for native helpers; only performs boundary and latency calculations within the same clockId. */
  private gestureTiming: ShortcutGestureTiming | null = null;
  /** A unified context for a single voice run; only includes random traces and run UUIDs. */
  private runTrace: DevlogTraceContext | null = null;
  /**
   * `T_press` The frozen selection at that moment: If it is not empty, it means this is a rewrite.
   * Read-only once. The selection changes again during the run, but this action is not modified. The candidate is cleared together with the end of the run.
   */
  private selection: string | null = null;
  private inputMode: DesktopInputMode = 'dictation';
  private commandContext: CommandRequestBody['context'];
  private commandDelivery: 'replace' | 'insert' | undefined;
  private runOutputLanguage: SpeechRunConfig['outputLanguage'] = 'auto';
  /** Abort handle for in-transit rewrite requests: Esc to truly terminate the request, not just discard the result. */
  private fileRefineAbort: AbortController | null = null;
  private activeRewriteAbort: AbortController | null = null;

  /**
   * The owner level captured during this round of work is temporarily stored.
   * auth Clearance should have invalidated the pending tasks; this is a depth issue—any crossing of the outdated asynchronous tail of Clearance
   * Before entering the historical/lexical database, it is necessary to pass a valid() check. Re-logging in with the same account will also be considered as a change in status.
   */
  private ownerGuard: OwnerGuard | null = null;

  /** Initial target snapshot of this run; null indicates no ongoing run. */
  private session: RunSession | null = null;
  /** Implement serial access control with a target injection, while maintaining a complete final draft that can be saved at the moment of Esc key input. */
  private activeDelivery: DeliveryAttempt | null = null;

  /**
   * Phase available for the next gesture: in standby, or having reached the final state, with only one automatic fade-out notification remaining.
   * Successfully selected that the device must be able to restart immediately during the stay period—allowing the capsule to go into a dormant state for one second after successful writing.
   * The user will only assume that the shortcut key did not respond.
   */
  private get isRearmable(): boolean {
    return this.state.phase === 'idle' || isTerminalRunPhase(this.state.phase);
  }

  /** Pre-recorded candidates: `T_press` present, `T_confirm` absent. Not yet confirmed; allows recording of no-content failure events after rejection. */
  private get isArming(): boolean {
    return this.state.phase === 'preparing' && !this.state.confirmed;
  }

  /** Confirmed, but the first compliant sample has not arrived; between `T_confirm` and `T_speak`. */
  private get isConfirmedPreparing(): boolean {
    return this.state.phase === 'preparing' && this.state.confirmed;
  }

  /** Audio capture in progress; there is only one termination rule: it stops only when you click again. */
  private get isCapturing(): boolean {
    return this.state.phase === 'sustained';
  }

  private capturePhase(): VoiceRunPhase {
    return 'sustained';
  }

  getState(): VoiceRunState {
    return this.state;
  }

  setOnboardingPracticeActive(
    active: boolean,
    target: OnboardingPracticeTarget = 'editable',
    practiceId: string | null = null,
    expectedMode?: DesktopInputMode,
  ): void {
    this.practice.setActive(active, target, practiceId, expectedMode);
  }

  setOnboardingPracticeSelection(selection: string | null): void {
    this.practice.setSelection(selection);
  }

  setOnboardingShortcutDemoActive(active: boolean): void {
    this.practice.setShortcutDemoActive(active);
    // A native key-down can race the renderer's registration. Never promote that candidate
    // on release. A confirmed recording still accepts the normal stop and Escape gestures.
    if (this.isArming && this.practice.shortcutDemoFocused) this.discard(false);
  }

  get observingShortcutDemo(): boolean {
    return this.isRearmable && this.practice.shortcutDemoFocused;
  }

  private setState(patch: Partial<VoiceRunState>): void {
    const previousPhase = this.state.phase;
    const previousRunId = this.state.runId;
    this.state = { ...this.state, ...patch };
    if (!this.isCapturing) this.outputMute.stop();
    if (previousRunId && (this.state.phase === 'idle' || isTerminalRunPhase(this.state.phase))) {
      this.releaseRun(previousRunId);
    }
    if (isTerminalRunPhase(this.state.phase)) {
      this.context = null;
    }
    if (this.state.phase !== 'sustained') this.clearSpeechReconnectNotice();
    // Offline prompt: Speak where you are when you run: Recording or processing. Offline status: Reconnecting.
    if (this.state.phase === 'sustained' || this.state.phase === 'refining')
      desktopNotifications.noteRunInProgress();
    windowManager.broadcast('voice:state-changed', this.state);
    desktopNotifications.noteVoiceActivity(this.state.phase === 'idle');
    if (previousPhase === 'idle' && this.state.phase !== 'idle') void updateService.checkSilently();
    if (previousPhase !== this.state.phase) {
      logger.log(
        'voice',
        `run=${runLabel(this.state.runId)} ${previousPhase}->${this.state.phase}`,
      );
      logger.event('info', {
        eventName: 'voice.run.phase.changed',
        ...(this.state.runId ? { operationId: this.state.runId } : {}),
        traceContext: this.runTrace,
        attrs: {
          'voice.previous_phase': previousPhase,
          'voice.product_mode': this.inputMode,
          'voice.current_phase': this.state.phase,
        },
      });
    }
  }

  private releaseRun(runId: string): void {
    this.lifetime.release(() => {
      this.clearCaptureDeadline();
      this.clearRefineTimer();
      this.clearSpeechReconnectNotice();
      this.armingChannel = null;
      this.preparedChannelTicket = null;
      this.quotaContinuationTicket = undefined;
      if (this.retryDecision || this.manualRun === runId) {
        this.retryDecision?.(false);
        this.retryDecision = null;
        this.manualRun = null;
        desktopNotifications.clearSpeechRetry();
      }
      recordingStore.discardTransient(runId);
      this.fileRefineAbort?.abort();
      this.fileRefineAbort = null;
      fileRecovery.cancel(runId);
      speechStreamHost.abort(runId);
    });
  }

  private resetVoiceState(): void {
    if (this.state.runId) this.releaseRun(this.state.runId);
    this.outputMute.stop();
    this.state = IDLE_STATE;
    windowManager.broadcast('voice:state-changed', this.state);
  }

  /** Return to the standby state: The status, network requirements, and activity markers are reattached. */
  private settleIdle(): void {
    this.sentContext = null;
    this.clearSpeechReconnectNotice();
    this.resetVoiceState();
    desktopNotifications.noteNetworkDemand(false);
    desktopNotifications.noteVoiceActivity(true);
  }

  /** The auditory receipt is enabled by default but can be turned off; the main process is the only owner of semantic timing. */
  private playFeedbackSound(sound: FeedbackSound): void {
    if (!deviceStore.get().interactionSounds) return;
    const generation = this.feedbackGeneration;
    this.outputMute.afterRestore(() => {
      if (generation !== this.feedbackGeneration || !deviceStore.get().interactionSounds) return;
      if (sound === 'ready-to-speak' && !this.isCapturing) return;
      windowManager.send('audio', 'feedback:sound', sound);
    });
  }

  /** `T_confirm` and secure pre-checking along with `T_speak` (the first retained sample with real audio from the device) will be implemented. Each run will only be acknowledged once. */
  private announceReadyToSpeak(runId: string): void {
    if (
      this.state.runId !== runId ||
      (!this.isConfirmedPreparing && !this.isCapturing) ||
      !this.capturingReady ||
      !this.armingPreflightPassed ||
      this.readyFeedbackRunId === runId
    )
      return;
    this.readyFeedbackRunId = runId;
    // With automatic mute, the capsule is the ready signal. Never hold the output open for a cue.
    if (deviceStore.get().muteBackgroundAudio) this.outputMute.start();
    else this.playFeedbackSound('ready-to-speak');
  }

  setDictationOutputMute(enabled: boolean): void {
    if (!enabled) {
      this.outputMute.stop();
    } else if (
      this.isCapturing &&
      this.state.runId !== null &&
      this.lifetime.resultPending &&
      this.readyFeedbackRunId === this.state.runId
    ) {
      this.outputMute.start();
    }
  }

  private resetLater(delayMs: number): void {
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    this.lingerTimer = setTimeout(() => {
      // Defensive Retry: The caller should cancel the hard stop before entering the final state, and the final state itself should not retain timers from the previous run.
      this.clearCaptureDeadline();
      this.clearRefineTimer();
      this.settleIdle();
      this.runTrace = null;
    }, delayMs);
  }

  private armCaptureDeadline(runId: string): void {
    this.clearCaptureDeadline();
    this.captureDeadlineTimer = setTimeout(() => {
      this.captureDeadlineTimer = null;
      if (this.state.runId !== runId || (!this.isConfirmedPreparing && !this.isCapturing)) return;
      // Reaching the recording duration limit is a normal T_stop. Refine any captured content. If there is none, end silently through the shared empty terminal state.
      this.stop();
    }, SPEECH_FLOW_MAX_RUN_MS);
  }

  private clearCaptureDeadline(): void {
    if (this.captureDeadlineTimer) clearTimeout(this.captureDeadlineTimer);
    this.captureDeadlineTimer = null;
  }

  /* ------------------------------ Target Binding ------------------------------ */

  /**
   * Binding delivery target: External foreground focus at `T_press` time.
   * Freeze within the run; subsequent focus switching or cursor movement does not change the binding.
   */
  private async bindSessionTarget(
    runId: string,
    initialRaw: Record<string, unknown> | undefined,
    initialSelectionEmpty: boolean,
  ): Promise<void> {
    if (this.session?.runId === runId) return;
    const boundAt = Date.now();
    // Take the conversation slot first to avoid duplicate binding during the binding period.
    this.session = { runId, target: null, boundAt, initialSelectionEmpty };
    // Conversation is the container for account content: everything that happens from now on is based on this moment.
    this.ownerGuard = ownerEpoch.guard();
    const raw = initialRaw ?? (await nativeHelper.focusContext());
    const observation = parseFocusObservation(raw, process.pid);
    if (this.session?.runId !== runId || !this.ownerGuard.valid()) return;

    let target = observation.target;
    if (
      !target &&
      !deliveryBlockReason(raw, process.pid) &&
      (observation.appBundleId || observation.appPid !== null)
    ) {
      // Control unrecognized (common in Electron, custom editors) but application identity clear:
      // Still bind to the application, and determine whether to switch off during delivery based on the application's ownership.
      target = {
        id: '',
        appBundleId: observation.appBundleId ?? '',
        appName: observation.appName,
        appPid: observation.appPid,
        windowId: null,
        observedAt: boundAt,
      };
    }
    this.session = { runId, target, boundAt, initialSelectionEmpty };
    logger.log(
      'delivery',
      `target-bound app=${target?.appBundleId || 'unidentified'} reason=${observation.reason}`,
    );
  }

  private clearSession(): void {
    this.commandContext = undefined;
    this.context = null;
    this.sentContext = null;
    this.session = null;
  }

  /** Each time the context is sent to the model, a copy should be kept; it should only be recorded during oral runs, and empty objects are not considered as obtained. */
  private sealRunContext(runId: string | null, context: DictationContext | null) {
    if (!runId || !context || Object.keys(context).length === 0) return;
    const encrypted = encryptContext(context, accountStore.get()?.encryptionPublicKey);
    this.sentContext = { runId, context: encrypted };
    return encrypted;
  }

  /** Context used for writing historical lines: Only recognizes the version issued by this run; if not issued, this field does not exist. */
  private historyContextFor(runId: string | null): Pick<HistoryEntry, 'context'> {
    const sent = this.sentContext;
    return sent && runId !== null && sent.runId === runId ? { context: sent.context } : {};
  }

  /**
   * Tap (gestures as the only gesture): Release the prompt threshold before cleaning.
   * The meaning is determined at the current stage: the candidate is confirmed as running (audio retained from `T_press`) upon being present.
   * Stop recording, refuse on the spot during sorting, and issue a receipt without queuing.
   */
  tap(timing?: ShortcutGestureTiming, mode: DesktopInputMode = 'dictation'): void {
    const setupPageId = this.setupPageId;
    this.setupPageId = undefined;
    if (this.translationSetup.active || this.observingShortcutDemo) return;
    if (
      this.isRearmable &&
      (setupPageId === undefined || setupPageId !== this.practice.focusedPageId)
    )
      return;
    if (this.isArming || this.isRearmable) {
      // Validate the final chord before authorizing audio or opening translation setup.
      const practiceId = this.practice.wrongModePracticeId(mode, setupPageId);
      if (practiceId) {
        this.discard(false);
        windowManager.send('onboarding', 'onboarding:practice-wrong-mode', practiceId, mode);
        return;
      }
      if (mode === 'translation' && !accountStore.preferences().translationLanguages[0]) {
        this.discard(false);
        void this.translationSetup.open();
        return;
      }
    }
    if (this.isArming) this.setInputMode(mode);
    windowManager.ensureSurfaces();
    // After stopping, the sorting and writing still need to be completed; at this time, new points are rejected on the spot without queuing.
    if (this.state.phase === 'refining') {
      logger.log('voice', `run=${runLabel(this.state.runId)} tap-rejected phase=refining`);
      desktopNotifications.showFinishing();
      return;
    }
    if (this.isConfirmedPreparing || this.isCapturing) {
      this.stop(timing, true);
      return;
    }
    if (this.isArming) {
      // Clean release means T_confirm: the candidate is upgraded to run on the spot, with the pre-recorded audio retained intact.
      void this.start(timing);
    }
  }

  /**
   * Hold down to cross the prompt threshold: Do not enter any working state.
   * When not running, a prompt appears saying "No need to hold down". When running, holding down the button only causes a stop that is not released, maintaining silence.
   */
  holdHint(): void {
    if (!this.isArming) return;
    const practice = this.practice.ownsRun(this.state.runId);
    this.discard(false);
    if (practice) {
      windowManager.send('onboarding', 'onboarding:practice-hint', true);
      return;
    }
    desktopNotifications.showHoldHint();
  }

  /** Release after prompt threshold: Stop recording immediately; if the candidate is present, silently terminate and retrieve the prompt. */
  holdRelease(timing?: ShortcutGestureTiming): void {
    desktopNotifications.dismissHoldHint();
    if (this.state.phase === 'refining') {
      desktopNotifications.showFinishing();
      return;
    }
    if (this.isConfirmedPreparing || this.isCapturing) {
      this.stop(timing, true);
      return;
    }
    if (this.isArming) this.discard();
  }

  /* ------------------------------- voice run ------------------------------- */

  /** Initial full binding (`T_press`): Parallel start of memory recording and connection preparation, no formal recording status displayed. */
  arm(
    timing?: ShortcutGestureTiming,
    mode: DesktopInputMode = 'dictation',
    replacesExpiredCandidate = false,
  ): void {
    if (this.retryDecision) this.cancel();
    if (replacesExpiredCandidate) {
      desktopNotifications.dismissHoldHint();
      if (this.practice.active) windowManager.send('onboarding', 'onboarding:practice-hint', false);
    }
    this.setupPageId = undefined;
    if (this.translationSetup.active) return;
    if (
      mode === 'translation' &&
      this.isRearmable &&
      !accountStore.preferences().translationLanguages[0]
    ) {
      this.setupPageId = this.practice.focusedPageId;
      return;
    }
    if (this.isConfirmedPreparing || this.isCapturing) {
      this.stopPressAt = performance.now();
      return;
    }
    if (this.practice.shortcutDemoFocused) return;
    if (!this.isRearmable || admissionService.current().policy.status === 'unsupported') return;
    if (this.lingerTimer) clearTimeout(this.lingerTimer);
    this.clearCaptureDeadline();

    // The confirmation email from the previous round** is not here**: The ARM event occurred at T_press, and it did not reach the confirmation threshold before being discarded.
    // Any accidental touches can also lead to this situation. The cleanup is executed after T_confirm (start).

    // Do not turn on the microphone for a gesture that may just be a tap unless you are officially confirmed to log in.
    if (!authStore.isSignedIn) return;

    // A receipt pending restoration must not leak into the next pre-recording.
    this.feedbackGeneration++;
    const runId = randomUUID();
    beginSpeechTrace(runId);
    this.ownerGuard = ownerEpoch.guard();
    this.runTrace = logger.rootTrace();
    this.practice.bindRun(runId);
    this.startedAt = performance.now();
    this.startKeyPressedAt = new Date().toISOString();
    this.pendingStop = false;
    this.capturingReady = false;
    this.armingPreflightPassed = false;
    this.readyFeedbackRunId = null;
    this.armingFailure = null;
    this.refineTimeoutRunId = null;
    this.stoppedAt = 0;
    this.stopPressAt = null;
    this.deliveryTiming = null;
    this.finalTiming = null;
    this.asrDiagnostics = new VoiceAsrDiagnostics();
    this.fileNetworkFailureRunId = null;
    this.latestServerRunId = null;
    this.quotaContinuationTicket = undefined;
    this.quotaContinuationRequest = undefined;
    const quotaSnapshot = authStore.snapshot();
    this.activeProvider = null;
    this.quotaAwareRun = Boolean(quotaSnapshot.quotaBackupEnabled);
    this.quotaBeforeRun = this.quotaAwareRun ? quotaSnapshot.quota : null;
    this.quotaBackupRun = false;
    this.authorizedDurationMs = null;
    this.firstAudioFrameReported = false;
    this.firstTranscriptReported = false;
    this.firstSentenceReported = false;
    this.refiningReported = false;
    this.recoverySnapshot = null;
    this.finalReceivedAt = 0;
    this.lifetime = new VoiceRunLifetime();
    this.suppressedRunId = null;
    this.selection = null;
    this.commandContext = undefined;
    this.commandDelivery = undefined;
    this.inputMode = mode;
    this.runOutputLanguage = 'auto';
    this.context = null;
    this.sentContext = null;
    this.contextSupplementRunId = null;
    this.gestureTiming = timing ?? null;
    this.stopBoundary = null;
    this.setState({
      phase: 'preparing',
      mode: mode === 'command' ? 'command' : 'dictation',
      inputMode: this.inputMode,
      confirmed: false,
      runId,
      failureKind: null,
    });

    windowManager.ensureSurfaces();
    // Local pre-record immediately starts without waiting for focus check: Serial wait for helper round-trip was at the beginning ~100ms
    // The main source of gaps. Blocking decisions are made concurrently, and when a hit occurs, simply destroy the local buffer.
    windowManager.send('audio', 'voice:prepare-requested', {
      runId,
      microphoneDeviceId: deviceStore.get().microphoneDeviceId,
    });
    this.setInputMode(this.inputMode);
    this.initialContext = null;
    this.armingPreflight = this.prepareArming(runId);
    const guard = this.ownerGuard;
    this.preparedChannelTicket = null;
    // Ticket collection, server access, and security pre-check are conducted in parallel; late tickets that are canceled cannot be linked or re-submitted as new tasks.
    this.asrDiagnostics.reportRealtime('grant');
    this.armingChannel =
      this.quotaAwareRun || !quotaSnapshot.quota
        ? null
        : this.openChannelUrl()
            .then((result) => {
              if (admissionService.current().policy.status === 'unsupported') {
                if (this.state.runId === runId) this.cancel();
                return result;
              }
              if (this.state.runId === runId && guard?.valid()) this.reportGrantOutcome(result);
              if (
                result.ok &&
                result.providerGrant &&
                this.isPreparingRun(runId) &&
                guard?.valid()
              ) {
                const ticket = this.buildChannelTicket(
                  result.url,
                  runId,
                  result.serverRunId,
                  result.providerGrant,
                );
                this.preparedChannelTicket = ticket;
                windowManager.send('audio', 'voice:start-requested', {
                  ...ticket,
                  preparing: true,
                });
              } else if (!this.isPreparingRun(runId)) {
                // Candidate has been invalidated, and the ticket has just arrived: It has not been connected to any system, and returning a single slot does not result in wasted reservation.
                voiceChannelWarmSlot.returnUnused(result.ok ? result.issued : null);
              }
              return result;
            })
            .catch(() => {
              if (this.state.runId === runId && guard?.valid()) this.asrDiagnostics.failRealtime();
              return {
                ok: false as const,
                message: '无法开始语音输入',
                retryable: true,
                kind: 'connection_failed' as const,
              };
            });
  }

  /**
   * Only read the identity/capability metadata of the focus, plus the selection area at the moment of `T_press`.
   * Pre-recording starts when ARM is activated; the secure input field is blocked before confirmation. At this point, the pre-recording buffer has not yet left the local machine, and termination is possible.
   * The selection reading occurs in parallel with the pre-check and only once; the selected areas read by the blocked target are discarded together.
   */
  selectTranslationLanguage(runId: string, language: unknown): boolean {
    const parsed = OUTPUT_LANGUAGE_SCHEMA.safeParse(language);
    if (
      this.state.runId !== runId ||
      this.inputMode !== 'translation' ||
      !(this.isCapturing || this.isConfirmedPreparing) ||
      !this.ownerGuard?.valid() ||
      !parsed.success ||
      parsed.data === 'auto' ||
      !this.state.translationLanguages?.includes(parsed.data)
    )
      return false;
    saveTranslationPreferences(parsed.data);
    this.runOutputLanguage = parsed.data;
    this.setState({ outputLanguage: parsed.data });
    windowManager.send('audio', 'voice:translation-language-updated', {
      runId,
      language: parsed.data,
    });
    return true;
  }

  private setInputMode(mode: DesktopInputMode): void {
    this.inputMode = mode;
    const preferences = accountStore.preferences();
    this.runOutputLanguage =
      mode === 'translation' ? (defaultTranslationTarget(preferences) ?? 'auto') : 'auto';
    this.setState({
      mode: mode === 'command' ? 'command' : 'dictation',
      inputMode: mode,
      outputLanguage: mode === 'translation' ? this.runOutputLanguage : null,
      translationLanguages:
        mode === 'translation' ? [...accountStore.preferences().translationLanguages] : [],
    });
  }

  private async prepareArming(runId: string): Promise<boolean> {
    if (this.practice.ownsRun(runId)) {
      // Different focus: Freeze the internal content when pressed, without changing the mode selected by the shortcut keys.
      const selection = this.practice.selection;
      if (selection && selection.trim().length > 0) {
        this.selection = selection;
      }
      logger.event('info', {
        eventName: 'voice.run.action',
        operationId: runId,
        traceContext: this.runTrace,
        attrs: {
          'voice.mode': this.state.mode,
          'voice.selection_chars': selection?.length ?? 0,
          'voice.selection_reason': selection ? 'present' : 'empty',
          'voice.selection_role': 'onboarding_practice',
          'voice.selection_ax_status_code': 0,
          'voice.frontmost_app': 'onboarding',
        },
      });
      return this.practice.active && this.isPreparingRun(runId);
    }

    const [raw, selectionSnapshot] = await Promise.all([
      nativeHelper.focusContext(),
      nativeHelper.selectionSnapshot(),
    ]);
    const selection = selectionSnapshot.text;
    if (!this.isPreparingRun(runId)) return false;

    const block = deliveryBlockReason(raw, process.pid);
    if (block === 'secure' || block === 'accessibility-denied') {
      const confirmed = this.state.confirmed;
      void this.recordRunTerminal('run_failed', runId, this.state.mode, 'input_blocked');
      this.clearCaptureDeadline();
      windowManager.send('audio', 'voice:cancel-requested');
      voiceChannelWarmSlot.resumeAfterRun();
      this.resetVoiceState();
      desktopNotifications.noteVoiceActivity(true);
      // Secure input box silent rejection: The password box is visible to users, which is why it is important to secure it.
      // When accessibility is not authorized, a receipt is still generated, which is a state that the user can resolve.
      if (block === 'accessibility-denied') {
        desktopNotifications.showVoiceInputUnverified();
        if (confirmed) this.playFeedbackSound('attention-required');
      }
      logger.log(
        'voice',
        `run=${runLabel(runId)} blocked-preflight reason=${block} confirmed=${String(confirmed)}`,
      );
      return false;
    }

    // `T_press` Momentary binding to the target.
    await this.bindSessionTarget(
      runId,
      raw,
      selection === null && selectionSnapshot.reason === 'empty',
    );
    if (!this.isPreparingRun(runId)) return false;
    const targetId = this.session?.target?.id;
    if (this.state.mode === 'command' && targetId && !block) {
      this.initialContext = nativeHelper
        .dictationContext('input', targetId)
        .then((context) => {
          if (this.isPreparingRun(runId) && this.ownerGuard?.valid()) {
            this.commandContext = writingContext(context);
          }
        })
        .catch(() => {});
    }
    // The frozen selection is only used for command-based material selection; the official desktop interface uses a shortcut key for explicit selection mode, and the selection does not change the spoken command.
    // The selection function is only used as material, without changing the current key mode.
    if (selection && selection.trim().length > 0) {
      this.selection = selection;
    }
    // Record actions and reasons for "no selection" every time it runs: The first question to investigate is when the user selects text but it is processed as spoken.
    logger.event('info', {
      eventName: 'voice.run.action',
      operationId: runId,
      traceContext: this.runTrace,
      attrs: {
        'voice.mode': this.state.mode,
        'voice.selection_chars': selection?.length ?? 0,
        'voice.selection_reason': selectionSnapshot.reason ?? 'present',
        'voice.selection_role': selectionSnapshot.role ?? 'none',
        'voice.selection_ax_status_code': selectionSnapshot.axStatus ?? 0,
        'voice.frontmost_app':
          typeof raw['appBundleId'] === 'string' && raw['appBundleId']
            ? raw['appBundleId']
            : 'unknown',
      },
    });
    return true;
  }

  /**
   * Focus checks may involve both confirmation and stop events; the asynchronous preparation after confirmation still falls under the same voice input session.
   * The late result should only be discarded when it is idle, fails, or has been replaced with another input.
   */
  private isPreparingRun(runId: string): boolean {
    return (
      this.state.runId === runId &&
      this.state.phase !== 'idle' &&
      !isTerminalRunPhase(this.state.phase)
    );
  }

  /**
   * Click to release after cleaning: `T_confirm`.
   *
   * Tickets and connections are ready for the candidate period; only now is it allowed for the renderer to upload cached PCM.
   * Confirm and read the oral testimony of the current target; the absence of materials does not interrupt the voice recording.
   */
  async start(timing?: ShortcutGestureTiming): Promise<void> {
    if (admissionService.current().policy.status === 'unsupported') {
      if (this.isArming) this.cancel();
      windowManager.openHub();
      return;
    }
    if (!this.isArming) {
      if (!authStore.isSignedIn) {
        // The login window itself is the accessible entry point. Adding an additional message saying "Login invalid" is the same as saying it twice; it's redundant.
        // Moreover, the current session is not invalidated; the user has simply not logged in yet.
        windowManager.openLogin();
      }
      return;
    }

    const runId = this.state.runId;
    if (!runId) return;
    // Here comes the real T_confirm: the receipts that were previously for the "run" phase can now be given up.
    // The blocking prompt that is closed by users only appears when attempting to confirm capabilities; no visible prompts are triggered for candidate failures.
    desktopNotifications.noteDictateAttempt();
    desktopNotifications.clearRunScoped();
    if (timing && this.gestureTiming?.clockId === timing.clockId) this.gestureTiming = timing;
    const confirmMs = this.gestureTiming
      ? this.gestureTiming.eventAtTicks - this.gestureTiming.pressAtTicks
      : performance.now() - this.startedAt;
    logger.log(
      'voice',
      `run=${runLabel(runId)} confirm_ms=${String(confirmMs)} clock=${this.gestureTiming?.clockId ?? 'process-wall'}`,
    );
    // `T_confirm` is an irreversible product fact that must take effect synchronously before any await.
    // Any subsequent taps will only be judged as a stop, and the current input cannot be interpreted as a candidate for termination.
    this.setState({
      phase: this.capturingReady ? this.capturePhase() : 'preparing',
      confirmed: true,
    });
    this.armCaptureDeadline(runId);
    if (!this.armingChannel) {
      voiceChannelWarmSlot.beginFormalRun();
      const guard = this.ownerGuard;
      this.armingChannel = this.openChannelUrl(
        undefined,
        runId,
        this.quotaAwareRun ? 'quota_backup' : 'quota_snapshot_missing',
      )
        .then((result) => {
          // Record the grant outcome the moment it is known, like the arming path does: a timed-out or failed
          // grant must not be left pending for the file path to overwrite later.
          if (this.state.runId === runId && guard?.valid()) this.reportGrantOutcome(result);
          return result;
        })
        .catch(() => {
          if (this.state.runId === runId) this.asrDiagnostics.reportRealtime('grant', 'error');
          return {
            ok: false,
            message: '无法开始语音输入',
            retryable: true,
            kind: 'connection_failed',
          };
        });
    }

    let prepared: boolean | null;
    try {
      prepared = await this.armingPreflight;
    } catch (error) {
      logger.log('voice', `run=${runLabel(runId)} 安全预检失败：${describeError(error)}`);
      if (this.state.runId === runId && this.isPreparingRun(runId)) {
        this.fail({
          message: '无法开始语音输入',
          retryable: true,
          kind: 'internal_error',
        });
      }
      return;
    }
    if (!prepared || !this.isPreparingRun(runId)) return;
    if (admissionService.current().policy.status === 'unsupported') {
      this.cancel();
      return;
    }
    this.armingPreflightPassed = true;
    try {
      const storage = this.practice.ownsRun(runId)
        ? 'memory-only'
        : this.quotaAwareRun || !authStore.snapshot().quota
          ? 'allow-transient'
          : 'persistent';
      recordingStore.begin(runId, this.inputMode, storage);
      windowManager.send('audio', 'voice:recording-confirmed', runId);
    } catch {
      this.fail({
        message: 'recording persistence unavailable',
        retryable: false,
        kind: 'recording_failed',
      });
      return;
    }
    if (this.ownerGuard?.valid()) {
      void recordAppActivity(this.practice.ownsRun(runId) ? 'practice_run' : 'formal_run');
    }

    if (this.armingFailure) {
      const failure = this.armingFailure;
      this.armingFailure = null;
      this.fail(failure);
      return;
    }

    this.announceReadyToSpeak(runId);

    desktopNotifications.noteNetworkDemand(true);
    try {
      // Read the supporting evidence alongside the existing connection so audio upload can proceed.
      const targetId = this.session?.target?.id;
      if (this.state.mode === 'dictation' && targetId && this.ownerGuard?.valid()) {
        const guard = this.ownerGuard;
        this.initialContext = nativeHelper
          .dictationContext('input', targetId)
          .then((context) => {
            if (!this.isPreparingRun(runId) || !guard.valid()) return;
            this.context = context ? trimContextSelection(context) : null;
          })
          .catch(() => {});
      }
      const channel = await (this.armingChannel ?? this.openChannelUrl());
      if (
        !channel.ok &&
        channel.kind === 'quota_exhausted' &&
        !this.quotaAwareRun &&
        this.ownerGuard?.valid() &&
        this.state.runId === runId &&
        recordingStore.get(runId)
      ) {
        await this.waitForQuota();
        if (this.ownerGuard?.valid() && this.state.runId === runId)
          this.quotaAwareRun = Boolean(authStore.snapshot().quotaBackupEnabled);
      }
      logger.log(
        'voice',
        `run=${runLabel(runId)} ticket_ready_ms=${String(performance.now() - this.startedAt)}`,
      );
      if (channel.ok) {
        // The unique mapping between the local gesture ID and the server-side running identity; troubleshooting across processes starts from this line.
        logger.log('voice', `run=${runLabel(runId)} wire_run=${channel.serverRunId}`);
      }

      // When the microphone fails to connect, the cancellation occurs, or an old run is replaced, the delayed initialization results can only be discarded.
      const initializedState = this.getState();
      if (
        initializedState.runId !== runId ||
        !this.ownerGuard?.valid() ||
        initializedState.phase === 'idle' ||
        isTerminalRunPhase(initializedState.phase)
      ) {
        return;
      }

      if (admissionService.current().policy.status === 'unsupported') {
        this.cancel();
        return;
      }
      if (!channel.ok) {
        if (channel.kind === 'quota_exhausted' && this.quotaAwareRun) {
          this.quotaBackupRun = true;
          this.asrDiagnostics.reportRealtime('grant', 'rejected');
          windowManager.send('audio', 'voice:start-requested', {
            runId,
            microphoneDeviceId: deviceStore.get().microphoneDeviceId,
            quotaBackup: true,
          });
        } else if (channel.retryable) {
          // The ticket request has failed for good (every hedged attempt spent): realtime cannot happen in this run.
          // Switch the renderer to the local recording now, so a stop goes straight to file recovery instead of
          // waiting out the fallback delay for a connection that will never come.
          windowManager.send('audio', 'voice:start-requested', {
            runId,
            microphoneDeviceId: deviceStore.get().microphoneDeviceId,
            quotaBackup: true,
            reason: 'grant_failed',
          });
          if (this.pendingStop || this.state.phase === 'refining') this.sendStopBoundary();
          return;
        } else {
          this.fail(channel);
          return;
        }
      } else {
        if (this.quotaAwareRun) this.quotaContinuationTicket = channel.issued.ticket;
        const ticket =
          this.preparedChannelTicket ??
          this.buildChannelTicket(
            channel.url,
            runId,
            channel.serverRunId,
            channel.providerGrant,
            channel.issued.flow,
          );
        windowManager.send('audio', 'voice:start-requested', {
          ...ticket,
          config: this.buildRunConfig(ticket.config.flow),
          preparing: false,
        });
      }
      // The renderer may have already started recording audio, and users may have already begun the refining process.
      // The ticket being ready only indicates that the network channel can be connected. It cannot be used to pretend to `T_speak` to advance the visible recording phase.
      const ticketState = this.getState();
      const alreadyStopped = ticketState.runId === runId && ticketState.phase === 'refining';

      // The user has already ended during the initialization phase, so this execution is carried out as a supplement.
      if (this.pendingStop || alreadyStopped) {
        this.pendingStop = false;
        this.sendStopBoundary();
      }
    } catch (error) {
      logger.log('voice', `run=${runLabel(runId)} 初始化失败：${describeError(error)}`);
      if (this.state.runId === runId)
        this.fail({ message: '无法开始语音输入', retryable: true, kind: 'connection_failed' });
    }
  }

  /** The renderer triggers only once after issuing a start; any waiting processes re-evaluate targets and owners. */
  async supplementContext(runId: string): Promise<void> {
    if (this.initialContext) await this.initialContext;
    const targetId = this.session?.target?.id;
    const valid = () =>
      this.state.runId === runId &&
      this.state.mode === 'dictation' &&
      this.state.phase !== 'refining' &&
      this.isPreparingRun(runId) &&
      Boolean(this.ownerGuard?.valid()) &&
      this.session?.target?.id === targetId;
    if (!targetId || !valid() || this.contextSupplementRunId === runId) return;
    this.contextSupplementRunId = runId;
    const visible = await nativeHelper.dictationContext('visible', targetId);
    if (!valid()) return;
    const related = await nativeHelper.dictationContext('related', targetId);
    if (!valid()) return;
    const input = await nativeHelper.dictationContext('input', targetId);
    if (!valid() || (!visible && !related && !input && !this.context)) return;
    const current = await nativeHelper.focusContext();
    if (!valid() || current['focusTargetId'] !== targetId || current['secure'] === true) return;
    this.context = {
      ...this.context,
      ...(input ? trimContextSelection(input) : {}),
      ...visible,
      ...related,
      ...(this.context?.input ? { input: this.context.input } : {}),
    };
    const encrypted = this.sealRunContext(runId, this.context);
    if (encrypted)
      windowManager.send('audio', 'voice:context-updated', { runId, context: encrypted });
  }

  /** Grant step outcome: success moves realtime on to `prepare`; a failure is recorded with its real cause. */
  private reportGrantOutcome(
    result: Awaited<ReturnType<VoiceRunController['openChannelUrl']>>,
  ): void {
    if (result.ok) {
      this.asrDiagnostics.reportRealtime('prepare');
      return;
    }
    this.asrDiagnostics.reportRealtime(
      'grant',
      result.transportFailure === 'timeout'
        ? 'timeout'
        : result.transportFailure === 'cancelled'
          ? 'cancelled'
          : result.action === 'reauth' ||
              result.action === 'wait_quota' ||
              result.action === 'update_client' ||
              result.status === 403 ||
              result.status === 429
            ? 'rejected'
            : 'error',
    );
  }

  private async openChannelUrl(
    avoidProvider?: SpeechProvider,
    formalRunId?: string,
    deferredReason?: 'quota_backup' | 'quota_snapshot_missing',
  ): Promise<
    | {
        readonly ok: true;
        readonly url: string;
        /** Identity issued by the server when creating a run; the local gesture ID is only an associated key within the process. */
        readonly serverRunId: string;
        readonly providerGrant: SpeechClientGrant;
        /** Original receipt for single slot delivery; returned in its original state only when not in use. */
        readonly issued: CreateSpeechRunResponse;
      }
    | ({ readonly ok: false } & VoiceFailure)
  > {
    const trace = this.runTrace ?? undefined;
    const operationId = this.state.runId;
    // This run's record: a late answer must not land in the next run's diagnostics.
    const diagnostics = this.asrDiagnostics;
    const startedAt = performance.now();
    const ticketReason =
      deferredReason ??
      (formalRunId ? 'formal_run' : avoidProvider ? 'alternate_provider' : 'warm_slot');
    let ticketSource: VoiceTicketSource = 'online';
    const session = formalRunId ? await authStore.accessTokenSnapshot() : null;
    if (formalRunId && (!session || session.userId !== this.ownerGuard?.ownerId)) {
      return {
        ok: false,
        message: '登录状态已失效，请重新登录',
        retryable: false,
        kind: 'unauthorized',
        action: 'reauth',
      };
    }
    let warm: ReturnType<typeof startAttempt>;
    const result = await withTicketTrace(
      operationId,
      avoidProvider ? 'alternate' : this.activeProvider ? 'reconnect' : 'ticket',
      () =>
        formalRunId && session
          ? apiClient.createVoiceRun(
              session.token,
              formalRunId,
              avoidProvider,
              trace,
              undefined,
              this.quotaContinuationTicket,
              this.state.mode !== 'command',
              accountStore.preferences().speechProvider,
              avoidProvider ? undefined : voiceChannelWarmSlot.coolingProvider(),
            )
          : voiceChannelWarmSlot.claim(avoidProvider, trace, (source) => {
              ticketSource = source;
              if (operationId && source !== 'online')
                warm = startAttempt(operationId, source === 'warm_hit' ? 'warm' : 'warm_in_flight');
            }),
    );
    warm?.end(result.ok ? undefined : 'unavailable');
    // Only a request this run sent itself measures the ticket wait; a warm hit or a joined prewarm does not.
    const stats = ticketSource === 'online' ? ticketStatsOf(result) : undefined;
    if (stats) diagnostics.reportGrantWait(stats);
    logger.event('info', {
      eventName: 'voice.runtime.ticket_resolved',
      ...(operationId ? { operationId } : {}),
      traceContext: trace,
      durationMs: performance.now() - startedAt,
      attrs: {
        'voice.ticket_source': ticketSource,
        'voice.ticket_reason': ticketReason,
        'voice.ticket_outcome': result.ok ? 'ok' : 'failed',
        ...(!result.ok && result.status ? { 'http.response.status_code': result.status } : {}),
      },
    });
    if (!result.ok) {
      logger.log(
        'voice',
        `换取通道票据失败 status=${String(result.status)} code=${result.code ?? '-'} action=${result.action}`,
      );
      if (result.action === 'report_defect') reportApiDefect('voice.ticket.failed', result);
      return {
        ok: false,
        // Log-in only log diagnostic string: Stable key is more suitable for cold reading than translated sentences.
        message: apiErrorMessageKey(result),
        // Only actions like "try again later" and network disconnection deserve a retry key; service rejections such as quota and authentication issues must be handled accordingly.
        // The real reason should be directly communicated to the user. The action itself is executed by the fail() function.
        retryable:
          !result.devSpeechConfigMissing &&
          (result.action === 'network' || result.action === 'retry_later'),
        kind: result.devSpeechConfigMissing
          ? 'dev_speech_not_configured'
          : ticketFailureKind(result),
        action: result.action,
        status: result.status,
        ...(result.transportFailure ? { transportFailure: result.transportFailure } : {}),
      };
    }

    if (!result.data.providerGrant) {
      return {
        ok: false,
        message: 'realtime grant missing',
        retryable: false,
        kind: 'internal_error',
      };
    }
    return {
      ok: true,
      url: apiClient.voiceWebSocketUrl(
        result.data.channelPath,
        result.data.ticket,
        this.runTrace ?? undefined,
      ),
      serverRunId: result.data.runId,
      providerGrant: result.data.providerGrant,
      issued: result.data,
    };
  }

  private buildRunConfig(flow?: 'segmented'): SpeechRunConfig {
    const preferences = accountStore.preferences();
    // Configuration to be sent to the model: Refresh the current snapshot with context, and use the last record from the history.
    const encrypted =
      this.state.mode === 'dictation' ? this.sealRunContext(this.state.runId, this.context) : null;
    return {
      // The action is frozen in T_press (prepareArming), and the channel ticket is issued afterward: the server decides whether to proceed or not based on this.
      mode: this.state.mode,
      // Segmentation is only used for oral narration and translation; instructions will be fully transcribed during this session and then executed via HTTP commands.
      ...(flow && this.state.mode !== 'command' ? { flow } : {}),
      outputLanguage: this.runOutputLanguage,
      displayLocale: resolveInterfaceLocale(),
      spokenLanguages: resolveSpokenLanguages(preferences.spokenLanguages),
      vocabulary: dictionaryStore.injection(),
      ...(encrypted ? { context: encrypted } : {}),
    };
  }

  private buildChannelTicket(
    url: string,
    runId: string,
    serverRunId: string,
    providerGrant: SpeechClientGrant,
    flow?: 'segmented',
  ): VoiceChannelTicket {
    this.latestServerRunId = serverRunId;
    this.activeProvider = providerGrant.provider;
    this.asrDiagnostics.metrics.connect(providerGrant.provider);
    speechStreamHost.stageGrant(runId, providerGrant);
    const config = this.buildRunConfig(flow);
    return {
      url,
      runId,
      serverRunId,
      microphoneDeviceId: deviceStore.get().microphoneDeviceId,
      config,
      speechProvider: providerGrant.provider,
      fileRecoveryEnabled: authStore.speechFilesEnabled,
    };
  }

  /**
   * RequestId for consecutive quotas: All retries (including switching providers) for the same source ticket reuse the same instance.
   * When the first attempt is recorded on the server, but the response is lost, retry to retrieve the same ticket instead of encountering the message "Continued ticket already used".
   * Switch to the new ticket as the next step. If there are no consecutive tickets, return undefined and proceed with the preheating of the single slot.
   */
  private continuationRequestId(): string | undefined {
    const from = this.quotaContinuationTicket;
    if (!from) return undefined;
    if (this.quotaContinuationRequest?.from !== from)
      this.quotaContinuationRequest = { from, requestId: randomUUID() };
    return this.quotaContinuationRequest.requestId;
  }

  /** Channel request initiated by the rendering layer; avoidProvider is only used to automatically reissue a backup grant before the first frame. */
  async openChannelForRenderer(avoidProvider?: SpeechProvider): Promise<VoiceChannelTicket | null> {
    const runId = this.state.runId;
    const guard = this.ownerGuard;
    if (!runId || !guard?.valid()) return null;
    if (avoidProvider) voiceChannelWarmSlot.noteFailure(avoidProvider);
    const channel = await this.openChannelUrl(avoidProvider, this.continuationRequestId());
    if (!this.isPreparingRun(runId) || !guard?.valid()) return null;
    if (channel.ok && this.quotaAwareRun) this.quotaContinuationTicket = channel.issued.ticket;
    return channel.ok && channel.providerGrant
      ? this.buildChannelTicket(
          channel.url,
          runId,
          channel.serverRunId,
          channel.providerGrant,
          channel.issued.flow,
        )
      : null;
  }

  /**
   * Continued ticket replacement after the text channel is disconnected.
   *
   * Only the current running instance is authorized: during the candidate period, only continuous operations are allowed without initiating text conversations. Late requests after the final state cannot be authorized again.
   * The cold issuance process uses the same entrance as the first time. The warm slot does not hold a ticket during the run, so it will not mistakenly receive the next oral warm ticket.
   * Business rejections such as authentication and quota are handled on the spot here with corresponding failure responses—the only way to handle failures is through the main process.
   * The rendering layer decides whether to retreat and retry or exit silently based on `retryable`. It cannot report a second failure.
   */
  async reconnectChannel(runId: string): Promise<VoiceChannelReconnect> {
    const live = (): boolean =>
      this.state.runId === runId &&
      this.state.confirmed &&
      this.state.phase !== 'idle' &&
      !isTerminalRunPhase(this.state.phase);
    if (!live()) return { ticket: null, retryable: false };
    const channel = await this.openChannelUrl(undefined, this.continuationRequestId());
    if (!live()) return { ticket: null, retryable: false };
    if (!channel.ok) {
      if (channel.status === 429 && channel.action === 'retry_later')
        return { ticket: null, retryable: false, recoverLocally: true };
      const retryable = channel.retryable === true;
      logger.log(
        'voice',
        `run=${runLabel(runId)} 接续换票失败 retryable=${String(retryable)} reason=${channel.kind ?? channel.message}`,
      );
      if (!retryable) this.fail(channel);
      return { ticket: null, retryable };
    }
    // The second (or Nth) server run identity of the same oral narration; continue troubleshooting across processes from this line.
    logger.log('voice', `run=${runLabel(runId)} 接续 wire_run=${channel.serverRunId}`);
    // When the provider flow is also interrupted, the rendering layer uses this grant to create a new flow. If only the text channel is interrupted, it will not be exchanged and will become invalid with the expiration of TTL.
    this.latestServerRunId = channel.serverRunId;
    if (!channel.providerGrant) return { ticket: null, retryable: false };
    if (this.quotaAwareRun) this.quotaContinuationTicket = channel.issued.ticket;
    speechStreamHost.stageGrant(runId, channel.providerGrant);
    return {
      ticket: {
        url: channel.url,
        runId,
        serverRunId: channel.serverRunId,
        microphoneDeviceId: deviceStore.get().microphoneDeviceId,
        config: this.buildRunConfig(channel.issued.flow),
        speechProvider: channel.providerGrant.provider,
        fileRecoveryEnabled: authStore.speechFilesEnabled,
      },
    };
  }

  async cancelFileRecovery(runId: string): Promise<void> {
    if (this.state.runId !== runId) return;
    this.asrDiagnostics.cancelFile(this.fileAsrReporter(runId));
    await fileRecovery.abandon(runId).catch(() => undefined);
  }

  private invalidRecordingRun: string | null = null;
  private retryDecision: ((accepted: boolean) => void) | null = null;
  private manualRun: string | null = null;

  async retryFile(runId: string): Promise<boolean> {
    const valid = () =>
      this.state.runId === runId &&
      this.state.confirmed &&
      this.state.phase === 'refining' &&
      this.ownerGuard?.valid() &&
      authStore.speechFilesEnabled &&
      this.suppressedRunId !== runId &&
      !this.activeDelivery &&
      !this.currentTextRecovery();
    if (!valid() || this.retryDecision || this.invalidRecordingRun === runId) return false;
    const manifest = recordingStore.get(runId);
    if (
      !manifest ||
      manifest.state !== 'sealed' ||
      manifest.cancelled ||
      manifest.noSpeech ||
      !manifest.sampleCount ||
      manifest.recoveredText?.trim()
    )
      return false;
    const target = this.session?.target;
    if (
      this.inputMode === 'command' &&
      (!target || !this.commandContext || (!this.selection && !this.session?.initialSelectionEmpty))
    )
      return false;
    this.clearRefineTimer();
    const accepted = await new Promise<boolean>((resolve) => {
      this.retryDecision = resolve;
      this.asrDiagnostics.metrics.data.retryOfferedMs = this.asrDiagnostics.metrics.elapsed();
      desktopNotifications.showSpeechRetry(false, recordingStore.isTransient(runId), (retry) => {
        if (this.retryDecision !== resolve) return;
        if (!retry) {
          this.cancel();
          return;
        }
        this.retryDecision = null;
        this.manualRun = runId;
        desktopNotifications.showSpeechRetry(true, false, () => {
          if (this.manualRun === runId && this.state.runId === runId) this.cancel();
        });
        resolve(true);
      });
    });
    if (!accepted || !valid()) return false;
    if (this.inputMode === 'command' && target) {
      const [raw, selected, context] = await Promise.all([
        nativeHelper.focusContext(),
        nativeHelper.selectionSnapshot(),
        nativeHelper.dictationContext('input', target.id),
      ]);
      const current = parseFocusObservation(raw, process.pid).target;
      const text = writingContext(context);
      if (
        !valid() ||
        current?.id !== target.id ||
        current.appPid !== target.appPid ||
        current.windowId !== target.windowId ||
        current.appBundleId !== target.appBundleId ||
        !text ||
        text.before !== this.commandContext?.before ||
        text.after !== this.commandContext?.after ||
        (this.selection ? selected.text !== this.selection : selected.reason !== 'empty')
      )
        return false;
    }
    return valid() === true;
  }

  /** ASR results are returned for racing adjudication first; only after winning can the results be completed and the text tickets be received. */
  async recoverFile(
    runId: string,
  ): Promise<{ text: string; ticket: VoiceFileTicket | null } | null> {
    const live = () =>
      this.state.runId === runId &&
      this.state.phase === 'refining' &&
      this.state.confirmed &&
      Boolean(this.ownerGuard?.valid()) &&
      this.suppressedRunId !== runId;
    if (!live() || !authStore.speechFilesEnabled) return null;
    try {
      this.beginFileAsr();
      const text = await fileRecovery.recover(
        runId,
        true,
        true,
        this.fileAsrReporter(runId),
        false,
        this.manualRun === runId ? { manual: true } : this.fileRecoveryOptions(runId),
      );
      if (live() && this.manualRun === runId) {
        desktopNotifications.clearSpeechRetry();
        this.armRefineTimer(runId);
      }
      return live() ? { text, ticket: null } : null;
    } catch (error) {
      if (isFileRecoveryNetworkFailure(error)) this.fileNetworkFailureRunId = runId;
      return null;
    }
  }

  /** Only the original run can automatically restore files while being organized; the cross-restart entry is on the history page, without automatic delivery. */
  async prepareFileRecovery(
    runId: string,
  ): Promise<{ text: string; ticket: VoiceFileTicket | null } | null> {
    const live = () =>
      this.state.runId === runId &&
      this.state.phase === 'refining' &&
      this.state.confirmed &&
      Boolean(this.ownerGuard?.valid()) &&
      this.suppressedRunId !== runId;
    if (!live()) return null;
    try {
      this.beginFileAsr();
      const text = await fileRecovery.recover(
        runId,
        true,
        false,
        this.fileAsrReporter(runId),
        false,
        this.fileRecoveryOptions(runId),
      );
      if (!live()) return null;
      if (!text.trim()) return { text: '', ticket: null };
      const taskId = recordingStore.get(runId)?.taskId;
      const session = await authStore.accessTokenSnapshot();
      if (!live() || !session || session.userId !== this.ownerGuard?.ownerId || !taskId)
        return null;
      const abort = new AbortController();
      this.fileRefineAbort = abort;
      const config = this.buildRunConfig();
      const requestedAt = performance.timeOrigin + performance.now();
      const response = await withTicketTrace(runId, 'file_ticket', () =>
        apiClient.createFileVoiceRun(
          session.token,
          `${runId}:file`,
          taskId,
          text,
          this.runTrace ?? undefined,
          config.mode === 'dictation' ? config : undefined,
          abort.signal,
        ),
      );
      if (!live()) return null;
      if (!response.ok || response.data.providerGrant !== null) return { text, ticket: null };
      this.latestServerRunId = response.data.runId;
      return {
        text,
        ticket: {
          runId,
          serverRunId: response.data.runId,
          speechProvider: null,
          microphoneDeviceId: deviceStore.get().microphoneDeviceId,
          url: apiClient.voiceWebSocketUrl(
            response.data.channelPath,
            response.data.ticket,
            this.runTrace ?? undefined,
          ),
          config,
          ...(response.data.fileResult
            ? { fileResult: response.data.fileResult, requestedAt }
            : {}),
        },
      };
    } catch (error) {
      if (isFileRecoveryNetworkFailure(error)) this.fileNetworkFailureRunId = runId;
      return null;
    }
  }

  /**
   * The first retained sample after the device startup sample is the one that counts as the "start of recording" in the user's sense: `T_speak`
   * The microphone can truly hear now. The capsule and ready prompt sounds will wait for it, while leaving a quantifiable startup delay.
   */
  reportCapturing(runId: string, timing?: VoiceCaptureTiming): void {
    if (this.state.runId !== runId) return;
    const captureReadyMs = performance.now() - this.startedAt;
    logger.log(
      'voice',
      `run=${runLabel(runId)} capture_ready_ms=${String(captureReadyMs)}` +
        ` mic_open_ms=${String(timing?.micOpenMs ?? '-')}` +
        ` first_sample_ms=${String(timing?.firstSampleMs ?? '-')}` +
        ` device_live_ms=${String(timing?.deviceLiveMs ?? '-')}` +
        ` live_reason=${timing?.liveReason ?? '-'}`,
    );
    logger.event('info', {
      eventName: 'voice.capture.ready',
      operationId: runId,
      traceContext: this.runTrace,
      durationMs: captureReadyMs,
      // The key suffix must match devlog NUMBER_KEY_PATTERN (e.g., `latency_ms`), otherwise it will be silently removed during writing to disk.
      ...(timing
        ? {
            attrs: {
              'voice.mic_open_latency_ms': timing.micOpenMs,
              'voice.first_sample_latency_ms': timing.firstSampleMs,
              ...(timing.deviceLiveMs !== undefined
                ? { 'voice.device_live_latency_ms': timing.deviceLiveMs }
                : {}),
              ...(timing.liveReason ? { 'voice.live_reason': timing.liveReason } : {}),
              ...(timing.trimmedMs !== undefined
                ? { 'voice.startup_trimmed_ms': timing.trimmedMs }
                : {}),
            },
          }
        : {}),
    });
    this.capturingReady = true;
    if (this.isConfirmedPreparing) this.setState({ phase: this.capturePhase() });
    this.announceReadyToSpeak(runId);
  }

  /** A successful reply authorizes only audio that was already captured when the request left the
   * renderer. Test the run again after the ordered helper response, in case a stop overtook it. */
  async captureClock(runId: string): Promise<VoiceCaptureClock | null> {
    if (this.state.runId !== runId) return null;
    const mainAtTicks = performance.now();
    // A run that starts from the translation setup UI can still stop via the keyboard.
    const native = await nativeHelper.captureClock();
    if (this.state.runId !== runId) return null;
    if (this.gestureTiming && native.clockId !== this.gestureTiming.clockId) return null;
    return {
      mainAtTicks,
      native,
      capturing: this.isArming || this.isConfirmedPreparing || this.isCapturing,
    };
  }

  private sendStopBoundary(): void {
    if (this.stopBoundary?.runId === this.state.runId)
      windowManager.send('audio', 'voice:stop-requested', this.stopBoundary);
  }

  stop(timing?: ShortcutGestureTiming, fromShortcut = false): void {
    if (this.isArming) {
      this.discard(false);
      return;
    }
    if (this.state.phase === 'refining') {
      // Reject and return on the spot during sorting, no queuing.
      desktopNotifications.showFinishing();
      return;
    }
    if (!this.isConfirmedPreparing && !this.isCapturing) return;
    if (fromShortcut && this.state.runId) {
      this.deliveryTiming = {
        runId: this.state.runId,
        pressedAt: this.stopPressAt ?? performance.now(),
      };
    }
    this.asrDiagnostics.metrics.stopAt(this.stopPressAt ?? performance.now());
    this.stopPressAt = null;
    this.clearCaptureDeadline();
    // The authorization range for this run is from `T_press` to the stop event this time: the starting point comes from the last press in the previous run.
    // Timing, the endpoint comes from the timing of stopping this press. Only with the same clockId is subtraction allowed.
    // Cross-clock (helper restart) returns the process clock estimate.
    if (timing && this.gestureTiming && this.gestureTiming.clockId === timing.clockId) {
      this.authorizedDurationMs = Math.max(
        0,
        timing.eventAtTicks - this.gestureTiming.pressAtTicks,
      );
      this.gestureTiming = { ...this.gestureTiming, eventAtTicks: timing.eventAtTicks };
    } else {
      this.authorizedDurationMs = Math.max(0, performance.now() - this.startedAt);
    }
    if (this.gestureTiming) {
      logger.log(
        'voice',
        `run=${runLabel(this.state.runId)} stop_ms=${String(this.gestureTiming.eventAtTicks - this.gestureTiming.pressAtTicks)} clock=${this.gestureTiming.clockId}`,
      );
    }
    this.stoppedAt = performance.now();
    if (!this.state.runId) return;
    this.stopBoundary =
      timing && (!this.gestureTiming || timing.clockId === this.gestureTiming.clockId)
        ? { runId: this.state.runId, clockId: timing.clockId, stopAtTicks: timing.eventAtTicks }
        : { runId: this.state.runId, clockId: 'main-monotonic', stopAtTicks: this.stoppedAt };
    // Normal stops will be closed and the complete ASR will be awaited; no text has been received yet, so it cannot be confirmed that this recording is empty.
    // Even if the ticket is still initializing, the mic should be stopped immediately and the feedback should be switched to organized; pendingStop is only responsible for allowing the later establishment
    // WebSocket adds a stop after caching the audio, but it cannot reverse the process to halt the local hard stop.
    if (this.isConfirmedPreparing) this.pendingStop = true;
    this.sendStopBoundary();
    this.setState({ phase: 'refining' });
    this.armRefineTimer(this.state.runId);
  }

  /**
   * Global Esc: When the gesture is completed and the keyboard is no longer in Pressay's hands.
   * Users should still be able to terminate an ongoing run with one click. The retention and disposition are defined solely in the product behavior under "Abandonment and Empty Results":
   * This component is only responsible for delivering the key without destroying the formed text.
   */
  handleGlobalEscape(): boolean {
    if (this.translationSetup.active) {
      this.translationSetup.cancel();
      return true;
    }
    if (this.state.phase === 'idle') return false;
    // Cancellable from start to delivery, regardless of microphone, pre-check, or network results.
    if (this.isArming) {
      this.discard(false);
      this.announceOutcome('alert.cancelled_title');
      return true;
    }
    return this.abortActiveTasks();
  }

  /**
   * Abort: Only decides whether to send or not, never decides whether to keep or not.
   *
   * "Turning off the capsule" does not mean "the task is stopped" — the run in the consolidation phase is within the main process, and termination must actually reach it.
   * The pasted content sent to the system cannot be reliably revoked; subsequent processing is still canceled, and no late results can be corrected or resurrection capsules can be used.
   */
  abortActiveTasks(): boolean {
    this.translationSetup.cancel();
    // The in-transit rewriting must truly be terminated (Apply state to terminate rewriting, without changing the selection).
    this.activeRewriteAbort?.abort();
    this.activeRewriteAbort = null;
    const hadRun = this.isConfirmedPreparing || this.isCapturing || this.state.phase === 'refining';
    if (hadRun) {
      this.feedbackGeneration++;
      this.suppressedRunId = this.state.runId;
      // Immediate settlement: No stop() function called. The process will proceed to organize and initiate the final step, which is the termination of the newly canceled work.
      if (this.state.confirmed && this.state.runId) recordingStore.markCancelled(this.state.runId);
      this.settleAbort(this.cancelDelivery('aborted'));
    } else if (this.isArming) {
      this.discard(false);
    }
    return hadRun;
  }

  cancel(): void {
    this.feedbackGeneration++;
    if (this.isArming) {
      this.discard(false);
      return;
    }
    this.armingChannel = null;
    this.preparedChannelTicket = null;
    this.quotaContinuationTicket = undefined;
    this.cancelDelivery('voided');
    this.pendingStop = false;
    this.recoverySnapshot = null;
    this.clearCaptureDeadline();
    this.clearRefineTimer();
    if (this.state.phase === 'idle') return;
    const runId = this.state.runId;
    windowManager.send('audio', 'voice:cancel-requested');
    if (runId) {
      recordingStore.interrupt(runId);
    }
    this.settleIdle();
    logger.event('info', {
      eventName: 'voice.run.cancelled',
      ...(runId ? { operationId: runId } : {}),
      traceContext: this.runTrace,
    });
    this.runTrace = null;
    voiceChannelWarmSlot.resumeAfterRun();
  }

  /**
   * auth Unbind (logout, session expiration, account deletion) clearing: The ongoing work is completely invalidated.
   * Contrary to the termination with Esc—that path only decides whether to send or not, never destroys anything, but here it must be destroyed:
   * The text belongs to an account that has just been unbound. If it reaches the final state and then is implemented, it will result in a cross-account transaction. No retention, no receipt;
   * Also close the provider channel; the recording cannot continue beyond the account boundary.
   */
  voidActiveWorkForAuthChange(): void {
    this.translationSetup.cancel();
    this.activeRewriteAbort?.abort();
    this.activeRewriteAbort = null;
    speechStreamHost.abortAll();
    this.setOnboardingPracticeActive(false);
    this.cancel();
    this.clearSession();
  }

  /** Candidate termination (combination key veto, Esc, prompt state release): Only terminates the locally prerecorded content, without generating any visible results to the user. */
  discard(countAsFailure = true): void {
    desktopNotifications.dismissHoldHint();
    if (!this.isArming) return;
    const runId = this.state.runId;
    if (countAsFailure && runId)
      void this.recordRunTerminal('run_failed', runId, this.state.mode, 'gesture_rejected');
    this.pendingStop = false;
    this.capturingReady = false;
    this.armingFailure = null;
    this.recoverySnapshot = null;
    this.clearCaptureDeadline();
    windowManager.send('audio', 'voice:cancel-requested');
    this.practice.clearRun(runId);
    this.armingChannel = null;
    this.preparedChannelTicket = null;
    voiceChannelWarmSlot.resumeAfterRun();
    this.resetVoiceState();
    // The candidate has been bound to the target in `T_press`. It must be cleared when destroyed: `bindSessionTarget` will not bind again if a session already exists.
    // A candidate that is pressed and released on the Pressay own window will be retained as `target: null`. The next actual oral statement will use it.
    // The delivery was marked as target-lost, and it could only be copied to the clipboard—the user saw that the "input field was flashing but nothing was entered."
    this.clearSession();
    desktopNotifications.noteVoiceActivity(true);
    logger.event('info', {
      eventName: 'voice.run.discarded',
      ...(runId ? { operationId: runId } : {}),
      traceContext: this.runTrace,
    });
    this.runTrace = null;
  }

  /** provider flow receives the first frame, only recording the time. */
  reportFirstAudioFrame(runId: string): void {
    if (this.state.runId !== runId || this.firstAudioFrameReported) return;
    this.firstAudioFrameReported = true;
    logger.event('info', {
      eventName: 'voice.runtime.first_audio_frame',
      operationId: runId,
      traceContext: this.runTrace,
      durationMs: performance.now() - this.startedAt,
    });
  }

  reportTranscript(runId: string, text: string): void {
    if (this.state.runId !== runId) return;
    if (!this.firstTranscriptReported && text.trim()) {
      this.firstTranscriptReported = true;
      logger.log(
        'voice',
        `run=${runLabel(runId)} first_text_ms=${String(performance.now() - this.startedAt)}`,
      );
      logger.event('info', {
        eventName: 'voice.transcript.first_text',
        operationId: runId,
        traceContext: this.runTrace,
        durationMs: performance.now() - this.startedAt,
        attrs: { 'voice.text_chars': text.length },
      });
    }
  }

  reportSentence(runId: string): void {
    if (this.state.runId !== runId || this.firstSentenceReported) return;
    this.firstSentenceReported = true;
    logger.log(
      'voice',
      `run=${runLabel(runId)} first_frozen_ms=${String(performance.now() - this.startedAt)}`,
    );
    logger.event('info', {
      eventName: 'voice.sentence.first_frozen',
      operationId: runId,
      traceContext: this.runTrace,
      durationMs: performance.now() - this.startedAt,
    });
  }

  /**
   * Freeze the currently visible text of the renderer, for recovery in case of audio capture, network issues, or failure of the renderer itself.
   *
   * Only the currently confirmed and not terminated runs are accepted; the text from old processes that are delayed cannot overwrite the next round. The string itself is immutable.
   * Copy an additional layer of objects here to prevent the reference held by the caller from becoming a factual source when the main process is resumed.
   */
  reportRecovery(snapshot: VoiceRecoverySnapshot): void {
    if (
      this.state.runId !== snapshot.runId ||
      !this.state.confirmed ||
      this.state.phase === 'idle' ||
      isTerminalRunPhase(this.state.phase)
    )
      return;
    this.recoverySnapshot = { ...snapshot };
  }

  /** When the audio renderer exits abnormally, the window lifecycle will converge the current run to the same failure entry. */
  reportRendererFailure(): boolean {
    if (
      !this.state.confirmed ||
      this.state.phase === 'idle' ||
      isTerminalRunPhase(this.state.phase)
    )
      return false;
    this.fail({
      message: 'Audio renderer stopped unexpectedly',
      reason: 'capture_failed',
      retryable: true,
      kind: 'internal_error',
    });
    return true;
  }

  /**
   * The rendering layer has been forced to `T_stop` and will conclude as usual.
   *
   * Recording interruption stream: The user's pause and walk phases are migrated together for organization and armed organization, but there is no gesture duration.
   * Post-termination failed: The phase has already been organized. Only records are kept here, and a receipt is given. The truncation does not produce any sound—the run continues.
   * Play the refinement-complete sound as usual when the final draft arrives. The visible acknowledgment explains any omissions.
   */
  reportForcedStop(runId: string, reason: VoiceForcedStopReason): void {
    if (this.state.runId !== runId || !this.state.confirmed) return;
    if (this.state.phase !== 'sustained' && this.state.phase !== 'refining') return;
    logger.log('voice', `run=${runLabel(runId)} 截断 reason=${reason}`);
    logger.event('warn', {
      eventName: 'voice.run.truncated',
      operationId: runId,
      traceContext: this.runTrace,
      attrs: { 'voice.truncation_reason': reason },
    });
    if (this.state.phase === 'sustained') {
      this.stoppedAt = performance.now();
      this.clearCaptureDeadline();
      this.setState({ phase: 'refining' });
      this.armRefineTimer(runId);
    }
    desktopNotifications.showRunTruncated(reason);
  }

  /**
   * Provider flow disconnected for more than the threshold and still not connected: A persistent prompt allows users to pause and wait.
   * Within the threshold, no comment is needed—that's usually just a slight fluctuation.
   */
  private armSpeechReconnectNotice(runId: string): void {
    this.clearSpeechReconnectNotice();
    this.speechReconnectNoticeTimer = setTimeout(() => {
      this.speechReconnectNoticeTimer = null;
      if (this.state.runId !== runId || this.state.phase !== 'sustained') return;
      desktopNotifications.showSpeechReconnecting();
    }, SPEECH_FLOW_STREAM_RECONNECT_NOTICE_MS);
  }

  private clearSpeechReconnectNotice(): void {
    if (this.speechReconnectNoticeTimer) clearTimeout(this.speechReconnectNoticeTimer);
    this.speechReconnectNoticeTimer = null;
    desktopNotifications.dismissSpeechReconnecting();
  }

  /** The server-side refining message has been sent to the client; it does not represent any backend internal stages. */
  reportRefining(runId: string): void {
    if (this.state.runId !== runId || this.refiningReported) return;
    this.refiningReported = true;
  }

  /** Silent, canceled, and failed tasks also use the completed ASR timing; local milestones do not wait for the final draft. */
  reportAsrFinished(runId: string): void {
    if (
      this.state.runId !== runId ||
      !this.state.confirmed ||
      this.suppressedRunId === runId ||
      this.state.phase === 'idle' ||
      isTerminalRunPhase(this.state.phase)
    )
      return;
    this.finalTiming = {
      runId,
      serverRunId: null,
      stopSentToFinalReceivedMs: null,
      stopSentAt: null,
      finalReceivedAt: null,
      ...(this.finalTiming?.runId === runId ? this.finalTiming : {}),
      asrFinishedAt: performance.now(),
    };
  }

  reportRuntime(runId: string, diagnostic: VoiceRuntimeDiagnostic): void {
    if (this.state.runId !== runId) return;
    if (
      [
        'realtime_asr_attempt',
        'asr_finish_started',
        'asr_finish_attempt',
        'file_asr_started',
        'file_asr_prepare_failed',
      ].includes(diagnostic.event) &&
      (this.asrDiagnostics.frozen || isTerminalRunPhase(this.state.phase))
    )
      return;
    if (
      diagnostic.event === 'network_changed' &&
      this.ownerGuard?.valid() &&
      !this.asrDiagnostics.frozen
    )
      startAttempt(runId, diagnostic.online ? 'online' : 'offline')?.end();
    if (diagnostic.event === 'text_socket') {
      if (
        !this.ownerGuard?.valid() ||
        this.asrDiagnostics.frozen ||
        isTerminalRunPhase(this.state.phase)
      )
        return;
      const previous = latestAttempt(runId, 'text');
      switch (diagnostic.state) {
        case 'starting':
          previous?.end('cancelled');
          startAttempt(runId, 'text')?.mark({ stage: 'upgrade' });
          break;
        case 'opened':
          previous?.mark({ headersMs: previous.ms(), stage: 'send' });
          break;
        case 'sent':
          previous?.mark({ sentMs: previous.ms(), stage: 'ready' });
          break;
        case 'ready':
          previous?.mark({ readyMs: previous.ms(), stage: 'stream' });
          break;
        case 'timeout':
          if (previous?.row.readyMs === undefined) previous?.end('timeout');
          break;
        default:
          previous?.end(diagnostic.state);
      }
      return;
    }
    if (diagnostic.event === 'realtime_asr_attempt') {
      if (!this.ownerGuard?.valid()) return;
      if (diagnostic.result === 'timeout' && diagnostic.step === 'connect') {
        const attempt = latestAttempt(runId, 'realtime');
        if (
          attempt &&
          attempt.row.readyMs === undefined &&
          (!attempt.row.error || attempt.row.error === 'cancelled')
        )
          attempt.row.error = 'timeout';
      }
      if (diagnostic.attemptOnly) return;
      const parsed = CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse({
        realtimeAsrResult: diagnostic.result,
        realtimeAsrFailureStep: diagnostic.step,
      });
      if (
        parsed.success &&
        diagnostic.step === 'stream' &&
        (diagnostic.result === 'error' || diagnostic.result === 'timeout') &&
        this.activeProvider
      )
        voiceChannelWarmSlot.noteFailure(this.activeProvider);
      if (parsed.success)
        this.asrDiagnostics.reportRealtime(
          parsed.data.realtimeAsrFailureStep,
          parsed.data.realtimeAsrResult ?? undefined,
        );
      return;
    }
    if (diagnostic.event === 'asr_finish_started') {
      this.asrDiagnostics.beginFinish(diagnostic.finishBudgetMs);
      const data = this.asrDiagnostics.metrics.data;
      if (diagnostic.submittedAudioMs != null) data.submittedAudioMs = diagnostic.submittedAudioMs;
      if (diagnostic.pendingAudioMs != null) data.pendingAudioMs = diagnostic.pendingAudioMs;
      return;
    }
    if (diagnostic.event === 'asr_finish_attempt') {
      this.asrDiagnostics.reportFinish(diagnostic);
      return;
    }
    if (diagnostic.event === 'file_asr_started') {
      if (this.state.confirmed) {
        const metrics = this.asrDiagnostics.metrics;
        metrics.data.trigger ??= this.quotaBackupRun
          ? 'quota'
          : diagnostic.trigger === 'race'
            ? 'race'
            : diagnostic.trigger === 'gap'
              ? 'incomplete'
              : diagnostic.trigger === 'lag'
                ? 'backlog'
                : 'unavailable';
        if (diagnostic.pendingMs != null) metrics.data.pendingAudioMs = diagnostic.pendingMs;
        this.beginFileAsr();
        startAttempt(runId, 'file_prepare')?.mark({
          trigger: this.quotaBackupRun ? 'quota' : diagnostic.trigger,
          pendingMs: diagnostic.pendingMs,
        });
      }
      return;
    }
    if (diagnostic.event === 'file_asr_prepare_failed') {
      latestAttempt(runId, 'file_prepare')?.end('invalid_input');
      this.fileAsrReporter(runId)('prepare', 'recording_invalid');
      return;
    }
    logger.log('voice-runtime', `run=${runLabel(runId)} ${JSON.stringify(diagnostic)}`);
    const common = {
      operationId: runId,
      traceContext: this.runTrace,
    } as const;
    if (diagnostic.event === 'recovery_decision') {
      if (diagnostic.action === 'fail' && diagnostic.reason === 'refine_timeout')
        this.refineTimeoutRunId = runId;
      const metrics = this.asrDiagnostics.metrics.data;
      const parsed = RUN_DIAGNOSTICS_SCHEMA.shape.coverageReason.safeParse(diagnostic.reason);
      if (parsed.success && parsed.data) {
        metrics.coverageReason = parsed.data;
      }
      logger.event(diagnostic.action === 'fail' ? 'error' : 'warn', {
        ...common,
        eventName: 'voice.runtime.recovery_decision',
        durationMs: diagnostic.elapsedMs,
        attrs: {
          'voice.recovery_phase': diagnostic.stage,
          'voice.failure_reason': diagnostic.reason,
          'voice.recovery_outcome': diagnostic.action,
          ...(diagnostic.provider ? { 'voice.provider': diagnostic.provider } : {}),
          'voice.is_after_stop': diagnostic.afterStop,
          'voice.stable_chars': diagnostic.stableChars,
          'voice.captured_count': diagnostic.capturedFrames,
          'voice.accepted_count': diagnostic.acceptedFrames,
        },
      });
    } else if (diagnostic.event === 'result_ready') {
      if (diagnostic.recoveryMatched !== undefined)
        this.asrDiagnostics.metrics.data.recoveryMatched = diagnostic.recoveryMatched;
      this.asrDiagnostics.metrics.data.partial = diagnostic.coverage === 'partial';
      this.asrDiagnostics.metrics.data.refinementEndMs = this.asrDiagnostics.metrics.elapsed();
      if (diagnostic.coverage === 'partial')
        desktopNotifications.notePartialDelivery(this.inputMode === 'translation');
      logger.event('info', {
        ...common,
        eventName: 'voice.runtime.result_ready',
        durationMs: diagnostic.elapsedMs,
        attrs: {
          'voice.result_source': diagnostic.source,
          'voice.result_quality': diagnostic.quality,
          'voice.coverage_state': diagnostic.coverage,
          ...(diagnostic.recoveryDiff
            ? {
                'voice.is_digits_changed': diagnostic.recoveryDiff.digitsChanged,
                'voice.is_negation_changed': diagnostic.recoveryDiff.negationChanged,
                'voice.is_time_changed': diagnostic.recoveryDiff.timeChanged,
                'voice.inserted_count': diagnostic.recoveryDiff.inserted,
                'voice.deleted_count': diagnostic.recoveryDiff.deleted,
                'voice.replaced_count': diagnostic.recoveryDiff.replaced,
              }
            : {}),
          ...(diagnostic.provider ? { 'voice.provider': diagnostic.provider } : {}),
          'voice.stable_chars': diagnostic.stableChars,
          'voice.captured_count': diagnostic.capturedFrames,
          'voice.accepted_count': diagnostic.acceptedFrames,
        },
      });
    } else if (diagnostic.event === 'connection_ready') {
      logger.event('info', {
        ...common,
        eventName: 'voice.runtime.connection_ready',
        durationMs: diagnostic.elapsedMs,
        attrs: { 'voice.connection_kind': diagnostic.connection },
      });
    } else if (diagnostic.event === 'connections_ready') {
      logger.event('info', {
        ...common,
        eventName: 'voice.runtime.connections_ready',
        durationMs: diagnostic.elapsedMs,
        attrs: {
          'voice.queued_count': diagnostic.queuedFrames,
          'voice.stop_before_ready': diagnostic.stopBeforeReady,
        },
      });
    } else if (diagnostic.event === 'input_drained') {
      logger.event('info', {
        ...common,
        eventName: 'voice.runtime.input_drained',
        attrs: {
          'voice.captured_count': diagnostic.capturedFrames,
          'voice.accepted_count': diagnostic.acceptedFrames,
        },
      });
    } else if (diagnostic.event === 'channel_lost') {
      logger.event('warn', {
        ...common,
        eventName: 'voice.runtime.channel_lost',
        attrs: {
          'voice.lost_reason': diagnostic.reason,
          'voice.is_after_stop': diagnostic.afterStop,
        },
      });
    } else if (diagnostic.event === 'channel_reconnected') {
      logger.event('info', {
        ...common,
        eventName: 'voice.runtime.channel_reconnected',
        durationMs: diagnostic.outageMs,
        attrs: {
          'voice.attempt_count': diagnostic.attempt,
          'voice.replayed_count': diagnostic.replayedFinals,
          'voice.is_after_stop': diagnostic.afterStop,
        },
      });
      // The final budget for the newly connected component is owned by the Renderer; the Main watchdog is always bound to the first stop, and it cannot be extended further.
    } else if (diagnostic.event === 'network_changed') {
      logger.event(diagnostic.online ? 'info' : 'warn', {
        ...common,
        eventName: 'voice.runtime.network_changed',
        attrs: { 'voice.is_online': diagnostic.online },
      });
      // The online event of the recording process is faster than the main process's polling every 10 seconds: Network prompt will be synchronized immediately.
      desktopNotifications.noteNetworkChanged(diagnostic.online);
    } else if (diagnostic.event === 'speech_stream_lost') {
      logger.event('warn', {
        ...common,
        eventName: 'voice.runtime.speech_stream_lost',
        attrs: {
          'voice.lost_reason': diagnostic.reason,
          'voice.queued_count': diagnostic.queuedFrames,
        },
      });
      this.armSpeechReconnectNotice(runId);
    } else if (diagnostic.event === 'speech_stream_reconnected') {
      this.clearSpeechReconnectNotice();
      logger.event('info', {
        ...common,
        eventName: 'voice.runtime.speech_stream_reconnected',
        durationMs: diagnostic.gapMs,
        attrs: {
          'voice.attempt_count': diagnostic.attempt,
          'voice.queued_count': diagnostic.queuedFrames,
        },
      });
      // The few words spoken at that moment were lost with the old stream: inform the user on the spot that there was still time to add something.
      desktopNotifications.showSpeechResumed();
    } else {
      logger.event(diagnostic.reason === 'finalized' ? 'info' : 'warn', {
        ...common,
        eventName: 'voice.runtime.speech_ended',
        durationMs: diagnostic.durationMs,
        attrs: {
          'voice.end_reason': diagnostic.reason,
          'voice.audio_bytes': diagnostic.audioBytes,
          'voice.final_count': diagnostic.finalCount,
        },
      });
    }
  }

  /** The failure event of the renderer returns a runId; late events of the old renderer should not contaminate the next run. */
  /** `diagnostic` Only log entries: The screen text is derived from `kind`, and natural language does not cross processes. */
  reportFailure(
    runId: string,
    diagnostic: string,
    retryable: boolean,
    kind?: VoiceFailureKind,
  ): void {
    if (this.state.runId !== runId) {
      logger.log('voice', `忽略旧 run 的失败事件 run=${runLabel(runId)}`);
      return;
    }
    if (this.state.phase === 'idle' || isTerminalRunPhase(this.state.phase)) return;
    if (this.isArming) {
      this.armingFailure = { message: diagnostic, retryable, ...(kind ? { kind } : {}) };
      return;
    }
    // Both identification paths failed to connect to the service: this is a connection failure, not a service failure.
    if (kind === 'upstream_unavailable' && this.fileNetworkFailureRunId === runId)
      kind = 'connection_failed';
    logger.log(
      'voice',
      `run=${runLabel(runId)} 失败 retryable=${String(retryable)} reason=${kind ?? diagnostic}`,
    );
    this.fail({
      message: diagnostic,
      retryable,
      ...(kind ? { kind } : {}),
      ...(this.refineTimeoutRunId === runId ? { reason: 'timeout' as const } : {}),
    });
  }

  /**
   * The only outcome of failure. The messaging, telemetry categories, and client actions are all derived from the structured `kind` / `action` format.
   * No more reading text to infer meaning—text is for people to read, it changes with language, not with the state.
   */
  fail(failure: VoiceFailure): void {
    const { message, retryable = true, kind, action } = failure;
    this.clearCaptureDeadline();
    /*
     * The settled runs no longer have any visible or audible traces (speech session recovery's reverse obligation).
     *
     * The suspension or complete empty transcription has been settled and returned to standby, but the upstream may still return a failure message in about ten seconds.
     * By then, the "run" had already disappeared from the screen. A message appeared saying "Voice service is temporarily unavailable," along with a dot indicating no response.
     * The retry button is a malfunction that appears out of nowhere for users.
     */
    if (this.state.phase === 'idle' && !this.isArming) {
      logger.log('voice', `已结算 run 的迟到失败被丢弃 reason=${kind ?? message}`);
      return;
    }
    if (this.suppressedRunId !== null && this.suppressedRunId === this.state.runId) {
      logger.log(
        'voice',
        `run=${runLabel(this.state.runId)} 失败被中止吞掉 reason=${kind ?? message}`,
      );
      this.settleAbort();
      return;
    }
    /*
     * Final draft is on this machine, delivery is in progress:
     * The subsequent failures in sound capture and recognition are unrelated to this outcome. The snapshot was cleared when the final draft arrived, and delivery will proceed again.
     * Failed phase treated as cancellation and silent exit—the failure result was completed with no changes in the audio, target, clipboard, or history.
     * Only records kept, delivery completed as usual; the final state is decided by the delivery itself.
     */
    if (this.activeDelivery !== null && this.activeDelivery.outcome.runId === this.state.runId) {
      logger.event('warn', {
        eventName: 'voice.run.failure_ignored',
        ...(this.state.runId ? { operationId: this.state.runId } : {}),
        traceContext: this.runTrace,
        decisionReason: 'delivery-in-flight',
        attrs: { 'voice.failure_reason': classifyVoiceFailure(kind) },
      });
      return;
    }
    const recovery = this.currentTextRecovery();
    if (kind === 'no_speech_detected' && !recovery) {
      // ASR completes successfully without any text, then the settlement is silent; abnormal empty results cannot override the preserved original statements.
      this.settleEmptyRun(this.state.runId, true);
      return;
    }
    const failureReason = classifyVoiceFailure(kind);
    const terminalRunId = this.state.runId;
    const terminalMode = this.state.mode;
    const confirmed = this.state.confirmed;
    logger.event('error', {
      eventName: 'voice.run.failed',
      ...(this.state.runId ? { operationId: this.state.runId } : {}),
      traceContext: this.runTrace,
      retryable,
      attrs: { 'voice.failure_reason': failureReason, 'voice.product_mode': this.inputMode },
    });
    this.clearRefineTimer();
    // On failure, the system forces T_stop immediately, whether the failure occurs during ticket renewal, connection setup, or finalization.
    // The input holder is muted and the current run is terminated. The main process UI cannot be left in an error state.
    windowManager.send('audio', 'voice:cancel-requested');
    if (terminalRunId) {
      recordingStore.interrupt(terminalRunId);
    }
    desktopNotifications.dismissFinishing();
    desktopNotifications.noteNetworkDemand(false);
    this.setState({
      phase: 'failed',
      confirmed: true,
      failureKind: kind ?? 'internal_error',
    });
    this.markDeliveryTime(terminalRunId);
    const preservedHistoryId = recovery ? this.preserveTextRecovery(recovery) : null;
    if (confirmed && terminalRunId)
      void this.recordRunTerminal(
        'run_failed',
        terminalRunId,
        terminalMode,
        productFailureReason(failure),
      );
    this.recoverySnapshot = null;
    if (preservedHistoryId) {
      // When there is already text, the only reply should only state the actual destination and include a step to delete it; otherwise, the repeated failure prompts will be contradictory.
      desktopNotifications.showRunKeptInHistory(preservedHistoryId);
      this.playFeedbackSound('attention-required');
    } else if (kind === 'microphone_busy') {
      desktopNotifications.showMicrophoneBusy();
      this.playFeedbackSound('attention-required');
    } else if (action === 'wait_quota') {
      // 429 itself proved to be a barrier to this attempt: first deliver visible semantics, and sound can only serve as a supplement.
      desktopNotifications.noteQuotaCapabilityBlocked();
      this.playFeedbackSound('attention-required');
      void this.waitForQuota();
    } else if (action === 'reauth') {
      // reauth only shows the login prompt derived from the state; run failed is mentioned twice for the same reason.
      if (this.ownerGuard) authStore.invalidateSession(this.ownerGuard);
      this.playFeedbackSound('attention-required');
    } else {
      // Completed ASR instruction errors no longer trigger recompilation recognition; only actually incomplete audio is candidate for recovery.
      const asrFinished =
        this.finalTiming?.runId === terminalRunId && this.finalTiming.asrFinishedAt != null;
      desktopNotifications.showRunFailed(
        failureTitleKey(kind),
        retryable,
        ...(confirmed &&
        terminalRunId &&
        !this.practice.hasRun &&
        !asrFinished &&
        kind !== 'dev_speech_not_configured' &&
        kind !== 'command_instruction_unclear'
          ? [terminalRunId]
          : []),
      );
      this.playFeedbackSound('attention-required');
    }
    voiceChannelWarmSlot.resumeAfterRun();
    this.resetLater(ERROR_LINGER_MS);
  }

  /**
   * Only when the oral narration has formed the main text can it be restored; practice does not simulate user input with empty snapshots.
   * The transcription of the command mode run indicates that the command is not part of the main text: does not go to the clipboard, does not go to history, and does not trigger notifications.
   */
  private currentTextRecovery(): VoiceRecoverySnapshot | null {
    const snapshot = this.recoverySnapshot;
    if (
      !snapshot ||
      snapshot.runId !== this.state.runId ||
      !snapshot.runText.trim() ||
      this.practice.ownsRun(snapshot.runId) ||
      this.state.mode === 'command'
    )
      return null;
    return snapshot;
  }

  /**
   * Unique point of failure text: Save as closed history by aborting on the same path.
   * Return the ID of this line for the receipt with a deletion action.
   */
  private preserveTextRecovery(snapshot: VoiceRecoverySnapshot): string | null {
    const durationMs = Math.max(snapshot.durationMs, this.authorizedDurationMs ?? 0);
    return this.recordHistory(
      {
        runId: snapshot.runId,
        serverRunId: snapshot.serverRunId,
        inputMode: this.inputMode,
        text: snapshot.runText,
        transcript: snapshot.rawText,
        ...this.historyContextFor(snapshot.runId),
        durationMs,
        detectedLanguage: null,
      },
      'closed',
    );
  }

  /** `wait_quota`: The recovery moment is known only to the server side; after success, AuthStore will send a fresh snapshot event. */
  private async waitForQuota(): Promise<void> {
    try {
      await authStore.syncUser();
    } catch {
      // The refresh attempt does not change the fact that the real-time ticket collection was rejected with a 429 error.
    }
  }

  /**
   * Aborted immediate settlement.
   *
   * Only work that has already been completed is harvested: The archiving process uses existing snapshots of the completed work on the local machine, completely locally, without requiring network access.
   * Therefore, when this call returns, both the receipt and the capsule have been completed, allowing the capsule to exit the working state on the spot.
   * The last sentence may not have been carefully organized, so it was left as it is—a rough sentence that can be easily deleted if needed.
   * A wait-time that cannot be reversed by the user.
   *
   * `suppressedRunId` Deliberate ambiguity: The failure of this run is delayed, and the final state still needs to be claimed and discarded.
   */
  private settleAbort(finalOutcome: RunOutcome | null = null): void {
    const runId = this.state.runId;
    const mode = this.state.mode;
    const confirmed = this.state.confirmed;
    const recovery = this.currentTextRecovery();
    this.clearCaptureDeadline();
    this.clearRefineTimer();
    // The interruption in the recording should actually terminate the mic connection: cancel the requested action and simultaneously destroy the rendering layer for audio capture and ongoing connections.
    windowManager.send('audio', 'voice:cancel-requested');
    if (runId) recordingStore.interrupt(runId);
    if (runId) void fileRecovery.abandon(runId).catch(() => undefined);
    const preservedHistoryId =
      finalOutcome && finalOutcome.selection === undefined
        ? this.recordHistory(finalOutcome, 'closed')
        : recovery
          ? this.preserveTextRecovery(recovery)
          : null;
    if (confirmed && runId) void this.recordRunTerminal('run_cancelled', runId, mode);
    desktopNotifications.dismissFinishing();
    this.settleIdle();
    this.pendingStop = false;
    this.recoverySnapshot = null;
    this.runTrace = null;
    this.clearSession();
    voiceChannelWarmSlot.resumeAfterRun();
    logger.event('info', {
      eventName: 'voice.run.aborted',
      ...(runId ? { operationId: runId } : {}),
      attrs: { preserved: preservedHistoryId !== null },
    });
    // The cancel action does not trigger a notification; only a message is provided when the text is indeed deleted from the history, along with a delete option.
    if (preservedHistoryId) {
      desktopNotifications.showRunKeptInHistory(preservedHistoryId);
      this.announceOutcome('alert.kept_in_history_title');
    } else {
      this.announceOutcome('alert.cancelled_title');
    }
  }

  /**
   * Result broadcast.
   *
   * Fast rewind compresses the visible phase into an instant, and the form flashes by, which means nothing happens for screen readers users.
   * This change is purely negative for them. Only the key is transmitted, and the sentence is localized locally at the rendering layer.
   */
  private announceOutcome(key: MessageKey): void {
    windowManager.broadcast('voice:announce', key);
  }

  /**
   * The empty final draft shares a unique internal state with no-speech: zero delivery, zero history, zero sound, zero receipt.
   * Explicitly stopping without speaking also maintains silence: The act of leaving the capsule itself is an answer; not speaking doesn’t require any notification.
   */
  private settleEmptyRun(runId: string | null, noSpeech = false): void {
    if (runId) recordingStore.interrupt(runId);
    if (runId && noSpeech) recordingStore.markNoSpeech(runId);
    if (this.state.confirmed && runId)
      void this.recordRunTerminal('run_empty', runId, this.state.mode);
    this.clearCaptureDeadline();
    this.clearRefineTimer();
    windowManager.send('audio', 'voice:cancel-requested');
    desktopNotifications.dismissFinishing();
    this.settleIdle();
    this.pendingStop = false;
    this.suppressedRunId = null;
    this.recoverySnapshot = null;
    this.practice.clearRun(runId);
    this.clearSession();
    this.runTrace = null;
    voiceChannelWarmSlot.resumeAfterRun();
    logger.event('info', {
      eventName: 'voice.run.empty',
      ...(runId ? { operationId: runId } : {}),
    });
  }

  /**
   * When the upstream provides an empty final draft but the local already has the original transcription, it must not be automatically delivered, nor can it be discarded as no-speech.
   * The normal path will have an exact recovery snapshot; in extreme cases, only a transcript is available, so at least it should be archived as a closed history.
   */
  private preserveUnrefinedTranscript(payload: VoiceRunResult): void {
    const mode = this.state.mode;
    this.markDeliveryTime(payload.runId);
    const historyId = this.recordHistory(
      {
        runId: payload.runId,
        serverRunId: payload.serverRunId,
        text: payload.transcript,
        transcript: payload.transcript,
        ...this.historyContextFor(payload.runId),
        inputMode: this.inputMode,
        durationMs: payload.durationMs,
        detectedLanguage: payload.detectedLanguage,
        // What is being sealed is the original transcription, not the delivered text. The number of characters on the server side is not applicable. The recordHistory function is calculated based on the measurement rules defined by the system.
        wordCount: undefined,
      },
      'closed',
    );
    if (this.state.confirmed)
      void this.recordRunTerminal('run_failed', payload.runId, mode, 'refinement_failed');
    this.clearCaptureDeadline();
    this.clearRefineTimer();
    windowManager.send('audio', 'voice:cancel-requested');
    desktopNotifications.dismissFinishing();
    this.settleIdle();
    this.pendingStop = false;
    this.suppressedRunId = null;
    this.recoverySnapshot = null;
    this.clearSession();
    voiceChannelWarmSlot.resumeAfterRun();
    desktopNotifications.showRunKeptInHistory(historyId);
    this.playFeedbackSound('attention-required');
    this.runTrace = null;
  }

  /** Voice Final State: Pasted into the initiating application. */
  reportResult(incoming: VoiceRunResult): void {
    // The fact that the owner is a server-side state; without it, the local delivery does not work according to the same measurement rules.
    const payload: VoiceRunResult = {
      ...incoming,
      wordCount: incoming.wordCount ?? countWords(incoming.refinedText),
    };
    if (
      !this.ownerGuard?.valid() ||
      this.state.phase === 'idle' ||
      isTerminalRunPhase(this.state.phase)
    )
      return;
    const claim = this.lifetime.claim(this.state, payload.runId);
    if (claim === 'inactive') return;
    if (claim === 'duplicate') {
      logger.event('warn', {
        eventName: 'voice.run.result_ignored',
        operationId: payload.runId,
        traceContext: this.runTrace,
        decisionReason: 'result-already-claimed',
        attrs: { 'voice.quality': payload.quality ?? 'formatted' },
      });
      return;
    }
    // A final result may arrive before the forced-stop event.
    this.outputMute.stop();
    // The timeOrigin of the Renderer and the Main may differ by several minutes after hibernation/calibration.
    // Only the monotonous duration within the renderer is transferred across processes, with the anchor point being the moment Main receives the IPC message.
    const receivedAt = performance.now();
    const rendererFinalAt = payload.finalReceivedAt;
    const rendererStopAt = payload.stopSentAt;
    const rendererAsrAt = payload.asrFinishedAt;
    const rendererNetworkMs = payload.stopSentToFinalReceivedMs;
    const stopToFinalMs =
      rendererNetworkMs != null && Number.isFinite(rendererNetworkMs) ? rendererNetworkMs : null;
    const asrToStopMs =
      rendererAsrAt != null &&
      rendererStopAt != null &&
      Number.isFinite(rendererAsrAt) &&
      Number.isFinite(rendererStopAt) &&
      rendererStopAt >= rendererAsrAt
        ? rendererStopAt - rendererAsrAt
        : null;
    this.finalTiming = {
      runId: payload.runId,
      serverRunId: stopToFinalMs == null ? null : payload.serverRunId,
      stopSentToFinalReceivedMs: stopToFinalMs,
      stopSentAt:
        stopToFinalMs == null ||
        rendererStopAt == null ||
        rendererFinalAt == null ||
        !Number.isFinite(rendererStopAt) ||
        !Number.isFinite(rendererFinalAt) ||
        rendererFinalAt < rendererStopAt
          ? null
          : receivedAt - (rendererFinalAt - rendererStopAt),
      asrFinishedAt:
        stopToFinalMs == null ||
        rendererStopAt == null ||
        rendererFinalAt == null ||
        asrToStopMs == null ||
        rendererFinalAt < rendererStopAt
          ? this.finalTiming?.runId === payload.runId
            ? this.finalTiming.asrFinishedAt
            : null
          : receivedAt - (rendererFinalAt - rendererStopAt) - asrToStopMs,
      finalReceivedAt:
        stopToFinalMs == null || rendererFinalAt == null || !Number.isFinite(rendererFinalAt)
          ? null
          : receivedAt,
    };
    const purpose = payload.purpose ?? 'dictation';
    // The rewritten final state indicates that the instruction is not the main text; the rewriting of the practice page also follows the same pipeline, but the result is returned to the practice box.
    if (this.inputMode === 'translation' && payload.quality === 'raw_recovery') {
      if (this.practice.ownsRun(payload.runId)) {
        this.fail({
          message: 'practice translation unavailable',
          retryable: true,
          kind: 'upstream_unavailable',
        });
        return;
      }
      this.preserveUnrefinedTranscript(payload);
      return;
    }
    if (this.state.mode === 'command' && purpose === 'dictation') {
      if (payload.quality === 'raw_recovery') {
        // The original statement might only contain half an instruction. Do not guess the user's intentions and do not modify the frozen selection.
        this.fail({
          message: 'recovered raw instruction cannot be executed',
          retryable: true,
          kind: 'upstream_unavailable',
        });
        return;
      }
      this.reportCommandModeInstruction(payload);
      return;
    }
    if (!payload.refinedText.trim()) {
      if (payload.recoverySnapshot?.runId === payload.runId) {
        // A snapshot with the same IPC as final takes precedence over the previously running copy; what is frozen is the exact state at the final state.
        this.reportRecovery(payload.recoverySnapshot);
      }
      const recovery = this.currentTextRecovery();
      const carriesDocument = purpose === 'dictation' && !this.practice.ownsRun(payload.runId);
      const suppressedWithRecovery = this.suppressedRunId === payload.runId && recovery !== null;
      if (recovery && (carriesDocument || suppressedWithRecovery)) {
        this.fail({
          message: 'The final result was empty after local text had already formed',
          retryable: true,
          // No-speech is absolutely not allowed due to existing text on the machine.
          kind: 'internal_error',
        });
      } else if (!carriesDocument || !payload.transcript.trim()) {
        this.settleEmptyRun(payload.runId, !payload.transcript.trim());
      } else {
        this.preserveUnrefinedTranscript(payload);
      }
      return;
    }
    this.clearCaptureDeadline();
    this.clearRefineTimer();
    this.recoverySnapshot = null;
    voiceChannelWarmSlot.resumeAfterRun();
    const finalAt = performance.now();
    this.finalReceivedAt = finalAt;
    const totalMs = Math.max(0, finalAt - this.startedAt);
    const stopConfirmedToFinalMs = this.stoppedAt ? Math.max(0, finalAt - this.stoppedAt) : null;
    logger.log(
      'voice',
      `run=${runLabel(payload.runId)} 终态就绪 duration_ms=${String(totalMs)} stop_confirmed_to_final_ms=${String(stopConfirmedToFinalMs ?? 0)}`,
    );
    logger.event('info', {
      eventName: 'voice.run.completed',
      operationId: payload.runId,
      traceContext: this.runTrace,
      durationMs: totalMs,
      attrs: {
        'voice.word_count': payload.wordCount,
        'voice.output_chars': payload.refinedText.length,
        'voice.quality': payload.quality ?? 'formatted',
        ...(payload.detectedLanguage
          ? { 'voice.detected_language': payload.detectedLanguage }
          : {}),
      },
    });
    // `refinedText` Constantly deliver text: If the model fails hard, the server will directly place the original transcription here.
    // Note: `quality: 'raw_recovery'`, so there is no need to revert to the transcription branch.
    // The interrupted runs will no longer be executed after completion: The user has just canceled these processes. The system will now focus on the target application.
    // Find a piece of text that would never be written.
    if (this.suppressedRunId !== payload.runId && purpose === 'dictation') {
      this.playFeedbackSound('refinement-complete');
    }
    if (this.practice.ownsRun(payload.runId)) {
      this.completeOnboardingPractice(payload);
      return;
    }
    if (purpose !== 'dictation') {
      // Late state: The run has already ended at the rendering layer; only the state is converged here.
      if (this.suppressedRunId === payload.runId) this.suppressedRunId = null;
      this.settleIdle();
      this.clearSession();
      this.runTrace = null;
      return;
    }
    void this.deliverResult(payload);
  }

  /**
   * The final state of the command mode 'run' is not the text body but the command: take the stable transcription of 'run'.
   * Not reviewed for final editing; settled as "no content heard" without instructions. Instructions were then submitted to a model request.
   * The outcome of this run is the arrival of the results.
   */
  private reportCommandModeInstruction(payload: VoiceRunResult): void {
    const instruction = payload.transcript.trim() || payload.refinedText.trim();
    if (!instruction) {
      this.settleEmptyRun(payload.runId, true);
      return;
    }
    this.clearCaptureDeadline();
    this.clearRefineTimer();
    this.recoverySnapshot = null;
    voiceChannelWarmSlot.resumeAfterRun();
    // The instructions are based on ASR; the oral original is only transcribed when ASR is stable. There is no local original for the final text returned to the server, and it does not impersonate the original.
    void this.executeCommandMode(
      payload.runId,
      payload.serverRunId,
      instruction,
      payload.durationMs,
      payload.transcript.trim() ? payload.transcript : undefined,
    );
  }

  /**
   * Instructions and selections are passed to the model request once: There is no instruction classification table on the product side.
   * No keyword-based distribution was performed either. Translation is merely an instruction mechanism; when no language is specified, the system uses the user’s default translation target as a fallback option.
   * Once the results are available, proceed with broadcasting the “completed” message, and then freeze the selected areas. In case of failure, simply record the failure details, and leave the selected areas unchanged.
   */
  private async executeCommandMode(
    runId: string,
    serverRunId: string | null,
    instruction: string,
    durationMs: number,
    rawTranscript?: string,
  ): Promise<void> {
    const selection = this.selection ?? '';
    const stillCurrent = (): boolean =>
      this.state.runId === runId && this.state.phase === 'refining';
    if (selection.length > COMMAND_TEXT_MAX_LENGTH) {
      logger.event('warn', {
        eventName: 'rewrite.rejected.text_too_long',
        operationId: runId,
        attrs: { 'text.length': selection.length, 'text.max_length': COMMAND_TEXT_MAX_LENGTH },
      });
      if (stillCurrent())
        this.fail({
          message: 'selection exceeds rewrite contract',
          reason: 'command_failed',
          retryable: false,
          kind: 'invalid_request',
        });
      return;
    }
    const trimmedInstruction = instruction.trim();
    if (trimmedInstruction.length > COMMAND_INSTRUCTION_MAX_LENGTH) {
      // Intercepting the beginning will discard the ending corrections and supplements: Clearly fail, do not guess the execution.
      logger.event('warn', {
        eventName: 'rewrite.rejected.instruction_too_long',
        operationId: runId,
        attrs: {
          'instruction.length': trimmedInstruction.length,
          'instruction.max_length': COMMAND_INSTRUCTION_MAX_LENGTH,
        },
      });
      if (stillCurrent())
        this.fail({
          message: 'instruction exceeds rewrite contract',
          retryable: false,
          kind: 'command_instruction_unclear',
          action: 'fix_input',
        });
      return;
    }
    const token = await authStore.accessToken();
    if (!stillCurrent()) return;
    if (!token) {
      this.fail({
        message: 'no session for rewrite',
        retryable: false,
        kind: 'unauthorized',
        action: 'reauth',
      });
      return;
    }
    const abort = new AbortController();
    this.activeRewriteAbort?.abort();
    this.activeRewriteAbort = abort;
    // There is no default translation target for the desktop interface. The instruction simply states “Translate it”, but no language is specified. In such cases, the model will make a decision based on the selected language and the given instructions.
    // do not take any targets selected in other accounts as a backup.
    await this.initialContext;
    if (!stillCurrent()) return;
    const body: CommandRequestBody = {
      ...(this.commandContext ? { context: this.commandContext } : {}),
      requestId: randomUUID(),
      text: selection,
      semantics: 'writing',
      displayLocale: resolveInterfaceLocale(),
      instruction: trimmedInstruction,
      vocabulary: dictionaryStore.injection(),
    };
    const startedAt = performance.now();
    const result = await apiClient.command(token, body, abort.signal).finally(() => {
      if (this.activeRewriteAbort === abort) this.activeRewriteAbort = null;
    });
    // Abandon or switch to run: All results will be discarded (Late results cannot be revived beyond the end of the run).
    if (abort.signal.aborted || !stillCurrent()) return;
    if (!result.ok) {
      logger.log(
        'rewrite',
        `run=${runLabel(runId)} failed status=${String(result.status)} client_action=${result.action}`,
      );
      if (result.action === 'report_defect') reportApiDefect('rewrite.failed', result);
      this.fail({
        message: `rewrite failed: ${result.code ?? String(result.status)}`,
        retryable: result.action === 'retry_later' || result.action === 'network',
        kind: commandFailureKind(result),
        status: result.status,
        ...(result.transportFailure ? { transportFailure: result.transportFailure } : {}),
        ...(result.action === 'network' ? {} : { reason: 'command_failed' as const }),
        action: result.action,
      });
      return;
    }
    if (
      body.semantics === 'writing' &&
      ((result.data.delivery !== 'insert' && result.data.delivery !== 'replace') ||
        (!selection && result.data.delivery === 'replace'))
    ) {
      this.fail({
        message: 'incompatible writing delivery',
        retryable: false,
        kind: 'upstream_unavailable',
      });
      return;
    }
    this.commandDelivery = result.data.delivery;
    logger.log(
      'rewrite',
      `run=${runLabel(runId)} ok chars=${String(result.data.text.length)} took_ms=${String(performance.now() - startedAt)}`,
    );
    logger.event('info', {
      eventName: 'voice.run.completed',
      operationId: runId,
      traceContext: this.runTrace,
      durationMs: performance.now() - this.startedAt,
      attrs: {
        'voice.word_count': result.data.wordCount,
        'voice.output_chars': result.data.text.length,
        'voice.mode': 'command',
      },
    });
    this.finalReceivedAt = performance.now();
    // The result is organized upon reaching the local machine (feedback auditory confirmation): What the user sees is the host application.
    this.playFeedbackSound('refinement-complete');
    const edited: VoiceRunResult = {
      runId,
      serverRunId,
      transcript: instruction,
      refinedText: result.data.text,
      durationMs,
      detectedLanguage: null,
      wordCount: result.data.wordCount,
      purpose: 'dictation',
    };
    // Practice results are exclusive to this page: The practice selection can be replaced when writable, and the official results will be notified for delivery when read-only.
    if (this.practice.ownsRun(runId)) {
      this.completeOnboardingPractice(edited, selection);
      return;
    }
    void this.deliverResult(edited, selection, rawTranscript);
  }

  private async refreshQuotaAfterDelivery(): Promise<void> {
    const before = this.quotaBeforeRun;
    const ownerId = authStore.snapshot().user?.id;
    const guard = this.ownerGuard;
    try {
      await authStore.syncUser();
    } catch {
      return;
    }
    const current = authStore.snapshot();
    const after = current.quotaBackupEnabled ? current.quota : null;
    if (before && after && ownerId && guard?.valid())
      desktopNotifications.noteRealtimeQuotaAfterDelivery(before, after, ownerId);
  }

  /** Practice final state: The read-only target moves to the same backup delivery exit, with no changes to the original state; the remaining results are written back to the practice box by the guide window. */
  private completeOnboardingPractice(payload: VoiceRunResult, selection?: string): void {
    const mode = this.state.mode;
    const completion = this.practice.complete(
      payload,
      {
        mode,
        inputMode: this.inputMode,
        commandDelivery: this.commandDelivery,
        outputLanguage: this.runOutputLanguage,
        capturedSelection: this.selection,
        ownerGuard: this.ownerGuard,
      },
      selection,
    );
    if (!completion) return;

    if ('delivery' in completion) {
      const { delivery } = completion;
      void this.recordRunTerminal(
        deliveryTerminalName(delivery),
        payload.runId,
        mode,
        deliveryFailureReason(delivery),
      );
    } else {
      this.markDeliveryTime(payload.runId, completion.deliveredAt);
      void this.recordRunTerminal(
        'run_editable_inserted',
        payload.runId,
        mode,
        undefined,
        completion.pendingDelivery,
      );
    }

    this.practice.clearRun(payload.runId);
    this.resetVoiceState();
    windowManager.send('onboarding', 'onboarding:practice-result', completion.result);
    desktopNotifications.dismissFinishing();
    desktopNotifications.noteNetworkDemand(false);
    desktopNotifications.noteVoiceActivity(true);
    this.clearSession();
    this.runTrace = null;
  }

  /** Upon receipt of the final draft, deliver the current target immediately; if automatic writing fails, downgrade to clipboard. */
  private async deliverResult(
    payload: VoiceRunResult,
    selection?: string,
    // Oral: The ASR accumulated on this machine is stable. Command: The ASR version of the command spoken by the user, explicitly provided by the caller (if not specified, it is undefined).
    transcript: string | undefined = selection === undefined ? payload.transcript : undefined,
  ): Promise<void> {
    const mode = this.state.mode;
    const outcome: RunOutcome = {
      inputMode: mode === 'command' ? 'command' : this.inputMode,
      ...(payload.quality === 'raw_recovery' ? { rawRecovery: true } : {}),
      ...(this.commandDelivery ? { delivery: this.commandDelivery } : {}),
      runId: payload.runId,
      serverRunId: payload.serverRunId,
      text: payload.refinedText,
      durationMs: payload.durationMs,
      detectedLanguage: payload.detectedLanguage,
      wordCount: payload.wordCount ?? undefined,
      ...(selection !== undefined ? { selection, instruction: payload.transcript } : {}),
      ...(transcript !== undefined ? { transcript } : {}),
      // Delivery is asynchronous; the run may be completed or the next round may begin during this period. The context freezes with the outcome at the moment it is formed. Instructions are not included.
      ...(selection === undefined && mode !== 'command'
        ? this.historyContextFor(payload.runId)
        : {}),
    };
    if (this.suppressedRunId === payload.runId) {
      this.settleSuppressed(outcome);
      return;
    }
    const result = await this.deliver(outcome);
    // Esc: The capsule has been retrieved, or the next oral statement has begun: The previous delivery cannot be changed in the current presentation state.
    if (result.outcome === 'aborted' || this.state.runId !== payload.runId) return;
    desktopNotifications.noteNetworkDemand(false);
    void this.recordRunTerminal(
      deliveryTerminalName(result),
      payload.runId,
      mode,
      deliveryFailureReason(result),
    );
    void this.refreshQuotaAfterDelivery();
    // Write successfully with a brief success response then retract; downgrade to clipboard or
    // The completely failed paths already have their own persistent surfaces. Adding another checkmark will only cover the path that requires user intervention.
    if (result.outcome === 'inserted') {
      if (outcome.rawRecovery) desktopNotifications.showRawDelivered();
      else desktopNotifications.showInsertedDelivery();
      this.setState({ phase: 'succeeded', failureKind: null });
      this.resetLater(SUCCESS_LINGER_MS);
    } else {
      this.resetVoiceState();
    }
    desktopNotifications.dismissFinishing();
    desktopNotifications.noteVoiceActivity(true);
    this.runTrace = null;
  }

  /**
   * Aborted final state.
   *
   * Do not inject or copy—after a user performs a combination key action or presses Esc, they are mostly working on another application.
   * The key feature is the secondary damage. The text is recorded in `closed` format, and the empty transcription remains silent and ready for action.
   */
  private settleSuppressed(outcome: RunOutcome): void {
    const preserved = outcome.text.trim().length > 0;
    const historyId = preserved ? this.recordHistory(outcome, 'closed') : null;
    logger.log(
      'delivery',
      `run=${runLabel(outcome.runId)} outcome=aborted preserved=${String(preserved)}`,
    );
    logger.event('info', {
      eventName: 'voice.delivery.aborted',
      ...(outcome.runId ? { operationId: outcome.runId } : {}),
      traceContext: this.runTrace,
      decision: preserved ? 'kept-in-history' : 'empty',
    });
    this.resetVoiceState();
    desktopNotifications.dismissFinishing();
    desktopNotifications.noteVoiceActivity(true);
    this.clearSession();
    // Please include the line with the ID: "Delete" as a necessary action for this receipt, rather than requiring the user to go back to the history page.
    if (preserved) desktopNotifications.showRunKeptInHistory(historyId);
    this.suppressedRunId = null;
    this.runTrace = null;
  }

  reportPracticeDelivered(runId: string, blocked = false): void {
    this.practice.reportDelivered(runId, blocked);
  }

  private markDeliveryTime(
    runId: string | null,
    at: number | Promise<number | null> = performance.now(),
  ): void {
    if (this.deliveryTiming?.runId === runId) this.deliveryTiming.completedAt = at;
  }

  /** Only limited enumeration and values are uploaded; failure does not affect the main task, and it does not contain text or host identity. */
  private async recordRunTerminal(
    name: RunTerminalName,
    runId: string,
    mode: 'dictation' | 'command',
    reason?: ClientEventFailureReason,
    pendingDelivery?: Promise<DeliveryResult>,
  ): Promise<void> {
    const productMode = this.inputMode;
    const deliveryIntent = mode === 'command' ? this.commandDelivery : undefined;
    const timing = this.deliveryTiming?.runId === runId ? this.deliveryTiming : null;
    const finalTiming = this.finalTiming?.runId === runId ? this.finalTiming : null;
    const startKeyPressedAt = this.startKeyPressedAt;
    const fileAsrEnabled = this.asrDiagnostics.usedFileAsr(runId);
    const completedAt = timing?.completedAt ?? performance.now();
    const ownerGuard = this.ownerGuard;
    if (!ownerGuard?.valid()) return;
    const textAttempt = latestAttempt(runId, 'text');
    if (textAttempt?.row.readyMs !== undefined)
      textAttempt.end(name === 'run_cancelled' ? 'cancelled' : undefined);
    const metrics = this.asrDiagnostics.metrics;
    const frozen = this.asrDiagnostics.freeze();
    const trace = freezeSpeechTrace(runId);
    const rt = trace.speechTrace?.filter((a) => a.kind === 'realtime').at(-1);
    const file = trace.speechTrace?.filter((a) => a.kind === 'file_request').at(-1);
    if (rt?.provider) metrics.data.provider = rt.provider;
    if (rt?.readyMs != null) metrics.data.connectMs = rt.readyMs;
    if (rt?.processedMs != null) metrics.data.processedAudioMs = rt.processedMs;
    if (file?.provider) metrics.data.fileProvider = file.provider;
    if (frozen.realtimeAsrResult === 'incomplete')
      metrics.data.incompleteReason =
        metrics.data.trigger === 'backlog'
          ? 'backlog'
          : metrics.data.trigger === 'incomplete'
            ? 'known_gap'
            : 'coverage';
    metrics.data.winner = metrics.data.partial
      ? 'partial'
      : metrics.data.attempts?.some((a) => a.result === 'succeeded')
        ? 'file'
        : frozen.realtimeAsrResult === 'succeeded'
          ? 'realtime'
          : 'none';
    if (finalTiming?.stopSentAt != null)
      metrics.data.refinementStartMs = metrics.elapsed(finalTiming.stopSentAt);
    const asrDiagnostics = { ...frozen, ...trace, runDiagnostics: metrics.snapshot() };
    const audioDurationMs = recordingStore.audioDurationMs(runId);
    const delivery = pendingDelivery ? await pendingDelivery : null;
    if (delivery?.outcome === 'aborted') return;
    if (delivery) {
      name = deliveryTerminalName(delivery);
      reason = deliveryFailureReason(delivery);
    }
    const at = typeof completedAt === 'number' ? completedAt : await completedAt;
    const stopKeyToDeliveryMs =
      timing && at !== null
        ? Math.min(2147483647, Math.max(0, Math.round(at - timing.pressedAt)))
        : null;
    if (!ownerGuard.valid()) return;
    if (at !== null && asrDiagnostics.runDiagnostics)
      asrDiagnostics.runDiagnostics.terminalMs = metrics.elapsed(at);
    try {
      if (recordingStore.get(runId) && !recordingStore.isTransient(runId))
        recordingStore.update(runId, {
          diagnostics: { schemaVersion: 1, ...asrDiagnostics, stopKeyToDeliveryMs },
        });
    } catch {
      /* Diagnostic persistence never changes delivery. */
    }
    const platform = process.platform === 'win32' ? 'windows' : 'macos';
    const body = {
      // All closure paths reuse the run UUID; late callbacks cannot result in a second final state.
      eventId: runId,
      ...asrDiagnostics,
      startKeyPressedAt,
      fileAsrEnabled,
      audioDurationMs,
      name,
      mode,
      productMode,
      ...(deliveryIntent ? { deliveryIntent } : {}),
      platform,
      clientVersion: APP_VERSION,
      stopKeyToDeliveryMs,
      stopKeyToStopSentMs:
        timing && finalTiming?.stopSentAt != null
          ? boundedTimingMs(finalTiming.stopSentAt, timing.pressedAt, at)
          : null,
      stopKeyToAsrFinishedMs:
        timing && finalTiming?.asrFinishedAt != null
          ? boundedTimingMs(finalTiming.asrFinishedAt, timing.pressedAt, at)
          : null,
      asrFinishedToStopSentMs:
        finalTiming?.asrFinishedAt != null && finalTiming.stopSentAt != null
          ? elapsedTimingMs(finalTiming.stopSentAt, finalTiming.asrFinishedAt)
          : null,
      finalReceivedToDeliveryMs:
        mode !== 'command' && at !== null && finalTiming?.finalReceivedAt != null
          ? boundedTimingMs(at, finalTiming.finalReceivedAt, at)
          : null,
      stopSentToFinalReceivedMs:
        mode === 'command' ? null : (finalTiming?.stopSentToFinalReceivedMs ?? null),
      serverRunId: finalTiming?.serverRunId ?? this.latestServerRunId,
      ...(reason === undefined ? {} : { reason }),
    } as CreateClientEventBody;
    try {
      await clientEventOutbox.enqueue(body);
    } catch {
      logger.log('voice', '客户端终态事件持久化失败');
    }
  }

  private armRefineTimer(runId: string | null): void {
    if (!runId || this.refineTimer) return;
    const armedAt = performance.now();
    const start = this.deliveryTiming?.runId === runId ? this.deliveryTiming.pressedAt : armedAt;
    setTimeout(
      () => {
        if (
          !this.retryDecision &&
          !this.manualRun &&
          this.state.runId === runId &&
          this.state.confirmed &&
          this.state.phase === 'refining'
        ) {
          this.asrDiagnostics.metrics.data.slowNoticeMs = this.asrDiagnostics.metrics.elapsed();
          desktopNotifications.noteSpeechFallback(this.quotaBackupRun);
        }
      },
      Math.max(0, Math.ceil(start + SPEECH_FALLBACK.waitNoticeMs - armedAt)),
    );
    this.refineTimer = setTimeout(() => {
      this.refineTimer = null;
      if (this.state.runId !== runId || this.state.phase !== 'refining') return;
      const recovery = this.currentTextRecovery();
      logger.event('error', {
        eventName: 'voice.runtime.watchdog_expired',
        operationId: runId,
        traceContext: this.runTrace,
        durationMs: Math.max(0, performance.now() - armedAt),
        attrs: {
          'voice.timeout_ms': REFINE_WATCHDOG_TIMEOUT_MS,
          'voice.has_recovery': recovery !== null,
          'voice.stable_chars': recovery?.rawText.length ?? 0,
          'voice.mode': this.state.mode,
        },
      });
      this.refineTimeoutRunId = runId;
      this.reportFailure(
        runId,
        'audio renderer did not settle within its stage budgets',
        true,
        'internal_error',
      );
    }, REFINE_WATCHDOG_TIMEOUT_MS);
  }

  private clearRefineTimer(): void {
    if (this.refineTimer) clearTimeout(this.refineTimer);
    this.refineTimer = null;
  }

  /* -------------------------------- Delivery -------------------------------- */

  private cancelDelivery(cause: 'aborted' | 'voided'): RunOutcome | null {
    const attempt = this.activeDelivery;
    if (!attempt || attempt.outcome.runId !== this.state.runId) return null;
    attempt.cancelled = true;
    attempt.abortCause ??= cause;
    // Read-only pre-check can be delayed and discarded; issued native writes continue to occupy space, avoiding double-pasting concurrency.
    if (!attempt.injecting) this.activeDelivery = null;
    else nativeHelper.cancelInsertion();
    return attempt.outcome;
  }

  /**
   * Delivery: Paste the final draft into the initiating application.
   *
   * During generation, the application does not change the materials; attempt to restore the initiated application once before writing.
   * Secure input fields, invalid permissions, or inability to restore the original application will be handled through clipboard.
   * When both automatic writing and clipboard operations fail, record the failure history and provide a persistent notification.
   */
  private deliver(outcome: RunOutcome): Promise<DeliveryResult> {
    // Two target injections cannot occur concurrently: concurrent rejection is also a final state of delivery, which must be recorded (delivery access control).
    if (this.activeDelivery) {
      logger.event('warn', {
        eventName: 'voice.delivery.completed',
        decision: 'blocked',
        decisionReason: 'delivery-in-flight',
        attrs: {
          'voice.delivery_outcome': 'blocked',
          'voice.product_mode': outcome.inputMode ?? 'dictation',
          'voice.delivery_reason': 'delivery-in-flight',
        },
      });
      const historyId = this.recordHistory(outcome, 'failed');
      if (outcome.selection !== undefined)
        desktopNotifications.showCommandModeResultBlocked(outcome.text, historyId ?? undefined);
      else
        desktopNotifications.showDeliveryBlocked(
          outcome.text,
          historyId ?? undefined,
          ...(outcome.rawRecovery ? ([true] as const) : ([] as const)),
        );
      return Promise.resolve({
        outcome: 'blocked',
        reason: 'delivery-in-flight',
        ...(historyId ? { historyStored: true as const } : {}),
      });
    }
    const runId = outcome.runId;
    // Deliver only the frozen snapshot of this run: Asynchronous recovery after Esc clears the screen, and no remnants from the previous run can be borrowed.
    const deliverySession = this.session?.runId === outcome.runId ? this.session : null;
    const deliveryTrace = this.runTrace;
    const deliveryStartedAt = performance.now();
    const finalReceivedAt = this.finalReceivedAt;
    const attempt: DeliveryAttempt = {
      outcome,
      target: deliverySession?.target ?? null,
      initialSelectionEmpty: deliverySession?.initialSelectionEmpty === true,
      ...(outcome.delivery ? { commandContext: this.commandContext } : {}),
      trace: deliveryTrace,
      cancelled: false,
      abortCause: null,
      injecting: false,
    };
    this.activeDelivery = attempt;
    // Wait and recheck after each attempt; once a decision is made to exit, record the reason. The diagnosis and cancellation processes will see the same facts.
    const isCancelled = (): boolean => {
      attempt.abortCause ??= attempt.cancelled
        ? 'aborted'
        : this.state.runId !== outcome.runId
          ? 'superseded'
          : isTerminalRunPhase(this.state.phase)
            ? 'run-ended'
            : null;
      return attempt.abortCause !== null;
    };
    const operation = this.delivery.perform(attempt, isCancelled);
    const clear = (): void => {
      if (this.activeDelivery === attempt) this.activeDelivery = null;
      if (this.session === deliverySession) this.clearSession();
    };
    void operation.then(clear, clear);
    // The delivery state includes cancellation; late diagnostics are still part of this delivery, and the trace of the next run is not borrowed.
    void operation.then(
      (result) => {
        const completedAt = performance.now();
        const durationMs = finalReceivedAt
          ? completedAt - finalReceivedAt
          : completedAt - deliveryStartedAt;
        // For deliveries without an ending, it's also necessary to clarify who caused the exit: the first question in the silent word-elimination process.
        const reason = result.reason ?? (result.outcome === 'aborted' ? attempt.abortCause : null);
        logger.event(result.outcome === 'inserted' ? 'info' : 'warn', {
          eventName: 'voice.delivery.completed',
          ...(runId ? { operationId: runId } : {}),
          traceContext: deliveryTrace,
          durationMs,
          decision: result.outcome,
          ...(reason ? { decisionReason: reason } : {}),
          attrs: {
            'voice.delivery_outcome': result.outcome,
            'voice.product_mode': outcome.inputMode ?? 'dictation',
            ...(outcome.delivery ? { 'voice.command_delivery_kind': outcome.delivery } : {}),
            'voice.delivery_kind': 'direct',
            ...(reason ? { 'voice.delivery_reason': reason } : {}),
          },
        });
      },
      () => undefined,
    );
    void operation.then(
      (result) => {
        if (
          outcome.text.length === 0 ||
          result.outcome === 'inserted' ||
          result.outcome === 'aborted'
        )
          return;
        this.playFeedbackSound('attention-required');
      },
      () => undefined,
    );
    return operation;
  }

  private recordHistory(
    outcome: RunOutcome,
    status: HistoryEntry['status'],
    appName: string | null = this.session?.target?.appName ?? null,
  ): string | null {
    if (outcome.practiceId || this.practice.ownsRun(outcome.runId)) return null;
    return recordVoiceHistory(outcome, status, {
      diagnostics: { schemaVersion: 1, ...this.asrDiagnostics.snapshot() },
      appName,
      asrComplete:
        this.finalTiming?.runId === outcome.runId && this.finalTiming.asrFinishedAt !== null,
      ownerGuard: this.ownerGuard,
      traceContext: this.runTrace,
    });
  }
}

export const voiceRunController = new VoiceRunController();

function elapsedTimingMs(end: number, start: number): number {
  return Math.min(2147483647, Math.max(0, Math.round(end - start)));
}

function boundedTimingMs(end: number, start: number, completedAt: number | null): number | null {
  if (
    completedAt === null ||
    !Number.isFinite(end) ||
    !Number.isFinite(start) ||
    end < start ||
    end > completedAt
  )
    return null;
  return elapsedTimingMs(end, start);
}

function runLabel(runId: string | null): string {
  return runId?.slice(0, 8) ?? '-';
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The failure title only exists as a key.
 *
 * In the previous version, a `message` that was already rendered was handed over to the prompt center, resulting in the language of that sentence failing.
 * At that moment, it becomes fixed: even after the user switches the interface language, the bubble still contains half of the old language.
 * `message` Reserved for status and logs—what actually happened at that time, not sentences for people to read.
 */
function failureTitleKey(kind: VoiceFailureKind | undefined): MessageKey {
  switch (kind) {
    case 'no_speech_detected':
      return 'error.no_speech';
    case 'microphone_busy':
      return 'alert.mic_busy_title';
    case 'microphone_denied':
      return 'alert.microphone_title';
    case 'microphone_missing':
      return 'alert.microphone_missing_title';
    case 'capture_failed':
      return 'alert.capture_failed_title';
    case 'recording_failed':
      return 'alert.recording_failed_title';
    case 'connection_failed':
      return 'error.network';
    case 'quota_exhausted':
      return 'error.quota_exhausted';
    case 'unauthorized':
      return 'error.unauthorized';
    case 'rate_limited':
      return 'error.rate_limited';
    case 'dev_speech_not_configured':
      return 'error.dev_speech_not_configured';
    case 'upstream_unavailable':
    case 'internal_error':
      return 'error.unavailable';
    case 'command_instruction_unclear':
      // Instructions are ineffective, and service failures are handled separately: Repeating the instructions is useful, but retrying the service is ineffective.
      return 'error.command_instruction_unclear';
    case 'invalid_request':
      return 'error.invalid_request';
    default:
      // The reasons on the channel side are all here: for the user, they are the same thing—identifying that this loop did not complete.
      return 'error.speech_unavailable';
  }
}

/**
 * Failure of a single run: `kind` is a structured source (channel reason / HTTP code / local enumeration).
 * `action` This is a client-side action stipulated by the contract, and it only occurs when API failures such as ticket replacement occur.
 */
interface VoiceFailure {
  readonly message: string;
  readonly retryable?: boolean;
  readonly kind?: VoiceFailureKind;
  readonly action?: ApiFailureAction;
  /** More precise event context; never changes recovery, retries or user-facing copy. */
  readonly reason?: ClientEventFailureReason;
  readonly status?: number;
  readonly transportFailure?: 'timeout' | 'cancelled';
}

/**
 * Failure kind of a command request, shared across clients: a contract code keeps its own kind, a request that
 * never reached the server is a network problem, and a timeout or an unknown answer is a service failure.
 */
export function commandFailureKind(result: {
  readonly code?: string;
  readonly action: ApiFailureAction;
  readonly transportFailure?: 'timeout' | 'cancelled';
}): VoiceFailureKind {
  const parsed = API_ERROR_CODE_SCHEMA.safeParse(result.code);
  if (parsed.success) return parsed.data;
  if (result.action === 'network' && result.transportFailure !== 'timeout')
    return 'connection_failed';
  return 'upstream_unavailable';
}

/** If the error code for ticket exchange failure is within the closed enumeration, it is treated as a normal kind; otherwise, it is considered a connection layer failure. */
function ticketFailureKind(result: { readonly code?: string }): VoiceFailureKind {
  const parsed = API_ERROR_CODE_SCHEMA.safeParse(result.code);
  return parsed.success ? parsed.data : 'connection_failed';
}

/** Telemetry classification only recognizes structured kinds; failures without a kind are uniformly marked as "unavailable" and cannot be inferred from the text. */
function classifyVoiceFailure(kind: VoiceFailureKind | undefined): string {
  if (kind === 'audio_encoding_failed') return 'audio_encoding_failed';
  if (kind === 'no_speech_detected') return 'no_speech';
  if (kind === 'microphone_busy') return 'microphone_busy';
  if (kind === 'microphone_denied') return 'microphone_denied';
  if (kind === 'microphone_missing') return 'microphone_missing';
  if (kind === 'capture_failed' || kind === 'recording_failed') return 'capture_failed';
  if (kind === 'quota_exhausted') return 'quota_exhausted';
  if (kind === 'unauthorized') return 'unauthorized';
  return 'unavailable';
}
