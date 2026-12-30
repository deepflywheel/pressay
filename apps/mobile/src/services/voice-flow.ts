import { FileRequestError as UploadFailure } from './api-error';
import { speechTerminalTimeoutMs, unacceptedTranscript } from '@pressay/contracts';
import { encryptContext } from './encrypt-context';
import type { DictationContext, EncryptedContext, DisplayLocale } from '@pressay/contracts';
import {
  connectSpeechStreamWithGrant,
  SpeechError,
  type SpeechStream,
} from '@deepflywheel/speech/client';
import {
  TranscriptCoverage,
  transcriptMessage,
  VoiceRunLifetime,
  ProviderCooldown,
  createPcmSpeechStream,
  recoverTranscript,
  awaitPrimarySpeechReady,
} from '@pressay/speech-client';
import {
  AUDIO_FORMAT,
  resolveSpokenLanguages,
  SPEECH_FALLBACK,
  SPEECH_TICKET,
  SPEECH_FLOW_TICKET_TIMEOUT_MS,
  speechPendingAudioMs,
  speechFallbackDelayMs,
  speechRealtimeDeadlineMs,
  speechStopRoute,
  speechStreamLossAction,
  speechStreamLossLeavesGap,
  SPEECH_FLOW_AUDIO_FRAME_MS,
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS,
  SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS,
  SPEECH_FLOW_RECONNECT_BACKOFF_MS,
  SPEECH_FLOW_REFINE_TIMEOUT_MS,
  SPEECH_FLOW_SERVER_MESSAGE_SCHEMA,
  SPEECH_FLOW_URGENT_COUNTDOWN_MS,
  SPEECH_FLOW_WARNING_AT_MS,
  type AuthSession,
  type ClientAsrDiagnostics,
  type ClientEventFailureReason,
  type CreateSpeechRunResponse,
  type SpeechClientGrant,
  type SpeechProvider,
  type VocabularyTerm,
  type SpeechRunConfig,
  type SpeechFlowServerMessage,
  type RunPhase,
} from '@pressay/contracts';

import { mobileRuntime, createLiveAudioEncoding } from '../native/mobile-runtime';
import { decodePcmBase64 } from './audio-codec';
import { AudioPrebuffer } from './audio-prebuffer';
import {
  CLIENT_EVENT_ORIGIN,
  createVoiceRun,
  createFileVoiceRun,
  getMe,
  reportClientEvent,
  toWebSocketUrl,
} from './api-client';
import { ApiError } from './api-error';
import type { RecordingSession } from './file-recovery';
import { makeUuid } from './uuid';
import {
  AudioEncodingError,
  MicrophoneBusyError,
  NetworkUnavailableError,
  PressayChannelConnectionError,
  SERVICE_FAILURE_MESSAGE,
  VoiceRunCancelledError,
  normalizeServiceFailure,
  openBusinessSocket,
  speechFlowFailure,
} from './voice-channel';
import { voiceTicketWarmSlot } from './voice-ticket-warm-slot';
import {
  VoiceAsrDiagnostics,
  fileAsrFailureResult,
  realtimeConnectFailureResult,
  realtimeGrantFailureResult,
} from './voice-asr-diagnostics';
import { ticketStatsOf } from './ticket-stats';
import {
  emptyLiveView,
  frozenLiveText,
  unfrozenPartialText,
  withDraftSnapshot,
  withTranscript,
  type FrozenSentence,
  type LiveView,
} from './live-view';

const PCM_BYTES_PER_MS = (AUDIO_FORMAT.sampleRateHz * 2) / 1_000;
const PRE_READY_AUDIO_MAX_BYTES = SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS * PCM_BYTES_PER_MS;
const NETWORK_AUDIO_FRAME_BYTES = SPEECH_FLOW_AUDIO_FRAME_MS * PCM_BYTES_PER_MS;
const BOUNDARY_SILENCE = new Uint8Array(AUDIO_FORMAT.sampleRateHz * 2 * 0.2);
/** Maximum waiting time for in-transit sample events to arrive after the stop-drilling receipt; same value as the desktop sealing receipt. */
const CAPTURE_DRAIN_TIMEOUT_MS = 1_000;

type DirectProvider = SpeechProvider;
/** One of the Raw History items: The released stable final version with a timestamp. */
interface RawFinal {
  readonly text: string;
  readonly language?: string;
  readonly startMs?: number;
  readonly endMs?: number;
}
const cooldown = new ProviderCooldown<DirectProvider>(SPEECH_TICKET.providerCooldownMs);

export function resetProviderCooldownForTests(): void {
  cooldown.clear();
}

/** The remaining time is displayed only when the shared warning threshold is reached; it refreshes every second only when it enters the strong alert range. */
export function visibleRunRemainingMs(elapsedMs: number, phase: RunPhase): number | undefined {
  if (elapsedMs < SPEECH_FLOW_WARNING_AT_MS || phase !== 'sustained') {
    return undefined;
  }
  return Math.max(0, SPEECH_FLOW_MAX_RUN_MS - elapsedMs);
}

export function shouldEmitTimingTick(elapsedMs: number, warningIssued: boolean): boolean {
  if (elapsedMs < SPEECH_FLOW_WARNING_AT_MS) return false;
  return !warningIssued || SPEECH_FLOW_MAX_RUN_MS - elapsedMs <= SPEECH_FLOW_URGENT_COUNTDOWN_MS;
}

/**
 * The final cause is orthogonal to the six visible phases: both cancel/no-speech return to idle, and cannot be displayed on the seventh phase.
 */
export type VoiceRunOutcome = 'succeeded' | 'failed' | 'cancelled' | 'no-speech';

export interface VoiceRunSnapshot {
  serverRunId?: string | null;
  quotaBackup?: boolean;
  speechFallback?: boolean;
  /** Keyboard delivery may outlive the host's recognition/command pipeline. */
  deliveryWait?: { deadlineMs: number; quota: boolean };
  retryState?: 'ready' | 'running';
  phase: RunPhase;
  outcome: VoiceRunOutcome | null;
  committedText: string;
  liveText: string;
  partialText: string;
  sentences: FrozenSentence[];
  error: string | null;
  remainingMs?: number;
}

export interface SuccessfulVoiceRunResult {
  outcome: 'succeeded';
  runId: string;
  refinedText: string;
  detectedLanguage: string | null;
  wordCount: number;
  durationMs: number;
  sentences: FrozenSentence[];
  /** Terminate after being preempted by other applications: Deliver as usual, and the receipt note will be concluded orally here. */
  microphoneTruncated?: boolean;
  partialAsr?: boolean;
  /** Final version is a restoration of the original text (server-side organization is highly failed or explicit delivery on the local machine): Translation "run" is not written based on the host. */
  rawRecovery?: boolean;
  /**
   * Full transcription of the ASR output from this run. The entire segment is considered the full transcription when it is recognized as winning.
   * Otherwise, it is the already issued stable final version concatenated as is; if it cannot be obtained (e.g., due to offline fixtures), it is absent, and no empty string is used to replace it. It is only saved along with historical lines and sent along with feedback.
   */
  transcript?: string;
}

export interface EmptyVoiceRunResult {
  outcome: 'no-speech';
  runId: string;
  durationMs: number;
}

export type VoiceRunResult = SuccessfulVoiceRunResult | EmptyVoiceRunResult;

/** The 'run' operation only requires a session; the identity is associated with the account directory and is not passed along with the 'run'. */
interface AuthPair {
  session: AuthSession;
}

export interface VoiceRunOptions {
  offlineQaFixture: boolean;
  /** Click when there is no selection at that moment (storage request.json.mode); default to oral input. */
  mode?: 'dictation' | 'command';
  context?: DictationContext | EncryptedContext;
  encryptionPublicKey?: string;
  auth: AuthPair;
  preferredProviderId?: string;
  cooldownOwner?: string | null;
  spokenLanguages: string[];
  displayLocale: DisplayLocale;
  /** Injection dictionary: The form of a word and its misheard form are the same record, calculated once by `selectVocabularyInjection`, with the same implementation on both ends. */
  vocabulary: VocabularyTerm[];
  recording?: RecordingSession;
  fileRecoveryEnabled?: boolean;
  inPlaceRetry?: boolean;
  onSnapshot(snapshot: VoiceRunSnapshot): void;
}

export class VoiceRun {
  private readonly startedAt = Date.now();
  private outputLanguage: SpeechRunConfig['outputLanguage'] = 'auto';
  private pressaySocket: WebSocket | null = null;
  private speechStream: SpeechStream | null = null;
  private removeAudioListener: (() => void) | null = null;
  private removeAudioInterruptionListener: (() => void) | null = null;
  private readonly prebuffer = new AudioPrebuffer(PRE_READY_AUDIO_MAX_BYTES);
  private connectionsReady = false;
  private sentAnyAudio = false;
  /** When the mic is stolen, audio has already been sent: terminate the process instead of failing. */
  private truncatedByMicrophone = false;
  private sentLeadingBoundary = false;
  private currentProvider: DirectProvider | null = null;
  /** The run identity is issued by the endpoint that created the run, and is brought back with the ticket; channel messages are no longer carried repeatedly. */
  private currentRunId = '';
  private fallbackAttempted = false;
  private fileRecoveryRequired = false;
  private quotaBackup = false;
  private quotaContinuationTicket: string | undefined;
  private fileEpoch = 0;
  private retryState?: 'ready' | 'running';
  private cleanupAttempt: Promise<void> = Promise.resolve();

  private offerRetry(): boolean {
    if (this.retryState === 'ready') return true;
    if (
      !this.options.inPlaceRetry ||
      this.settled ||
      !this.canRecoverFile() ||
      this.asrWinner ||
      !this.captureSealed ||
      !this.capturedSamples ||
      this.fileEmpty ||
      this.localTranscript().trim()
    )
      return false;
    this.fileEpoch++;
    this.asr.metrics.data.retryOfferedMs = this.asr.metrics.elapsed();
    this.retryState = 'ready';
    this.slow = false;
    if (this.waitNotice) clearTimeout(this.waitNotice);
    if (this.automaticDeadline) clearTimeout(this.automaticDeadline);
    this.clearFallbackTimer();
    this.clearTerminalTimer();
    this.clearConnectTimer();
    this.closeConnections();
    if (this.filePending)
      this.cleanupAttempt = this.options.recording!.cancelRecovery().catch(() => undefined);
    this.filePending = false;
    this.emit('refining');
    return true;
  }

  async retryFile(): Promise<void> {
    if (this.retryState !== 'ready' || this.settled) return;
    this.retryState = 'running';
    this.emit('refining');
    await this.cleanupAttempt;
    if (this.settled) return;
    if (!(await this.options.recording?.prepareRetry().catch(() => false))) {
      if (!this.settled) this.fail(new Error(SERVICE_FAILURE_MESSAGE), false);
      return;
    }
    if (this.settled) return;
    this.fileRecoveryAttempted = false;
    this.fileRecoveryRequired = true;
    await this.recoverFile();
  }
  private fileRecoveryAttempted = false;
  private readonly fileRefineAbort = new AbortController();
  private asrFinalized = false;
  private audioEncodingFailed = false;
  private asrWinner: 'realtime' | 'file' | null = null;
  private processedAudioMs = 0;
  private capturedSamples = 0;
  private readonly coverage = new TranscriptCoverage(BOUNDARY_SILENCE.length / PCM_BYTES_PER_MS);
  private unsafeRealtime = false;
  private recordedSamples = 0;
  private stoppedAt: number | null = null;
  private deliveryDeadlineMs?: number;
  private filePending = false;
  private fileEmpty = false;
  private slow = false;
  private waitNotice: ReturnType<typeof setTimeout> | null = null;
  private automaticDeadline: ReturnType<typeof setTimeout> | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private fileFullText = '';
  private rawDeliveryStarted = false;
  private connectionGeneration = 0;
  /** All previously issued stable final versions have been transcribed in order, along with the original timestamps. The text channel is reproduced as it was originally transmitted, and the final state of the run is discarded with the instance. */
  private rawHistory: RawFinal[] = [];
  /** The text channel is ready and still open; partial discarding occurred during disconnection, and only final data was sent to the Raw History. */
  private channelReady = false;
  /** All final versions of real-time ASR have been delivered: `stop` pending or already released. */
  private transcriptEnded = false;
  /** The provider flow is disconnected after being ready and has not yet stopped: The disconnected frames remain in the standby queue, waiting for new flows. */
  private streamLost = false;
  /** A dropped stream took audio it may never have finalized: with file recovery allowed, the stop goes to the file. */
  private knownAudioGap = false;
  /** The audio bytes submitted by previous streams; the transcription timestamps of the new stream are offset accordingly, ensuring a continuous timeline for the server-side viewing. */
  private previousStreamsAudioBytes = 0;
  private reconnecting = false;
  private reconnectInFlight = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Post-stop continuation budget independent timing: When the ticket is held, the budget expires and still needs to be paid. */
  private reconnectDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
  private stopRequestedAt = 0;
  private segmentedFlow = false;
  private segmentedSnapshot:
    | Extract<SpeechFlowServerMessage, { type: 'draft_snapshot' }>
    | undefined;
  private segmentedRevision = 0;
  private didSendRecordingStopped = false;
  private segmentedPendingText = '';
  private segmentedTimedOut = false;
  private stopRequested = false;
  private stopStarted = false;
  private readonly lifetime = new VoiceRunLifetime();
  private settled = false;
  private prepared = false;
  private confirmed = false;
  private preparePromise: Promise<void> | null = null;
  private confirmPromise: Promise<void> | null = null;
  private captureStopped = false;
  // Capture stops before the native seal resolves. Only stop() may route the tail until then.
  private captureSealed = false;
  private captureDrain: { samples: number; settle: (drained: boolean) => void } | null = null;
  private pendingAudio = new Uint8Array(0);
  private capturedFrameCount = 0;
  private sentFrameCount = 0;
  private submittedAudioBytes = 0;
  private liveView: LiveView = emptyLiveView();
  private bestTranscript = '';
  private currentPhase: RunPhase = 'idle';
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private terminalTimer: ReturnType<typeof setTimeout> | null = null;
  private warningTimer: ReturnType<typeof setInterval> | null = null;
  private warningIssued = false;
  private resolveResult!: (result: VoiceRunResult) => void;
  private rejectResult!: (error: Error) => void;
  readonly result = new Promise<VoiceRunResult>((resolve, reject) => {
    this.resolveResult = resolve;
    this.rejectResult = reject;
  });

  /** Realtime / file ASR diagnostics for the run-terminal product event; frozen when the run settles. */
  private readonly asr = new VoiceAsrDiagnostics();
  /** A ticket that arrived after the file path took over: never connected, handed back to the warm slot at cleanup. */
  private lateTicket: CreateSpeechRunResponse | null = null;

  constructor(private readonly options: VoiceRunOptions) {
    void this.result.catch(() => undefined);
  }

  /**
   * Contract-validated ASR diagnostics of this run (`CLIENT_ASR_DIAGNOSTIC_FIELDS`), available once the run settled.
   * The host app hands them to whoever reports the run-terminal event (the iOS keyboard via the result metadata).
   */
  get asrDiagnostics(): ClientAsrDiagnostics | null {
    return this.asr.snapshot();
  }

  get recordingId(): string | undefined {
    return this.options.recording?.enabled ? this.options.recording.id : undefined;
  }

  async start(): Promise<void> {
    await this.prepare();
    await this.confirm();
  }

  async prepare(): Promise<void> {
    if (this.prepared || this.settled) return;
    if (!this.preparePromise) this.preparePromise = this.performPrepare();
    await this.preparePromise;
  }

  private async performPrepare(): Promise<void> {
    this.removeAudioListener = mobileRuntime.onAudioChunk((event) => {
      if (!this.settled && !this.captureStopped) this.appendAudio(decodePcmBase64(event.base64));
    });
    this.removeAudioInterruptionListener = mobileRuntime.onAudioCaptureInterrupted((event) => {
      if (event.reason === 'microphone_busy') this.handleMicrophonePreempted();
      else if (event.reason === 'user_stopped') void this.stop();
      else this.fail(new Error(SERVICE_FAILURE_MESSAGE), false);
    });
    try {
      await mobileRuntime.startAudioCapture();
      if (this.settled) return;
      this.prepared = true;
      this.emit('preparing');
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.fail(failure);
      throw failure;
    }
  }

  /**
   * `outputLanguage` If not empty, translate "run": The target is frozen at `T_confirm`.
   * The start configuration for the voice task is sent only after confirmation, so we can just record it here and let it proceed.
   */
  async confirm(
    confirmedAtTicks: string | null = null,
    outputLanguage: string | null = null,
  ): Promise<void> {
    if (this.confirmed || this.settled) return;
    if (!this.confirmPromise && outputLanguage) this.outputLanguage = outputLanguage;
    if (!this.confirmPromise)
      this.confirmPromise = this.performConfirm(confirmedAtTicks).catch((error) => {
        this.fail(normalizeServiceFailure(error), false);
        throw error;
      });
    await this.confirmPromise;
  }

  private async performConfirm(confirmedAtTicks: string | null): Promise<void> {
    await this.prepare();
    if (this.settled || this.confirmed) return;
    this.asr.reportRealtime('prepare');
    // The native audio capture boundary uses a separate monotonic clock to enforce the upper limit on recording duration; the JS timer must also be truly suspended when the mic is off.
    await this.options.recording?.begin(this.outputLanguage !== 'auto');
    if (this.settled) {
      await this.options.recording?.cancel();
      return;
    }
    await mobileRuntime.confirmAudioCapture(confirmedAtTicks);
    // Native confirmation may complete after cancellation has already released the run.
    if (this.settled) return;
    this.confirmed = true;
    this.emit('preparing');
    this.armConnectTimer();
    this.maxTimer = setTimeout(
      () => void this.stop(),
      Math.max(0, SPEECH_FLOW_MAX_RUN_MS - (Date.now() - this.startedAt)),
    );
    this.warningTimer = setInterval(() => {
      const elapsed = Date.now() - this.startedAt;
      if (
        shouldEmitTimingTick(elapsed, this.warningIssued) &&
        !this.stopRequested &&
        !this.settled
      ) {
        this.warningIssued = true;
        this.emit(this.currentPhase, this.bestTranscript);
      }
    }, 1_000);
    void this.connect().catch((error) => this.fail(normalizeServiceFailure(error)));
  }

  /** Segmentation is only used for oral narration and translation; instructions will be fully transcribed during this session and then executed via HTTP commands. */
  private supportsSegmentedFlow(): boolean {
    return this.options.mode !== 'command';
  }

  private async connect(avoidProvider?: DirectProvider): Promise<void> {
    if (this.settled) return;
    // The isolated fixture of the Simulator only verifies the native lifecycle and UI, and does not access production tickets.
    // WebSocket or third-party ASR. The gate must be located before the warm slot/cold loader to avoid issues.
    // Any ticket path remains unhandled due to test state remnants.
    if (this.options.offlineQaFixture) throw new Error(SERVICE_FAILURE_MESSAGE);
    const token = this.options.auth.session.accessToken;
    let ticket: Awaited<ReturnType<typeof createVoiceRun>>;
    const cooling = cooldown.current(this.options.cooldownOwner, this.options.preferredProviderId);
    this.asr.reportRealtime('grant');
    // Only a request this run sent itself measures the grant wait; a warm ticket or a joined prewarm does not.
    let own: unknown = null;
    const mine = <T>(pending: Promise<T>): Promise<T> =>
      pending.then(
        (value) => {
          own = value;
          return value;
        },
        (error: unknown) => {
          own = error;
          throw error;
        },
      );
    try {
      ticket =
        this.options.fileRecoveryEnabled || avoidProvider
          ? await mine(
              createVoiceRun(
                token,
                avoidProvider ?? cooling,
                false,
                this.quotaContinuationTicket,
                this.supportsSegmentedFlow(),
                Boolean(avoidProvider),
                this.options.preferredProviderId,
              ),
            )
          : await voiceTicketWarmSlot.claim(cooling, (provider) =>
              mine(
                createVoiceRun(
                  token,
                  provider,
                  false,
                  undefined,
                  false,
                  false,
                  this.options.preferredProviderId,
                ),
              ),
            );
      if (ticket === own) this.asr.reportGrantWait(ticketStatsOf(ticket));
    } catch (error) {
      if (error === own) this.asr.reportGrantWait(ticketStatsOf(error));
      // Record the grant failure the moment it happens, with its real reason (quota → rejected, no answer → timeout).
      if (!this.settled) this.asr.reportRealtime('grant', realtimeGrantFailureResult(error));
      if (
        !(error instanceof ApiError) ||
        error.action !== 'wait_quota' ||
        !this.options.recording?.enabled ||
        this.quotaContinuationTicket ||
        this.settled
      )
        throw error;
      if (!this.options.fileRecoveryEnabled) {
        const fresh = await getMe(token).catch(() => null);
        if (this.settled) return;
        if (!fresh?.speechFileCapabilities?.enabled) throw error;
        this.options.fileRecoveryEnabled = true;
      }
      this.quotaBackup = true;
      this.fileRecoveryRequired = true;
      this.clearConnectTimer();
      this.clearFallbackTimer();
      this.prebuffer.clear();
      if (this.captureSealed) void this.recoverFile();
      return;
    }
    if (this.settled) {
      voiceTicketWarmSlot.returnUnused(ticket);
      return;
    }
    // The file path already took over while the ticket was pending: a late ticket must not reopen realtime. Keep it
    // for the warm slot, which takes it back when the run ends (it refuses tickets while a run is active).
    if (this.asrWinner || this.fileRecoveryRequired) {
      this.lateTicket = ticket;
      return;
    }
    if (!ticket.providerGrant) {
      this.asr.reportRealtime('grant', 'error');
      throw new Error(SERVICE_FAILURE_MESSAGE);
    }
    this.asr.reportRealtime('connect');
    this.segmentedFlow = ticket.flow === 'segmented' && this.supportsSegmentedFlow();
    if (this.options.fileRecoveryEnabled) this.quotaContinuationTicket = ticket.ticket;
    if (avoidProvider === ticket.providerGrant.provider) throw new Error(SERVICE_FAILURE_MESSAGE);
    this.currentProvider = ticket.providerGrant.provider;
    this.asr.metrics.connect(this.currentProvider);
    this.currentRunId = ticket.runId;
    this.emit(this.currentPhase);
    try {
      const generation = ++this.connectionGeneration;
      const serverReady = this.openPressaySocket(
        ticket.channelPath,
        ticket.ticket,
        ticket.runId,
        generation,
      );
      const ready = this.openSpeechStream(ticket.providerGrant, generation);
      const speechReady = this.fallbackAttempted
        ? ready
        : awaitPrimarySpeechReady(
            ready,
            SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS - (Date.now() - this.startedAt),
            ticket.providerGrant.provider,
          );
      await Promise.all([serverReady, speechReady]);
      if (this.settled || generation !== this.connectionGeneration) return;
      this.clearConnectTimer();
      this.connectionsReady = true;
      this.asr.metrics.connected();
      this.asr.reportRealtime('stream');
      this.prebuffer.flush((chunk) => this.sendSpeechAudio(new Uint8Array(chunk)));
      if (this.settled) return;
      if (this.captureSealed) void this.finishSpeechAndStop();
      else this.emit(this.currentPhase);
    } catch (error) {
      if (this.settled || this.fileRecoveryRequired || this.asrWinner) return;
      // The business socket and recognizer open in parallel. Only provider failures affect future grants.
      const providerFailed =
        !(error instanceof PressayChannelConnectionError) &&
        !(error instanceof AudioEncodingError) &&
        !(error instanceof ApiError) &&
        !this.audioEncodingFailed;
      if (providerFailed && !this.sentAnyAudio && !this.fallbackAttempted && this.currentProvider) {
        this.noteProviderFailure();
        this.fallbackAttempted = true;
        this.emit(this.currentPhase);
        const failedProvider = this.currentProvider;
        this.closeConnections();
        await this.connect(failedProvider);
        return;
      }
      if (providerFailed) this.noteProviderFailure();
      this.asr.reportRealtime('connect', realtimeConnectFailureResult(error));
      throw error;
    }
  }

  private openPressaySocket(
    path: string,
    ticket: string,
    runId: string,
    generation: number,
    replay = false,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = openBusinessSocket(toWebSocketUrl(path, ticket));
      this.pressaySocket = socket;
      this.channelReady = false;
      this.didSendRecordingStopped = false;
      this.segmentedRevision = 0;
      let ready = false;
      // Only recognize this current socket: late closure, errors, and messages of old connections shall not be applied to subsequent new connections.
      const current = () =>
        !this.settled && generation === this.connectionGeneration && this.pressaySocket === socket;
      socket.onopen = () => {
        if (!current()) return;
        // The "run" identity has been incorporated into the path (issued by the server), while "start" only declares the configuration. The protocol does not include a version number.
        socket.send(
          JSON.stringify({
            type: 'start',
            config: {
              ...this.config(),
              ...(this.segmentedFlow
                ? {
                    flow: 'segmented',
                    ...(replay && this.segmentedSnapshot
                      ? {
                          resume: {
                            acceptedRawChars: this.segmentedSnapshot.acceptedRawChars,
                            formattedText: this.segmentedSnapshot.formattedText,
                          },
                        }
                      : {}),
                  }
                : {}),
            },
          }),
        );
      };
      socket.onmessage = (event) => {
        if (!current()) return;
        const message = this.parseServerMessage(String(event.data));
        if (!message) return;
        if (message.type === 'ready') {
          this.currentRunId = runId;
          ready = true;
          // Replay and marking are completed in the same frame: The subsequent final will be directly forwarded without crossing the replay.
          this.channelReady = true;
          this.sendRecordingStopped();
          if (replay) this.replayRawHistory(socket);
          resolve();
        } else if (message.type === 'error' && message.reason === 'no_speech_detected') {
          this.settleNoSpeech();
          resolve();
        } else if (message.type === 'error' && message.reason !== 'no_speech_detected' && !ready) {
          reject(speechFlowFailure(message.reason));
        } else {
          this.handleServerMessage(message, runId);
        }
      };
      socket.onerror = () => {
        if (!current()) return;
        if (!ready) reject(new NetworkUnavailableError());
        else this.loseChannel();
      };
      socket.onclose = () => {
        if (!current()) return;
        if (this.settled) return;
        if (!ready) reject(new NetworkUnavailableError());
        else this.loseChannel();
      };
    });
  }

  /**
   * The subsequent new run starts from scratch: Playback the Raw History in the original order (partial history is not replayed).
   * The snapshot revision of the new run is re-counted from 1, and the local snapshot view is cleared accordingly.
   */
  private replayRawHistory(socket: WebSocket): void {
    this.liveView = emptyLiveView();
    const accepted = this.segmentedFlow ? (this.segmentedSnapshot?.acceptedRawChars ?? 0) : 0;
    for (const final of unacceptedTranscript(this.rawHistory, accepted))
      socket.send(JSON.stringify({ type: 'transcript_final', ...final }));
  }

  private openSpeechStream(grant: SpeechClientGrant, generation: number): Promise<void> {
    let ready = false;
    this.processedAudioMs = 0;
    // Only recognize the current stream: Events delayed by the old stream after the commutation switch must not affect the new stream; connection levels are calculated separately.
    let speech: SpeechStream | null = null;
    const current = () => generation === this.connectionGeneration && this.speechStream === speech;
    // The stream connection fails before receiving the first identification or progress message from the provider, with a maximum of one report.
    // The boundary is not the first frame: The cache audio is sent out when the stream starts. Rejection of credentials, exhaustion of quotas, and full concurrency often occur later than the first frame. Encoding failures are not connection failures.
    let providerResponded = false;
    let connectFailureReported = false;
    const noteConnectFailure = (error: unknown): void => {
      if (connectFailureReported || providerResponded || this.settled) return;
      if (error instanceof SpeechError && error.code === 'audio_encoding_failed') return;
      connectFailureReported = true;
      this.reportSpeechConnectFailure(grant.provider, error);
    };
    try {
      speech = createPcmSpeechStream(
        {
          grant,
          sampleRateHz: 16_000,
          languageHints: resolveSpokenLanguages(this.options.spokenLanguages),
          languageHintsStrict: false,
          // ASR only processes word forms: misheard forms are the input forms that need to be corrected. Feeding the recognizer is equivalent to asking it to write down the mistakes.
          context: { terms: this.options.vocabulary.map((term) => term.word) },
          handlers: {
            onAudioProgress: (event) => {
              providerResponded = true;
              if (current()) this.processedAudioMs = event.processedAudioMs;
            },
            onPartial: (event) => {
              providerResponded = true;
              if (!current()) return;
              this.asr.metrics.response();
              this.sendTranscript(
                transcriptMessage('transcript_partial', this.shiftTimeline(event)),
              );
            },
            onFinal: (event) => {
              providerResponded = true;
              if (!current()) return;
              this.asr.metrics.response();
              this.sendTranscript(transcriptMessage('transcript_final', this.shiftTimeline(event)));
            },
            onError: (error) => {
              if (!current()) return;
              if (error instanceof SpeechError && error.code === 'audio_encoding_failed')
                this.audioEncodingFailed = true;
              noteConnectFailure(error);
              if (ready) this.onStreamFailure();
            },
            onEnd: (summary) => {
              if (!current()) return;
              // finish() owns the segmented deadline decision after this synchronous callback.
              if (
                summary.reason === 'finalized' ||
                (summary.reason === 'finish_timeout' && this.segmentedFlow)
              ) {
                if (!this.stopStarted || summary.audioBytes !== this.submittedAudioBytes) {
                  this.rejectIncomplete();
                }
                return;
              }
              if (ready && summary.reason !== 'aborted') this.onStreamFailure();
            },
          },
        },
        connectSpeechStreamWithGrant,
        () => createLiveAudioEncoding().create(),
      );
    } catch (error) {
      // The grant was rejected during local verification (expired, endpoint does not match the declared provider). The same issue occurred this time, as the connection failed.
      noteConnectFailure(error);
      throw error;
    }
    this.speechStream = speech;
    return speech.ready.then(
      () => {
        ready = true;
      },
      (error) => {
        // When aborting (canceling, resending, truncating, ending), the stream is no longer the current stream, and no feedback is provided.
        if (current()) noteConnectFailure(error);
        if (error instanceof SpeechError && error.code === 'audio_encoding_failed') {
          this.audioEncodingFailed = true;
          throw new AudioEncodingError();
        }
        throw error;
      },
    );
  }

  private sendTranscript(
    message:
      | { type: 'asr_started' }
      | ({ type: 'transcript_partial' | 'transcript_final' } & RawFinal),
  ): void {
    if (message.type !== 'asr_started')
      this.coverage.transcript(
        message.type === 'transcript_final',
        message.text,
        message.endMs,
        message.startMs,
      );
    if (this.segmentedFlow && message.type === 'transcript_partial') {
      this.segmentedPendingText = message.text;
      return;
    }
    if (message.type === 'transcript_final') {
      this.segmentedPendingText = '';
      const { type: _type, ...final } = message;
      this.rawHistory.push(final);
      if (this.segmentedFlow)
        this.bestTranscript = this.rawHistory.map((item) => item.text).join('');
    }
    // final has been placed in the queue for continuation; the temporary segment at the end is saved independently on this machine.
    if (!this.channelReady || this.pressaySocket?.readyState !== WebSocket.OPEN) return;
    try {
      this.pressaySocket.send(JSON.stringify(message));
    } catch {
      this.loseChannel();
    }
  }

  /** The timestamp of the new stream starts from 0. By adding the duration of the audio submitted by previous streams, the pause segmentation on the server ensures that the continuation is not mistaken for a reverse flow. */
  private shiftTimeline<T extends { readonly startMs?: number; readonly endMs?: number }>(
    payload: T,
  ): T {
    if (this.previousStreamsAudioBytes === 0) return payload;
    const offsetMs = Math.round(this.previousStreamsAudioBytes / PCM_BYTES_PER_MS);
    return {
      ...payload,
      ...(payload.startMs !== undefined ? { startMs: payload.startMs + offsetMs } : {}),
      ...(payload.endMs !== undefined ? { endMs: payload.endMs + offsetMs } : {}),
    };
  }

  private parseServerMessage(raw: string) {
    try {
      const parsed = SPEECH_FLOW_SERVER_MESSAGE_SCHEMA.safeParse(JSON.parse(raw));
      if (!parsed.success) throw new Error('protocol_mismatch');
      return parsed.data;
    } catch {
      this.fail(new Error(SERVICE_FAILURE_MESSAGE));
      return null;
    }
  }

  private handleServerMessage(message: SpeechFlowServerMessage, runId: string): void {
    if (this.settled) return;
    if (message.type === 'transcript') {
      this.bestTranscript = message.committedText || this.bestTranscript;
      this.liveView = withTranscript(this.liveView, message.committedText, message.pendingText);
      this.emit(this.stopRequested ? 'refining' : 'sustained', message.committedText);
      return;
    }
    if (message.type === 'draft_snapshot') {
      if (this.segmentedFlow && message.revision > this.segmentedRevision) {
        this.segmentedSnapshot = message;
        this.segmentedRevision = message.revision;
      }
      if (this.segmentedFlow) return;
      this.liveView = withDraftSnapshot(this.liveView, message);
      this.emit(this.stopRequested ? 'refining' : 'sustained', this.liveView.committedRaw);
      return;
    }
    if (message.type === 'refining') {
      this.emit('refining');
      return;
    }
    if (message.type === 'error') {
      if (message.reason === 'no_speech_detected') {
        this.settleNoSpeech();
        return;
      }
      // The retryable error only terminates the connection, not the oral narration: ticket replacement.
      if (message.retryable && this.asrWinner !== 'file') {
        this.loseChannel();
        return;
      }
      this.fail(speechFlowFailure(message.reason));
      return;
    }
    if (message.type === 'refined') {
      this.asr.metrics.data.refinementEndMs = this.asr.metrics.elapsed();
      if ((this.knownAudioGap || this.unsafeRealtime) && this.asrWinner !== 'file') {
        this.rejectIncomplete();
        return;
      }
      const claim = this.lifetime.claim(
        { runId: this.currentRunId, confirmed: this.confirmed },
        runId,
      );
      if (claim !== 'accepted') return;
      const transcript = this.rawTranscript();
      const result: SuccessfulVoiceRunResult = {
        outcome: 'succeeded',
        runId: this.currentRunId || this.options.recording?.id || '',
        refinedText: message.refinedText,
        detectedLanguage: message.detectedLanguage,
        wordCount: message.wordCount,
        durationMs: Date.now() - this.startedAt,
        ...(this.segmentedTimedOut ? { partialAsr: true } : {}),
        ...(this.truncatedByMicrophone ? { microphoneTruncated: true } : {}),
        ...(message.quality === 'raw_recovery' ? { rawRecovery: true } : {}),
        ...(transcript ? { transcript } : {}),
        // Final state only has one text version: refinedText in raw_recovery is the original transcription itself.
        // No second raw to fill in.
        sentences:
          this.liveView.sentences.length > 0
            ? [...this.liveView.sentences]
            : [
                {
                  index: 0,
                  rawText: message.refinedText,
                  liveText: message.refinedText,
                  polished: message.quality !== 'raw_recovery',
                },
              ],
      };
      void this.options.recording?.finish().catch(() => undefined);
      this.settled = true;
      this.emit('succeeded', message.refinedText, null, 'succeeded');
      this.cleanup();
      this.resolveResult(result);
    }
  }

  async stop(): Promise<void> {
    if (this.settled || this.stopRequested) return;
    this.stoppedAt ??= performance.now();
    this.deliveryDeadlineMs ??= Date.now() + SPEECH_FALLBACK.waitNoticeMs;
    this.asr.metrics.stopAt(this.stoppedAt);
    if (this.confirmPromise) {
      try {
        await this.confirmPromise;
      } catch {
        return;
      }
    }
    if (!this.confirmed) {
      await this.cancel();
      return;
    }
    this.stopRequested = true;
    const elapsed = performance.now() - this.stoppedAt;
    this.waitNotice = setTimeout(
      () => {
        if (this.settled) return;
        this.slow = true;
        this.asr.metrics.data.slowNoticeMs = this.asr.metrics.elapsed();
        this.emit('refining', this.bestTranscript);
      },
      Math.max(0, SPEECH_FALLBACK.waitNoticeMs - elapsed),
    );
    this.automaticDeadline = setTimeout(
      () => {
        if (this.settled || this.asrWinner) return;
        this.asr.failRealtime('timeout');
        if (!this.finishPartial() && !this.offerRetry())
          this.fail(new Error(SERVICE_FAILURE_MESSAGE), false);
      },
      Math.max(0, SPEECH_FALLBACK.automaticAsrMs - elapsed),
    );
    this.stopRequestedAt = Date.now();
    this.sendRecordingStopped();
    // After stopping, only the fixed budget remains to be waited for; currently, the continuation has started, and time starts counting from now on.
    this.armReconnectDeadline();
    try {
      // After the natural stop of mining, the last blocks within the authorized range may still be in the event queue. Wait until the number of receipts is complete, and then seal them.
      // Otherwise, the short spoken final sound cannot be recognized in real time.
      if (!(await this.drainCapture(await mobileRuntime.stopAudioCapture())))
        throw new Error('capture drain timeout');
    } catch {
      // The audio capture was taken by the system during the mic grab termination. The stop capturing fails, but does not affect the completion of the sent content.
      if (!this.truncatedByMicrophone) {
        // The native sample count was not confirmed. No complete file can be sealed for recovery.
        this.fail(new Error(SERVICE_FAILURE_MESSAGE), false);
        return;
      }
    }
    if (this.settled) return;
    this.captureStopped = true;
    try {
      const sealed = await this.options.recording?.seal();
      this.recordedSamples = sealed?.sampleCount ?? this.capturedSamples;
      if (sealed?.state === 'incomplete') {
        this.fail(new Error(SERVICE_FAILURE_MESSAGE), false);
        return;
      }
    } catch {
      this.fail(new Error(SERVICE_FAILURE_MESSAGE), false);
      return;
    }
    if (this.settled) return;
    this.captureSealed = true;
    if (
      speechStopRoute({
        fileRecoveryRequired: this.fileRecoveryRequired,
        knownAudioGap: this.knownAudioGap,
        canRecoverFile: this.canRecoverFile(),
      }) === 'recover_file'
    ) {
      if (this.fileRecoveryRequired) {
        void this.recoverFile();
        return;
      }
      // The reconnected stream kept the preview going, but the dropped one lost audio: the file has it all.
      this.asr.failRealtime('incomplete');
      this.fail(new Error(SERVICE_FAILURE_MESSAGE));
      return;
    }
    if (this.knownAudioGap) {
      this.unsafeRealtime = true;
      this.asr.failRealtime('incomplete');
      this.fail(new Error(SERVICE_FAILURE_MESSAGE), false);
      return;
    }
    this.flushAudioTail();
    this.armFallbackTimer();
    this.emit('refining');
    if (this.connectionsReady) void this.finishSpeechAndStop();
  }

  private async finishSpeechAndStop(): Promise<void> {
    if (this.stopStarted || this.settled || !this.speechStream) return;
    if (
      this.prebuffer.size !== 0 ||
      this.pendingAudio.byteLength !== 0 ||
      this.capturedFrameCount !== this.sentFrameCount
    ) {
      this.fail(new Error(SERVICE_FAILURE_MESSAGE));
      return;
    }
    this.stopStarted = true;
    this.asr.reportRealtime('finish');
    if (
      this.canRecoverFile() &&
      this.speechStream.supportsAudioProgress &&
      speechPendingAudioMs({
        submittedSamples: this.capturedSamples,
        processedAudioMs: this.processedAudioMs,
        leadingSilenceSamples: this.sentLeadingBoundary ? BOUNDARY_SILENCE.byteLength / 2 : 0,
        sampleRateHz: AUDIO_FORMAT.sampleRateHz,
      }) >=
        SPEECH_FALLBACK.maxPendingChunks * SPEECH_FALLBACK.chunkMs
    ) {
      // The provider is too far behind to finish within the realtime deadline: the file path takes over.
      this.asr.reportRealtime('finish', 'timeout');
      this.fail(new Error(SERVICE_FAILURE_MESSAGE));
      return;
    }
    const generation = this.connectionGeneration;
    const stream = this.speechStream;
    if (!stream.sendAudio(BOUNDARY_SILENCE)) {
      this.fail(new Error(SERVICE_FAILURE_MESSAGE));
      return;
    }
    this.submittedAudioBytes += BOUNDARY_SILENCE.byteLength;
    let result: Awaited<ReturnType<SpeechStream['finish']>>;
    try {
      const remaining = Math.max(
        0,
        Math.ceil(
          speechRealtimeDeadlineMs(this.durationMs()) - (performance.now() - this.stoppedAt!),
        ),
      );
      this.asr.metrics.finish(remaining);
      if (remaining) this.asr.beginFinish();
      result = remaining ? await stream.finish(remaining) : 'timeout';
    } catch {
      this.asr.reportFinish('error');
      result = 'closed';
    }
    this.asr.metrics.data.finishEndMs = this.asr.metrics.elapsed();
    this.asr.reportFinish(result);
    if (
      generation !== this.connectionGeneration ||
      this.settled ||
      this.asrWinner ||
      this.speechStream !== stream
    )
      return;
    const reason =
      result === 'finalized'
        ? this.coverage.rejectionReason(false, this.segmentedPendingText)
        : null;
    if (reason) {
      this.asr.metrics.data.coverageReason = reason;
      Object.assign(
        this.asr.metrics.data,
        this.coverage.gapEvidence,
        reason === 'pending_preview' ? this.coverage.previewEvidence : {},
      );
      this.rejectIncomplete();
      return;
    }
    if (result === 'finalized' && !this.hasStableText() && this.filePending) {
      this.asr.reportRealtime('finish', 'empty');
      this.fileRecoveryRequired = true;
      this.closeConnections();
      return;
    }
    if (result !== 'finalized') {
      this.asr.reportRealtime('finish', result === 'timeout' ? 'timeout' : 'error');
      // The provider flow failure after termination and the completion timeout will not continue, and will be directly terminated.
      this.noteProviderFailure();
      this.truncate();
      return;
    }
    this.asr.reportRealtime('finish', this.hasStableText() ? 'succeeded' : 'empty');
    this.endTranscript();
    // While the text channel is being continued, the final state request is sent after replaying the Raw History.
    this.sendStop();
  }

  /** Real-time ASR has fully delivered the final version: claimed real-time victory, and now only `stop` needs to be sent to the text channel. */
  private endTranscript(): void {
    this.transcriptEnded = true;
    this.asrWinner = 'realtime';
    this.clearFallbackTimer();
    if (this.fileRecoveryAttempted) {
      this.asr.cancelFile();
      void this.options.recording?.cancelRecovery().catch(() => undefined);
    }
  }

  /** Each text connection is waiting for the final draft: the new connection after continuation will be recalculated. */
  private sendRecordingStopped(): void {
    if (
      !this.segmentedFlow ||
      !this.stopRequested ||
      this.didSendRecordingStopped ||
      !this.channelReady ||
      this.pressaySocket?.readyState !== WebSocket.OPEN
    )
      return;
    try {
      this.pressaySocket.send(JSON.stringify({ type: 'recording_stopped' }));
      this.didSendRecordingStopped = true;
    } catch {
      this.loseChannel();
    }
  }

  private sendStop(): void {
    this.sendRecordingStopped();
    if (this.settled || !this.channelReady || this.pressaySocket?.readyState !== WebSocket.OPEN)
      return;
    this.asr.metrics.data.refinementStartMs = this.asr.metrics.elapsed();
    this.asrFinalized = true;
    try {
      this.pressaySocket.send(
        JSON.stringify({
          type: 'stop',
          ...(this.segmentedFlow
            ? this.segmentedTimedOut
              ? { completion: 'deadline', pendingText: this.segmentedPendingText.slice(0, 20_000) }
              : { completion: 'finalized' }
            : {}),
        }),
      );
    } catch {
      this.loseChannel();
      return;
    }
    this.clearTerminalTimer();
    // After the segment narration and translation timeouts, the existing organized draft on the local machine will be used to preserve the original text, consistent with the desktop version.
    this.terminalTimer = setTimeout(() => {
      if (this.hasLocalSegmentedTranscript()) void this.deliverLocalTranscript();
      else this.fail(new Error(SERVICE_FAILURE_MESSAGE));
    }, speechTerminalTimeoutMs(this.segmentedFlow));
  }

  private clearTerminalTimer(): void {
    if (this.terminalTimer) clearTimeout(this.terminalTimer);
    this.terminalTimer = null;
  }

  /**
   * The text channel was disconnected after being ready: the oral narration did not end.
   *
   * Audio continues to be sent to the provider. The local Raw History is complete. After establishing a new connection with the new ticket, it can be replayed as it was before to continue the process.
   * The server does not maintain a cross-connection state; it continues to be a regular run for it. The file recovery from the successfully organized channel is not continued.
   */
  private loseChannel(): void {
    if (this.settled) return;
    if (this.asrWinner === 'file') {
      this.fail(new NetworkUnavailableError());
      return;
    }
    const socket = this.pressaySocket;
    this.pressaySocket = null;
    this.channelReady = false;
    this.clearTerminalTimer();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    this.startReconnect();
  }

  /**
   * The ready provider stream failed (contracts `speechStreamLossAction`): while listening it is always reconnected,
   * even when file recovery is allowed, so the live preview resumes; the file stays the safety net for the gap. After
   * the stop there is nothing left to preview: the file takes over, or what was recognised is delivered.
   */
  private onStreamFailure(): void {
    if (this.settled) return;
    if (this.audioEncodingFailed) {
      this.fail(new Error(SERVICE_FAILURE_MESSAGE));
      return;
    }
    this.noteProviderFailure();
    switch (
      speechStreamLossAction({ stopped: this.stopRequested, canRecoverFile: this.canRecoverFile() })
    ) {
      case 'recover_file':
        this.fail(new Error(SERVICE_FAILURE_MESSAGE));
        return;
      case 'truncate':
        this.asr.failRealtime();
        this.truncate();
        return;
      case 'reconnect':
        this.loseStream();
        return;
    }
  }

  /**
   * The provider flow is disconnected after being ready and has not yet stopped: the disconnected flow will not be reconnected, and the sent audio will not be replayed.
   * The frames collected after disconnection remain in the same bounded buffer queue. After switching tickets and starting a new flow, the boundaries are filled first before emptying.
   */
  private loseStream(): void {
    if (this.streamLost) return;
    this.streamLost = true;
    this.knownAudioGap ||= speechStreamLossLeavesGap({
      submittedBytes: this.submittedAudioBytes,
      leadingBoundaryBytes: BOUNDARY_SILENCE.byteLength,
    });
    const stream = this.speechStream;
    this.speechStream = null;
    stream?.abort();
    this.connectionsReady = false;
    this.previousStreamsAudioBytes += this.submittedAudioBytes;
    this.submittedAudioBytes = 0;
    this.sentLeadingBoundary = false;
    this.processedAudioMs = 0;
    this.startReconnect();
  }

  private hasStableText(): boolean {
    return this.rawHistory.some((final) => final.text.trim().length > 0);
  }

  private truncate(): void {
    if (this.settled || this.transcriptEnded) return;
    this.rejectIncomplete();
  }

  /** The text channel and provider flow share the same continuation loop: a ticket carries both channel tickets and new grants. */
  private startReconnect(): void {
    if (!this.reconnecting) {
      this.reconnecting = true;
      this.reconnectAttempt = 0;
    }
    this.armReconnectDeadline();
    if (!this.reconnectInFlight) this.scheduleReconnect();
  }

  private armReconnectDeadline(): void {
    if (!this.stopRequested || !this.reconnecting || this.reconnectDeadlineTimer) return;
    this.reconnectDeadlineTimer = setTimeout(
      () => {
        this.reconnectDeadlineTimer = null;
        if (this.settled || !this.reconnecting) return;
        this.giveUpReconnect();
      },
      Math.max(0, this.reconnectBudgetRemainingMs()),
    );
  }

  /** No upper limit on the number of recordings; after stopping, only a fixed budget is expected. */
  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    if (this.settled || !this.reconnecting) return;
    const remaining = this.reconnectBudgetRemainingMs();
    if (remaining <= 0) {
      this.giveUpReconnect();
      return;
    }
    const backoff =
      SPEECH_FLOW_RECONNECT_BACKOFF_MS[
        Math.min(this.reconnectAttempt, SPEECH_FLOW_RECONNECT_BACKOFF_MS.length - 1)
      ]!;
    this.reconnectTimer = setTimeout(
      () => {
        this.reconnectTimer = null;
        void this.reconnect();
      },
      Math.min(backoff, remaining),
    );
  }

  private reconnectBudgetRemainingMs(): number {
    if (!this.stopRequested) return Number.POSITIVE_INFINITY;
    return this.stopRequestedAt + SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS - Date.now();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private stopReconnecting(): void {
    this.reconnecting = false;
    this.clearReconnectTimer();
    if (this.reconnectDeadlineTimer) clearTimeout(this.reconnectDeadlineTimer);
    this.reconnectDeadlineTimer = null;
  }

  /**
   * After the stop, the remaining budget is exhausted: the text channel is still being truncated (the server has processed the received portion).
   * When the text channel is also unavailable, and ASR is not completed with eligibility for file recovery, the entire file is handed over to segment-based recognition. Otherwise, the original text is delivered locally.
   */
  private giveUpReconnect(): void {
    this.stopReconnecting();
    if (this.settled) return;
    if (this.channelReady) {
      this.truncate();
      return;
    }
    if (this.canRecoverFile() && !this.transcriptEnded) {
      this.fail(new NetworkUnavailableError());
      return;
    }
    void this.deliverLocalTranscript();
  }

  private localTranscript(): string {
    const stable = this.rawHistory.map((final) => final.text).join('');
    const snapshot =
      this.segmentedFlow && this.outputLanguage === 'auto' ? this.segmentedSnapshot : undefined;
    return recoverTranscript(stable, this.segmentedFlow ? this.segmentedPendingText : '', snapshot);
  }

  private finishPartial(): boolean {
    if (
      this.settled ||
      this.asrWinner ||
      !this.captureSealed ||
      this.options.mode === 'command' ||
      !this.localTranscript().trim()
    )
      return false;
    this.asr.metrics.data.partial = true;
    this.segmentedTimedOut = true;
    this.unsafeRealtime = false;
    this.knownAudioGap = false;
    this.endTranscript();
    const stream = this.speechStream;
    this.speechStream = null;
    stream?.abort();
    if (this.segmentedFlow && this.channelReady) this.sendStop();
    else void this.deliverLocalTranscript();
    return true;
  }

  private rejectIncomplete(): void {
    this.asr.metrics.data.incompleteReason = this.knownAudioGap ? 'known_gap' : 'coverage';
    this.unsafeRealtime = true;
    this.asr.failRealtime('incomplete');
    if (!this.canRecoverFile() && this.finishPartial()) return;
    this.fail(new Error(SERVICE_FAILURE_MESSAGE));
  }

  private hasLocalSegmentedTranscript(): boolean {
    if (this.unsafeRealtime || this.asrWinner !== 'realtime') return false;
    return (
      this.segmentedFlow &&
      this.options.mode !== 'command' &&
      Boolean(this.localTranscript().trim())
    );
  }

  private deliverLocalTranscript(): Promise<void> {
    if (this.asrWinner !== 'realtime' || this.knownAudioGap) {
      this.rejectIncomplete();
      return Promise.resolve();
    }
    return this.deliverRaw(
      this.localTranscript(),
      [...this.rawHistory].reverse().find((final) => final.language)?.language ?? null,
    );
  }

  private async reconnect(): Promise<void> {
    if (this.settled || !this.reconnecting || this.reconnectInFlight) return;
    if (this.reconnectBudgetRemainingMs() <= 0) {
      this.giveUpReconnect();
      return;
    }
    this.reconnectInFlight = true;
    this.reconnectAttempt += 1;
    const generation = this.connectionGeneration;
    const stale = () =>
      this.settled || !this.reconnecting || generation !== this.connectionGeneration;
    // Business rejection (authentication, quota, non-retryable errors) will not continue, and the corresponding failure response will be applied on the spot.
    const retryOrFail = (error: unknown) => {
      if (stale()) return;
      const failure = normalizeServiceFailure(error);
      if (
        failure instanceof NetworkUnavailableError ||
        (failure instanceof ApiError && failure.action === 'retry_later')
      )
        this.scheduleReconnect();
      else this.fail(failure, false);
    };
    try {
      let ticket: Awaited<ReturnType<typeof createVoiceRun>>;
      try {
        // Cold issuance: Does not pick up or occupy the preheated slot; avoids the recently failed provider when the provider flow is interrupted.
        ticket = await createVoiceRun(
          this.options.auth.session.accessToken,
          this.streamLost ? this.lastFailedProvider : undefined,
          false,
          this.quotaContinuationTicket,
          false,
          false,
          this.options.preferredProviderId,
        );
      } catch (error) {
        if (stale()) return;
        // A lost continuation response cannot be replayed by another instance. Abandon the
        // ticket and use the separately authorized file path, never retry a denied grant.
        if (
          this.quotaContinuationTicket &&
          error instanceof ApiError &&
          error.status === 403 &&
          error.action === 'give_up' &&
          this.canRecoverFile() &&
          !this.asrWinner
        ) {
          this.stopReconnecting();
          this.fail(new NetworkUnavailableError());
          return;
        }
        retryOrFail(error);
        return;
      }
      if (stale()) return;
      if (this.options.fileRecoveryEnabled) this.quotaContinuationTicket = ticket.ticket;
      if (this.streamLost) {
        if (!ticket.providerGrant) {
          this.scheduleReconnect();
          return;
        }
        // Start a new stream: Audio is real-time, with a frame being updated every 20ms; the text channel can wait.
        const provider = ticket.providerGrant.provider;
        try {
          await this.openSpeechStream(ticket.providerGrant, generation);
        } catch {
          if (stale()) return;
          this.currentProvider = provider;
          this.noteProviderFailure();
          this.scheduleReconnect();
          return;
        }
        if (stale()) return;
        // Possible truncation during the new flow (queue overflow): Only the text channel will remain to handle.
        if (this.streamLost) {
          this.currentProvider = provider;
          this.streamLost = false;
          this.connectionsReady = true;
          this.prebuffer.flush((chunk) => this.sendSpeechAudio(new Uint8Array(chunk)));
          if (stale()) return;
        }
      }
      if (!this.channelReady) {
        try {
          await this.openPressaySocket(
            ticket.channelPath,
            ticket.ticket,
            ticket.runId,
            generation,
            true,
          );
        } catch (error) {
          retryOrFail(error);
          return;
        }
        if (stale()) return;
        this.currentRunId = ticket.runId;
      }
      this.stopReconnecting();
      if (this.transcriptEnded) this.sendStop();
      else if (this.captureSealed && this.connectionsReady) void this.finishSpeechAndStop();
      else this.emit(this.currentPhase);
    } finally {
      this.reconnectInFlight = false;
    }
  }

  async cancel(): Promise<void> {
    if (this.settled) return;
    this.settled = true;
    this.fileRefineAbort.abort();
    if (this.pressaySocket?.readyState === WebSocket.OPEN) {
      try {
        this.pressaySocket.send(JSON.stringify({ type: 'cancel' }));
      } catch {
        // The channel can close between the state check and send. Local teardown still owns the run.
      }
    }
    await mobileRuntime.stopAudioCapture().catch(() => undefined);
    await this.options.recording?.cancel().catch(() => undefined);
    this.emit('idle', '', null, 'cancelled');
    this.cleanup();
    this.rejectResult(new VoiceRunCancelledError());
  }

  /** All samples already issued by the native system have been received via events; if the timeout occurs, the input is considered incomplete and cannot be treated as a complete input. */
  private drainCapture(emittedSamples: number): Promise<boolean> {
    if (this.settled || !(emittedSamples > this.capturedSamples)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle(false), CAPTURE_DRAIN_TIMEOUT_MS);
      const settle = (drained: boolean): void => {
        clearTimeout(timer);
        this.captureDrain = null;
        resolve(drained);
      };
      this.captureDrain = { samples: emittedSamples, settle };
    });
  }

  private appendAudio(chunkBuffer: ArrayBuffer): void {
    const chunk = new Uint8Array(chunkBuffer);
    this.coverage.audio(chunk);
    this.capturedSamples += chunk.byteLength / 2;
    if (this.captureDrain && this.capturedSamples >= this.captureDrain.samples)
      this.captureDrain.settle(true);
    // T_speak selects the first compliant PCM, rather than the connected ready state or the return value from startRecording().
    if (
      this.confirmed &&
      !this.stopRequested &&
      this.currentPhase === 'preparing' &&
      chunk.byteLength > 0
    ) {
      this.emit('sustained');
    }
    const merged = new Uint8Array(this.pendingAudio.byteLength + chunk.byteLength);
    merged.set(this.pendingAudio);
    merged.set(chunk, this.pendingAudio.byteLength);
    let offset = 0;
    while (!this.settled && merged.byteLength - offset >= NETWORK_AUDIO_FRAME_BYTES) {
      this.sendAudioFrame(merged.slice(offset, offset + NETWORK_AUDIO_FRAME_BYTES));
      offset += NETWORK_AUDIO_FRAME_BYTES;
    }
    this.pendingAudio = this.settled ? new Uint8Array(0) : merged.slice(offset);
  }

  private flushAudioTail(): void {
    if (this.pendingAudio.byteLength === 0) return;
    const frame = new Uint8Array(NETWORK_AUDIO_FRAME_BYTES);
    frame.set(this.pendingAudio);
    this.pendingAudio = new Uint8Array(0);
    this.sendAudioFrame(frame);
  }

  private sendAudioFrame(frame: Uint8Array<ArrayBuffer>): void {
    if (this.settled || this.fileRecoveryRequired) return;
    this.capturedFrameCount += 1;
    if (this.connectionsReady && this.speechStream) {
      this.sendSpeechAudio(frame);
      return;
    }
    try {
      this.prebuffer.append(frame.buffer);
    } catch {
      // A full queue means a gap that the replacement stream cannot fill.
      if (this.streamLost) this.truncate();
      else this.fail(new Error(SERVICE_FAILURE_MESSAGE));
    }
  }

  private sendSpeechAudio(frame: Uint8Array): boolean {
    if (!this.speechStream) return false;
    if (!this.sentLeadingBoundary) {
      if (!this.speechStream.sendAudio(BOUNDARY_SILENCE)) {
        this.fail(new Error(SERVICE_FAILURE_MESSAGE));
        return false;
      }
      this.sentLeadingBoundary = true;
      this.submittedAudioBytes += BOUNDARY_SILENCE.byteLength;
    }
    if (!this.speechStream.sendAudio(frame)) {
      this.fail(new Error(SERVICE_FAILURE_MESSAGE));
      return false;
    }
    if (!this.sentAnyAudio) {
      this.sentAnyAudio = true;
      this.sendTranscript({ type: 'asr_started' });
      if (this.settled) return false;
    }
    this.sentFrameCount += 1;
    this.submittedAudioBytes += frame.byteLength;
    return true;
  }

  private config(): SpeechRunConfig {
    const captured = this.options.mode === 'command' ? undefined : this.options.context;
    const encryptedContext =
      captured &&
      ('_encrypted' in captured
        ? captured
        : encryptContext(captured, this.options.encryptionPublicKey));
    return {
      mode: this.options.mode ?? 'dictation',
      // Oral pipeline: The result of the "run" command refers to the command itself, without any output language.
      outputLanguage: this.options.mode === 'command' ? 'auto' : this.outputLanguage,
      displayLocale: this.options.displayLocale,
      spokenLanguages: resolveSpokenLanguages(this.options.spokenLanguages),
      // Mobile side does not generate learning signals, but consumes the misheard waveforms maintained by the user; writing an empty array equals
      // Ensure that this end never receives a misheard form, and no errors will be reported.
      vocabulary: this.options.vocabulary,
      ...(encryptedContext ? { context: encryptedContext } : {}),
    };
  }

  private fail(error: Error, allowFile = true): void {
    if (this.settled) return;
    // The realtime branch ends here with an error at the step it reached, unless a result was already recorded
    // (grant/connect failure with its real reason, timeout, superseded by the file path, ...).
    this.asr.failRealtime();
    if (
      error instanceof AudioEncodingError ||
      (error instanceof SpeechError && error.code === 'audio_encoding_failed')
    )
      this.audioEncodingFailed = true;
    if (
      allowFile &&
      this.fileFullText &&
      this.options.mode !== 'command' &&
      !this.rawDeliveryStarted &&
      (!(error instanceof ApiError) || error.action !== 'reauth')
    ) {
      void this.deliverRawFile();
      return;
    }
    if (
      allowFile &&
      this.canRecoverFile() &&
      !this.asrWinner &&
      !(error instanceof MicrophoneBusyError) &&
      (!(error instanceof ApiError) || error.action === 'retry_later')
    ) {
      this.fileRecoveryRequired = true;
      this.clearFallbackTimer();
      this.closeConnections();
      this.clearConnectTimer();
      this.prebuffer.clear();
      this.pendingAudio = new Uint8Array(0);
      if (!this.captureSealed || this.filePending) return;
      if (!this.fileRecoveryAttempted) {
        void this.recoverFile();
        return;
      }
      if (this.hasLocalSegmentedTranscript()) {
        void this.deliverLocalTranscript();
        return;
      }
      if (this.finishPartial()) return;
      if (this.offerRetry()) return;
      if (this.fileEmpty) {
        this.settleNoSpeech();
        return;
      }
    }

    this.settled = true;
    this.captureStopped = true;
    // Error-prone structured code/action handed over to consumers; Snapshots are only sent locally for stable content, avoiding server-side issues.
    // The message flashes briefly in the React state, then is replaced by the catch branch.
    const snapshotError =
      error instanceof NetworkUnavailableError || error instanceof MicrophoneBusyError
        ? error.message
        : SERVICE_FAILURE_MESSAGE;
    this.emit('failed', '', snapshotError, 'failed');
    void mobileRuntime
      .stopAudioCapture()
      .then(() => this.options.recording?.seal(false))
      .catch(() => undefined)
      .finally(() => {
        void this.options.recording?.abort().catch(() => undefined);
      });
    this.cleanup();
    this.rejectResult(
      this.audioEncodingFailed && (!(error instanceof ApiError) || error.action === 'retry_later')
        ? new AudioEncodingError()
        : error,
    );
  }

  private realtimeWon(): boolean {
    return this.asrWinner === 'realtime';
  }

  private canRecoverFile(): boolean {
    return Boolean(
      this.options.fileRecoveryEnabled && this.options.recording?.enabled && this.confirmed,
    );
  }

  private durationMs(): number {
    return (this.recordedSamples * 1000) / AUDIO_FORMAT.sampleRateHz;
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.fallbackTimer = null;
  }

  private armFallbackTimer(): void {
    if (!this.canRecoverFile() || this.asrWinner || this.fileRecoveryAttempted) return;
    this.clearFallbackTimer();
    this.fallbackTimer = setTimeout(
      () => {
        this.fallbackTimer = null;
        if (!this.settled && !this.asrWinner) void this.recoverFile(true);
      },
      Math.max(0, speechFallbackDelayMs(this.durationMs()) - (performance.now() - this.stoppedAt!)),
    );
  }

  private async recoverFile(racing = false): Promise<void> {
    const recording = this.options.recording;
    if (!recording || this.fileRecoveryAttempted || this.settled || this.asrWinner) return;
    const epoch = ++this.fileEpoch;
    this.fileRecoveryAttempted = true;
    this.filePending = true;
    this.clearFallbackTimer();
    if (!racing) {
      this.asr.supersedeRealtime();
      this.closeConnections();
    }
    this.emit('refining');
    this.asr.metrics.begin(
      this.retryState === 'running',
      this.quotaBackup
        ? 'quota'
        : racing
          ? 'race'
          : this.unsafeRealtime
            ? 'incomplete'
            : 'unavailable',
    );
    this.asr.beginFile();
    try {
      let recovered: Awaited<ReturnType<RecordingSession['recover']>>;
      try {
        await recording.seal();
        if (this.settled || epoch !== this.fileEpoch) return;
        recovered = await recording.recover(
          true,
          (step) => this.asr.reportFile(step),
          this.retryState === 'running',
        );
        if (epoch !== this.fileEpoch) return;
      } catch (error) {
        if (epoch !== this.fileEpoch) return;
        if (error instanceof UploadFailure)
          this.asr.metrics.transport(error.category ?? 'unknown', error.httpStatus);
        if (!this.settled && !this.asrWinner)
          this.asr.reportFile(
            this.asr.fileStep,
            fileAsrFailureResult(error, this.asr.fileStep, this.recordedSamples),
          );
        throw error;
      }
      if (this.settled || this.asrWinner) return;
      this.filePending = false;
      if (recovered.noSpeech) {
        this.fileEmpty = true;
        this.asr.reportFile(this.asr.fileStep, 'empty');
        // Completed blank candidates are still settled; it can still be successfully executed in a real-time branch without being terminated prematurely.
        void recording.recover().catch(() => undefined);
        if (this.fileRecoveryRequired || !this.speechStream) {
          if (this.finishPartial()) return;
          // The file path settles the run: a realtime ticket still pending is a grant timeout.
          this.asr.supersedeRealtime();
          if (this.hasLocalSegmentedTranscript()) {
            await this.deliverLocalTranscript();
          } else this.settleNoSpeech();
        }
        return;
      }
      const text = recovered.recoveredText;
      if (!recovered.taskId || !text?.trim()) {
        this.asr.reportFile(this.asr.fileStep, 'error');
        throw new Error(SERVICE_FAILURE_MESSAGE);
      }
      this.asr.reportFile(this.asr.fileStep, 'succeeded');
      // A realtime ticket still pending is a grant timeout; a realtime branch already underway is superseded.
      this.asr.supersedeRealtime();
      const realtime = this.rawTranscript();
      if (realtime)
        this.asr.metrics.data.recoveryMatched =
          realtime.replace(/\s/gu, '') === text.replace(/\s/gu, '');
      this.asrWinner = 'file';
      this.segmentedFlow = false;
      this.closeConnections();
      this.clearConnectTimer();
      this.fileFullText = text;
      this.terminalTimer = setTimeout(
        () => this.fail(new Error(SERVICE_FAILURE_MESSAGE), false),
        SPEECH_FALLBACK.fileGrantTimeoutMs +
          SPEECH_FLOW_TICKET_TIMEOUT_MS +
          SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS +
          SPEECH_FLOW_REFINE_TIMEOUT_MS,
      );
      this.liveView = emptyLiveView();
      this.bestTranscript = '';
      await recording.recover();
      if (this.settled) return;
      this.asr.metrics.data.refinementStartMs = this.asr.metrics.elapsed();
      const ticket = await createFileVoiceRun(
        this.options.auth.session.accessToken,
        `${recording.id}-text`,
        recovered.taskId,
        text,
        this.options.mode === 'command' ? undefined : this.config(),
        this.fileRefineAbort.signal,
      );
      if (this.settled) return;
      this.currentRunId = ticket.runId;
      if (ticket.fileResult) {
        this.asrFinalized = true;
        this.handleServerMessage(ticket.fileResult, ticket.runId);
        return;
      }
      const generation = ++this.connectionGeneration;
      await this.openPressaySocket(ticket.channelPath, ticket.ticket, ticket.runId, generation);
      if (this.settled || generation !== this.connectionGeneration) return;
      this.asrFinalized = true;
      this.pressaySocket?.send(JSON.stringify({ type: 'stop' }));
    } catch (error) {
      this.filePending = false;
      if (this.settled || this.realtimeWon()) return;
      if (
        !this.asrWinner &&
        !this.fileRecoveryRequired &&
        this.speechStream &&
        (!(error instanceof ApiError) || error.action !== 'reauth')
      )
        return;
      if (
        !this.settled &&
        this.fileFullText &&
        this.options.mode !== 'command' &&
        (!(error instanceof ApiError) || error.action !== 'reauth')
      )
        await this.deliverRawFile();
      else if (
        this.hasLocalSegmentedTranscript() &&
        (!(error instanceof ApiError) || error.action === 'retry_later')
      )
        await this.deliverLocalTranscript();
      else if (
        (error instanceof ApiError && error.action !== 'retry_later') ||
        (!this.finishPartial() && !this.offerRetry())
      )
        this.fail(normalizeServiceFailure(error), false);
    }
  }

  /**
   * The full original transcription of the ASR for this run, only using data already present in the run memory: The entire file is considered a successful recognition when it is identified.
   * Otherwise, it is the stable final raw history concatenated as is (the same concatenation as the native delivery). Null if no original text is available.
   */
  private rawTranscript(): string | null {
    const text =
      this.asrWinner === 'file'
        ? this.fileFullText
        : this.rawHistory.map((final) => final.text).join('');
    return text.trim() ? text : null;
  }

  private deliverRawFile(): Promise<void> {
    return this.deliverRaw(this.fileFullText, null);
  }

  /**
   * This machine delivers the full text of the `raw_recovery` explicitly, or the Raw History concatenated when the budget runs out.
   *. Same semantics as `raw_recovery` after a hard failure in server-side organization;
   * Failure occurs when there is no deliverable text or instruction pattern.
   */
  private async deliverRaw(text: string, detectedLanguage: string | null): Promise<void> {
    if (this.settled || this.rawDeliveryStarted) return;
    if (!text.trim() || this.options.mode === 'command') {
      this.fail(new NetworkUnavailableError(), false);
      return;
    }
    this.rawDeliveryStarted = true;
    this.closeConnections();
    // Final draft: The existing organized snapshot no longer corresponds to it.
    this.liveView = emptyLiveView();
    try {
      const runId = this.currentRunId;
      const wordCount = await mobileRuntime.countWords(text);
      if (this.settled) return;
      // Local history can use recording identity; serverRunId only retains the identity actually issued by the server.
      this.handleServerMessage(
        {
          type: 'refined',
          refinedText: text,
          quality: 'raw_recovery',
          detectedLanguage,
          wordCount,
        },
        runId,
      );
    } catch (error) {
      this.fail(normalizeServiceFailure(error), false);
    }
  }

  private lastFailedProvider: DirectProvider | undefined;

  private noteProviderFailure(): void {
    if (!this.currentProvider) return;
    this.lastFailedProvider = this.currentProvider;
    if ((this.options.preferredProviderId ?? 'auto') === 'auto')
      cooldown.remember(this.options.cooldownOwner, this.currentProvider);
  }

  /**
   * Real-time connection failure report: Try as much as possible, no queuing. Sends next time and absorbs all failures (including 401).
   * No alternative issuance, continuation, or run closure are allowed; each attempt (including starting a new flow) generates a unique key, and the issuance is successful without retraction.
   */
  private reportSpeechConnectFailure(speechProvider: DirectProvider, error: unknown): void {
    const { accessToken } = this.options.auth.session;
    void Promise.resolve()
      .then(() =>
        reportClientEvent(accessToken, {
          eventId: makeUuid(),
          name: 'speech_connect_failed',
          ...CLIENT_EVENT_ORIGIN,
          speechProvider,
          reason: speechConnectFailureReason(error),
        }),
      )
      .catch(() => undefined);
  }

  /**
   * Other applications have taken over the mic or the recording was muted by the system: Stop the recording immediately; The already transmitted speech will be truncated.
   * Regularly organized and delivered (speech session recovery "cut-off", same logic as Typeless), not sending a single sentence is the final state of "microphone occupied".
   */
  private handleMicrophonePreempted(): void {
    if (this.settled || this.stopRequested) return;
    if (this.confirmed && this.sentAnyAudio) {
      this.truncatedByMicrophone = true;
      void this.stop();
      return;
    }
    this.fail(new MicrophoneBusyError());
  }

  private settleNoSpeech(): void {
    if (this.settled) return;
    if (this.unsafeRealtime && !this.asrWinner) {
      this.fail(new Error(SERVICE_FAILURE_MESSAGE), false);
      return;
    }
    // After the mic was cut off, no word was recognized: it was stated that "the microphone was occupied," not that the user did not speak.
    if (this.truncatedByMicrophone) {
      this.fail(new MicrophoneBusyError());
      return;
    }
    // The realtime pipeline itself concluded there was no speech.
    const step = this.asr.realtimeStep;
    if (this.asrWinner !== 'file' && (step === 'stream' || step === 'finish'))
      this.asr.reportRealtime(step, 'empty');
    this.settled = true;
    this.captureStopped = true;
    void mobileRuntime
      .stopAudioCapture()
      .then(() => this.options.recording?.finish(true))
      .catch(() => undefined);
    this.emit('idle', '', null, 'no-speech');
    this.cleanup();
    this.resolveResult({
      outcome: 'no-speech',
      runId: this.currentRunId,
      durationMs: Date.now() - this.startedAt,
    });
  }

  private emit(
    phase: RunPhase,
    committedText = '',
    error: string | null = null,
    outcome: VoiceRunOutcome | null = null,
  ): void {
    this.currentPhase = phase;
    const remainingMs = visibleRunRemainingMs(Date.now() - this.startedAt, phase);
    this.options.onSnapshot({
      serverRunId: this.currentRunId || null,
      ...(this.retryState && !outcome ? { retryState: this.retryState } : {}),
      ...(this.deliveryDeadlineMs !== undefined &&
      !this.retryState &&
      (!outcome || outcome === 'succeeded')
        ? { deliveryWait: { deadlineMs: this.deliveryDeadlineMs, quota: this.quotaBackup } }
        : {}),
      ...(this.slow && !outcome
        ? { speechFallback: true, ...(this.quotaBackup ? { quotaBackup: true } : {}) }
        : {}),
      phase,
      outcome,
      committedText,
      liveText: frozenLiveText(this.liveView),
      partialText: unfrozenPartialText(this.liveView),
      sentences: this.liveView.sentences,
      error,
      ...(remainingMs === undefined ? {} : { remainingMs }),
    });
  }

  private armConnectTimer(): void {
    this.clearConnectTimer();
    this.connectTimer = setTimeout(
      () => {
        // Realtime did not get ready in time (ticket or connection still pending).
        this.asr.failRealtime('timeout');
        this.fail(new Error(SERVICE_FAILURE_MESSAGE));
      },
      Math.max(0, SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS - (Date.now() - this.startedAt)),
    );
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  /** Disconnecting two connections will end the continuity: After the file is restored or the original text is delivered, late ticket changes cannot be recreated in the real-time branch. */
  private closeConnections(): void {
    // A finish request still waiting is withdrawn with the stream.
    this.asr.reportFinish('cancelled');
    this.stopReconnecting();
    this.connectionGeneration += 1;
    this.connectionsReady = false;
    this.channelReady = false;
    this.speechStream?.abort();
    this.speechStream = null;
    releasePressaySocket(this.pressaySocket);
    this.pressaySocket = null;
  }

  private cleanup(): void {
    this.lifetime.release(() => this.releaseResources());
  }

  private releaseResources(): void {
    this.fileRefineAbort.abort();
    if (this.waitNotice) clearTimeout(this.waitNotice);
    if (this.automaticDeadline) clearTimeout(this.automaticDeadline);
    // The run settled: whatever realtime / finish / file step is still pending ends as cancelled.
    const metrics = this.asr.metrics;
    metrics.data.winner = metrics.data.partial ? 'partial' : (this.asrWinner ?? 'none');
    metrics.data.submittedAudioMs = Math.round(
      (this.submittedAudioBytes * 500) / AUDIO_FORMAT.sampleRateHz,
    );
    if (this.processedAudioMs > 0) {
      metrics.data.processedAudioMs = Math.round(this.processedAudioMs);
      metrics.data.pendingAudioMs = Math.max(
        0,
        metrics.data.submittedAudioMs - metrics.data.processedAudioMs,
      );
    }
    const frozen = this.asr.freeze();
    if (frozen)
      void this.options.recording
        ?.saveDiagnostics?.({ schemaVersion: 1, ...frozen })
        .catch(() => undefined);
    this.clearFallbackTimer();
    this.captureDrain?.settle(true);
    if (this.filePending) void this.options.recording?.cancelRecovery().catch(() => undefined);
    delete this.options.context;
    voiceTicketWarmSlot.resumeAfterRun(this.lateTicket);
    this.lateTicket = null;
    this.connectionsReady = false;
    this.prebuffer.clear();
    this.pendingAudio = new Uint8Array(0);
    this.removeAudioListener?.();
    this.removeAudioListener = null;
    this.removeAudioInterruptionListener?.();
    this.removeAudioInterruptionListener = null;
    if (this.maxTimer) clearTimeout(this.maxTimer);
    if (this.warningTimer) clearInterval(this.warningTimer);
    this.maxTimer = null;
    this.warningTimer = null;
    this.clearConnectTimer();
    this.clearTerminalTimer();
    this.closeConnections();
    void mobileRuntime.finishAudioCapture().catch(() => undefined);
  }
}

/**
 * The reason for the connection failure is only determined from the structured error codes of the Speech Package. If it cannot be determined, it is reported as unknown. No text description is provided.
 * Mobile JS has no online status signal, so `network_unavailable` is not reported: when truly offline, this signal cannot be sent at all.
 */
function speechConnectFailureReason(error: unknown): ClientEventFailureReason {
  if (!(error instanceof SpeechError)) return 'unknown';
  switch (error.code) {
    case 'connect_timeout':
      return 'timeout';
    case 'invalid_grant':
    case 'unauthorized':
      return 'authentication_failed';
    case 'rate_limited':
    case 'unavailable':
    case 'closed':
      return 'service_unavailable';
    default:
      return 'unknown';
  }
}

/** The channel in hand will wait for a while longer; if it still doesn't connect by the time, I'll give up directly. */
const HANDSHAKE_RELEASE_TIMEOUT_MS = 5_000;

/**
 * Close the channel connection at the end. Connections that have not completed the handshake cannot be abruptly terminated: if the upgrade request does not reach the server, the ticket will remain valid indefinitely.
 * Not redeemable, it remains a warm-up spot in the account during its validity period.
 * Remove all callbacks here, and close the connection immediately after the handshake is completed. After the server exchanges the ticket, it will see that the connection has been closed, and no session will be established.
 * This connection does not send start, audio, or any other messages.
 */
function releasePressaySocket(socket: WebSocket | null): void {
  if (!socket || socket.readyState >= WebSocket.CLOSING) return;
  if (socket.readyState !== WebSocket.CONNECTING) {
    socket.close();
    return;
  }
  const finish = (): void => {
    clearTimeout(timer);
    socket.onopen = null;
    socket.onerror = null;
    socket.onclose = null;
    if (socket.readyState < WebSocket.CLOSING) socket.close();
  };
  const timer = setTimeout(finish, HANDSHAKE_RELEASE_TIMEOUT_MS);
  socket.onmessage = null;
  socket.onopen = finish;
  socket.onerror = finish;
  socket.onclose = finish;
}
