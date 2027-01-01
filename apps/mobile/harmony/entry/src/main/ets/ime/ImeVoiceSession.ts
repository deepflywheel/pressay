/**
 * One dictation in the HarmonyOS IME (Provider-Direct, same protocol as Android `PressayVoiceClient`):
 *
 * 1. The mic opens on press and audio goes into a local pre-buffer first; once confirmed, request a run ticket
 *    from Pressay (POST /api/v1/speech/runs).
 * 2. Open two connections at once: the Pressay text channel
 *    (start / transcript_* / stop ↔ ready / transcript / draft_snapshot / refined) and the audio channel
 *    directly to the ASR provider (ProviderAdapters). Once both are ready, send a 200ms silence boundary first,
 *    then drain the pre-buffered audio.
 * 3. Stop: seal the audio, pad the tail frame, send the provider's finalize frame; after the provider
 *    finalizes, send stop on the text channel and wait for the refined text.
 *
 * The mic opens at the press (prepare); confirm() fixes the mode and only then goes to the network. The sealed
 * dictation context rides in the start config.
 * 4. A dropped connection is replaced on a fresh ticket (contracts `speech-continuity.ts`, Android
 *    `startReconnect`): the provider stream gets the audio buffered during the gap, the text channel gets the finals
 *    replayed in order. A gap the old stream left sends the stop to the file transcription when it is allowed.
 * Dictation and translation negotiate segmented speech. Commands always use the legacy channel.
 * Network gating matches Android: nothing goes out when signed out, without data-sending consent, or while
 * the account is switching mid-flight.
 */
import { DICTIONARY_INJECTION_LIMIT } from '../generated/PressayDictionary.generated';
import audio from '@ohos.multimedia.audio';
import bundleManager from '@ohos.bundle.bundleManager';
import http from '@ohos.net.http';
import webSocket from '@ohos.net.webSocket';
import util from '@ohos.util';
import * as codec from 'libpressay_codec.so';
import { PressayStore } from '../pressay/PressayStore';
import { RecordingStore } from '../pressay/RecordingStore';
import { LocalRecorder } from '../pressay/LocalRecorder';
import { transcribeRecordingFile } from '../pressay/FileTranscription';
import hilog from '@ohos.hilog';
import type { rcp } from '@kit.RemoteCommunicationKit';
import {
  AsrDiagnostics,
  ProviderCooldown,
  ProviderWrites,
  durationCueAt,
  fileRecoveryAllowed,
  grantFailureResult,
  hedgeTicketRequest,
  nextDurationTickMs,
  reconnectBackoffMs,
  reconnectBudgetRemainingMs,
  reconnectRetryable,
  HTTP_TIMEOUT_CODE,
  ticketAction,
  ticketAllowsFile,
  speechFallbackDelayMs,
  emptyRecordingDiscarded,
  stopRoute,
  streamLossAction,
  streamLossLeavesGap,
  transportFailureKind,
} from './VoiceRunPolicy';
import type { VoiceFailureKey } from './VoiceFailure';
import type { QuotaSnapshot } from './ImeQuota';
import type {
  ClientAsrDiagnostics,
  FileAsrResult,
  GrantOutcome,
  Hedge,
  HedgeAttempt,
  RealtimeAsrResult,
} from './VoiceRunPolicy';
import { voiceFailureReason, type RunFailureReason } from './RunEvents';
import {
  SPEECH_FALLBACK,
  SEGMENTED_SPEECH_TIMING,
  SPEECH_TICKET,
  SPEECH_TIMING,
} from '../generated/PressayRunPhase.generated';
import {
  CAPTURE_BYTES_PER_MS,
  firstSampleAt,
  handoffOffset,
} from '../pressay/KeyboardCapturePolicy';
import { HostCaptureLink } from './HostCaptureLink';
import type { InputMethodExtensionContext } from '@kit.IMEKit';
import {
  createProviderAdapter,
  ProviderAdapter,
  ProviderDecodeEvent,
  ProviderSessionInput,
  SUPPORTED_PROVIDER_IDS,
} from './ProviderAdapters';

/**
 * Same rule as Android `PressayMobileRuntimeModule.apiBaseUrl` and JS `mobileRuntime.developmentBuild`: a debug HAP
 * talks to the development server through the device loopback (hdc rport 10040), a release HAP to production.
 * The main app's sign-in token comes from the same server, so the two must never disagree.
 */
export const API_BASE_URL =
  bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION)
    .appInfo?.debug === true
    ? 'http://127.0.0.1:10040'
    : 'https://api.pressay.ai';
const providerCooldown = new ProviderCooldown();
const SAMPLE_RATE = 16_000;
/** 200ms silence boundary before the first frame (same value as Android BOUNDARY_SILENCE_BYTES). */
const BOUNDARY_SILENCE_BYTES = (SAMPLE_RATE * 2) / 5;
const PRE_READY_MAX_BYTES = SAMPLE_RATE * 2 * 20;
const CAPTURE_LOG_BYTES = SAMPLE_RATE * 2 * 10;
const CONNECT_TIMEOUT_MS = 20_000;
/** One reconnect attempt (ticket, then both sockets ready) before the next one is scheduled. */
const RECONNECT_ATTEMPT_TIMEOUT_MS = 10_000;
const STREAM_LOST_MESSAGE = 'streamLost';
const CHANNEL_LOST_MESSAGE = 'channelLost';
const TERMINAL_TIMEOUT_MS = 30_000;
/** Longest wait, after a ticket failure, for this run's `/me` to say whether file recovery is allowed. */
const FILE_CAPABILITY_WAIT_MS = 2_000;
const NETWORK_UNAVAILABLE_MESSAGE = 'offline';
/** Whole file recovery (grant, upload, complete, refine) before the run gives up. */
const FILE_RECOVERY_TIMEOUT_MS = 180_000;
/** Text-only refinement of a file transcript. */
const REFINE_TIMEOUT_MS = 60_000;
/** Longest wait for the server to echo the last transcript_final before stop goes out anyway. */
const FINAL_ECHO_WAIT_MS = 1500;

export type VoicePhase = 'idle' | 'listening' | 'refining';

/**
 * Product mode of a run, frozen at the press (Android `PressayRunMode`): translation is `dictation` on the wire
 * plus an `outputLanguage`; command asks the server for the spoken instruction itself (`quality: instruction`).
 */
export type RunMode = 'dictation' | 'translation' | 'command';

export interface RunResult {
  /** Final text: the polished draft, the translation, or (command) the server's tidy instruction. */
  text: string;
  /** Stable transcript of the run (committed + pending); a command takes it as the instruction verbatim. */
  transcript: string;
  quality: string;
  partialAsr?: boolean;
  /** Server run id (a UUID): the keyboard history row's id, like Android. */
  runId: string;
  /** Word count and language from the server's `refined` message; history rows never estimate them. */
  wordCount: number;
  detectedLanguage: string | null;
  /** Recording length, from the press to the stop. */
  durationMs: number;
  /** Local safety recording of the run ('' when none was kept). */
  recordingId: string;
}

export interface VoiceSessionCallbacks {
  onPhase(phase: VoicePhase, delivering?: boolean): void;
  /** Live preview: the refined part plus the not-yet-refined tail. */
  onLive(formatted: string, tail: string): void;
  onLevel(level: number): void;
  onDone(result: RunResult): void;
  /**
   * `recovery` names the way out the keyboard offers: `quota_exhausted` (Upgrade Pro), `client_unsupported`
   * (this build is blocked: update) or `open_app` (sign in, consent or grant the microphone in Pressay). The
   * first two follow the server's error code; `open_app` is the keyboard's own action, not a wire code.
   */
  onFailed(message: VoiceFailureKey, recovery?: KeyboardRecovery, reason?: RunFailureReason): void;
  /**
   * Recording time is running out (Android `onWarning`): a gentle notice from the warning threshold, then a
   * per-second countdown (`urgent`). At the limit the run stops and refines normally.
   */
  onDuration?(remainingMs: number, urgent: boolean): void;
  /** The run ended quietly with no speech heard (not a failure): the run-terminal `run_empty`. */
  onEmpty?(): void;
  onRetry?(temporary: boolean): void;
  onStopped?(): void;
}

export type KeyboardRecovery = 'quota_exhausted' | 'client_unsupported' | 'open_app';

interface Ticket {
  segmented: boolean;
  runId: string;
  channelPath: string;
  ticket: string;
  grant: { provider: string; model: string; credentialSecret: string; websocketUrl: string };
}

/** One hedged ticket attempt's outcome (only `transport` lets the other attempts carry on). */
type TicketAttemptResult =
  | { kind: 'ok'; ticket: Ticket }
  | { kind: 'http'; status: number; code: string; message: VoiceFailureKey }
  | { kind: 'invalid'; message: VoiceFailureKey }
  | { kind: 'transport'; timeout: boolean; message: VoiceFailureKey; code?: number }
  | { kind: 'cancelled' };

/** A file-recovery failure tagged with its diagnostics result. */
class FileAttemptError extends Error {
  constructor(readonly result: FileAsrResult) {
    super(result);
  }
}

/** One automatic file-recovery attempt; `cancelled` once the realtime path won or the run ended. */
interface FileAttempt {
  cancelled: boolean;
  session: rcp.Session | null;
}

export class ImeVoiceSession {
  private capturer: audio.AudioCapturer | null = null;
  private encoder: number | null = null;
  private pressaySocket: webSocket.WebSocket | null = null;
  private providerSocket: webSocket.WebSocket | null = null;
  private adapter: ProviderAdapter | null = null;
  private preReady: Uint8Array[] = [];
  private preReadyBytes = 0;
  private pending = new Uint8Array(0);
  private pressayReady = false;
  private providerReady = false;
  private initialFallbackAttempted = false;
  private preferredProviderId = 'auto';
  private active = false;
  private stopped = false;
  private finishRequested = false;
  private providerFinalized = false;
  private stopSent = false;
  private sentAnyAudio = false;
  private terminated = false;
  private committedRaw = '';
  private pendingSegment = '';
  /** Total length of transcript_final text sent; the server echoes each final back as `committedText`. */
  private sentFinalLength = 0;
  /** stop is held until every final has been echoed (see sendStop). */
  private stopWaiting = false;
  private formatted = '';
  private acceptedRawChars = 0;
  private draftRevision = 0;
  private timers: number[] = [];
  private config: Record<string, unknown> = {};
  private runId = '';
  private startedAt = 0;
  private stoppedAt = 0;

  /** Product mode, settled at confirm (the capsule only knows dictation vs translation on release). */
  private mode: RunMode = 'dictation';
  /** Set by confirm(): until then the mic only fills the pre-buffer and nothing goes out. */
  private confirmed = false;
  private auth: { ownerId: string; accessToken: string } | null = null;

  /** Realtime / file ASR diagnostics for the run-terminal product events (see asrDiagnostics()). */
  private readonly diagnostics = new AsrDiagnostics();
  /** One ticket requestId per run, generated at confirm: every hedged attempt carries it. */
  private ticketRequestId = '';
  private lastTicket = '';
  private continuationTicket = '';
  private continuationRequestId = '';
  private segmented = false;
  private deadline = false;
  private recordingStoppedSent = false;
  private textQueue = Promise.resolve();
  private streamOffsetMs = 0;
  private ticketHedge: Hedge<TicketAttemptResult> | null = null;
  /** The realtime branch was torn down (failed into file mode, or superseded by the file path). */
  private realtimeDropped = false;
  /** Which path produced the ASR result first; the other one is dropped. */
  private asrWinner: 'realtime' | 'file' | null = null;
  /** The file attempt in flight (race or file mode), null when none. */
  private fileAttempt: FileAttempt | null = null;
  private fileTimer: number | null = null;
  /** The last file attempt failed: no second automatic attempt in this run. */
  private fileFailed = false;
  /** A racing file attempt finished with an empty transcript while realtime was still live. */
  private fileEmpty = false;
  /** File grant requestId of this run, while its task is still open on the server. */
  private openFileRequestId: string | null = null;

  // Stream continuity (contracts speech-continuity.ts).
  /** The first activation happened: a replacement stream no longer waits for the text channel. */
  private everActive = false;
  /** PCM bytes (leading boundary included) the current provider stream accepted. */
  private streamSubmittedBytes = 0;
  /** The ready provider stream dropped and a replacement is on its way. */
  private streamLost = false;
  /** A dropped stream took audio it may never have finalized: with file recovery allowed, the stop goes to the file. */
  private knownAudioGap = false;
  private reconnecting = false;
  private reconnectInFlight = false;
  private reconnectAttempt = 0;
  /** Bumped by every attempt and by stopReconnecting(): late results of an older attempt are ignored. */
  private reconnectSerial = 0;
  /** Every final of the run in order; a replacement text channel (a new server run) gets them replayed. */
  private finals: { text: string; language: string | null; startMs?: number; endMs?: number }[] =
    [];

  constructor(
    private readonly store: PressayStore,
    private readonly clientHeader: string,
    private readonly systemLocale: string,
    private readonly callbacks: VoiceSessionCallbacks,
    /**
     * Sealed dictation context (ENCRYPTED_CONTEXT_SCHEMA) captured at the press, or null. Sent only for wire
     * mode dictation (Android `startConfig`).
     */
    private readonly context: Record<string, unknown> | null = null,
    /** Local safety recording of this run (id = the run's local id); null when recording is not possible. */
    private readonly recording: {
      store: RecordingStore;
      id: string;
      practice?: boolean;
    } | null = null,
  ) {}

  private recorder: LocalRecorder | null = null;
  private capturedBytes = 0;
  private sentSourceBytes = 0;
  private providerWrites: ProviderWrites | null = null;

  /** Id of the local recording kept for this run, or '' when none. */
  get recordingId(): string {
    return this.recordingDiscarded || this.recorder?.memoryOnly ? '' : (this.recorder?.id ?? '');
  }
  private recordingDiscarded = false;

  /**
   * Seal the local recording once. A fallback race seals it early, so a later outcome (no speech, cancelled) is
   * written onto the sealed manifest instead of being lost.
   */
  private sealRecording(complete: boolean, extra: Record<string, unknown> = {}): void {
    const recorder = this.recorder;
    if (!recorder) return;
    if (this.recorderSealed) {
      if (
        Object.keys(extra).length > 0 &&
        this.auth &&
        this.recording &&
        this.recording.store.read(this.auth.ownerId, this.recording.id)
      )
        this.recording.store.update(this.auth.ownerId, this.recording.id, extra);
      return;
    }
    this.recorderSealed = true;
    const sealed = recorder.finish(complete, extra);
    this.recorderSealedComplete = complete && sealed?.state === 'sealed';
    if (!sealed) this.recordingDiscarded = true;
  }
  private recorderSealed = false;

  /**
   * A run confirmed silent returns to standby without leaving history (delivery contract, same as iOS and
   * Android), so its local recording is sealed and removed instead of being listed as "Audio is silent.".
   */
  private discardSilentRecording(): void {
    const recorder = this.recorder;
    this.sealRecording(true, { noSpeech: true });
    if (!recorder || !this.recording) return;
    try {
      this.recording.store.remove(recorder.ownerId, recorder.id);
    } catch {
      /* the retention sweep removes it later */
    }
  }
  /** Sealed as complete (the user had stopped): file recovery may still use it. */
  private recorderSealedComplete = false;

  get running(): boolean {
    return (
      !this.terminated &&
      (this.capturer !== null || this.hostLink !== null || this.pressaySocket !== null)
    );
  }

  // MARK: Main-app capture (KeyboardCapturePolicy)

  /** Set once the main app captures for this run (it survives a locked screen); null while the IME's own mic runs. */
  private hostLink: HostCaptureLink | null = null;
  /** In flight while the IME's own microphone closes to hand over to the main app. */
  private handoff: Promise<void> | null = null;
  /** Wall-clock estimate of the IME microphone's first sample (KeyboardCapturePolicy.firstSampleAt). */
  private localFirstSampleAt = 0;
  private stopping = false;

  /** The main app is capturing this run: it keeps recording while the keyboard is hidden or the screen locked. */
  get transferringCapture(): boolean {
    return this.handoff !== null;
  }

  get hostCaptureActive(): boolean {
    return this.hostLink?.active === true;
  }

  /**
   * After confirm, while the keyboard is still visible: ask the main app to own the microphone. Until it does, the
   * IME's own microphone keeps recording; if it never does, nothing changes.
   */
  useHostCapture(context: InputMethodExtensionContext, storeRoot: string, runId: string): void {
    if (!this.confirmed || this.stopped || this.stopping || this.terminated || this.hostLink)
      return;
    if (!this.capturer) return;
    const link: HostCaptureLink = new HostCaptureLink(context, storeRoot, runId, {
      onLive: (hostFirstSampleAt) => {
        if (this.hostLink !== link) return;
        this.handoff = this.handOver(link, hostFirstSampleAt).finally(() => {
          this.handoff = null;
        });
      },
      onUnavailable: () => {
        if (this.hostLink === link) this.hostLink = null;
      },
      onPcm: (bytes) => this.onPcm(bytes),
      onLost: (reason) => {
        if (this.hostLink !== link) return;
        this.hostLink = null;
        hilog.info(0x5052, 'PressayIme', 'host capture lost (%{public}s): stopping', reason);
        void this.stop();
      },
    });
    this.hostLink = link;
    link.request();
  }

  /** Close the IME's own microphone and continue from the matching point of the main app's audio. */
  private async handOver(link: HostCaptureLink, hostFirstSampleAt: number): Promise<void> {
    const capturer = this.capturer;
    this.capturer = null;
    if (capturer) {
      await capturer.stop().catch(() => undefined);
      await capturer.release().catch(() => undefined);
    }
    if (this.hostLink !== link) return;
    const offset = handoffOffset(this.localFirstSampleAt, this.capturedBytes, hostFirstSampleAt);
    // Positive: the two microphones overlapped by that much (skipped); negative: a gap of that much.
    const overlapMs = Math.round(
      this.localFirstSampleAt + this.capturedBytes / CAPTURE_BYTES_PER_MS - hostFirstSampleAt,
    );
    hilog.info(
      0x5052,
      'PressayIme',
      'host capture: handover after %{public}d bytes, host offset %{public}d, overlap %{public}d ms',
      this.capturedBytes,
      offset,
      overlapMs,
    );
    link.begin(offset);
  }

  /** Stop: let the main app flush the tail and deliver it before the audio is sealed. */
  private async finishHostCapture(): Promise<void> {
    if (this.handoff) await this.handoff;
    const link = this.hostLink;
    if (link?.active) await link.finish();
  }

  get isConfirmed(): boolean {
    return this.confirmed;
  }

  /**
   * Press-in (Android `prepare` / `startRecording`): open the mic right away so the first syllable is never
   * lost, buffering up to 20 s in memory. No network until confirm(). Resolves false (after onFailed) when the
   * run cannot start.
   */
  async prepare(): Promise<boolean> {
    const auth = this.store.authSnapshot();
    // The keyboard checks these before it creates a session; these are the last line, with the same way out.
    if (!auth.accessToken || !auth.ownerId) {
      this.needsApp = true;
      this.fail('signIn', 'error', 'authentication_failed');
      return false;
    }
    if (!this.store.hasDataSendingConsent(auth.ownerId)) {
      this.needsApp = true;
      this.fail('consent', 'error', 'input_blocked');
      return false;
    }
    this.auth = { ownerId: auth.ownerId, accessToken: auth.accessToken };
    const encoder = codec.open();
    if (encoder === null) {
      this.fail('encodingUnavailable', 'error', 'audio_encoding_failed');
      return false;
    }
    this.encoder = encoder;
    this.startedAt = Date.now();
    try {
      await this.openMicrophone();
    } catch (error) {
      this.needsApp = true;
      // Only an explicit permission denial establishes that the user blocked microphone access.
      const denied = (error as { code?: number } | null)?.code === 201;
      this.fail('microphone', 'error', denied ? 'microphone_permission_denied' : 'capture_failed');
      return false;
    }
    if (this.terminated) {
      // Cancelled while the mic was opening.
      void this.closeMicrophone();
      return false;
    }
    return true;
  }

  /**
   * The press is confirmed (tap released, or a translation language picked): fix the mode, then request the
   * ticket and open the connections; the pre-buffered audio is drained once both are ready.
   */
  async confirm(
    mode: RunMode,
    outputLanguage: string | null = null,
    /** This run's `/me` read (the keyboard's quota snapshot): its `speechFileCapabilities.enabled` decides
     * whether a broken realtime path may continue from the local recording. */
    account: Promise<QuotaSnapshot | null> | null = null,
  ): Promise<void> {
    if (this.confirmed || this.terminated) return;
    const auth = this.auth;
    if (!auth) return this.fail('signIn', 'error', 'authentication_failed');
    const now = this.store.authSnapshot();
    if (now.ownerId !== auth.ownerId || now.accessToken !== auth.accessToken)
      return this.fail('accountChanged');
    if (!this.store.hasDataSendingConsent(auth.ownerId))
      return this.fail('consent', 'error', 'input_blocked');
    this.confirmed = true;
    this.mode = mode;
    this.fileCapabilityKnown = (account ?? Promise.resolve(null)).then(
      (snapshot) => {
        // Android `requestQuotaSnapshot` updates fileRecoveryEnabled only from a successful `/me`.
        if (snapshot) {
          this.serverFileCapability = snapshot.realtime;
          if (snapshot.realtime && this.lastTicket && !this.continuationTicket)
            this.continuationTicket = this.lastTicket;
        }
      },
      () => undefined,
    );
    const preferences = this.store.preferences(auth.ownerId);
    this.preferredProviderId =
      typeof preferences.speechProvider === 'string' ? preferences.speechProvider : 'auto';
    const spoken = Array.isArray(preferences.spokenLanguages)
      ? preferences.spokenLanguages.filter((v) => typeof v === 'string')
      : [];
    this.config = {
      mode: mode === 'command' ? 'command' : 'dictation',
      outputLanguage: mode === 'translation' && outputLanguage ? outputLanguage : 'auto',
      displayLocale: this.store.displayLocale(this.systemLocale),
      spokenLanguages: spoken.length > 0 ? spoken : ['zh', 'en'],
      vocabulary: this.store.vocabulary(auth.ownerId),
    };
    if (mode !== 'command' && this.context) this.config.context = this.context;
    // The safety recording starts at confirmation with everything captured since the press (Android `confirm`).
    if (this.recording) {
      this.recorder = LocalRecorder.start(
        this.recording.store,
        auth.ownerId,
        this.recording.id,
        mode,
        this.recording.practice === true || this.recording.store.retention(auth.ownerId) === 'none',
      );
      for (const chunk of this.preReady) this.recorder?.append(chunk);
    }
    this.callbacks.onPhase('listening');
    // The 20 s pre-buffer budget counts from the press (Android connectionDeadlineAt).
    this.schedule(
      () => this.fail('connectTimeout', 'timeout'),
      Math.max(1000, CONNECT_TIMEOUT_MS - (Date.now() - this.startedAt)),
      'connect',
    );
    this.armDurationTimers();
    // One requestId for the whole run: hedged attempts must carry the same one so the server never issues a
    // second credential.
    this.ticketRequestId = util.generateRandomUUID(false);
    this.diagnostics.reportRealtime('grant');
    const outcome = await this.requestTicket(
      auth.accessToken,
      this.ticketRequestId,
      undefined,
      providerCooldown.current(auth.ownerId, this.preferredProviderId),
    );
    // Ended, or the file path already won while the ticket was outstanding (recorded as a grant timeout).
    if (this.terminated || this.realtimeDropped) return;
    if (outcome.kind !== 'ok') {
      // The grant failure is recorded the moment it is known, with its real cause.
      this.diagnostics.reportRealtime(
        'grant',
        grantFailureResult(grantOutcomeOf(outcome)) ?? 'error',
      );
      if (outcome.kind === 'http') {
        this.failureCode = outcome.code;
        this.needsApp = ticketAction(outcome.status, outcome.code) === 'reauth';
        if (!ticketAllowsFile(outcome.status, outcome.code, false))
          return this.fail(
            outcome.message,
            'rejected',
            voiceFailureReason(
              ticketAction(outcome.status, outcome.code),
              outcome.status === 408 || outcome.status === 504,
            ),
            false,
          );
      }
      // The device is offline (the server's name did not even resolve): a network failure, never the file path.
      // The IME sandbox cannot ask the network manager (getDefaultNet answers 201 inside an input method), so the
      // ticket's own transport error is the signal (Android `PressayConnectionFailurePolicy`).
      if (outcome.kind === 'transport' && transportFailureKind(outcome.code) === 'network')
        return this.fail(NETWORK_UNAVAILABLE_MESSAGE, 'error', 'network_unavailable', false);
      // File recovery needs the server's word for this account; an unreachable server never gives it, so the run
      // fails here instead of recording on until the user stops (the `/me` read is already in flight).
      await Promise.race([
        this.fileCapabilityKnown,
        new Promise<void>((resolve) => setTimeout(resolve, FILE_CAPABILITY_WAIT_MS)),
      ]);
      if (this.terminated || this.realtimeDropped) return;
      // Out of free quota: the run goes on from the local recording (the server allows file recovery for a
      // quota-backup client), announced as the slower backup with an upgrade offer.
      if (this.failureCode === 'quota_exhausted') this.quotaBackup = true;
      // The client now knows there will be no ticket: an already-stopped run goes to the file right away
      // (fail → enterFileMode → recoverFromFile).
      this.fail(
        outcome.kind === 'cancelled' ? 'connection' : outcome.message,
        'error',
        outcome.kind === 'http'
          ? voiceFailureReason(
              ticketAction(outcome.status, outcome.code),
              outcome.status === 408 || outcome.status === 504,
            )
          : voiceFailureReason(undefined, outcome.kind === 'transport' && outcome.timeout),
      );
      return;
    }
    // Re-check before going out: if the account changed during the round trip, drop this ticket.
    if (!this.checkLogin()) return;
    this.diagnostics.reportRealtime('prepare');
    this.openConnections(outcome.ticket);
  }

  /**
   * Realtime / file ASR diagnostics of this run (the seven optional run-envelope fields of
   * events.contract.ts). Frozen at the run's end: attach the result to every run-terminal product event.
   */
  asrDiagnostics(): ClientAsrDiagnostics {
    return this.diagnostics.freeze();
  }

  /** Text formed so far (refined draft plus the not-yet-refined tail), for an explicit abort (Android). */
  formedText(): string {
    const live = this.segmented || this.draftRevision > 0 ? this.formatted : '';
    const frozen = this.segmented || this.draftRevision > 0 ? this.acceptedRawChars : 0;
    return (live + this.committedRaw.slice(frozen) + this.pendingSegment).trim();
  }

  /** Stable ASR finals only (Android `rawTranscript`). */
  rawTranscript(): string {
    return this.committedRaw;
  }

  get pressedAt(): number {
    return this.startedAt;
  }

  /** Run id the server issued with the ticket; empty before that. */
  get serverRunId(): string {
    return this.runId;
  }

  /** Stop recording: seal the audio, flush the tail frame and the provider's finalize frame; send stop only
   * after the provider finalizes. */
  async stop(): Promise<void> {
    if (this.stopped || this.stopping || this.terminated) return;
    if (!this.confirmed) return this.cancel();
    if (!this.checkLogin()) return;
    this.stopping = true;
    this.stoppedAt = Date.now();
    this.diagnostics.stopped();
    this.callbacks.onStopped?.();
    this.schedule(
      () => {
        if (!this.terminated) {
          this.diagnostics.metrics.slowNoticeMs = this.diagnostics.elapsed();
        }
      },
      SPEECH_FALLBACK.waitNoticeMs,
      'slowNotice',
    );
    this.schedule(
      () => {
        if (this.terminated || this.asrWinner !== null) return;
        this.diagnostics.endFinish('timeout');
        this.cancelFileAttempt();
        if (!this.finishPartial())
          this.fail('refineTimeout', 'timeout', 'service_unavailable', false);
      },
      SPEECH_FALLBACK.automaticAsrMs,
      'automaticDeadline',
    );
    await this.finishHostCapture();
    if (this.terminated) return;
    this.stopped = true;
    this.notifyStopped();
    await this.closeMicrophone();
    if (!this.checkLogin()) return;
    this.callbacks.onPhase('refining');
    if (this.fileMode) {
      void this.recoverFromFile();
      return;
    }
    const route = stopRoute({
      fileRecoveryRequired: false,
      knownAudioGap: this.knownAudioGap,
      canRecoverFile: this.canRecoverFile(),
      command: this.mode === 'command',
    });
    if (route === 'reject_incomplete_command' || (this.knownAudioGap && route !== 'recover_file')) {
      this.fail(STREAM_LOST_MESSAGE, 'incomplete', 'service_unavailable', false);
      return;
    }
    if (route === 'recover_file') {
      // A replacement stream kept the preview going, but the dropped one lost audio: the file has it all.
      hilog.info(0x5052, 'PressayIme', 'stop: known audio gap, transcribing the whole recording');
      this.diagnostics.failRealtime('incomplete');
      this.fail(STREAM_LOST_MESSAGE);
      return;
    }
    // Only the budget after the stop is left for a connection still being replaced.
    this.armReconnectDeadline();
    this.schedule(() => this.fail('refineTimeout', 'timeout'), TERMINAL_TIMEOUT_MS, 'terminal');
    if (this.active) this.finishProvider();
    // Fallback race (all clients' armFallbackTimer): counted from stop, whether the ticket has arrived or not
    // (a stop before the ticket keeps the utterance and waits for the connection). When it fires, the file
    // transcription starts racing the realtime path, which is not torn down; the first ASR result wins.
    if (this.canRecoverFile())
      this.schedule(
        () => this.startFileRace(),
        Math.max(
          0,
          this.stoppedAt + speechFallbackDelayMs(this.stoppedAt - this.startedAt) - Date.now(),
        ),
        'fallback',
      );
  }

  cancel(discard = false): void {
    if (this.terminated) return;
    try {
      if (!discard && this.pressayReady && this.sameLogin())
        this.pressaySocket?.send(JSON.stringify({ type: 'cancel' }));
      if (discard && this.recorder) {
        this.recorder.discard();
        this.recordingDiscarded = true;
      } else this.sealRecording(this.stopped, { cancelled: true });
    } finally {
      this.close();
      this.callbacks.onPhase('idle');
    }
  }

  private sameLogin(): boolean {
    const auth = this.auth;
    if (!auth) return false;
    const current = this.store.authSnapshot();
    return (
      current.ownerId === auth.ownerId &&
      current.accessToken === auth.accessToken &&
      this.store.hasDataSendingConsent(auth.ownerId)
    );
  }

  /** The app and IME are separate processes. A detached keyboard receives no UI event on sign-out. */
  private checkLogin(): boolean {
    if (this.terminated) return false;
    if (this.sameLogin()) return true;
    this.cancel();
    this.store.onSessionInvalidated?.();
    return false;
  }

  // MARK: Audio capture

  private async openMicrophone(): Promise<void> {
    const capturer = await audio.createAudioCapturer({
      streamInfo: {
        samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000,
        channels: audio.AudioChannel.CHANNEL_1,
        sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
        encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
      },
      capturerInfo: { source: audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION, capturerFlags: 0 },
    });
    capturer.on('readData', (buffer: ArrayBuffer) =>
      this.onPcm(new Uint8Array(buffer.slice(0, buffer.byteLength - (buffer.byteLength % 2)))),
    );
    capturer.on('audioInterrupt', (event: audio.InterruptEvent) => {
      hilog.info(
        0x5052,
        'PressayIme',
        'capture interrupt: force=%{public}d hint=%{public}d',
        event.forceType,
        event.hintType,
      );
      if (
        event.forceType === audio.InterruptForceType.INTERRUPT_FORCE &&
        event.hintType !== audio.InterruptHint.INTERRUPT_HINT_RESUME
      ) {
        void this.stop();
      }
    });
    this.capturer = capturer;
    await capturer.start();
  }

  private async closeMicrophone(): Promise<void> {
    const link = this.hostLink;
    this.hostLink = null;
    link?.close(this.stopped ? 'stop' : 'cancel');
    const capturer = this.capturer;
    this.capturer = null;
    if (!capturer) return;
    try {
      await capturer.stop();
    } catch {
      /* already stopped */
    }
    await capturer.release().catch(() => undefined);
  }

  private onPcm(bytes: Uint8Array): void {
    if (this.stopped || bytes.length === 0 || !this.checkLogin()) return;
    // A heartbeat every 10 s of audio: shows in hilog that capture keeps running (e.g. with the screen locked).
    const before = Math.floor(this.capturedBytes / CAPTURE_LOG_BYTES);
    if (this.capturedBytes === 0) this.localFirstSampleAt = firstSampleAt(Date.now(), bytes.length);
    this.capturedBytes += bytes.length;
    if (Math.floor(this.capturedBytes / CAPTURE_LOG_BYTES) !== before)
      hilog.info(
        0x5052,
        'PressayIme',
        'capture: %{public}d s',
        Math.round(this.capturedBytes / (SAMPLE_RATE * 2)),
      );
    // The level meter only moves once the press is confirmed (Android forwards levels when voiceConfirmed).
    if (this.confirmed) {
      this.callbacks.onLevel(level(bytes));
      if (!this.recorderSealed) this.recorder?.append(bytes);
    }
    // File mode: the recording is the only destination now.
    if (this.fileMode) return;
    if (this.active) {
      this.appendPending(bytes);
      if (!this.drain(false)) this.fail('send');
      return;
    }
    // Buffer audio until the connections are ready (up to 20 seconds), then drain in order so the start is
    // never lost. Past that, fail rather than silently drop speech (Android).
    if (this.preReadyBytes + bytes.length > PRE_READY_MAX_BYTES) {
      // A replacement stream that has not come within the buffer: the file (or what was recognised) takes over.
      if (this.streamLost) this.giveUpStream();
      else if (this.confirmed) this.fail('connectTimeout', 'timeout');
      else this.cancel();
      return;
    }
    this.preReady.push(bytes);
    this.preReadyBytes += bytes.length;
  }

  private appendPending(bytes: Uint8Array): void {
    const merged = new Uint8Array(this.pending.length + bytes.length);
    merged.set(this.pending, 0);
    merged.set(bytes, this.pending.length);
    this.pending = merged;
  }

  /** The single send path: slice by the provider's frame size, Opus-encode, and send; prepend the silence
   * boundary before the first frame. */
  private drain(includeTail: boolean): boolean {
    const socket = this.providerSocket;
    const adapter = this.adapter;
    if (!socket || !adapter || this.encoder === null) return false;
    const frameBytes = adapter.networkFrameBytes;
    let offset = 0;
    while (
      this.pending.length - offset >= frameBytes ||
      (includeTail && offset < this.pending.length)
    ) {
      const sourceBytes = Math.min(frameBytes, this.pending.length - offset);
      // Soniox accepts a tail frame of any length; Bailian requires full frames, so the tail is zero-padded.
      const frame =
        sourceBytes === frameBytes || adapter.providerId === 'soniox'
          ? this.pending.slice(offset, offset + sourceBytes)
          : (() => {
              const padded = new Uint8Array(frameBytes);
              padded.set(this.pending.slice(offset));
              return padded;
            })();
      if (!this.sendAudio(frame)) return false;
      if (!this.sentAnyAudio && sourceBytes > 0) {
        this.sentAnyAudio = true;
        this.sendText({ type: 'asr_started' });
      }
      this.sentSourceBytes += sourceBytes;
      offset += sourceBytes;
    }
    this.pending = this.pending.slice(offset);
    return true;
  }

  private sendProvider(data: string | ArrayBuffer): void {
    const socket = this.providerSocket;
    if (socket) this.providerWrites?.send(() => socket.send(data));
  }

  private sendAudio(pcm: Uint8Array): boolean {
    if (!this.checkLogin()) return false;
    const pages = codec.write(
      this.encoder!,
      pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength),
    );
    if (pages === null) return false;
    if (!this.providerSocket || !this.providerWrites) return false;
    if (pages.byteLength > 0) this.sendProvider(pages);
    this.streamSubmittedBytes += pcm.byteLength;
    return true;
  }

  // MARK: Ticket and connections

  /**
   * POST /api/v1/speech/runs, hedged (contracts `hedgeTicketRequest`, SPEECH_TICKET budget): the same requestId on
   * every attempt, each on its own http instance (a new connection) with the remaining budget as its
   * connect/read timeout; the first HTTP answer wins and the other requests are destroyed.
   */
  private async requestTicket(
    accessToken: string,
    /** A reconnect asks for a new run: a new requestId, or the server would replay the run's first ticket. */
    requestId: string = this.ticketRequestId,
    fallbackFromProviderId?: string,
    avoidProviderId?: string,
  ): Promise<TicketAttemptResult> {
    if (this.continuationTicket) this.continuationRequestId ||= requestId;
    const body = JSON.stringify({
      ...(this.continuationTicket
        ? { continuationTicket: this.continuationTicket, requestId: this.continuationRequestId }
        : { requestId }),
      preferredProviderId: this.preferredProviderId,
      supportedProviderIds: SUPPORTED_PROVIDER_IDS,
      ...(fallbackFromProviderId
        ? { fallbackFromProviderId }
        : avoidProviderId
          ? { avoidProviderId }
          : {}),
    });
    const hedge = hedgeTicketRequest<TicketAttemptResult>(
      (_attempt, timeoutMs) => this.sendTicketAttempt(accessToken, body, timeoutMs),
      {
        classify: (result) =>
          result.kind === 'transport' || result.kind === 'cancelled' ? 'transport' : 'settle',
        timedOut: () => ({
          kind: 'transport',
          timeout: true,
          message: 'connectTimeout',
        }),
        cancelled: () => ({ kind: 'cancelled' }),
        // The run's own ticket wait and request count: the samples that tune the hedge delay.
        onSettled: (stats) => this.diagnostics.reportGrantWait(stats),
      },
    );
    this.ticketHedge = hedge;
    try {
      return await hedge.promise;
    } finally {
      if (this.ticketHedge === hedge) this.ticketHedge = null;
    }
  }

  private sendTicketAttempt(
    accessToken: string,
    body: string,
    timeoutMs: number,
  ): HedgeAttempt<TicketAttemptResult> {
    const request = http.createHttp();
    let destroyed = false;
    const destroy = (): void => {
      if (destroyed) return;
      destroyed = true;
      try {
        request.destroy();
      } catch {
        /* already destroyed */
      }
    };
    const promise = request
      .request(`${API_BASE_URL}/api/v1/speech/runs`, {
        method: http.RequestMethod.POST,
        header: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: `Bearer ${accessToken}`,
          'X-DF-Client': this.clientHeader,
          'X-DF-Client-Capabilities': 'quota-backup',
          ...(this.mode === 'command' ? {} : { 'X-DF-Speech-Flow': 'segmented' }),
        },
        extraData: body,
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      })
      .then(
        (response): TicketAttemptResult => {
          destroy();
          if (response.responseCode === 401)
            this.store.invalidateSession(accessToken, response.header);
          return parseTicketResponse(response.responseCode, String(response.result));
        },
        (error: Error & { code?: number }): TicketAttemptResult => {
          destroy();
          return {
            kind: 'transport',
            code: error?.code,
            timeout: error?.code === HTTP_TIMEOUT_CODE,
            message: error?.code === HTTP_TIMEOUT_CODE ? 'connectTimeout' : 'connection',
          };
        },
      );
    return { promise, cancel: destroy };
  }

  private rememberTicket(ticket: Ticket): void {
    this.lastTicket = ticket.ticket;
    if (ticket.segmented || this.serverFileCapability || this.continuationTicket) {
      if (this.continuationTicket !== ticket.ticket) this.continuationRequestId = '';
      this.continuationTicket = ticket.ticket;
    }
  }

  private openConnections(ticket: Ticket): void {
    this.rememberTicket(ticket);
    const adapter = createProviderAdapter(ticket.grant.provider);
    if (!adapter) return this.fail('service');
    const host = hostOf(ticket.grant.websocketUrl);
    if (!ticket.grant.websocketUrl.startsWith('wss://') || !adapter.isTrustedHost(host))
      return this.fail('untrusted');
    this.adapter = adapter;
    this.runId = ticket.runId;
    this.diagnostics.metrics.provider = ticket.grant.provider;
    this.diagnostics.reportRealtime('connect');
    this.openPressaySocket(ticket);
    this.openProviderSocket(ticket, adapter);
  }

  /** Segmented channels do not echo finals. Serialize writes so stop cannot overtake the tail. */
  private sendText(message: Record<string, unknown>): void {
    const socket = this.pressaySocket;
    if (!socket || !this.pressayReady) return;
    this.textQueue = this.textQueue
      .then(async () => {
        if (socket !== this.pressaySocket || !this.checkLogin()) return;
        if (!(await socket.send(JSON.stringify(message)))) this.onChannelLost(socket, 'error');
      })
      .catch(() => this.onChannelLost(socket, 'error'));
  }

  private notifyStopped(): void {
    if (!this.segmented || !this.stopped || !this.pressayReady || this.recordingStoppedSent) return;
    this.recordingStoppedSent = true;
    this.sendText({ type: 'recording_stopped' });
  }

  private openPressaySocket(ticket: Ticket): void {
    this.textQueue = Promise.resolve();
    this.recordingStoppedSent = false;
    this.segmented = ticket.segmented && this.mode !== 'command';
    this.draftRevision = 0;
    if (!this.segmented) {
      this.formatted = '';
      this.acceptedRawChars = 0;
    }
    const socket = webSocket.createWebSocket();
    this.pressaySocket = socket;
    const url = `${API_BASE_URL.replace(/^http/, 'ws')}${ticket.channelPath}?ticket=${encodeURIComponent(ticket.ticket)}`;
    socket.on('open', () => {
      if (this.pressaySocket !== socket || !this.checkLogin()) return;
      // The run identity is already encoded in the channel path (issued by the server); start only declares
      // the configuration.
      const config = this.segmented
        ? {
            ...this.config,
            flow: 'segmented',
            ...(this.acceptedRawChars > 0
              ? {
                  resume: {
                    formattedText: this.formatted,
                    acceptedRawChars: this.acceptedRawChars,
                  },
                }
              : {}),
          }
        : this.config;
      socket.send(JSON.stringify({ type: 'start', config }));
    });
    socket.on('message', (_error, data) => {
      if (this.pressaySocket !== socket || typeof data !== 'string') return;
      try {
        this.onPressayMessage(JSON.parse(data) as Record<string, unknown>);
      } catch {
        this.fail('response');
      }
    });
    socket.on('error', () => this.onChannelLost(socket, 'error'));
    socket.on('close', () => this.onChannelLost(socket, 'closed'));
    socket.connect(url, { header: { 'X-DF-Client': this.clientHeader } });
  }

  private openProviderSocket(ticket: Ticket, adapter: ProviderAdapter): void {
    const terms = (this.config.vocabulary as { word: string }[]).map((entry) => entry.word);
    if (
      ticket.grant.provider === 'soniox' &&
      terms.length < DICTIONARY_INJECTION_LIMIT &&
      !terms.some((word: string) => word.trim().toLowerCase() === 'pressay')
    ) {
      terms.push('Pressay');
    }
    const input: ProviderSessionInput = {
      model: ticket.grant.model,
      credentialSecret: ticket.grant.credentialSecret,
      websocketUrl: ticket.grant.websocketUrl,
      sampleRateHz: SAMPLE_RATE,
      // Injected vocabulary → provider bias terms: surface forms only; misheard forms go only to cloud
      // refinement and are never fed to ASR.
      terms: terms,
      languageHints: this.config.spokenLanguages as string[],
    };
    const socket = webSocket.createWebSocket();
    this.providerSocket = socket;
    const writes = new ProviderWrites(() => this.onProviderLost(socket, 'error'));
    this.providerWrites = writes;
    if (!this.initialFallbackAttempted && !this.reconnecting) {
      const halfBudgetMs = Math.max(
        0,
        Math.min(
          SPEECH_TICKET.connectTimeoutMs,
          CONNECT_TIMEOUT_MS - (Date.now() - this.startedAt),
        ) / 2,
      );
      const timeoutMs =
        ticket.grant.provider === 'soniox'
          ? Math.min(halfBudgetMs, SPEECH_TICKET.sonioxPrimaryConnectTimeoutMs)
          : halfBudgetMs;
      this.schedule(
        () => {
          if (!this.providerReady) this.onProviderLost(socket, 'error');
        },
        timeoutMs,
        'primaryProvider',
      );
    }
    socket.on('open', () => {
      if (this.providerSocket !== socket || !this.checkLogin()) return;
      for (const message of adapter.openMessages(input)) this.sendProvider(message);
      if (adapter.readyOnOpen) this.onProviderReady();
    });
    socket.on('message', (_error, data) => {
      if (this.providerSocket !== socket || typeof data !== 'string') return;
      try {
        for (const event of adapter.decode(JSON.parse(data) as Record<string, unknown>))
          if (event.kind === 'finalized' && this.finishRequested) {
            writes.finalize(() => {
              if (this.providerSocket === socket) this.onProviderEvent(event);
            });
          } else if (!writes.ended) this.onProviderEvent(event);
      } catch {
        this.fail('recognition');
      }
    });
    socket.on('error', () => this.onProviderLost(socket, 'error'));
    socket.on('close', () => {
      if (!this.providerFinalized && !writes.ended) this.onProviderLost(socket, 'closed');
    });
    socket.connect(adapter.buildUrl(input), { header: adapter.headers(input) });
  }

  private onPressayMessage(message: Record<string, unknown>): void {
    if (!this.checkLogin()) return;
    switch (message.type) {
      case 'ready':
        this.pressayReady = true;
        // Replay only the finals not covered by a resumed snapshot.
        if (this.everActive) this.replayFinals();
        this.notifyStopped();
        this.maybeActivate();
        this.maybeEndReconnect();
        if (this.providerFinalized) this.sendStop();
        break;
      case 'transcript':
        // The contract guarantees the two parts do not overlap: concatenate only, never slice.
        this.committedRaw = String(message.committedText ?? '');
        this.pendingSegment = String(message.pendingText ?? '');
        this.emitLive();
        if (this.stopWaiting && this.committedRaw.length >= this.sentFinalLength) this.sendStop();
        break;
      case 'draft_snapshot': {
        const revision = Number(message.revision ?? 0);
        if (revision > this.draftRevision) {
          this.draftRevision = revision;
          this.formatted = String(message.formattedText ?? '');
          this.acceptedRawChars = Math.max(0, Number(message.acceptedRawChars ?? 0));
          this.emitLive();
        }
        break;
      }
      case 'refining':
        this.callbacks.onPhase('refining');
        break;
      case 'refined': {
        this.diagnostics.metrics.refinementEndMs = this.diagnostics.elapsed();
        if (this.knownAudioGap && this.asrWinner !== 'file')
          return this.fail(STREAM_LOST_MESSAGE, 'incomplete');
        const refined = typeof message.refinedText === 'string' ? message.refinedText : '';
        if (!refined.trim()) {
          if (this.hasRecoveryText()) return this.deliverLocalTranscript();
          return this.fail('empty');
        }
        const done = this.callbacks.onDone;
        this.sealRecording(true);
        this.abandonFileTask();
        const result: RunResult = {
          text: refined,
          transcript: this.committedRaw + this.pendingSegment,
          partialAsr: this.deadline,
          quality: String(message.quality ?? 'formatted'),
          runId: this.runId,
          wordCount:
            typeof message.wordCount === 'number' &&
            Number.isInteger(message.wordCount) &&
            message.wordCount >= 0
              ? message.wordCount
              : -1,
          detectedLanguage:
            typeof message.detectedLanguage === 'string' ? message.detectedLanguage : null,
          durationMs: Math.max(0, (this.stoppedAt || Date.now()) - this.startedAt),
          recordingId: this.recordingId,
        };
        this.close();
        this.callbacks.onPhase('idle', true);
        done(result);
        break;
      }
      case 'error': {
        const reason = String(message.reason ?? '');
        // No speech heard (same meaning as Android PressayChannelOutcomePolicy.isSilentEmpty): end quietly,
        // not a failure.
        if (reason === 'no_speech_detected') {
          if (this.hasRecoveryText()) return this.deliverLocalTranscript();
          this.diagnostics.reportRealtime(this.diagnostics.realtimeStep, 'empty');
          this.discardSilentRecording();
          this.abandonFileTask();
          this.close();
          this.callbacks.onPhase('idle');
          this.callbacks.onEmpty?.();
          return;
        }
        this.fail(
          voiceErrorMessage(reason),
          reason === 'quota_exhausted' ? 'rejected' : 'error',
          voiceFailureReason(ticketAction(0, reason), false),
        );
        break;
      }
      default:
        break;
    }
  }

  private onProviderReady(): void {
    this.clearTimer('primaryProvider');
    this.providerReady = true;
    this.maybeActivate();
  }

  private onProviderEvent(event: ProviderDecodeEvent): void {
    if (this.providerFinalized || this.terminated || this.realtimeDropped) return;
    if (!this.checkLogin()) return;
    switch (event.kind) {
      case 'audioProgress':
        this.diagnostics.metrics.processedAudioMs = Math.round(event.processedAudioMs);
        break;
      case 'ready':
        this.onProviderReady();
        break;
      case 'transcript': {
        this.diagnostics.text(this.startedAt);
        if (!event.isFinal) {
          if (this.segmented) {
            this.pendingSegment = event.text;
            this.emitLive();
          } else this.sendText({ type: 'transcript_partial', text: event.text });
          break;
        }
        const final = {
          text: event.text,
          language: event.language,
          ...(this.segmented && event.startMs !== undefined
            ? { startMs: event.startMs + this.streamOffsetMs }
            : {}),
          ...(this.segmented && event.endMs !== undefined
            ? { endMs: event.endMs + this.streamOffsetMs }
            : {}),
        };
        this.finals.push(final);
        this.sentFinalLength += final.text.length;
        if (this.segmented) {
          this.committedRaw += final.text;
          this.pendingSegment = '';
          this.emitLive();
        }
        this.sendFinal(final);
        break;
      }
      case 'finalized': {
        if (!this.finishRequested) return this.fail('earlyEnd');
        if (
          this.knownAudioGap ||
          this.pending.length !== 0 ||
          this.sentSourceBytes !== this.capturedBytes
        ) {
          this.diagnostics.metrics.coverageReason = this.knownAudioGap
            ? 'known_gap'
            : 'audio_mismatch';
          return this.truncate();
        }
        if (!this.sentFinalLength && this.fileAttempt !== null) {
          this.diagnostics.reportRealtime('finish', 'empty');
          this.dropRealtime();
          return;
        }
        this.providerFinalized = true;
        this.diagnostics.endFinish('finalized');
        // A complete final covering the whole recording (every frame plus the tail went out before finish).
        this.diagnostics.reportRealtime('finish', this.sentFinalLength > 0 ? 'succeeded' : 'empty');
        this.claimRealtimeWin();
        this.sendStop();
        break;
      }
      case 'failure':
        // The provider ended the session with an error message: the same as losing the stream.
        if (this.providerSocket) this.onProviderLost(this.providerSocket, 'error');
        break;
      default:
        break;
    }
  }

  /** Both connections are ready: send the silence boundary and drain the pre-buffered audio; if already
   * stopped, finish immediately. */
  private maybeActivate(): void {
    if (this.active || !this.providerReady || this.terminated) return;
    // The first activation waits for both connections; a replacement stream does not wait for the text channel
    // (its finals are kept and replayed).
    if (!this.everActive && !this.pressayReady) return;
    const replacement = this.everActive;
    this.active = true;
    this.everActive = true;
    this.streamLost = false;
    this.clearTimer('connect');
    if (!replacement) this.diagnostics.reportRealtime('stream');
    else
      hilog.info(
        0x5052,
        'PressayIme',
        'provider stream replaced: draining %{public}d buffered bytes',
        this.preReadyBytes,
      );
    if (!this.sendAudio(new Uint8Array(BOUNDARY_SILENCE_BYTES)))
      return this.fail('encode', 'error', 'audio_encoding_failed');
    for (const chunk of this.preReady) this.appendPending(chunk);
    this.preReady = [];
    this.preReadyBytes = 0;
    if (!this.drain(false)) return this.fail('send');
    this.maybeEndReconnect();
    if (this.stopped) this.finishProvider();
  }

  private finishProvider(): void {
    if (this.finishRequested || this.providerFinalized || !this.active) return;
    this.finishRequested = true;
    this.diagnostics.reportRealtime('finish');
    if (!this.drain(true)) return this.fail('send');
    const tail = codec.finish(this.encoder!);
    if (tail === null) return this.fail('encode', 'error', 'audio_encoding_failed');
    if (tail.byteLength > 0) this.sendProvider(tail);
    for (const message of this.adapter!.finishMessages()) this.sendProvider(message);
    // asrFinishWaitMs counts from the provider finish until this attempt ends.
    const submitted = Math.round((this.streamSubmittedBytes * 1000) / (SAMPLE_RATE * 2));
    this.diagnostics.metrics.submittedAudioMs = submitted;
    if (this.diagnostics.metrics.processedAudioMs != null)
      this.diagnostics.metrics.pendingAudioMs = Math.max(
        0,
        submitted - Number(this.diagnostics.metrics.processedAudioMs),
      );
    this.diagnostics.beginFinish(this.stoppedAt + SPEECH_FALLBACK.automaticAsrMs - Date.now());
  }

  private finishPartial(): boolean {
    if (
      this.terminated ||
      this.asrWinner ||
      !this.stopped ||
      this.mode === 'command' ||
      !this.formedText().trim()
    )
      return false;
    this.diagnostics.metrics.partial = true;
    this.deadline = true;
    this.knownAudioGap = false;
    this.providerFinalized = true;
    this.claimRealtimeWin();
    if (!this.realtimeDropped && this.segmented && this.pressayReady && this.pressaySocket)
      this.sendStop();
    else this.deliverLocalTranscript();
    return true;
  }

  /**
   * The last finals usually arrive in the same provider message as "finalized", so stop would be sent right
   * behind them. HarmonyOS WebSocket sends are asynchronous and two back-to-back sends can reach the server out
   * of order; a stop that overtakes the final makes the server see an empty transcript (`no_speech_detected`),
   * which a command run cannot recover from. Hold stop until the server has echoed every final, with a short
   * cap so a lost echo never hangs the run.
   */
  private sendStop(force = false): void {
    if (!this.pressayReady || this.stopSent) return;
    if (!this.segmented && !force && this.committedRaw.length < this.sentFinalLength) {
      if (!this.stopWaiting) {
        this.stopWaiting = true;
        this.schedule(() => this.sendStop(true), FINAL_ECHO_WAIT_MS, 'finalEcho');
      }
      return;
    }
    this.stopWaiting = false;
    this.diagnostics.metrics.refinementStartMs = this.diagnostics.elapsed();
    this.stopSent = true;
    this.notifyStopped();
    if (!this.segmented) return this.sendText({ type: 'stop' });
    this.sendText(
      this.deadline
        ? { type: 'stop', completion: 'deadline', pendingText: this.pendingSegment.slice(0, 20000) }
        : { type: 'stop', completion: 'finalized' },
    );
    this.clearTimer('terminal');
    this.schedule(
      () => {
        if (!this.checkLogin()) return;
        if (this.formedText()) this.deliverLocalTranscript();
        else this.fail('refineTimeout', 'timeout');
      },
      SEGMENTED_SPEECH_TIMING.REFINE_TIMEOUT_MS,
      'terminal',
    );
  }

  private emitLive(): void {
    const live = this.segmented || this.draftRevision > 0 ? this.formatted : '';
    const frozen = this.segmented || this.draftRevision > 0 ? this.acceptedRawChars : 0;
    this.callbacks.onLive(live, this.committedRaw.slice(frozen) + this.pendingSegment);
  }

  // MARK: Stream continuity (contracts speech-continuity.ts, Android `loseStream` / `loseChannel` / `reconnect`)

  /** The provider stream failed or closed before it finalized. */
  private onProviderLost(socket: webSocket.WebSocket, result: 'error' | 'closed'): void {
    if (this.terminated || this.providerFinalized || this.providerSocket !== socket) return;
    // A replacement stream that never became ready: this attempt failed, the next one follows.
    if (this.streamLost && this.reconnecting) {
      this.reconnectAttemptFailed();
      return;
    }
    if (
      !this.active &&
      !this.providerReady &&
      !this.initialFallbackAttempted &&
      this.adapter &&
      this.auth &&
      !this.realtimeDropped
    ) {
      if (this.preferredProviderId === 'auto')
        providerCooldown.remember(this.auth.ownerId, this.adapter.providerId);
      this.initialFallbackAttempted = true;
      void this.tryAlternateProvider(this.adapter.providerId, this.auth);
      return;
    }
    this.diagnostics.endFinish(result);
    // The first connection never carried audio: nothing to resume yet (the 20 s connect budget applies).
    if (!this.active) return this.fail(result === 'error' ? 'streamConnect' : STREAM_LOST_MESSAGE);
    hilog.warn(
      0x5052,
      'PressayIme',
      'provider stream %{public}s at %{public}d s (stopped=%{public}s)',
      result,
      Math.round((Date.now() - this.startedAt) / 1_000),
      String(this.stopped),
    );
    switch (streamLossAction({ stopped: this.stopped, canRecoverFile: this.canRecoverFile() })) {
      case 'recover_file':
        this.fail(STREAM_LOST_MESSAGE);
        return;
      case 'truncate':
        this.truncate();
        return;
      case 'reconnect':
        this.loseStream();
        return;
    }
  }

  /**
   * Still listening: keep capturing into the pre-buffer and open a replacement stream on a fresh ticket. The audio
   * the dropped stream accepted is not replayed; whether that leaves a gap decides the stop route.
   */
  private loseStream(): void {
    if (this.streamLost) return;
    this.streamLost = true;
    if (this.auth && this.adapter && this.preferredProviderId === 'auto')
      providerCooldown.remember(this.auth.ownerId, this.adapter.providerId);
    this.knownAudioGap ||= streamLossLeavesGap({
      submittedBytes: this.streamSubmittedBytes,
      leadingBoundaryBytes: BOUNDARY_SILENCE_BYTES,
    });
    // As desktop: the realtime attempt records the break at the stream step, whatever the replacement does.
    this.diagnostics.failRealtime('error');
    this.dropProviderSocket();
    // The partial frame not yet sent leads the buffer for the replacement stream.
    if (this.pending.length > 0) {
      this.preReady.unshift(this.pending);
      this.preReadyBytes += this.pending.length;
      this.pending = new Uint8Array(0);
    }
    hilog.warn(
      0x5052,
      'PressayIme',
      'provider stream lost: reconnecting (gap=%{public}s)',
      String(this.knownAudioGap),
    );
    this.startReconnect();
  }

  private async tryAlternateProvider(
    failed: string,
    auth: { ownerId: string; accessToken: string },
  ): Promise<void> {
    this.clearTimer('primaryProvider');
    this.dropProviderSocket();
    const old = this.pressaySocket;
    this.pressaySocket = null;
    this.pressayReady = false;
    old?.close().catch(() => undefined);
    const ownerIsCurrent = () => {
      const latest = this.store.authSnapshot();
      return (
        latest.ownerId === auth.ownerId &&
        latest.accessToken === auth.accessToken &&
        this.store.hasDataSendingConsent(auth.ownerId)
      );
    };
    if (!ownerIsCurrent()) return this.fail('accountChanged');
    this.diagnostics.reportRealtime('grant');
    const outcome = await this.requestTicket(
      auth.accessToken,
      util.generateRandomUUID(false),
      failed,
    );
    if (this.terminated || this.realtimeDropped) return;
    if (!ownerIsCurrent()) return this.fail('accountChanged');
    if (outcome.kind === 'http') return this.rejectReplacement(outcome);
    if (outcome.kind !== 'ok' || outcome.ticket.grant.provider === failed)
      return this.fail('streamConnect');
    this.openConnections(outcome.ticket);
  }

  private rejectReplacement(outcome: Extract<TicketAttemptResult, { kind: 'http' }>): void {
    this.failureCode = outcome.code;
    this.needsApp = ticketAction(outcome.status, outcome.code) === 'reauth';
    this.stopReconnecting();
    this.fail(
      outcome.message,
      'rejected',
      voiceFailureReason(
        ticketAction(outcome.status, outcome.code),
        outcome.status === 408 || outcome.status === 504,
      ),
      (ticketAction(outcome.status, outcome.code) === 'retry_later' ||
        (!!this.continuationTicket && ticketAllowsFile(outcome.status, outcome.code, true))) &&
        this.asrWinner === null,
    );
  }

  private dropProviderSocket(): void {
    const socket = this.providerSocket;
    this.providerSocket = null;
    this.providerReady = false;
    this.active = false;
    this.streamOffsetMs += (this.streamSubmittedBytes * 1000) / (SAMPLE_RATE * 2);
    this.streamSubmittedBytes = 0;
    socket?.close().catch(() => undefined);
  }

  /** The text channel failed or closed. Once ready it is replaced (a new server run, the finals replayed). */
  private onChannelLost(socket: webSocket.WebSocket, result: 'error' | 'closed'): void {
    if (this.terminated || this.pressaySocket !== socket) return;
    if (!this.pressayReady) {
      // A replacement channel that never became ready: this attempt failed, the next one follows.
      if (this.reconnecting) {
        this.reconnectAttemptFailed();
        return;
      }
      return this.fail(CHANNEL_LOST_MESSAGE);
    }
    hilog.warn(0x5052, 'PressayIme', 'text channel %{public}s: reconnecting', result);
    this.pressaySocket = null;
    this.pressayReady = false;
    // The stop (if any) goes out again on the replacement, after its replayed finals are echoed.
    this.stopSent = false;
    this.stopWaiting = false;
    this.clearTimer('finalEcho');
    socket.close().catch(() => undefined);
    this.startReconnect();
  }

  private sendFinal(final: {
    text: string;
    language: string | null;
    startMs?: number;
    endMs?: number;
  }): void {
    const { text, language, startMs, endMs } = final;
    this.sendText({
      type: 'transcript_final',
      text,
      startMs,
      endMs,
      ...(language ? { language } : {}),
    });
  }

  /** The resume cursor counts UTF-16 units and can split a provider final. */
  private replayFinals(): void {
    if (!this.segmented) this.committedRaw = '';
    let skip = this.segmented ? this.acceptedRawChars : 0;
    for (const final of this.finals) {
      const text = final.text.slice(skip);
      skip = Math.max(0, skip - final.text.length);
      if (text) this.sendFinal({ ...final, text });
    }
  }

  private startReconnect(): void {
    if (this.terminated) return;
    if (!this.reconnecting) {
      this.reconnecting = true;
      this.reconnectAttempt = 0;
    }
    this.armReconnectDeadline();
    if (!this.reconnectInFlight) this.scheduleReconnect();
  }

  private reconnectBudgetMs(): number {
    return reconnectBudgetRemainingMs({
      stopped: this.stopped,
      stoppedAt: this.stoppedAt,
      now: Date.now(),
    });
  }

  /** After the stop only a fixed budget is left, counted from the stop. */
  private armReconnectDeadline(): void {
    if (!this.stopped || !this.reconnecting || this.namedTimers.has('reconnectDeadline')) return;
    this.schedule(
      () => {
        if (!this.terminated && this.reconnecting) this.giveUpReconnect();
      },
      Math.max(0, this.reconnectBudgetMs()),
      'reconnectDeadline',
    );
  }

  private scheduleReconnect(): void {
    this.clearTimer('reconnect');
    if (this.terminated || !this.reconnecting) return;
    const remaining = this.reconnectBudgetMs();
    if (remaining <= 0) return this.giveUpReconnect();
    this.schedule(
      () => void this.reconnect(),
      Math.min(reconnectBackoffMs(this.reconnectAttempt), remaining),
      'reconnect',
    );
  }

  private stopReconnecting(): void {
    this.reconnecting = false;
    this.reconnectInFlight = false;
    this.reconnectSerial += 1;
    for (const name of ['reconnect', 'reconnectDeadline', 'reconnectAttempt'])
      this.clearTimer(name);
  }

  /** Both connections are back. */
  private maybeEndReconnect(): void {
    if (!this.reconnecting || this.streamLost || !this.pressayReady) return;
    hilog.info(
      0x5052,
      'PressayIme',
      'reconnected after %{public}d attempt(s)',
      this.reconnectAttempt,
    );
    this.stopReconnecting();
  }

  /** A replacement that is not ready yet is dropped; the next attempt opens a new one. */
  private abandonPendingReplacements(): void {
    if (this.streamLost && this.providerSocket && !this.active) this.dropProviderSocket();
    if (!this.pressayReady && this.pressaySocket) {
      const socket = this.pressaySocket;
      this.pressaySocket = null;
      socket.close().catch(() => undefined);
    }
  }

  private reconnectAttemptFailed(): void {
    this.reconnectSerial += 1;
    this.clearTimer('reconnectAttempt');
    this.abandonPendingReplacements();
    this.reconnectInFlight = false;
    this.scheduleReconnect();
  }

  /** One attempt: a fresh ticket (a new requestId), then whatever is missing — the stream, the channel or both. */
  private async reconnect(): Promise<void> {
    if (!this.reconnecting || this.reconnectInFlight || !this.checkLogin()) return;
    const auth = this.auth;
    if (!auth) return;
    if (this.reconnectBudgetMs() <= 0) return this.giveUpReconnect();
    this.reconnectInFlight = true;
    this.reconnectAttempt += 1;
    const serial = ++this.reconnectSerial;
    const stale = (): boolean =>
      this.terminated || !this.reconnecting || serial !== this.reconnectSerial;
    hilog.info(
      0x5052,
      'PressayIme',
      'reconnect attempt %{public}d (stream=%{public}s channel=%{public}s)',
      this.reconnectAttempt,
      String(this.streamLost),
      String(!this.pressayReady),
    );
    this.schedule(
      () => {
        if (!stale()) this.reconnectAttemptFailed();
      },
      RECONNECT_ATTEMPT_TIMEOUT_MS,
      'reconnectAttempt',
    );
    const outcome = await this.requestTicket(auth.accessToken, util.generateRandomUUID(false));
    if (stale()) return;
    if (outcome.kind !== 'ok') {
      if (
        outcome.kind === 'http' &&
        outcome.status === 429 &&
        ticketAction(outcome.status, outcome.code) === 'retry_later'
      )
        return this.giveUpReconnect();
      if (reconnectRetryable(grantOutcomeOf(outcome))) return this.reconnectAttemptFailed();
      if (outcome.kind === 'http') return this.rejectReplacement(outcome);
      return this.fail(STREAM_LOST_MESSAGE, 'error', 'service_unavailable', false);
    }
    if (!this.checkLogin()) return;
    const ticket = outcome.ticket;
    this.rememberTicket(ticket);
    if (this.streamLost) {
      const adapter = createProviderAdapter(ticket.grant.provider);
      const host = hostOf(ticket.grant.websocketUrl);
      if (
        !adapter ||
        !ticket.grant.websocketUrl.startsWith('wss://') ||
        !adapter.isTrustedHost(host)
      )
        return this.reconnectAttemptFailed();
      // A new stream is a new Ogg/Opus stream: it starts with its own headers.
      if (this.encoder !== null) codec.free(this.encoder);
      this.encoder = codec.open();
      if (this.encoder === null)
        return this.fail('encodingUnavailable', 'error', 'audio_encoding_failed');
      this.adapter = adapter;
      this.openProviderSocket(ticket, adapter);
    }
    if (!this.pressayReady) {
      this.runId = ticket.runId;
      this.openPressaySocket(ticket);
    }
    // The attempt ends when both are ready (maybeEndReconnect), fails, or times out (reconnectAttemptFailed).
  }

  /** The budget ran out (after the stop) without both connections back. */
  private giveUpReconnect(): void {
    this.stopReconnecting();
    this.abandonPendingReplacements();
    if (this.terminated) return;
    hilog.warn(0x5052, 'PressayIme', 'reconnect budget exhausted');
    if (this.streamLost) return this.giveUpStream();
    // Every final is here but no channel to refine them: the file, or the recognised text as it is.
    if (this.canRecoverFile()) return this.fail(CHANNEL_LOST_MESSAGE);
    this.deliverLocalTranscript();
  }

  /** No replacement stream in time (buffer full, or budget gone): the file takes over, else what was recognised. */
  private giveUpStream(): void {
    if (this.terminated) return;
    if (this.canRecoverFile()) return this.fail(STREAM_LOST_MESSAGE);
    this.truncate();
  }

  private truncate(): void {
    if (this.terminated || this.asrWinner !== null) return;
    this.knownAudioGap = true;
    this.fail(STREAM_LOST_MESSAGE, 'incomplete');
  }

  private hasRecoveryText(): boolean {
    return (
      this.asrWinner === 'realtime' &&
      !this.knownAudioGap &&
      this.segmented &&
      this.stopped &&
      this.mode !== 'command' &&
      !!this.formedText()
    );
  }

  /** Preserve the local transcript when the channel or the file path cannot deliver it. */
  private deliverLocalTranscript(): void {
    if (this.knownAudioGap || this.asrWinner !== 'realtime')
      return this.fail(STREAM_LOST_MESSAGE, 'incomplete', 'service_unavailable', false);
    if (!this.checkLogin()) return;
    const transcript =
      this.finals.map((final) => final.text).join('') + (this.segmented ? this.pendingSegment : '');
    // A translated prefix must never be spliced into a recovery in the source language.
    const text = this.segmented && this.mode === 'dictation' ? this.formedText() : transcript;
    if (!text.trim() || this.mode === 'command')
      return this.fail(CHANNEL_LOST_MESSAGE, 'error', 'service_unavailable', false);
    this.claimRealtimeWin();
    this.sealRecording(this.stopped);
    const language = [...this.finals].reverse().find((final) => final.language)?.language ?? null;
    const done = this.callbacks.onDone;
    const result: RunResult = {
      text,
      transcript,
      partialAsr: this.deadline,
      quality: 'raw_recovery',
      runId: this.runId,
      wordCount: countWords(text),
      detectedLanguage: language,
      durationMs: Math.max(0, (this.stoppedAt || Date.now()) - this.startedAt),
      recordingId: this.recordingId,
    };
    this.close();
    this.callbacks.onPhase('idle', true);
    done(result);
  }

  // MARK: Teardown

  /**
   * The realtime branch failed (`result` is its diagnostics result at the current step). With a file attempt
   * already racing, only realtime is dropped and the file finishes the run; otherwise the run continues from the
   * local recording when it can, or fails.
   */
  private fail(
    message: VoiceFailureKey,
    result: RealtimeAsrResult = 'error',
    reason: RunFailureReason = 'service_unavailable',
    /** false: the run ends here even if the local recording could still be transcribed (offline). */
    allowFile = true,
  ): void {
    if (this.terminated) return;
    // The first specific cause is what a later run_failed reports (a file fallback may fail afterwards).
    if (this.failureReason === 'service_unavailable')
      this.failureReason =
        result === 'timeout' && reason === 'service_unavailable' ? 'timeout' : reason;
    this.diagnostics.failRealtime(result);
    if (result === 'timeout') this.diagnostics.endFinish('timeout');
    // The racing file attempt already found no speech: with realtime gone too, end quietly like a no-speech run.
    if (this.fileEmpty && this.fileAttempt === null && !this.knownAudioGap) {
      if (allowFile && this.hasRecoveryText()) return this.deliverLocalTranscript();
      this.discardSilentRecording();
      this.close();
      this.callbacks.onPhase('idle');
      this.callbacks.onEmpty?.();
      return;
    }
    // A blocked build gets nothing more from the server: a racing file attempt is cancelled, not finished.
    if (!allowFile || this.failureCode === 'client_unsupported') this.cancelFileAttempt();
    if (this.fileAttempt !== null && !this.fileMode) {
      if (!this.fileFailureMessage) this.fileFailureMessage = message;
      this.dropRealtime();
      return;
    }
    // The realtime path broke but the local recording is intact: finish the run from the file instead
    // (Android `canRecoverFile` → `recoverFile`). A blocked build gets nothing more from the server.
    if (allowFile && this.failureCode !== 'client_unsupported' && this.canRecoverFile()) {
      this.enterFileMode(message);
      return;
    }
    if (
      this.stopped &&
      this.asrWinner === null &&
      this.failureCode !== 'client_unsupported' &&
      (allowFile || result === 'timeout') &&
      (this.finishPartial() || this.offerRetry())
    )
      return;
    // The audio stays for file transcription from History; it is complete only if the user had stopped.
    this.sealRecording(this.stopped);
    // Short utterances can still be meaningful. Only drop a failed capture with no samples.
    const recorder = this.recorder;
    if (recorder && this.auth && this.recording && emptyRecordingDiscarded(recorder.sampleCount)) {
      this.recording.store.remove(this.auth.ownerId, this.recording.id);
      this.recordingDiscarded = true;
    }
    this.close();
    this.callbacks.onPhase('idle');
    this.callbacks.onFailed(message, this.recoveryForKeyboard(), this.failureReason);
  }

  /** Machine-readable code of the ticket refusal that ended (or diverted) this run, '' when none. */
  private failureCode = '';
  /** Only Pressay itself can unblock this run: sign in, consent or grant the microphone (the `open_app` way out). */
  private needsApp = false;
  /** Run-terminal `run_failed` reason (Android `PressayVoiceOutcome.FailureKind`, SERVICE by default). */
  private failureReason: RunFailureReason = 'service_unavailable';
  /** The ticket was refused for quota: the file recovery is the free plan's slower backup. */
  private quotaBackup = false;

  get usedQuotaBackup(): boolean {
    return this.quotaBackup;
  }

  private recoveryForKeyboard(): KeyboardRecovery | undefined {
    if (this.needsApp) return 'open_app';
    return this.failureCode === 'quota_exhausted' || this.failureCode === 'client_unsupported'
      ? this.failureCode
      : undefined;
  }

  /**
   * Tear the realtime branch down (ticket requests, sockets, realtime timers) without ending the run: the file
   * path carries on. A provider finish still pending ends as `cancelled`. withdraw (the file path won) also tells
   * the server to cancel the realtime run; a failed realtime path is only closed, as before.
   */
  private dropRealtime(withdraw = false): void {
    if (this.realtimeDropped) return;
    this.realtimeDropped = true;
    this.stopReconnecting();
    this.streamLost = false;
    this.ticketHedge?.cancel();
    this.ticketHedge = null;
    for (const name of ['connect', 'terminal', 'fallback', 'finalEcho', 'asrDeadline'])
      this.clearTimer(name);
    this.diagnostics.endFinish('cancelled');
    this.active = false;
    this.preReady = [];
    this.preReadyBytes = 0;
    this.pending = new Uint8Array(0);
    const pressay = this.pressaySocket;
    const provider = this.providerSocket;
    const pressayReady = withdraw && this.pressayReady;
    this.pressaySocket = null;
    this.providerSocket = null;
    if (pressayReady) {
      try {
        pressay?.send(JSON.stringify({ type: 'cancel' }));
      } catch {
        /* socket already gone */
      }
    }
    pressay?.close().catch(() => undefined);
    provider?.close().catch(() => undefined);
  }

  // MARK: File recovery (Android `PressayFileRecovery`)

  /** Realtime failed; the run continues on the local recording. */
  private fileMode = false;
  private fileFailureMessage: VoiceFailureKey | null = null;

  /** `/me` `speechFileCapabilities.enabled` for this run's account; null until (unless) the server answered. */
  private serverFileCapability: boolean | null = null;
  private fileCapabilityKnown: Promise<void> = Promise.resolve();

  private canRecoverFile(): boolean {
    return (
      fileRecoveryAllowed({
        confirmed: this.confirmed,
        localRecording: this.recorder !== null && !this.recorder.discarded,
        serverFileCapability: this.serverFileCapability,
      }) &&
      !this.fileMode &&
      this.fileAttempt === null &&
      !this.fileFailed &&
      this.auth !== null &&
      // Unsealed, or sealed complete by a fallback race that realtime then won.
      (!this.recorderSealed || this.recorderSealedComplete) &&
      this.recording !== null
    );
  }

  /** The fallback timer fired: start the file transcription racing the realtime path (not torn down). */
  private startFileRace(): void {
    if (
      this.terminated ||
      this.asrWinner !== null ||
      this.realtimeDropped ||
      !this.canRecoverFile()
    )
      return;
    hilog.info(0x5052, 'PressayIme', 'fallback race: file transcription starts');
    void this.recoverFromFile();
  }

  /** The realtime ASR finished first: the file attempt in flight (if any) is cancelled and its result dropped. */
  private claimRealtimeWin(): void {
    if (this.asrWinner !== null) return;
    this.asrWinner = 'realtime';
    this.clearTimer('fallback');
    this.cancelFileAttempt();
  }

  /** The file ASR finished first: realtime is withdrawn (superseded; a grant still pending counts as timeout). */
  private claimFileWin(attempt: FileAttempt): boolean {
    if (attempt.cancelled || this.fileAttempt !== attempt) return false;
    if (this.asrWinner === 'realtime' && !this.realtimeDropped) return false;
    this.asrWinner = 'file';
    if (!this.realtimeDropped) {
      this.diagnostics.reportRealtime(this.diagnostics.realtimeStep, 'superseded');
      this.dropRealtime(true);
    }
    return true;
  }

  private cancelFileAttempt(): void {
    const attempt = this.fileAttempt;
    if (!attempt) return;
    attempt.cancelled = true;
    this.fileAttempt = null;
    if (this.fileTimer !== null) clearTimeout(this.fileTimer);
    this.fileTimer = null;
    try {
      attempt.session?.close();
    } catch {
      /* already closed */
    }
    this.diagnostics.cancelFile();
  }

  /** Realtime delivered: a file task granted to a cancelled race attempt is abandoned (best effort). */
  private abandonFileTask(): void {
    const requestId = this.openFileRequestId;
    const auth = this.auth;
    this.openFileRequestId = null;
    if (!requestId || !auth || this.fileAttempt !== null) return;
    void this.postJson(
      '/api/v1/speech/files/complete',
      { requestId, status: 'abandoned' },
      auth.accessToken,
    ).catch(() => undefined);
  }

  /**
   * Drop the realtime connections but keep the mic and the recorder. Still listening: the user goes on talking
   * and stop() starts the recovery; already stopped: recover now (the client knows no realtime result is coming).
   */
  private enterFileMode(message: VoiceFailureKey): void {
    hilog.warn(0x5052, 'PressayIme', 'realtime failed, continuing from the local recording');
    this.fileMode = true;
    this.fileFailureMessage = message;
    if (!this.stopping && !this.stopped) this.clearAllTimers();
    this.dropRealtime();
    if (this.stopped) {
      void this.recoverFromFile();
      return;
    }
    // Still listening: the time limit and its notices carry on.
    this.armDurationTimers();
  }

  // MARK: Recording time limit (recording.md "时长契约")

  /**
   * One local clock from the press bounds the recording whatever the network does: the warning ticks from the
   * warning threshold and a normal stop (then refinement) at the limit, never an error.
   */
  private armDurationTimers(): void {
    this.clearTimer('maxStop');
    this.clearTimer('durationTick');
    const elapsed = Date.now() - this.startedAt;
    this.schedule(() => void this.stop(), Math.max(0, SPEECH_TIMING.maxRunMs - elapsed), 'maxStop');
    this.schedule(() => this.durationTick(), nextDurationTickMs(elapsed), 'durationTick');
  }

  private durationTick(): void {
    if (this.stopped || this.terminated) return;
    const elapsed = Date.now() - this.startedAt;
    const cue = durationCueAt(true, elapsed);
    if (cue === 'stop') return;
    if (cue !== 'none')
      this.callbacks.onDuration?.(Math.max(0, SPEECH_TIMING.maxRunMs - elapsed), cue === 'urgent');
    this.schedule(() => this.durationTick(), nextDurationTickMs(elapsed), 'durationTick');
  }

  /**
   * One automatic file attempt: the only path in file mode, or a race against realtime after the fallback delay.
   * Its own timer bounds it; realtime timers keep running during a race.
   */
  private manual = false;
  retryReady = false;

  private offerRetry(): boolean {
    if (this.retryReady) return true;
    if (
      !this.callbacks.onRetry ||
      this.terminated ||
      !this.sameLogin() ||
      !this.auth ||
      this.asrWinner ||
      this.fileEmpty ||
      this.formedText() ||
      !this.recording ||
      !this.recorder ||
      this.recorder.discarded ||
      !this.recorder.sampleCount ||
      !this.confirmed ||
      !this.stopped ||
      this.serverFileCapability === false ||
      this.failureCode === 'client_unsupported'
    )
      return false;
    this.sealRecording(true);
    if (!this.recorderSealedComplete) return false;
    this.diagnostics.metrics.retryOfferedMs = this.diagnostics.elapsed();
    this.retryReady = true;
    this.dropRealtime();
    this.clearAllTimers();
    this.cancelFileAttempt();
    this.abandonFileTask();
    this.callbacks.onRetry(this.recording.store.retention(this.auth.ownerId) === 'none');
    return true;
  }

  retryFile(): void {
    if (this.terminated || !this.retryReady || !this.checkLogin()) return;
    this.retryReady = false;
    this.manual = true;
    this.fileMode = true;
    void this.recoverFromFile();
  }

  private async recoverFromFile(): Promise<void> {
    if (this.fileAttempt !== null || !this.checkLogin()) return;
    const attempt: FileAttempt = { cancelled: false, session: null };
    this.fileAttempt = attempt;
    if (!this.manual)
      this.fileTimer = setTimeout(
        () => this.endFileAttempt(attempt, null, 'timeout'),
        FILE_RECOVERY_TIMEOUT_MS,
      );
    this.sealRecording(true);
    this.diagnostics.beginFile(
      this.manual,
      this.quotaBackup
        ? 'quota'
        : !this.realtimeDropped && !this.fileMode
          ? 'race'
          : this.knownAudioGap
            ? 'incomplete'
            : 'unavailable',
    );
    try {
      const result = await this.recoverRun(attempt);
      this.endFileAttempt(attempt, result === null ? 'no_speech' : result);
    } catch (error) {
      const failure = fileFailureResult(error, attempt.cancelled);
      hilog.warn(0x5052, 'PressayIme', 'file recovery failed: %{public}s', failure);
      this.endFileAttempt(attempt, null, failure);
    }
  }

  /**
   * One file attempt ended: a result, quiet "no speech", or (null) a failure. A failure while realtime is still
   * live only records it (realtime may still finish the run); otherwise the run fails with the original message.
   */
  private endFileAttempt(
    attempt: FileAttempt,
    outcome: RunResult | 'no_speech' | null,
    failure: FileAsrResult = 'error',
  ): void {
    if (this.terminated || this.fileAttempt !== attempt) return;
    this.fileAttempt = null;
    if (this.fileTimer !== null) clearTimeout(this.fileTimer);
    this.fileTimer = null;
    if (outcome === null) {
      attempt.cancelled = true;
      try {
        attempt.session?.close();
      } catch {
        /* already closed */
      }
      this.diagnostics.reportFile(this.diagnostics.currentFileStep, failure);
      if (!this.realtimeDropped && this.asrWinner !== 'file') {
        this.fileFailed = true;
        return;
      }
    }
    if (
      this.hasRecoveryText() &&
      (outcome === 'no_speech' ||
        (outcome === null &&
          (failure === 'timeout' ||
            failure === 'error' ||
            failure === 'unavailable' ||
            failure === 'empty')))
    )
      return this.deliverLocalTranscript();
    const done = this.callbacks.onDone;
    if ((outcome === 'no_speech' || outcome === null) && this.finishPartial()) return;
    if (
      outcome === null &&
      (['timeout', 'error', 'unavailable'].includes(failure) ||
        (failure === 'rejected' && this.diagnostics.currentFileStep === 'request')) &&
      this.offerRetry()
    )
      return;
    if (outcome === 'no_speech') this.discardSilentRecording();
    this.close();
    this.callbacks.onPhase('idle', outcome !== null && outcome !== 'no_speech');
    if (outcome === null)
      this.callbacks.onFailed(
        this.fileFailureMessage || 'incomplete',
        this.recoveryForKeyboard(),
        failure === 'timeout' && this.failureReason === 'service_unavailable'
          ? 'timeout'
          : this.failureReason,
      );
    else if (outcome !== 'no_speech') done(outcome);
    else this.callbacks.onEmpty?.();
  }

  /** Grant → upload → complete → refine as text (same steps as the main app's file-recovery.ts). */
  private async recoverRun(attempt: FileAttempt): Promise<RunResult | null> {
    const auth = this.auth!;
    const recordings = this.recording!.store;
    const id = this.recording!.id;
    const stillCurrent = (): boolean => !this.terminated && !attempt.cancelled && this.sameLogin();
    const manifest = recordings.read(auth.ownerId, id);
    if (!manifest || manifest.state !== 'sealed' || manifest.cancelled)
      throw new FileAttemptError('recording_invalid');
    if (!manifest.sampleCount) throw new FileAttemptError('recording_empty');
    const requestId = this.manual
      ? util.generateRandomUUID(false)
      : (manifest.attemptRequestId ?? id);
    recordings.update(auth.ownerId, id, { attemptRequestId: requestId });
    this.diagnostics.reportFile('grant');
    const granted = await this.postJson(
      '/api/v1/speech/files/grant',
      { requestId },
      auth.accessToken,
    );
    const task = granted.task as Record<string, unknown> | undefined;
    const grant = granted.grant as Record<string, unknown> | undefined;
    if (!stillCurrent()) throw new FileAttemptError('cancelled');
    if (!task || task.requestId !== requestId || task.status !== 'running' || !grant)
      throw new Error('grant_unavailable');
    this.openFileRequestId = requestId;
    const taskId = String(task.id);
    recordings.update(auth.ownerId, id, { taskId });
    const spoken = (this.config.spokenLanguages as string[] | undefined) ?? [];
    const terms = Array.isArray(granted.terms) ? (granted.terms as unknown[]) : [];
    this.diagnostics.reportFile('request');
    const text = await transcribeRecordingFile(
      recordings.transcriptionSource(auth.ownerId, id),
      grant,
      terms,
      spoken,
      stillCurrent,
      (session) => {
        attempt.session = session;
      },
      this.manual,
      (status, category) => {
        if (this.fileAttempt === attempt) this.diagnostics.transport(status, category);
      },
    );
    // An empty file transcript while realtime is still live does not end the run: realtime may still hold text
    // (the other clients wait for it too). Record it and let realtime finish; if realtime then fails, the run
    // ends quietly as no speech (fail()).
    if (!text.trim() && !this.realtimeDropped && this.asrWinner === null) {
      this.fileEmpty = true;
      // The file task itself finished (with no text): close it on the server rather than leaving it open.
      await this.postJson(
        '/api/v1/speech/files/complete',
        {
          requestId,
          status: 'succeeded',
          mode: manifest.mode,
          durationMs: Math.ceil(manifest.sampleCount / 16),
        },
        auth.accessToken,
      ).catch(() => undefined);
      if (this.openFileRequestId === requestId) this.openFileRequestId = null;
      throw new FileAttemptError('empty');
    }
    // First ASR result wins: from here the file path owns the run and realtime is withdrawn.
    const previous = this.rawTranscript();
    if (!this.claimFileWin(attempt)) throw new FileAttemptError('cancelled');
    if (previous.trim())
      this.diagnostics.metrics.recoveryMatched =
        previous.replace(/\s/gu, '') === text.replace(/\s/gu, '');
    // Durable text before Complete: a lost report never causes another upload.
    recordings.update(auth.ownerId, id, {
      ...(text.trim() ? { recoveredText: text } : {}),
      state: 'recovered',
      noSpeech: !text.trim(),
      cancelled: false,
    });
    this.diagnostics.reportFile('complete');
    await this.postJson(
      '/api/v1/speech/files/complete',
      {
        requestId,
        status: 'succeeded',
        mode: manifest.mode,
        durationMs: Math.ceil(manifest.sampleCount / 16),
      },
      auth.accessToken,
    ).catch(() => undefined);
    this.openFileRequestId = null;
    this.diagnostics.reportFile('complete', text.trim() ? 'succeeded' : 'empty');
    if (!text.trim()) return null;
    const durationMs = Math.max(0, (this.stoppedAt || Date.now()) - this.startedAt);
    try {
      this.diagnostics.metrics.refinementStartMs = this.diagnostics.elapsed();
      const refined = await this.refineFileTranscript(taskId, text, auth.accessToken);
      return {
        text: refined.text,
        transcript: text,
        quality: refined.quality,
        runId: refined.runId,
        wordCount: refined.wordCount,
        detectedLanguage: refined.detectedLanguage,
        durationMs,
        recordingId: this.recordingId,
      };
    } catch {
      // The model could not refine it: hand over the recognised text itself, marked as such.
      return {
        text,
        transcript: text,
        quality: 'raw_recovery',
        runId: id,
        wordCount: countWords(text),
        detectedLanguage: null,
        durationMs,
        recordingId: this.recordingId,
      };
    }
  }

  /**
   * Text-only run over the file transcript (refine-file-transcript.ts): POST /v1/speech/runs with fileTaskId +
   * fileTranscript, open the channel, send start with this run's config, stop on ready, wait for refined.
   */
  private async refineFileTranscript(
    taskId: string,
    transcript: string,
    accessToken: string,
  ): Promise<{
    text: string;
    quality: string;
    runId: string;
    wordCount: number;
    detectedLanguage: string | null;
  }> {
    const ticket = await this.postJson(
      '/api/v1/speech/runs',
      {
        requestId: `${taskId}-text`,
        fileTaskId: taskId,
        fileTranscript: transcript,
        ...(this.config.mode === 'dictation' ? { fileConfig: this.config } : {}),
      },
      accessToken,
    );
    const inline = ticket.fileResult as Record<string, unknown> | undefined;
    if (
      inline &&
      inline.type === 'refined' &&
      typeof inline.refinedText === 'string' &&
      inline.refinedText.trim()
    ) {
      this.diagnostics.metrics.refinementEndMs = this.diagnostics.elapsed();
      return {
        text: inline.refinedText,
        quality: String(inline.quality),
        runId: String(ticket.runId),
        wordCount: Number(inline.wordCount),
        detectedLanguage:
          typeof inline.detectedLanguage === 'string' ? inline.detectedLanguage : null,
      };
    }
    const channelPath = String(ticket.channelPath ?? '');
    const token = String(ticket.ticket ?? '');
    if (!channelPath || !token) throw new Error('ticket_unavailable');
    return new Promise((resolve, reject) => {
      const socket = webSocket.createWebSocket();
      let settled = false;
      const finish = (settle: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.close().catch(() => undefined);
        settle();
      };
      const timer = setTimeout(
        () => finish(() => reject(new Error('refine_timeout'))),
        REFINE_TIMEOUT_MS,
      );
      socket.on('open', () => socket.send(JSON.stringify({ type: 'start', config: this.config })));
      socket.on('message', (_error, data) => {
        if (typeof data !== 'string') return;
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(data) as Record<string, unknown>;
        } catch {
          finish(() => reject(new Error('protocol')));
          return;
        }
        if (message.type === 'ready') socket.send(JSON.stringify({ type: 'stop' }));
        else if (message.type === 'error')
          finish(() => reject(new Error(String(message.reason ?? 'error'))));
        else if (message.type === 'refined') {
          const text = typeof message.refinedText === 'string' ? message.refinedText : '';
          const quality = String(message.quality ?? 'formatted');
          if (!text.trim() || quality === 'raw_recovery') {
            finish(() => reject(new Error('raw_recovery')));
            return;
          }
          finish(() =>
            resolve({
              text,
              quality,
              runId: String(ticket.runId ?? taskId),
              wordCount:
                typeof message.wordCount === 'number' && message.wordCount >= 0
                  ? message.wordCount
                  : countWords(text),
              detectedLanguage:
                typeof message.detectedLanguage === 'string' ? message.detectedLanguage : null,
            }),
          );
        }
      });
      socket.on('error', () => finish(() => reject(new Error('socket'))));
      socket.on('close', () => finish(() => reject(new Error('socket_closed'))));
      socket.connect(
        `${API_BASE_URL.replace(/^http/, 'ws')}${channelPath}?ticket=${encodeURIComponent(token)}`,
        {
          header: { 'X-DF-Client': this.clientHeader },
        },
      );
    });
  }

  private cancelRefine: (() => void) | null = null;
  private async postJson(
    path: string,
    body: Record<string, unknown>,
    accessToken: string,
  ): Promise<Record<string, unknown>> {
    const request = http.createHttp();
    let destroyed = false;
    const cancel = () => {
      if (destroyed) return;
      destroyed = true;
      request.destroy();
    };
    if (body.fileConfig) this.cancelRefine = cancel;
    try {
      const response = await request.request(`${API_BASE_URL}${path}`, {
        method: http.RequestMethod.POST,
        header: {
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'X-DF-Client': this.clientHeader,
          'X-DF-Client-Capabilities': 'quota-backup',
        },
        extraData: JSON.stringify(body),
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 15_000,
        readTimeout: 30_000,
      });
      if (response.responseCode === 401) this.store.invalidateSession(accessToken, response.header);
      if (response.responseCode < 200 || response.responseCode >= 300)
        throw new Error(`http_${response.responseCode}`);
      return JSON.parse(String(response.result)) as Record<string, unknown>;
    } finally {
      if (this.cancelRefine === cancel) this.cancelRefine = null;
      cancel();
    }
  }

  private clearAllTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    this.namedTimers.clear();
  }

  private close(): void {
    this.terminated = true;
    this.cancelRefine?.();
    this.cancelRefine = null;
    this.stopReconnecting();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    this.namedTimers.clear();
    this.ticketHedge?.cancel();
    this.ticketHedge = null;
    // The losing (or orphaned) file attempt is dropped: its result can never reach the keyboard.
    this.cancelFileAttempt();
    if (this.recorder?.memoryOnly) this.recorder.discard();
    // Terminal snapshot: what asrDiagnostics() reports on the run-terminal product events.
    this.diagnostics.metrics.winner = this.diagnostics.metrics.partial
      ? 'partial'
      : (this.asrWinner ?? 'none');
    const diagnostics = this.diagnostics.freeze();
    if (this.recorderSealed && this.recordingId && this.sameLogin()) {
      try {
        this.sealRecording(true, { diagnostics: { schemaVersion: 1, ...diagnostics } });
      } catch {
        /* Optional, local metadata only. */
      }
    }
    hilog.info(0x5052, 'PressayIme', 'asr diagnostics: %{public}s', JSON.stringify(diagnostics));
    void this.closeMicrophone();
    const pressay = this.pressaySocket;
    const provider = this.providerSocket;
    this.pressaySocket = null;
    this.providerSocket = null;
    pressay?.close().catch(() => undefined);
    provider?.close().catch(() => undefined);
    if (this.encoder !== null) codec.free(this.encoder);
    this.encoder = null;
  }

  private namedTimers = new Map<string, number>();

  private schedule(action: () => void, ms: number, name?: string): void {
    const timer = setTimeout(action, ms);
    this.timers.push(timer);
    if (name) this.namedTimers.set(name, timer);
  }

  private clearTimer(name: string): void {
    const timer = this.namedTimers.get(name);
    if (timer !== undefined) clearTimeout(timer);
    this.namedTimers.delete(name);
  }
}

const CJK = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/g;

/** Android `PressayWordCount`: each CJK character is a word; the rest split on whitespace. */
export function countWords(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  const rest = text.replace(CJK, ' ').trim();
  return cjk + (rest ? rest.split(/\s+/).length : 0);
}

function hostOf(url: string): string {
  const match = /^[a-z]+:\/\/([^/:?#]+)/i.exec(url);
  return match ? match[1].toLowerCase() : '';
}

/** Level in 0~1: RMS compressed to the typical speech range; used only for the mic capsule animation. */
function level(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sum = 0;
  const count = bytes.byteLength / 2;
  for (let i = 0; i < count; i++) {
    const sample = view.getInt16(i * 2, true) / 32768;
    sum += sample * sample;
  }
  return count > 0 ? Math.min(1, Math.sqrt(sum / count) * 6) : 0;
}

function ticketFailureMessage(body: string): VoiceFailureKey {
  try {
    const payload = JSON.parse(body) as { code?: string; message?: string };
    if (payload.code === 'unauthorized') return 'expired';
    if (payload.code === 'quota_exhausted') return 'quota';
    if (payload.code === 'client_unsupported') return 'update';
  } catch {
    /* non-JSON response */
  }
  return 'service';
}

function ticketFailureCode(body: string): string {
  try {
    const code = (JSON.parse(body) as { code?: unknown }).code;
    return typeof code === 'string' ? code : '';
  } catch {
    return '';
  }
}

/** A ticket answer from the server (any HTTP status): it settles the hedge. */
function parseTicketResponse(status: number, body: string): TicketAttemptResult {
  if (status === 401) return { kind: 'http', status, code: '', message: 'expired' };
  if (status < 200 || status >= 300)
    return {
      kind: 'http',
      status,
      code: ticketFailureCode(body),
      message: ticketFailureMessage(body),
    };
  try {
    const payload = JSON.parse(body) as Record<string, unknown>;
    const grant = payload.providerGrant as Record<string, unknown>;
    const ticket: Ticket = {
      segmented: payload.flow === 'segmented',
      runId: String(payload.runId),
      channelPath: String(payload.channelPath),
      ticket: String(payload.ticket),
      grant: {
        provider: String(grant.provider),
        model: String(grant.model),
        credentialSecret: String(grant.credentialSecret),
        websocketUrl: String(grant.websocketUrl),
      },
    };
    if (
      !SUPPORTED_PROVIDER_IDS.includes(ticket.grant.provider) ||
      ticket.grant.credentialSecret.length < 16
    )
      return { kind: 'invalid', message: 'service' };
    return { kind: 'ok', ticket };
  } catch {
    return { kind: 'invalid', message: 'service' };
  }
}

function grantOutcomeOf(result: TicketAttemptResult): GrantOutcome {
  switch (result.kind) {
    case 'ok':
      return { kind: 'ok' };
    case 'http':
      return { kind: 'http', status: result.status, code: result.code };
    case 'invalid':
      return { kind: 'invalid' };
    case 'cancelled':
      return { kind: 'cancelled' };
    default:
      return result.timeout ? { kind: 'timeout' } : { kind: 'network' };
  }
}

/** File-recovery failure → diagnostics result (desktop file-recovery.ts mapping). */
function fileFailureResult(error: unknown, cancelled: boolean): FileAsrResult {
  if (cancelled) return 'cancelled';
  if (error instanceof FileAttemptError) return error.result;
  const code = (error as { code?: unknown })?.code;
  const message = String((error as Error)?.message ?? '');
  if (code === HTTP_TIMEOUT_CODE || message === 'file_timeout') return 'timeout';
  if (message === 'file_rejected' || /^http_(401|403|429)$/.test(message)) return 'rejected';
  if (message === 'recording_unavailable') return 'cancelled';
  if (/^http_\d+$/.test(message) || message === 'grant_unavailable') return 'unavailable';
  return 'error';
}

function voiceErrorMessage(reason: string): VoiceFailureKey {
  if (reason === 'quota_exhausted') return 'quota';
  if (reason === 'upstream_unavailable') return 'service';
  return 'incomplete';
}
