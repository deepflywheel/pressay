import { runtimeProfileLabel } from '../../shared/runtime-profile.js';
import { compareRecovery } from './recovery-comparison.js';
import { speechTerminalTimeoutMs, unacceptedTranscript } from '@pressay/contracts';
import type {
  ClientAsrDiagnostics,
  SpeechAttemptTiming,
  EncryptedContext,
} from '@pressay/contracts';
import {
  TranscriptCoverage,
  transcriptMessage,
  recoverTranscript,
  awaitPrimarySpeechReady,
} from '@pressay/speech-client';
import type { SpeechErrorCode } from '@deepflywheel/speech/client';
import {
  AUDIO_FORMAT,
  SPEECH_FALLBACK,
  speechPendingAudioMs,
  speechFallbackDelayMs,
  speechRealtimeDeadlineMs,
  speechStreamLossAction,
  speechStopRoute,
  speechStreamLossLeavesGap,
  SPEECH_FLOW_AUDIO_FRAME_MS,
  SPEECH_RECORDING_MAX_SAMPLES,
  SPEECH_FLOW_CONNECT_TIMEOUT_MS,
  SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS,
  SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS,
  SPEECH_FLOW_RECONNECT_BACKOFF_MS as RECONNECT_BACKOFF_MS,
  SPEECH_FLOW_SERVER_MESSAGE_SCHEMA,
  type SpeechProvider,
  type SpeechFlowClientMessage,
  type SpeechFlowErrorReason,
  type SpeechFlowServerMessage,
} from '@pressay/contracts';

import type {
  VoiceChannelReconnect,
  VoiceChannelTicket,
  VoiceFileTicket,
  VoiceFailureKind,
  VoiceCaptureTiming,
  VoiceCaptureClock,
  VoiceStopRequest,
  VoiceForcedStopReason,
  VoiceResultQuality,
  VoiceRuntimeDiagnostic,
  VoiceRecoveryReason,
  SpeechHostEvent,
} from '../../shared/ipc-contract.js';
import { DESKTOP_CATALOGS, type MessageKey } from '../../shared/i18n.js';
import { bridge } from '../shared/bridge.js';
import { RunCapture } from './run-capture.js';
import { RunRecording } from './run-recording.js';

/** Channel failure fallback display text; same source as reason, no additional literal storage. */
const SERVICE_FAILURE_MESSAGE = DESKTOP_CATALOGS['zh-CN']['error.speech_unavailable'];
/** Server-side diagnostic message never appears on the screen; the display text only uses the semantic key based on the reason. */
const CHANNEL_ERROR_KEYS: Record<SpeechFlowErrorReason, MessageKey> = {
  unauthorized: 'error.unauthorized',
  invalid_message: 'error.speech_unavailable',
  upstream_unavailable: 'error.speech_unavailable',
  no_speech_detected: 'error.no_speech',
  internal_error: 'error.speech_unavailable',
};

/**
 * The channel failure messages are uniformly derived from the semantic key. This document does not include a separate table.
 *
 * Here, there were two copies of the message "Login status has expired, please log in again" stored separately with `error.*`: two translations, one modified.
 * Another place remains unchanged; the same sentence has two different expressions in the English interface.
 *
 * The failure is still reported via IPC to the main process's prompt center, using the original Chinese text instead of the current language's sentence structure.
 * When the user switches languages while a prompt is still displayed, `localizeLegacy` must be able to revert the change.
 * Once a sentence is set in place, it cannot be changed anymore.
 */
function channelErrorCopy(key: MessageKey): string {
  return DESKTOP_CATALOGS['zh-CN'][key];
}
class PressayChannelConnectionError extends Error {
  constructor(
    message: string,
    readonly kind: VoiceFailureKind = 'connection_failed',
    readonly retryable = true,
  ) {
    super(message);
  }
}
const MAX_QUEUED_FRAMES = SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS / SPEECH_FLOW_AUDIO_FRAME_MS;
const BOUNDARY_SILENCE = new Uint8Array(AUDIO_FORMAT.sampleRateHz * 2 * 0.2);

function realtimeAsrErrorResult(
  code: SpeechErrorCode | undefined,
): NonNullable<ClientAsrDiagnostics['realtimeAsrResult']> {
  switch (code) {
    case 'connect_timeout':
      return 'timeout';
    case 'invalid_grant':
    case 'unauthorized':
    case 'rate_limited':
      return 'rejected';
    default:
      return 'error';
  }
}

type DirectProvider = SpeechProvider;
/** A stable final wire shape (without the type); Raw History is replayed as is. */
interface TranscriptFinal {
  readonly text: string;
  readonly language?: string;
  readonly startMs?: number;
  readonly endMs?: number;
}
type TranscriptMessage = Extract<
  SpeechFlowClientMessage,
  { readonly type: 'asr_started' | 'transcript_partial' | 'transcript_final' }
>;

/**
 * Final draft of one run: From the server `refined`, or the Raw History concatenated locally when the text channel cannot be connected within the ongoing budget.
 * The native text does not have server-side word count; it is provided to the main process for calculation according to the same measurement rules as `wordCount: null`.
 */
export interface ChannelResult {
  readonly stopSentToFinalReceivedMs?: number | null;
  readonly stopSentAt?: number | null;
  readonly asrFinishedAt?: number | null;
  readonly finalReceivedAt?: number | null;
  readonly refinedText: string;
  readonly detectedLanguage: string | null;
  readonly wordCount: number | null;
  readonly quality: VoiceResultQuality;
}
interface MainSpeechStream {
  sendAudio(frame: Uint8Array): boolean;
  finish(timeoutMs: number): Promise<'finalized' | 'incomplete' | 'closed' | 'timeout'>;
  abort(): void;
}
type AudioChannelPhase =
  | 'capturing'
  | 'connecting'
  | 'streaming'
  | 'sealed'
  | 'draining'
  | 'finishing'
  | 'settled';

export interface AudioChannelCallbacks {
  readCaptureClock?(): Promise<VoiceCaptureClock | null>;
  onRecordingFrame?(sequence: number, frame: Uint8Array): Promise<void>;
  onRecordingSeal?(complete: boolean, frames: number, samples: number): Promise<void>;
  onFileRetry?(): Promise<boolean>;
  onFileRecoverySelected?(): Promise<{ text: string; ticket: VoiceFileTicket | null } | null>;
  onFileRecoveryCancelled?(): void;
  onFileRecovery?(): Promise<{ text: string; ticket: VoiceFileTicket | null } | null>;
  onTranscript(text: string): void;
  /** Local stability precedes text channel echo synchronization; partial never enters the recovery source. */
  onStableTranscript(text: string): void;
  onDraft(snapshot: Extract<SpeechFlowServerMessage, { type: 'draft_snapshot' }>): void;
  onRefining(): void;
  onAsrFinished(): void;
  onResult(result: ChannelResult): void;
  onError(message: string, retryable: boolean, kind: VoiceFailureKind): void;
  onLevel(level: number, activity?: number): void;
  /**
   * Overrode device startup sample, first retained sample reached (`T_speak`); up to one per run.
   * When stopping before judgment, temporarily save the samples as they are recorded and report back when sealing.
   */
  onCapturing(timing: VoiceCaptureTiming): void;
  onRuntime(diagnostic: VoiceRuntimeDiagnostic): void;
  /** start has been written to the text channel, allowing the main process to read a supplementary proof once. */
  onContextReady?(): void;
  /** Call only once before the first frame; the returned ticket must be associated with another provider. */
  onAlternateGrant(provider: DirectProvider): Promise<VoiceChannelTicket | null>;
  /** After the text channel is disconnected, a new ticket is initiated; the non-retryable rejection has been processed by the main process. */
  onReconnectTicket(): Promise<VoiceChannelReconnect>;
  /** New connection is ready and the Raw History has been replayed: The local snapshot view starts from scratch, recognizing only the new run's revisions. */
  onChannelReconnected(): void;
  /** The rendering layer has been forced to `T_stop` and will conclude as usual; the main process will then organize and send a receipt for the truncation. */
  onForcedStop(reason: VoiceForcedStopReason): void;
}

/** Audio is directly transmitted to the provider via the Speech Package; Pressay WebSocket only receives standard transcription events. */
export class AudioChannel {
  private realtimeAsrStep: ClientAsrDiagnostics['realtimeAsrFailureStep'] = null;
  private realtimeAsrResult: ClientAsrDiagnostics['realtimeAsrResult'] = null;

  /** First, the identified final state is retained. Subsequently, the files are processed, and the connection is cleaned up, only exiting the unfinished branches. */
  private reportRealtimeAsr(
    step: ClientAsrDiagnostics['realtimeAsrFailureStep'],
    result?: NonNullable<ClientAsrDiagnostics['realtimeAsrResult']>,
  ): void {
    if (this.realtimeAsrResult || this.closed) return;
    this.realtimeAsrStep = step;
    this.realtimeAsrResult = result ?? null;
    this.reportDiagnostic({ event: 'realtime_asr_attempt', step, ...(result ? { result } : {}) });
  }

  private stopSentAt: number | null = null;
  private asrFinishedAt: number | null = null;
  private asrFinishStartedAt: number | null = null;

  private finishAsrDiagnostic(result: NonNullable<ClientAsrDiagnostics['asrFinishResult']>): void {
    if (this.asrFinishStartedAt === null) return;
    const waitMs = Math.min(
      2147483647,
      Math.max(0, Math.round(performance.now() - this.asrFinishStartedAt)),
    );
    this.asrFinishStartedAt = null;
    this.reportDiagnostic({ event: 'asr_finish_attempt', waitMs, result });
  }

  private readonly recording: RunRecording;
  private recoveryDiff: ReturnType<typeof compareRecovery>;
  private recoveryMatched?: boolean;
  private checkedCoverage = false;
  private knownAudioGap = false;
  private readonly coverage = new TranscriptCoverage(
    (BOUNDARY_SILENCE.length * 500) / AUDIO_FORMAT.sampleRateHz,
  );
  private unsafeRealtime = false;
  private fileOnly = false;
  private fileTrigger?: SpeechAttemptTiming['trigger'];
  private filePendingAudioMs?: number;
  private fileAttempted = false;
  private fileEpoch = 0;
  private filePending = false;
  private fileCancellationSent = false;
  private fileEmpty = false;
  private asrWinner: 'realtime' | 'file' | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private supportsAudioProgress = false;
  private processedAudioMs = 0;

  private get canRecoverFile(): boolean {
    return (
      this.recording.confirmed &&
      Boolean(this.callbacks.onFileRecovery) &&
      this.ticket?.fileRecoveryEnabled !== false
    );
  }
  private get recoverAtStop(): boolean {
    return (
      this.recording.confirmed &&
      speechStopRoute({
        fileRecoveryRequired: this.fileOnly,
        knownAudioGap: this.knownAudioGap,
        canRecoverFile: this.canRecoverFile,
      }) === 'recover_file'
    );
  }
  private cancelFileAttempt(): void {
    if (!this.fileAttempted || this.fileCancellationSent) return;
    this.fileCancellationSent = true;
    this.callbacks.onFileRecoveryCancelled?.();
  }
  private clearFallbackTimer(): void {
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.fallbackTimer = null;
  }
  private armFallbackTimer(): void {
    if (!this.canRecoverFile || this.asrWinner || this.fileAttempted) return;
    const durationMs = (this.recording.samples * 1_000) / AUDIO_FORMAT.sampleRateHz;
    this.clearFallbackTimer();
    this.fallbackTimer = setTimeout(
      () => {
        this.fallbackTimer = null;
        if (!this.closed && !this.asrWinner) void this.recoverCompleteFile(true);
      },
      Math.max(
        0,
        speechFallbackDelayMs(durationMs) - (performance.now() - this.stoppedAtMonotonic!),
      ),
    );
  }
  private stoppedAtMonotonic: number | null = null;
  private pressaySocket: WebSocket | null = null;
  private speechStream: MainSpeechStream | null = null;
  private unsubscribeSpeechEvent: (() => void) | null = null;
  private readonly capture: RunCapture;
  private ticket: VoiceChannelTicket | VoiceFileTicket | null;
  private startedAt = 0;
  private closed = false;
  private uploadConfirmed = true;
  private startPressay: (() => void) | null = null;
  private pendingContext: EncryptedContext | null = null;
  private phase: AudioChannelPhase = 'capturing';
  private stopRequested = false;
  private stopStarted = false;
  private sentAnyAudio = false;
  private connectionsReady = false;
  private sentLeadingBoundary = false;
  private fallbackAttempted = false;
  private connectionGeneration = 0;
  private connectDeadlineAt = 0;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private realtimeDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
  private terminalTimer: ReturnType<typeof setTimeout> | null = null;
  private queuedFrames: Uint8Array[] = [];
  private capturedFrameCount = 0;
  private capturedSamples = 0;
  private sentFrameCount = 0;
  private submittedAudioBytes = 0;
  /** All previously delivered stable final versions have been issued in chronological order along with the original timestamps; the text channel replays them as they were originally transmitted. */
  private rawHistory: TranscriptFinal[] = [];
  private segmentedSnapshot:
    | Extract<SpeechFlowServerMessage, { type: 'draft_snapshot' }>
    | undefined;
  private segmentedRevision = 0;
  private resumedRawChars = 0;
  private didSendRecordingStopped = false;
  private segmentedPendingText = '';
  private segmentedTimedOut = false;
  /** The text channel is ready and still open; partial discarding occurred during disconnection, and only final data was sent to the Raw History. */
  private channelReady = false;
  /** provider has delivered all final items: `stop`, pending or already dispatched. */
  private transcriptEnded = false;
  private stopRequestedAt = 0;
  /** "Organizing" only reports to the main process once: Both user termination and truncation could be the first reports. */
  private refiningNotified = false;
  /** The actual provider that carries the audio; the subsequent bills may be tied to another company, and the cooling only records the one that actually breaks. */
  private streamProvider: DirectProvider | null = null;
  /** The provider flow is disconnected after being ready and has not yet stopped: The disconnected frames are requeued to wait for a new flow. */
  private streamLost = false;
  private streamGeneration = 0;
  private streamLostAt = 0;
  /** The audio bytes submitted by previous streams; the transcription timestamps of the new stream are offset accordingly, ensuring a continuous timeline for the server-side viewing. */
  private previousStreamsAudioBytes = 0;
  private reconnecting = false;
  private reconnectInFlight = false;
  private reconnectAttempt = 0;
  private channelLostAt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Post-stop continuation budget independent timing: The system does not attempt during offline periods, and the budget must be closed upon expiration. */
  private reconnectDeadlineTimer: ReturnType<typeof setTimeout> | null = null;
  /** System reports offline: Two channels are considered disconnected. No ticket replacement is performed until they are restored online. */
  private osOffline = false;
  private readonly onOffline = (): void => this.handleOffline();
  private readonly onOnline = (): void => this.handleOnline();
  private networkListening = false;

  constructor(
    ticket: VoiceChannelTicket | null,
    private readonly callbacks: AudioChannelCallbacks,
  ) {
    this.ticket = ticket;
    this.capture = new RunCapture({
      readCaptureClock: callbacks.readCaptureClock,
      isClosed: () => this.closed,
      onError: () => this.finishWithError(SERVICE_FAILURE_MESSAGE, false, 'capture_failed'),
      onLevel: (level, activity) => this.callbacks.onLevel(level, activity),
      onCapturing: (timing) => this.callbacks.onCapturing(timing),
      onFrame: (frame, realSampleCount) => this.handlePcmFrame(frame, realSampleCount),
    });
    this.recording = new RunRecording(callbacks, (message, stage) => {
      if (stage === 'seal' && this.fileAttempted && this.filePending) {
        this.reportDiagnostic({ event: 'file_asr_prepare_failed' });
      }
      this.finishWithError(message, false, 'recording_failed');
    });
  }

  /**
   * The server-side run identity in the actual connected ticket. The final state `refined` no longer displays the runId.
   * (One connection has only one run), the alternate grant ticket replacement follows here, and what is always taken is the one connected to the true connection.
   */
  get serverRunId(): string | null {
    return this.ticket?.serverRunId ?? null;
  }

  confirmRecording(): void {
    if (this.closed || !this.recording.confirm()) return;
    if (this.stopRequested && this.capture.sealed) void this.recording.seal(true);
  }

  startQuotaBackup(): void {
    this.fileTrigger = 'grant';
    this.useFileOnly();
  }

  private useFileOnly(): void {
    if (this.closed || this.asrWinner) return;
    this.reportRealtimeAsr(this.realtimeAsrStep, 'superseded');
    this.clearFallbackTimer();
    this.fileTrigger ??= this.knownAudioGap
      ? 'gap'
      : this.realtimeAsrStep === 'finish'
        ? 'finish'
        : 'stream';
    this.knownAudioGap = true;
    this.fileOnly = true;
    this.clearConnectTimer();
    this.clearReconnectTimer();
    this.clearReconnectDeadline();
    this.clearTerminalTimer();
    this.reconnecting = false;
    this.closeConnectionsForReplacement();
    this.queuedFrames = [];
    if (this.stopRequested) {
      if (!this.fileAttempted) void this.recoverCompleteFile();
      else if (!this.filePending) this.finishFileFailure();
    }
  }

  private rejectIncomplete(reason: VoiceRecoveryReason = 'known_gap'): void {
    if (this.closed || this.asrWinner) return;
    this.unsafeRealtime = true;
    this.knownAudioGap = true;
    this.reportRealtimeAsr(this.realtimeAsrStep, 'incomplete');
    this.reportRecoveryDecision(
      'asr_finish',
      reason,
      this.canRecoverFile ? 'file_recovery' : 'fail',
    );
    if (this.canRecoverFile) this.useFileOnly();
    else if (!this.useRemainingText()) {
      this.finishWithError(SERVICE_FAILURE_MESSAGE, true, 'upstream_unavailable');
    }
  }

  private finishFileFailure(): void {
    if (this.closed || this.asrWinner) return;
    if (this.useRemainingText()) return;
    if (
      !this.fileEmpty &&
      this.canRecoverFile &&
      this.callbacks.onFileRetry &&
      !this.localTranscript().trim()
    ) {
      const epoch = ++this.fileEpoch;
      this.clearRealtimeDeadline();
      this.clearFallbackTimer();
      this.clearTerminalTimer();
      this.closeConnectionsForReplacement();
      void this.callbacks
        .onFileRetry()
        .catch(() => false)
        .then((accepted) => {
          if (this.closed || epoch !== this.fileEpoch) return;
          if (!accepted) {
            this.finishWithError(SERVICE_FAILURE_MESSAGE, true, 'upstream_unavailable');
            return;
          }
          this.fileAttempted = false;
          this.fileCancellationSent = false;
          void this.recoverCompleteFile();
        });
      return;
    }
    if (this.unsafeRealtime || this.localTranscript().trim()) {
      this.finishWithError(SERVICE_FAILURE_MESSAGE, true, 'upstream_unavailable');
    } else if (this.fileEmpty) {
      this.asrWinner = 'file';
      this.clearRealtimeDeadline();
      this.markAsrFinished();
      void (this.callbacks.onFileRecoverySelected?.() ?? Promise.resolve(null))
        .catch(() => null)
        .then(() => {
          if (!this.closed) this.finishWithError('No speech detected', false, 'no_speech_detected');
        });
    } else this.finishWithError(SERVICE_FAILURE_MESSAGE, true, 'upstream_unavailable');
  }

  private async recoverCompleteFile(racing = false): Promise<void> {
    if (
      this.closed ||
      !this.capture.sealed ||
      this.fileAttempted ||
      this.asrWinner ||
      !this.recording.confirmed ||
      !this.stopRequested
    )
      return;
    const epoch = ++this.fileEpoch;
    this.fileAttempted = true;
    this.reportDiagnostic({
      event: 'file_asr_started',
      trigger: racing ? 'race' : (this.fileTrigger ?? (this.knownAudioGap ? 'gap' : 'stream')),
      pendingMs: this.filePendingAudioMs,
    });
    this.filePending = true;
    this.clearFallbackTimer();
    this.notifyRefining();
    if (!racing) {
      this.fileOnly = true;
      this.reconnecting = false;
      this.clearReconnectTimer();
      this.clearReconnectDeadline();
      this.clearTerminalTimer();
      this.closeConnectionsForReplacement();
    }
    try {
      try {
        await this.recording.seal(true);
      } catch {
        this.reportDiagnostic({ event: 'file_asr_prepare_failed' });
        throw new Error('file recovery preparation failed');
      }
      if (this.closed || epoch !== this.fileEpoch || this.asrWinner) return;
      const recovered = await this.callbacks.onFileRecovery?.();
      if (this.closed || epoch !== this.fileEpoch || this.asrWinner) return;
      if (!recovered) throw new Error('file recovery unavailable');
      if (!recovered.text.trim()) {
        this.fileEmpty = true;
        if (this.fileOnly) this.finishFileFailure();
        return;
      }
      // It is recognized that any asynchronous completion or text-to-ticket is prior to any other action; late real-time final states cannot win again.
      this.asrWinner = 'file';
      this.reportRealtimeAsr(this.realtimeAsrStep, 'superseded');
      this.clearRealtimeDeadline();
      this.fileOnly = true;
      this.reconnecting = false;
      this.clearReconnectTimer();
      this.clearReconnectDeadline();
      this.clearTerminalTimer();
      this.closeConnectionsForReplacement();
      this.markAsrFinished();
      const realtime = this.rawHistory.map((part) => part.text).join('');
      if (realtime.trim())
        this.recoveryMatched = realtime.replace(/\s/gu, '') === recovered.text.replace(/\s/gu, '');
      if (runtimeProfileLabel() === 'DEV') {
        this.recoveryDiff = compareRecovery(
          this.rawHistory.map((part) => part.text).join(''),
          recovered.text,
        );
      }
      this.rawHistory = [{ text: recovered.text }];
      this.callbacks.onChannelReconnected();
      this.callbacks.onStableTranscript(recovered.text);
      this.knownAudioGap = false;
      const selected = this.callbacks.onFileRecoverySelected
        ? await this.callbacks.onFileRecoverySelected().catch(() => null)
        : recovered;
      if (this.closed) return;
      if (!selected?.ticket) {
        this.publishLocalRaw();
        return;
      }
      this.ticket = selected.ticket;
      if (selected.ticket.fileResult) {
        this.stopSentAt =
          selected.ticket.requestedAt === undefined
            ? null
            : selected.ticket.requestedAt - performance.timeOrigin;
        this.transcriptEnded = true;
        this.handleServerMessage(selected.ticket.fileResult);
        return;
      }
      this.transcriptEnded = false;
      const generation = ++this.connectionGeneration;
      await Promise.race([
        this.openPressaySocket(selected.ticket, generation, true),
        this.waitForConnectTimeoutForRecovery(),
      ]);
      if (this.closed) return;
      this.clearConnectTimer();
      this.transcriptEnded = true;
      this.sendStop();
    } catch {
      if (epoch !== this.fileEpoch) return;
      if (!this.closed && this.asrWinner === 'file' && this.hasStableText()) this.publishLocalRaw();
      else if (!this.closed && this.fileOnly) this.finishFileFailure();
    } finally {
      if (epoch === this.fileEpoch) this.filePending = false;
    }
  }

  private waitForConnectTimeoutForRecovery(): Promise<never> {
    this.connectDeadlineAt = Date.now() + SPEECH_FLOW_CONNECT_TIMEOUT_MS;
    return this.waitForConnectTimeout();
  }

  async start(deviceId: string | null): Promise<void> {
    if (!this.ticket || this.ticket.speechProvider === null) throw new Error('语音票据尚未就绪');
    const connecting = this.connect(this.ticket);
    await this.prepare(deviceId);
    await connecting;
  }

  async prepare(deviceId: string | null): Promise<void> {
    if (this.closed) throw new Error('语音通道已关闭');
    if (!this.startedAt) this.startedAt = Date.now();
    await this.capture.open(deviceId);
  }

  /** Reuse candidate connections, only allowing the final mode configuration and audio to be processed, without reopening the microphone or provider stream. */
  confirmUpload(ticket: VoiceChannelTicket): void {
    if (this.closed) return;
    this.ticket = this.ticket ? { ...this.ticket, config: ticket.config } : ticket;
    this.uploadConfirmed = true;
    this.startPressay?.();
    if (this.connectionsReady) {
      this.drainQueuedFrames();
      if (this.stopRequested) this.finishAfterDrain();
    }
  }

  async connect(ticket: VoiceChannelTicket): Promise<void> {
    if (this.closed) throw new Error('语音通道已关闭');
    if (!this.fallbackAttempted) this.uploadConfirmed = ticket.preparing !== true;
    // During the ticket period, file recovery may have been successful. Late real-time tickets cannot rebuild the old branch.
    if (this.fileOnly || this.asrWinner === 'file') return;
    if (!this.startedAt) this.startedAt = Date.now();
    this.listenNetwork();
    if (!this.connectDeadlineAt) {
      this.connectDeadlineAt = Date.now() + SPEECH_FLOW_CONNECT_TIMEOUT_MS;
    }
    this.phase = this.stopRequested ? 'sealed' : 'connecting';
    this.ticket = ticket;
    if (!this.canRecoverFile) this.clearFallbackTimer();
    try {
      await Promise.race([this.establish(ticket), this.waitForConnectTimeout()]);
      if (this.closed) throw new Error(SERVICE_FAILURE_MESSAGE);
      if (this.fileOnly || this.asrWinner) return;
      this.connectionsReady = true;
      this.clearConnectTimer();
      this.phase = this.stopRequested ? 'draining' : 'streaming';
      this.reportDiagnostic({
        event: 'connections_ready',
        elapsedMs: Date.now() - this.startedAt,
        queuedFrames: this.queuedFrames.length,
        stopBeforeReady: this.stopRequested,
      });
      if (this.uploadConfirmed) {
        this.drainQueuedFrames();
        if (this.stopRequested) this.finishAfterDrain();
      }
    } catch (error) {
      this.clearConnectTimer();
      if (this.closed) throw new Error(SERVICE_FAILURE_MESSAGE);
      if (
        !this.audioEncodingFailed &&
        !(error instanceof PressayChannelConnectionError) &&
        !this.fileOnly &&
        !this.asrWinner &&
        this.realtimeAsrStep !== 'stream' &&
        !this.sentAnyAudio &&
        !this.fallbackAttempted &&
        Date.now() < this.connectDeadlineAt
      ) {
        if (
          this.connectFailure === 'timeout' ||
          (error instanceof Error && error.name === 'TimeoutError')
        )
          this.reportDiagnostic({
            event: 'realtime_asr_attempt',
            step: 'connect',
            result: 'timeout',
            attemptOnly: true,
          });
        this.fallbackAttempted = true;
        this.closeConnectionsForReplacement();
        const alternate = await Promise.race([
          this.callbacks.onAlternateGrant(ticket.speechProvider),
          this.waitForConnectTimeout(),
        ]).catch(() => null);
        this.clearConnectTimer();
        if (this.closed || this.fileOnly || this.asrWinner) return;
        if (alternate && alternate.speechProvider !== ticket.speechProvider) {
          this.ticket = alternate;
          await this.connect(alternate);
          return;
        }
      }
      // Dual connection sharing deadline; the deadline can only be assigned to ASR when the provider is still in the process of connecting.
      if (
        !(error instanceof PressayChannelConnectionError) &&
        (this.realtimeAsrStep === 'connect' || this.realtimeAsrStep === 'prepare')
      ) {
        this.reportRealtimeAsr(
          this.realtimeAsrStep,
          this.connectFailure ??
            (error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'error'),
        );
      }
      if (
        this.canRecoverFile &&
        (!(error instanceof PressayChannelConnectionError) ||
          error.retryable ||
          error.kind === 'audio_encoding_failed')
      ) {
        this.fileTrigger = 'connect';
        this.useFileOnly();
        return;
      }
      this.reportRecoveryDecision('connect', 'connect_failed', 'fail');
      if (error instanceof PressayChannelConnectionError) {
        this.finishWithError(error.message, error.retryable, error.kind);
      } else {
        this.finishWithError();
      }
      throw new Error(SERVICE_FAILURE_MESSAGE);
    }
  }

  private outputLanguageOverride: string | null = null;

  updateTranslationLanguage(language: string): void {
    if (!this.closed && !this.stopRequested) this.outputLanguageOverride = language;
  }

  updateContext(context: EncryptedContext): void {
    if (this.closed || this.stopRequested) return;
    this.pendingContext = context;
    if (this.ticket) this.ticket.config.context = context;
    if (
      !this.channelReady ||
      !this.pressaySocket ||
      this.pressaySocket.readyState !== WebSocket.OPEN
    )
      return;
    this.pressaySocket.send(JSON.stringify({ type: 'context_update', revision: 2, context }));
    this.pendingContext = null;
  }

  private async establish(ticket: VoiceChannelTicket): Promise<void> {
    const generation = ++this.connectionGeneration;
    this.streamProvider = ticket.speechProvider;
    const reportReady = (connection: 'pressay' | 'asr'): void => {
      if (this.closed || generation !== this.connectionGeneration) return;
      this.reportDiagnostic({
        event: 'connection_ready',
        connection,
        elapsedMs: Date.now() - this.startedAt,
      });
    };
    const pressayReady = this.openPressaySocket(ticket, generation, false).then(() =>
      reportReady('pressay'),
    );
    const ready = this.openSpeechStream(ticket);
    const speechReady = (
      this.fallbackAttempted
        ? ready
        : awaitPrimarySpeechReady(ready, this.connectDeadlineAt - Date.now(), ticket.speechProvider)
    ).then(() => reportReady('asr'));
    await Promise.all([pressayReady, speechReady]);
  }

  private openPressaySocket(
    ticket: VoiceChannelTicket | VoiceFileTicket,
    generation: number,
    replay: boolean,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      this.reportDiagnostic({ event: 'text_socket', state: 'starting' });
      const socket = new WebSocket(ticket.url);
      this.pressaySocket = socket;
      this.channelReady = false;
      this.didSendRecordingStopped = false;
      this.segmentedRevision = 0;
      let ready = false;
      // Only recognize this current socket: late closure, errors, and messages of old connections shall not be applied to subsequent new connections.
      const current = (): boolean =>
        !this.closed && this.pressaySocket === socket && generation === this.connectionGeneration;
      socket.onopen = () => {
        if (!current()) return;
        this.reportDiagnostic({ event: 'text_socket', state: 'opened' });
        let started = false;
        this.startPressay = () => {
          if (started || !current() || !this.uploadConfirmed) return;
          started = true;
          const config = this.ticket?.config ?? ticket.config;
          const snap =
            replay && config.flow && !this.outputLanguageOverride
              ? this.segmentedSnapshot
              : undefined;
          this.resumedRawChars = snap?.acceptedRawChars ?? 0;
          socket.send(
            JSON.stringify({
              type: 'start',
              config: {
                ...config,
                ...(snap
                  ? {
                      resume: {
                        acceptedRawChars: snap.acceptedRawChars,
                        formattedText: snap.formattedText,
                      },
                    }
                  : {}),
              },
            }),
          );
          this.reportDiagnostic({ event: 'text_socket', state: 'sent' });
          if (!replay) this.callbacks.onContextReady?.();
        };
        this.startPressay();
      };
      socket.onmessage = (event) => {
        if (!current()) return;
        const message = this.parseServerMessage(event.data);
        if (!message) return;
        if (message.type === 'ready') {
          this.reportDiagnostic({ event: 'text_socket', state: 'ready' });
          ready = true;
          this.channelReady = true;
          if (!replay) this.sendRecordingStopped();
          if (this.pendingContext) this.updateContext(this.pendingContext);
          resolve();
          return;
        }
        if (message.type === 'error' && !ready) {
          this.reportDiagnostic({ event: 'text_socket', state: 'rejected' });
          reject(
            new PressayChannelConnectionError(
              channelErrorCopy(CHANNEL_ERROR_KEYS[message.reason]),
              message.reason,
              message.retryable,
            ),
          );
          return;
        }
        this.handleServerMessage(message);
      };
      socket.onerror = () => {
        if (!current()) return;
        this.reportDiagnostic({ event: 'text_socket', state: 'closed' });
        // Failure to establish connection and premature closure are the same for users; the distinction between the two is handled by `kind` and devlog.
        // Do not require users to guess the difference between two sentences with the same meaning in Chinese.
        if (!ready)
          reject(new PressayChannelConnectionError(channelErrorCopy('error.speech_unavailable')));
        else this.loseChannel('error');
      };
      socket.onclose = () => {
        if (!current() || this.closed) return;
        this.reportDiagnostic({ event: 'text_socket', state: 'closed' });
        if (!ready)
          reject(new PressayChannelConnectionError(channelErrorCopy('error.speech_unavailable')));
        else this.loseChannel('closed');
      };
    });
  }

  private listenNetwork(): void {
    if (this.networkListening) return;
    this.networkListening = true;
    window.addEventListener('offline', this.onOffline);
    window.addEventListener('online', this.onOnline);
  }

  private unlistenNetwork(): void {
    if (!this.networkListening) return;
    this.networkListening = false;
    window.removeEventListener('offline', this.onOffline);
    window.removeEventListener('online', this.onOnline);
  }

  /**
   * System reports offline: If the heartbeat is not received or there is a TCP error, both channels are immediately treated as disconnected.
   * If the stream in the recording is interrupted, the audio will be queued. If the stream continues after stopping, it can no longer be delivered and will be terminated directly.
   */
  private handleOffline(): void {
    if (this.closed || this.osOffline) return;
    this.osOffline = true;
    this.reportDiagnostic({ event: 'network_changed', online: false });
    if (this.speechStream && this.connectionsReady) {
      if (this.stopRequested) this.truncate('speech_finish_failed');
      else this.loseStream('offline');
    }
    if (this.closed) return;
    if (this.channelReady) this.loseChannel('offline');
  }

  /** Try it online immediately without waiting for a delay; the budget held during offline periods will be automatically adjudicated by the deadline timer. */
  private handleOnline(): void {
    if (this.closed || !this.osOffline) return;
    this.osOffline = false;
    this.reportDiagnostic({ event: 'network_changed', online: true });
    if (this.reconnecting && !this.reconnectInFlight) {
      this.clearReconnectTimer();
      void this.reconnectChannel();
    }
  }

  /**
   * The text channel is disconnected after being ready: the run does not end.
   *
   * Audio continues to be sent to the provider. The local Raw History is complete. After establishing a new connection with the new ticket, it can be replayed as it was before to continue the process.
   * The server does not maintain a cross-connection state, and the subsequent operation is just another ordinary run.
   */
  private loseChannel(reason: 'closed' | 'error' | 'retryable_error' | 'offline'): void {
    if (this.closed) return;
    if (this.fileAttempted && this.asrWinner) {
      this.publishLocalRaw('reconnect_exhausted');
      return;
    }
    const socket = this.pressaySocket;
    this.pressaySocket = null;
    this.channelReady = false;
    this.clearTerminalTimer();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    this.channelLostAt = Date.now();
    this.reportDiagnostic({ event: 'channel_lost', reason, afterStop: this.stopRequested });
    this.startReconnect();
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

  /** The continued budget after the stop will be collected upon expiration; during the offline period, no attempts were made to run it, so we can only rely on this table. */
  private armReconnectDeadline(): void {
    if (!this.stopRequested || !this.reconnecting || this.reconnectDeadlineTimer) return;
    const remaining = this.reconnectBudgetRemainingMs();
    if (!Number.isFinite(remaining)) return;
    this.reconnectDeadlineTimer = setTimeout(
      () => {
        this.reconnectDeadlineTimer = null;
        if (this.closed || !this.reconnecting) return;
        this.clearReconnectTimer();
        this.giveUpReconnect();
      },
      Math.max(0, remaining),
    );
  }

  private clearReconnectDeadline(): void {
    if (this.reconnectDeadlineTimer) clearTimeout(this.reconnectDeadlineTimer);
    this.reconnectDeadlineTimer = null;
  }

  /**
   * After the stop, the remaining budget is exhausted: the text channel will continue to be truncated and issued as a final state (server-side processing of the received parts).
   * The text channel is not also delivered locally in its original form; both only apply when there is a stable final version, otherwise, it fails.
   */
  private giveUpReconnect(): void {
    if (this.recoverAtStop) {
      this.useFileOnly();
      return;
    }
    if (this.channelReady) {
      this.streamLost = false;
      this.truncate('speech_stream_lost', 'reconnect_exhausted');
      return;
    }
    // The text socket's retry window is shorter than both recognition budgets.
    // Retire only that socket. The winner can still deliver locally or open a file ticket.
    if (this.fileAttempted && !this.asrWinner) {
      this.reconnecting = false;
      this.clearReconnectTimer();
      this.clearReconnectDeadline();
      const socket = this.pressaySocket;
      this.pressaySocket = null;
      releasePressaySocket(socket);
      return;
    }
    this.publishLocalRaw('reconnect_exhausted');
  }

  /** There is no upper limit on the number of recordings; after stopping, only a fixed budget is expected. If it exceeds the budget, it will be treated as a failure. */
  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    if (this.closed || !this.reconnecting) return;
    // System offline: Ticket replacement will fail, try again after the online event; Budget is monitored by the deadline timer.
    if (this.osOffline) return;
    const remaining = this.reconnectBudgetRemainingMs();
    if (remaining <= 0) {
      this.giveUpReconnect();
      return;
    }
    const backoff =
      RECONNECT_BACKOFF_MS[Math.min(this.reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)]!;
    this.reconnectTimer = setTimeout(
      () => {
        this.reconnectTimer = null;
        void this.reconnectChannel();
      },
      Math.min(backoff, remaining),
    );
  }

  private reconnectBudgetRemainingMs(): number {
    if (!this.stopRequested) return Number.POSITIVE_INFINITY;
    return this.stopRequestedAt + SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS - Date.now();
  }

  private async reconnectChannel(): Promise<void> {
    if (this.closed || !this.reconnecting || this.reconnectInFlight || this.osOffline) return;
    if (this.reconnectBudgetRemainingMs() <= 0) {
      this.giveUpReconnect();
      return;
    }
    this.reconnectInFlight = true;
    this.reconnectAttempt += 1;
    try {
      let result: VoiceChannelReconnect;
      try {
        result = await this.callbacks.onReconnectTicket();
      } catch {
        result = { ticket: null, retryable: true };
      }
      if (this.closed || !this.reconnecting) return;
      if (!result.ticket) {
        if (result.retryable) this.scheduleReconnect();
        // Not retryable: The main process has completed the corresponding failure handling and requires cancellation of the audio capture. Only cleanup is performed here; no second failure will be reported.
        else this.dispose();
        return;
      }
      this.ticket = result.ticket;
      if (this.streamLost) {
        // Start a new stream: Audio is real-time, with a frame every 20ms; the text channel can wait.
        try {
          await this.openSpeechStream(result.ticket);
        } catch {
          if (!this.closed && this.reconnecting) this.scheduleReconnect();
          return;
        }
        if (this.closed || !this.reconnecting) return;
        this.streamProvider = result.ticket.speechProvider;
        this.streamLost = false;
        this.connectionsReady = true;
        const queuedFrames = this.queuedFrames.length;
        this.drainQueuedFrames();
        if (this.closed || this.transcriptEnded) return;
        if (this.streamLost) {
          this.scheduleReconnect();
          return;
        }
        this.reportDiagnostic({
          event: 'speech_stream_reconnected',
          attempt: this.reconnectAttempt,
          gapMs: Date.now() - this.streamLostAt,
          queuedFrames,
        });
        if (this.closed) return;
      }
      if (!this.channelReady) {
        try {
          await this.openPressaySocket(result.ticket, this.connectionGeneration, true);
        } catch {
          if (!this.closed && this.reconnecting) this.scheduleReconnect();
          return;
        }
        if (this.closed || !this.pressaySocket) return;
        // Replay Raw History: Sequential and timestamped as is; partial replay is not supported.
        this.sendRecordingStopped();
        const accepted = this.resumedRawChars;
        for (const final of unacceptedTranscript(this.rawHistory, accepted)) {
          this.pressaySocket.send(JSON.stringify({ type: 'transcript_final', ...final }));
        }
        this.callbacks.onChannelReconnected();
        this.reportDiagnostic({
          event: 'channel_reconnected',
          attempt: this.reconnectAttempt,
          outageMs: Date.now() - this.channelLostAt,
          replayedFinals: this.rawHistory.length,
          afterStop: this.stopRequested,
        });
      }
      this.reconnecting = false;
      this.clearReconnectDeadline();
      if (this.transcriptEnded) this.sendStop();
      else if (this.stopRequested) this.finishAfterDrain();
    } finally {
      this.reconnectInFlight = false;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  // Keep per-socket details until connect() knows whether another provider can take over.
  private connectFailure: ClientAsrDiagnostics['realtimeAsrResult'] = null;
  private audioEncodingFailed = false;

  private openSpeechStream(ticket: VoiceChannelTicket): Promise<void> {
    this.connectFailure = null;
    this.reportRealtimeAsr('prepare');
    let ready = false;
    this.supportsAudioProgress = false;
    this.processedAudioMs = 0;
    const runId = ticket.runId;
    // Only recognize this current stream: delays in the old stream cannot affect the subsequent new stream; separate handling for connected levels.
    const generation = ++this.streamGeneration;
    const connection = this.connectionGeneration;
    this.unsubscribeSpeechEvent?.();
    let finalCount = 0;
    let partialCount = 0;
    let sequenceGap = false;
    this.unsubscribeSpeechEvent = bridge().voice.onSpeechEvent((event) => {
      if (
        this.closed ||
        this.transcriptEnded ||
        event.runId !== runId ||
        generation !== this.streamGeneration ||
        connection !== this.connectionGeneration
      )
        return;
      if (event.type === 'final') finalCount++;
      if (event.type === 'partial') partialCount++;
      if (
        (event.type === 'final' || event.type === 'partial') &&
        event.sequence !== finalCount + partialCount
      )
        sequenceGap = true;
      this.handleSpeechEvent(event, ready);
    });
    let sealed = false;
    const speech: MainSpeechStream = {
      sendAudio: (frame) => {
        if (sealed) return false;
        try {
          bridge().voice.sendSpeechAudio(runId, frame, this.submittedAudioBytes);
          return true;
        } catch {
          return false;
        }
      },
      finish: async (timeoutMs) => {
        sealed = true;
        const receipt = await bridge().voice.finishSpeech(runId, timeoutMs);
        if (typeof receipt === 'string') return receipt;
        return !sequenceGap &&
          receipt.audioBytes === this.submittedAudioBytes &&
          receipt.finalCount === finalCount &&
          receipt.partialCount === partialCount
          ? receipt.result
          : 'incomplete';
      },
      abort: () => {
        sealed = true;
        bridge().voice.abortSpeech(runId);
      },
    };
    this.speechStream = speech;
    this.reportRealtimeAsr('connect');
    return bridge()
      .voice.openSpeech({
        runId,
        sampleRateHz: AUDIO_FORMAT.sampleRateHz,
        languageHints: ticket.config.spokenLanguages,
        // The provider's terms only include word forms; the misheard forms are used for server-side organization and do not enter the ASR prompt.
        terms: ticket.config.vocabulary.map((term) => term.word),
      })
      .then((capabilities) => {
        if (
          generation !== this.streamGeneration ||
          connection !== this.connectionGeneration ||
          this.closed
        )
          return;
        if (capabilities && 'errorCode' in capabilities) {
          if (capabilities.errorCode === 'audio_encoding_failed') {
            this.audioEncodingFailed = true;
            this.reportRealtimeAsr('prepare', 'error');
            throw new PressayChannelConnectionError(
              SERVICE_FAILURE_MESSAGE,
              'audio_encoding_failed',
              false,
            );
          }
          this.connectFailure ??= realtimeAsrErrorResult(capabilities.errorCode);
          throw new Error(SERVICE_FAILURE_MESSAGE);
        }
        ready = true;
        this.reportRealtimeAsr('stream');
        if (generation === this.streamGeneration && connection === this.connectionGeneration) {
          this.supportsAudioProgress = capabilities?.supportsAudioProgress === true;
        }
      })
      .catch((error: unknown) => {
        if (generation === this.streamGeneration && connection === this.connectionGeneration) {
          this.connectFailure ??=
            error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'error';
        }
        throw error;
      });
  }

  private handleSpeechEvent(event: SpeechHostEvent, ready: boolean): void {
    if (event.type === 'audio_progress') {
      this.processedAudioMs = Math.max(this.processedAudioMs, event.processedAudioMs);
      return;
    }
    if (event.type === 'partial' || event.type === 'final') {
      const type = event.type === 'partial' ? 'transcript_partial' : 'transcript_final';
      this.sendTranscript(transcriptMessage(type, this.shiftTimeline(event)));
      return;
    }
    if (event.type === 'error') {
      if (event.code === 'audio_encoding_failed') this.audioEncodingFailed = true;
      if (!ready && !this.audioEncodingFailed)
        this.connectFailure ??= realtimeAsrErrorResult(event.code);
      else
        this.reportRealtimeAsr(
          ready ? this.realtimeAsrStep : 'prepare',
          realtimeAsrErrorResult(event.code),
        );
      // The failure before "ready" is handled by the alternate grant path of connect(), so only the already ready streams are concerned.
      if (ready) this.onStreamFailure('stream_lost', event.code === 'closed' ? 'closed' : 'error');
      return;
    }
    if (event.summary.errorCode === 'audio_encoding_failed') this.audioEncodingFailed = true;
    this.reportDiagnostic(event.summary);
    // The end event can precede the IPC reply. Only the receipt verifies event delivery.
    if (
      event.summary.reason === 'finalized' ||
      (event.summary.reason === 'finish_timeout' && this.ticket?.config.flow)
    ) {
      if (this.asrFinishStartedAt === null || event.summary.audioBytes !== this.submittedAudioBytes)
        this.rejectIncomplete('audio_mismatch');
      return;
    }
    if (!ready && event.summary.reason !== 'aborted') {
      if (this.audioEncodingFailed) this.reportRealtimeAsr('prepare', 'error');
      else this.connectFailure ??= realtimeAsrErrorResult(event.summary.errorCode);
    }
    if (ready && event.summary.reason !== 'aborted')
      this.onStreamFailure(
        'stream_lost',
        this.audioEncodingFailed
          ? 'error'
          : event.summary.reason === 'finish_timeout'
            ? 'timeout'
            : event.summary.reason === 'closed'
              ? 'closed'
              : 'error',
      );
  }

  /** The timestamp of the new stream starts from 0. By adding the duration of the audio submitted by previous streams, the pause segmentation on the server ensures that the continuation is not mistaken for a reverse flow. */
  private shiftTimeline<T extends { readonly startMs?: number; readonly endMs?: number }>(
    payload: T,
  ): T {
    if (this.previousStreamsAudioBytes === 0) return payload;
    const offsetMs = Math.round(
      this.previousStreamsAudioBytes / ((AUDIO_FORMAT.sampleRateHz * 2) / 1_000),
    );
    return {
      ...payload,
      ...(payload.startMs !== undefined ? { startMs: payload.startMs + offsetMs } : {}),
      ...(payload.endMs !== undefined ? { endMs: payload.endMs + offsetMs } : {}),
    };
  }

  /** The ready vendor flow was interrupted: the recording continued from the previous point, and then was abruptly terminated. */
  private onStreamFailure(
    trigger: VoiceRecoveryReason = 'stream_lost',
    result: 'closed' | 'timeout' | 'error' = 'error',
  ): void {
    this.reportRealtimeAsr(this.realtimeAsrStep, result === 'timeout' ? 'timeout' : 'error');
    this.finishAsrDiagnostic(result);
    if (this.audioEncodingFailed) {
      if (this.canRecoverFile) this.useFileOnly();
      else this.truncate('speech_stream_lost');
      return;
    }
    // Reconnect first, file as the safety net (contracts `speechStreamLossAction`): while listening the stream is
    // replaced even when file recovery is allowed, so the live preview resumes; the gap it leaves (`knownAudioGap`)
    // sends the stop to the file.
    switch (
      speechStreamLossAction({ stopped: this.stopRequested, canRecoverFile: this.canRecoverFile })
    ) {
      case 'recover_file':
        this.useFileOnly();
        return;
      case 'truncate':
        this.truncate('speech_stream_lost', trigger);
        return;
      case 'reconnect':
        this.loseStream('error', trigger);
        return;
    }
  }

  /**
   * The provider flow is disconnected after being ready and has not yet stopped: the disconnected flow will not be reconnected, and the sent audio will not be replayed.
   * Disconnected frames are reinserted into the same bounded queue. After changing tickets and starting a new stream, the boundaries are filled first before emptying.
   */
  private loseStream(
    reason: 'error' | 'offline' = 'error',
    trigger: VoiceRecoveryReason = 'stream_lost',
  ): void {
    if (this.closed || this.streamLost) return;
    this.reportRealtimeAsr('stream', 'error');
    // When the first frame is not yet submitted, there is no old stream tail to discard; subsequent interruptions cannot prove that all submitted audio has formed a stable final state.
    this.knownAudioGap ||= speechStreamLossLeavesGap({
      submittedBytes: this.submittedAudioBytes,
      leadingBoundaryBytes: BOUNDARY_SILENCE.byteLength,
    });
    this.reportRecoveryDecision('asr_stream', trigger, 'reconnect');
    this.streamLost = true;
    this.streamLostAt = Date.now();
    this.unsubscribeSpeechEvent?.();
    this.unsubscribeSpeechEvent = null;
    this.speechStream?.abort();
    this.speechStream = null;
    this.previousStreamsAudioBytes += this.submittedAudioBytes;
    this.submittedAudioBytes = 0;
    this.sentLeadingBoundary = false;
    // Frame reenters the queue instead of being discarded: Audio can only wait until the new stream is ready, and will be truncated only if the queue limit is exceeded.
    this.connectionsReady = false;
    this.reportDiagnostic({
      event: 'speech_stream_lost',
      reason,
      queuedFrames: this.queuedFrames.length,
    });
    this.startReconnect();
  }

  private hasStableText(): boolean {
    return this.rawHistory.some((final) => final.text.trim().length > 0);
  }

  // Keep fragments in the recovery history, never commit them to the input.
  private truncate(
    reason: VoiceForcedStopReason,
    trigger: VoiceRecoveryReason = reason === 'speech_finish_failed'
      ? 'finish_failed'
      : 'stream_lost',
  ): void {
    if (this.closed || this.transcriptEnded) return;
    this.reportRealtimeAsr(
      this.realtimeAsrStep,
      trigger === 'audio_mismatch' || trigger === 'buffer_overflow' ? 'incomplete' : 'error',
    );
    this.knownAudioGap = true;
    this.unsafeRealtime = true;
    if (this.canRecoverFile) {
      this.useFileOnly();
      return;
    }
    this.reportRecoveryDecision(this.stopRequested ? 'asr_finish' : 'asr_stream', trigger, 'fail');
    this.queuedFrames = [];
    if (this.useRemainingText()) return;
    if (this.hasStableText()) this.callbacks.onForcedStop(reason);
    this.finishWithError();
  }

  private localTranscript(): string {
    const raw = this.rawHistory.map((final) => final.text).join('');
    const segmented = this.ticket?.config.flow && this.asrWinner !== 'file';
    const translation =
      (this.outputLanguageOverride ?? this.ticket?.config.outputLanguage ?? 'auto') !== 'auto';
    const snapshot = segmented && !translation ? this.segmentedSnapshot : undefined;
    return recoverTranscript(
      raw,
      segmented || this.segmentedTimedOut ? this.segmentedPendingText : '',
      snapshot,
    );
  }

  /** When the text channel cannot be delivered, use the existing drafts and transcripts on the local machine for backup. */
  private publishLocalRaw(reason: VoiceRecoveryReason = 'reconnect_exhausted'): void {
    if (this.closed) return;
    const stage = reason === 'refine_timeout' ? 'refine' : 'reconnect';
    const refinedText = this.localTranscript();
    if (
      !this.asrWinner ||
      this.knownAudioGap ||
      !refinedText.trim() ||
      this.ticket?.config.mode === 'command'
    ) {
      this.reportRecoveryDecision(stage, reason, 'fail');
      this.finishWithError(
        SERVICE_FAILURE_MESSAGE,
        true,
        reason === 'refine_timeout' ? 'upstream_unavailable' : 'connection_failed',
      );
      return;
    }
    this.reportRecoveryDecision(stage, reason, 'raw_recovery');
    const detectedLanguage =
      [...this.rawHistory].reverse().find((final) => final.language)?.language ?? null;
    if (this.ticket) delete this.ticket.config.context;
    this.phase = 'settled';
    this.closed = true;
    this.clearTerminalTimer();
    this.reportResultReady('local_raw', 'raw_recovery');
    try {
      this.callbacks.onResult({
        refinedText,
        detectedLanguage,
        wordCount: null,
        quality: 'raw_recovery',
      });
    } finally {
      this.dispose();
    }
  }

  private sendTranscript(message: TranscriptMessage): void {
    if (message.type !== 'asr_started')
      this.coverage.transcript(
        message.type === 'transcript_final',
        message.text ?? '',
        message.endMs,
        message.startMs,
      );
    if (message.type === 'transcript_partial') {
      this.segmentedPendingText = message.text ?? '';
      if (this.ticket?.config.flow) return;
    }
    if (message.type === 'transcript_final') {
      const { type: _type, ...final } = message;
      this.rawHistory.push(final);
      this.segmentedPendingText = '';
      if (this.ticket?.config.flow)
        this.callbacks.onTranscript(this.rawHistory.map((item) => item.text).join(''));
      this.callbacks.onStableTranscript(this.rawHistory.map((item) => item.text).join(''));
      if (this.closed) return;
    }
    // final has been placed in the queue for continuation; the temporary segment at the end is saved independently on this machine.
    if (!this.channelReady || this.pressaySocket?.readyState !== WebSocket.OPEN) {
      // The transcription echo on the server cannot reach this machine at this time: By using the local Raw History, the recovery snapshot of the main process will not stop before the disconnection.
      if (message.type === 'transcript_final') {
        this.callbacks.onTranscript(this.rawHistory.map((final) => final.text).join(''));
      }
      return;
    }
    try {
      this.pressaySocket.send(JSON.stringify(message));
    } catch {
      this.loseChannel('error');
    }
  }

  private parseServerMessage(raw: unknown): SpeechFlowServerMessage | null {
    try {
      const parsed = SPEECH_FLOW_SERVER_MESSAGE_SCHEMA.safeParse(JSON.parse(String(raw)));
      if (!parsed.success) throw new Error('协议不匹配');
      return parsed.data;
    } catch {
      this.reportRecoveryDecision('refine', 'protocol_error', 'fail');
      this.finishWithError();
      return null;
    }
  }

  private handleServerMessage(message: SpeechFlowServerMessage): void {
    switch (message.type) {
      case 'ready':
        return;
      case 'transcript':
        // Two paragraphs do not overlap: only concatenated, no slicing. If pendingText is empty, it means this paragraph is already determined.
        this.callbacks.onTranscript(message.committedText + message.pendingText);
        return;
      case 'draft_snapshot':
        if (this.ticket?.config.flow && message.revision > this.segmentedRevision) {
          this.segmentedSnapshot = message;
          this.segmentedRevision = message.revision;
        }
        this.callbacks.onDraft(message);
        return;
      case 'refining':
        this.callbacks.onRefining();
        return;
      case 'refined': {
        if (this.knownAudioGap) {
          this.reportRecoveryDecision('asr_stream', 'stream_lost', 'fail');
          this.finishWithError(SERVICE_FAILURE_MESSAGE, true, 'upstream_unavailable');
          return;
        }
        const finalReceivedAt = performance.now();
        if (this.ticket) delete this.ticket.config.context;
        this.phase = 'settled';
        this.closed = true;
        this.clearTerminalTimer();
        this.reportResultReady('server', message.quality);
        try {
          this.callbacks.onResult({
            stopSentToFinalReceivedMs:
              this.stopSentAt === null
                ? null
                : Math.min(2147483647, Math.max(0, Math.round(finalReceivedAt - this.stopSentAt))),
            stopSentAt: this.stopSentAt === null ? null : performance.timeOrigin + this.stopSentAt,
            asrFinishedAt:
              this.asrFinishedAt === null ? null : performance.timeOrigin + this.asrFinishedAt,
            finalReceivedAt: performance.timeOrigin + finalReceivedAt,
            refinedText: message.refinedText,
            detectedLanguage: message.detectedLanguage,
            wordCount: message.wordCount,
            quality: message.quality,
          });
        } finally {
          this.dispose();
        }
        return;
      }
      case 'error':
        // Retryable errors (server restart to clear, internal errors) do not end the run; continue with a new connection.
        if (message.retryable) {
          this.loseChannel('retryable_error');
          return;
        }
        this.reportRecoveryDecision('refine', 'server_rejected', 'fail');
        this.finishWithError(
          channelErrorCopy(CHANNEL_ERROR_KEYS[message.reason]),
          message.retryable,
          message.reason,
        );
        return;
    }
  }

  private handlePcmFrame(frame: Uint8Array, realSampleCount: number): void {
    if (this.closed || this.transcriptEnded) return;
    // The main timer starts at confirmation, but the PCM budget includes pre-roll.
    // Apply one boundary to recording and ASR even when the stop IPC arrives late.
    const accepted = Math.min(realSampleCount, SPEECH_RECORDING_MAX_SAMPLES - this.capturedSamples);
    if (accepted <= 0) return;
    if (accepted < realSampleCount) frame.fill(0, accepted * 2);
    this.coverage.audio(frame, accepted);
    this.capturedSamples += accepted;
    this.recording.push(frame, accepted);
    if (this.closed) return;
    this.capturedFrameCount += 1;
    if (this.fileOnly) return;
    // Audio only for vendor streams: Sends as usual during text channel disconnection, no queuing.
    if (this.uploadConfirmed && this.connectionsReady && this.speechStream) {
      if (!this.sendSpeechFrame(frame) && !this.closed && !this.transcriptEnded)
        this.queuedFrames.push(frame);
      return;
    }
    if (this.queuedFrames.length >= MAX_QUEUED_FRAMES) {
      // Before connection, if there is no deliverable content, the process fails; if the provider connection is interrupted for too long, it is terminated, but the identified content is delivered as usual.
      this.truncate('speech_stream_lost', 'buffer_overflow');
      return;
    }
    this.queuedFrames.push(frame);
  }

  private sendSpeechFrame(frame: Uint8Array): boolean {
    if (!this.speechStream) return false;
    if (!this.sentLeadingBoundary) {
      if (!this.speechStream.sendAudio(BOUNDARY_SILENCE)) {
        this.handleSendFailure();
        return false;
      }
      this.sentLeadingBoundary = true;
      this.submittedAudioBytes += BOUNDARY_SILENCE.byteLength;
    }
    if (!this.speechStream.sendAudio(frame)) {
      this.handleSendFailure();
      return false;
    }
    if (!this.sentAnyAudio) {
      this.sentAnyAudio = true;
      this.sendTranscript({ type: 'asr_started' });
      if (this.closed) return false;
    }
    this.sentFrameCount += 1;
    this.submittedAudioBytes += frame.byteLength;
    return true;
  }

  private drainQueuedFrames(): void {
    if (!this.uploadConfirmed || this.closed) return;
    const frames = this.queuedFrames;
    this.queuedFrames = [];
    for (let index = 0; index < frames.length; index += 1) {
      if (this.sendSpeechFrame(frames[index]!)) continue;
      if (!this.closed && !this.transcriptEnded) this.queuedFrames = frames.slice(index);
      return;
    }
  }

  /** The billing duration is calculated by the server based on the time from 'ready' to 'stop', and the client no longer reports the duration upon 'stop'. */
  stop(request?: VoiceStopRequest): void {
    if (this.stopRequested || this.closed) return;
    this.stopRequested = true;
    this.stopRequestedAt = Date.now();
    this.stoppedAtMonotonic = performance.now();
    this.armRealtimeDeadline();
    this.sendRecordingStopped();
    // Continued from the stop: The budget starts from this moment, and even during offline periods, it must be settled.
    this.armReconnectDeadline();
    this.phase = 'sealed';
    this.capture.seal(() => this.completeInput(), request);
  }

  private completeInput(): void {
    void this.recording.seal(true);
    // Not having the invoice yet indicates that preparations are still in progress; the queue is retained, and the file processing will start according to the existing delay budget.
    if (this.knownAudioGap && !this.fileOnly) {
      this.rejectIncomplete();
      return;
    }
    if (this.recoverAtStop) {
      void this.recoverCompleteFile();
      return;
    }
    this.armFallbackTimer();
    this.finishAfterDrain();
  }

  /** Unique exit point: Input seal, dual connection ready, preparation of empty audio buffer and frame number conservation are indispensable. */
  private finishAfterDrain(): void {
    if (
      !this.stopRequested ||
      !this.capture.sealed ||
      this.stopStarted ||
      this.closed ||
      !this.connectionsReady ||
      !this.speechStream
    ) {
      return;
    }
    this.phase = 'draining';
    this.drainQueuedFrames();
    if (this.closed || this.transcriptEnded || this.stopStarted) return;
    if (
      this.queuedFrames.length !== 0 ||
      this.capture.hasPendingSamples ||
      this.capturedFrameCount !== this.sentFrameCount
    ) {
      this.truncate('speech_finish_failed', 'audio_mismatch');
      return;
    }
    this.reportDiagnostic({
      event: 'input_drained',
      capturedFrames: this.capturedFrameCount,
      acceptedFrames: this.sentFrameCount,
    });
    if (this.canRecoverFile && this.supportsAudioProgress) {
      const pending = speechPendingAudioMs({
        submittedSamples: this.recording.samples,
        processedAudioMs: this.processedAudioMs,
        leadingSilenceSamples: this.sentLeadingBoundary ? BOUNDARY_SILENCE.byteLength / 2 : 0,
        sampleRateHz: AUDIO_FORMAT.sampleRateHz,
      });
      this.filePendingAudioMs = Math.round(pending);
      if (pending >= SPEECH_FALLBACK.maxPendingChunks * SPEECH_FALLBACK.chunkMs) {
        this.fileTrigger = 'lag';
        this.useFileOnly();
        return;
      }
    }
    this.stopStarted = true;
    this.phase = 'finishing';
    void this.finishSpeechAndStop();
  }

  private notifyRefining(): void {
    if (this.refiningNotified) return;
    this.refiningNotified = true;
    this.callbacks.onRefining();
  }

  private markAsrFinished(): void {
    this.asrFinishedAt = performance.now();
    this.callbacks.onAsrFinished();
  }

  private async finishSpeechAndStop(): Promise<void> {
    if (this.closed || !this.speechStream || this.phase !== 'finishing') return;
    this.reportRealtimeAsr('finish');
    this.notifyRefining();
    if (this.closed || this.transcriptEnded || !this.speechStream) return;
    const stream = this.speechStream;
    const generation = this.streamGeneration;
    if (!stream.sendAudio(BOUNDARY_SILENCE)) {
      this.truncate('speech_finish_failed', 'send_rejected');
      return;
    }
    this.submittedAudioBytes += BOUNDARY_SILENCE.byteLength;
    this.asrFinishStartedAt = performance.now();
    let result: Awaited<ReturnType<MainSpeechStream['finish']>>;
    try {
      const remaining = Math.max(
        0,
        Math.ceil(SPEECH_FALLBACK.automaticAsrMs - (performance.now() - this.stoppedAtMonotonic!)),
      );
      this.reportDiagnostic({
        event: 'asr_finish_started',
        finishBudgetMs: remaining,
        submittedAudioMs: Math.round(
          (this.submittedAudioBytes * 1000) / (2 * AUDIO_FORMAT.sampleRateHz),
        ),
        ...(this.filePendingAudioMs === undefined
          ? {}
          : { pendingAudioMs: this.filePendingAudioMs }),
      });
      result = remaining === 0 ? 'timeout' : await stream.finish(remaining);
    } catch {
      this.reportRealtimeAsr('finish', 'error');
      this.finishAsrDiagnostic('error');
      result = 'closed';
    }
    this.finishAsrDiagnostic(result === 'incomplete' ? 'error' : result);
    if (
      this.closed ||
      this.transcriptEnded ||
      this.speechStream !== stream ||
      this.streamGeneration !== generation
    )
      return;
    if (result === 'incomplete') return this.rejectIncomplete('receipt_mismatch');
    if (result === 'finalized') {
      this.checkedCoverage = true;
      const reason = this.coverage.rejectionReason(false, this.segmentedPendingText);
      if (reason) return this.rejectIncomplete(reason);
      if (!this.hasStableText() && this.filePending) {
        this.reportRealtimeAsr('finish', 'empty');
        this.useFileOnly();
        return;
      }
    }
    if (result !== 'finalized') {
      this.reportRealtimeAsr('finish', result === 'timeout' ? 'timeout' : 'error');
      // Without a terminal receipt there may still be missing final words.
      this.truncate('speech_finish_failed');
      return;
    }
    if (this.knownAudioGap) {
      this.reportRealtimeAsr('stream', 'incomplete');
      this.rejectIncomplete();
      return;
    }
    if (this.recoverAtStop) {
      this.useFileOnly();
      return;
    }
    if (this.asrWinner) return;
    this.asrWinner = 'realtime';
    this.reportRealtimeAsr('finish', this.hasStableText() ? 'succeeded' : 'empty');
    this.clearRealtimeDeadline();
    this.clearFallbackTimer();
    this.cancelFileAttempt();
    this.markAsrFinished();
    await this.recording.seal(true);
    if (this.closed) return;
    this.transcriptEnded = true;
    this.completeRealtimeTranscript();
  }

  private completeRealtimeTranscript(): void {
    if (this.channelReady) this.sendStop();
    else if (!this.reconnecting) this.publishLocalRaw('reconnect_exhausted');
  }

  /** The final state request is sent only on a single ready connection; each new connection rearms the final state timeout. There is only one `stop` at the end. */
  private sendRecordingStopped(): void {
    if (
      !this.ticket?.config.flow ||
      !this.stopRequested ||
      this.didSendRecordingStopped ||
      !this.channelReady ||
      this.pressaySocket?.readyState !== WebSocket.OPEN
    )
      return;
    try {
      this.pressaySocket.send(
        JSON.stringify({
          type: 'recording_stopped',
          ...(this.outputLanguageOverride
            ? {
                outputLanguage: this.outputLanguageOverride,
                ...(this.resumedRawChars &&
                this.outputLanguageOverride !== this.ticket.config.outputLanguage
                  ? {
                      retargetedPrefix: this.rawHistory
                        .map((item) => item.text)
                        .join('')
                        .slice(0, this.resumedRawChars),
                    }
                  : {}),
              }
            : {}),
        }),
      );
      this.didSendRecordingStopped = true;
    } catch {
      this.loseChannel('error');
    }
  }

  private sendStop(): void {
    this.sendRecordingStopped();
    if (
      this.closed ||
      this.terminalTimer ||
      !this.pressaySocket ||
      this.pressaySocket.readyState !== WebSocket.OPEN
    )
      return;
    this.stopSentAt = performance.now();
    try {
      this.pressaySocket.send(
        JSON.stringify({
          type: 'stop',
          ...(this.ticket?.config.flow
            ? this.segmentedTimedOut
              ? { completion: 'deadline', pendingText: this.segmentedPendingText.slice(0, 20_000) }
              : { completion: 'finalized' }
            : this.outputLanguageOverride
              ? { outputLanguage: this.outputLanguageOverride }
              : {}),
        }),
      );
    } catch {
      this.loseChannel('error');
      return;
    }
    this.armTerminalTimer();
  }

  get hasAudio(): boolean {
    return this.sentAnyAudio || this.queuedFrames.length > 0;
  }

  get durationMs(): number {
    return this.startedAt ? Date.now() - this.startedAt : 0;
  }

  cancel(): void {
    if (this.pressaySocket?.readyState === WebSocket.OPEN) {
      this.pressaySocket.send(JSON.stringify({ type: 'cancel' }));
    }
    this.dispose();
  }

  dispose(): void {
    this.reportRealtimeAsr(this.realtimeAsrStep, 'cancelled');
    this.finishAsrDiagnostic('cancelled');
    if (!this.recording.sealed) void this.recording.seal(false);
    if (this.ticket) delete this.ticket.config.context;
    this.phase = 'settled';
    this.closed = true;
    this.startPressay = null;
    this.pendingContext = null;
    this.clearRealtimeDeadline();
    this.clearFallbackTimer();
    if (this.filePending && this.asrWinner !== 'file') this.cancelFileAttempt();
    this.connectionGeneration += 1;
    this.connectionsReady = false;
    this.channelReady = false;
    this.reconnecting = false;
    this.streamLost = false;
    this.clearReconnectTimer();
    this.clearReconnectDeadline();
    this.unlistenNetwork();
    this.clearConnectTimer();
    this.clearTerminalTimer();
    this.capture.discard();
    this.speechStream?.abort();
    this.speechStream = null;
    this.unsubscribeSpeechEvent?.();
    this.unsubscribeSpeechEvent = null;
    releasePressaySocket(this.pressaySocket);
    this.pressaySocket = null;
    this.queuedFrames = [];
    this.rawHistory = [];
    this.recording.discardCandidate();
  }

  private finishWithError(
    message = SERVICE_FAILURE_MESSAGE,
    retryable = true,
    kind: VoiceFailureKind = 'connection_failed',
  ): void {
    if (this.closed) return;
    this.finishAsrDiagnostic('error');
    this.closed = true;
    try {
      const classified =
        this.audioEncodingFailed &&
        (kind === 'connection_failed' || kind === 'upstream_unavailable')
          ? 'audio_encoding_failed'
          : kind;
      this.callbacks.onError(
        message,
        classified === 'audio_encoding_failed' ? false : retryable,
        classified,
      );
    } finally {
      this.dispose();
    }
  }

  private handleSendFailure(): void {
    if (this.closed || this.transcriptEnded) return;
    if (this.stopRequested) this.truncate('speech_finish_failed', 'send_rejected');
    else this.onStreamFailure('send_rejected');
  }

  /** Diagnosing IPC failure does not allow for the seizure of existing text deliveries, nor does it permit the printing of sensitive content as a substitute. */
  private reportDiagnostic(diagnostic: VoiceRuntimeDiagnostic): void {
    try {
      this.callbacks.onRuntime(diagnostic);
    } catch {
      // The diagnosis only allows for discarding and does not change the oral status.
    }
  }

  private reportRecoveryDecision(
    stage: Extract<VoiceRuntimeDiagnostic, { event: 'recovery_decision' }>['stage'],
    reason: VoiceRecoveryReason,
    action: Extract<VoiceRuntimeDiagnostic, { event: 'recovery_decision' }>['action'],
  ): void {
    const provider = this.streamProvider ?? this.ticket?.speechProvider;
    this.reportDiagnostic({
      event: 'recovery_decision',
      ...(reason === 'pending_preview' ? this.coverage.previewEvidence : {}),
      ...(reason === 'internal_gap' || reason === 'voiced_tail' ? this.coverage.gapEvidence : {}),
      stage,
      reason,
      action,
      ...(provider ? { provider } : {}),
      elapsedMs:
        this.stoppedAtMonotonic === null
          ? 0
          : Math.max(0, performance.now() - this.stoppedAtMonotonic),
      afterStop: this.stopRequested,
      stableChars: this.rawHistory.reduce((sum, final) => sum + final.text.length, 0),
      capturedFrames: this.capturedFrameCount,
      acceptedFrames: this.sentFrameCount,
    });
  }

  private reportResultReady(source: 'server' | 'local_raw', quality: VoiceResultQuality): void {
    const provider = this.streamProvider ?? this.ticket?.speechProvider;
    this.reportDiagnostic({
      event: 'result_ready',
      ...(this.recoveryMatched !== undefined ? { recoveryMatched: this.recoveryMatched } : {}),
      ...(runtimeProfileLabel() === 'DEV'
        ? {
            ...(this.checkedCoverage
              ? { comparison: { ...this.coverage.comparison, rejected: this.unsafeRealtime } }
              : {}),
            ...(this.recoveryDiff ? { recoveryDiff: this.recoveryDiff } : {}),
          }
        : {}),
      source,
      quality,
      coverage:
        this.knownAudioGap || this.segmentedTimedOut
          ? 'partial'
          : this.asrFinishedAt !== null
            ? 'complete'
            : 'unknown',
      ...(provider ? { provider } : {}),
      elapsedMs:
        this.stoppedAtMonotonic === null
          ? 0
          : Math.max(0, performance.now() - this.stoppedAtMonotonic),
      stableChars: this.rawHistory.reduce((sum, final) => sum + final.text.length, 0),
      capturedFrames: this.capturedFrameCount,
      acceptedFrames: this.sentFrameCount,
    });
  }

  private closeConnectionsForReplacement(): void {
    this.finishAsrDiagnostic('cancelled');
    this.connectionGeneration += 1;
    this.connectionsReady = false;
    this.channelReady = false;
    this.speechStream?.abort();
    this.speechStream = null;
    this.unsubscribeSpeechEvent?.();
    this.unsubscribeSpeechEvent = null;
    this.pressaySocket?.close();
    this.pressaySocket = null;
  }

  private waitForConnectTimeout(): Promise<never> {
    this.clearConnectTimer();
    return new Promise((_, reject) => {
      this.connectTimer = setTimeout(
        () => {
          this.reportDiagnostic({ event: 'text_socket', state: 'timeout' });
          reject(new DOMException(SERVICE_FAILURE_MESSAGE, 'TimeoutError'));
        },
        Math.max(0, this.connectDeadlineAt - Date.now()),
      );
    });
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private armTerminalTimer(): void {
    this.clearTerminalTimer();
    const segmented = this.ticket?.config.flow === 'segmented' && this.asrWinner !== 'file';
    this.terminalTimer = setTimeout(
      () => this.publishLocalRaw('refine_timeout'),
      speechTerminalTimeoutMs(segmented),
    );
  }

  /** Do not rely on ticket exchange or finish receipts; end the lost progress of the real-time branch even if file racing fails. */
  private armRealtimeDeadline(): void {
    if (this.realtimeDeadlineTimer || this.closed || this.asrWinner) return;
    const durationMs = (this.recording.samples * 1_000) / AUDIO_FORMAT.sampleRateHz;
    const budgetMs = speechRealtimeDeadlineMs(durationMs);
    this.realtimeDeadlineTimer = setTimeout(
      () => {
        this.realtimeDeadlineTimer = null;
        if (this.closed || this.asrWinner || this.transcriptEnded) return;
        this.reportRealtimeAsr(this.realtimeAsrStep, 'timeout');
        this.finishAsrDiagnostic('timeout');
        this.cancelFileAttempt();
        if (!this.useRemainingText()) this.finishFileFailure();
      },
      Math.max(0, budgetMs - (performance.now() - this.stoppedAtMonotonic!)),
    );
  }

  /** A partial candidate can only be used after complete paths have been exhausted. */
  private useRemainingText(): boolean {
    if (
      this.closed ||
      !this.recording.confirmed ||
      !this.capture.sealed ||
      !this.stopRequested ||
      this.asrWinner ||
      !this.ticket ||
      this.ticket.config.mode === 'command' ||
      !this.localTranscript().trim()
    )
      return false;
    this.asrWinner = 'realtime';
    this.segmentedTimedOut = true;
    this.knownAudioGap = false;
    this.clearRealtimeDeadline();
    this.clearFallbackTimer();
    this.clearReconnectDeadline();
    this.clearReconnectTimer();
    this.transcriptEnded = true;
    this.streamGeneration++;
    this.speechStream?.abort();
    this.speechStream = null;
    this.markAsrFinished();
    if (this.channelReady && this.ticket.config.flow) this.sendStop();
    else this.publishLocalRaw();
    return true;
  }

  private clearRealtimeDeadline(): void {
    if (this.realtimeDeadlineTimer) clearTimeout(this.realtimeDeadlineTimer);
    this.realtimeDeadlineTimer = null;
  }

  private clearTerminalTimer(): void {
    if (this.terminalTimer) clearTimeout(this.terminalTimer);
    this.terminalTimer = null;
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
  if (!socket) return;
  if (socket.readyState !== WebSocket.CONNECTING) {
    socket.close();
    return;
  }
  const timer = setTimeout(() => finish(), HANDSHAKE_RELEASE_TIMEOUT_MS);
  const finish = (): void => {
    clearTimeout(timer);
    socket.onopen = null;
    socket.onerror = null;
    socket.onclose = null;
    if (socket.readyState < WebSocket.CLOSING) socket.close();
  };
  socket.onmessage = null;
  socket.onopen = finish;
  socket.onerror = finish;
  socket.onclose = finish;
}
