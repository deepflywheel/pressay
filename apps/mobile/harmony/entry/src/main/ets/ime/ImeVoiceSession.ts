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
 * Scope: non-segmented flow only (no X-DF-Speech-Flow: segmented header); no reconnect resumption or quota
 * continuation.
 * Network gating matches Android: nothing goes out when signed out, without data-sending consent, or while
 * the account is switching mid-flight.
 */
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
  durationCueAt,
  fileRecoveryAllowed,
  grantFailureResult,
  hedgeTicketRequest,
  nextDurationTickMs,
  speechFallbackDelayMs,
  shortRecordingDiscarded,
  transportFailureKind,
} from './VoiceRunPolicy';
import type { QuotaSnapshot } from './ImeQuota';
import type {
  ClientAsrDiagnostics,
  FileAsrResult,
  GrantOutcome,
  Hedge,
  HedgeAttempt,
  RealtimeAsrResult,
} from './VoiceRunPolicy';
import type { RunFailureReason } from './RunEvents';
import { SPEECH_TIMING } from '../generated/PressayRunPhase.generated';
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
const SAMPLE_RATE = 16_000;
/** 200ms silence boundary before the first frame (same value as Android BOUNDARY_SILENCE_BYTES). */
const BOUNDARY_SILENCE_BYTES = (SAMPLE_RATE * 2) / 5;
const PRE_READY_MAX_BYTES = SAMPLE_RATE * 2 * 20;
const CAPTURE_LOG_BYTES = SAMPLE_RATE * 2 * 10;
const CONNECT_TIMEOUT_MS = 20_000;
const TERMINAL_TIMEOUT_MS = 30_000;
/** Longest wait, after a ticket failure, for this run's `/me` to say whether file recovery is allowed. */
const FILE_CAPABILITY_WAIT_MS = 2_000;
const NETWORK_UNAVAILABLE_MESSAGE = '网络不可用，请检查网络后重试';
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
  onPhase(phase: VoicePhase): void;
  /** Live preview: the refined part plus the not-yet-refined tail. */
  onLive(formatted: string, tail: string): void;
  onLevel(level: number): void;
  onDone(result: RunResult): void;
  /**
   * `recovery` names the way out the keyboard offers: `quota_exhausted` (Upgrade Pro), `client_unsupported`
   * (this build is blocked: update) or `open_app` (sign in, consent or grant the microphone in Pressay). The
   * first two follow the server's error code; `open_app` is the keyboard's own action, not a wire code.
   */
  onFailed(message: string, recovery?: KeyboardRecovery, reason?: RunFailureReason): void;
  /**
   * Recording time is running out (Android `onWarning`): a gentle notice from the warning threshold, then a
   * per-second countdown (`urgent`). At the limit the run stops and refines normally.
   */
  onDuration?(remainingMs: number, urgent: boolean): void;
  /** The run ended quietly with no speech heard (not a failure): the run-terminal `run_empty`. */
  onEmpty?(): void;
  /** The run carries on from the local recording, slower (Android `onSpeechFallback`); `quota` when the free
   * quota ran out. */
  onFallback?(quota: boolean): void;
}

export type KeyboardRecovery = 'quota_exhausted' | 'client_unsupported' | 'open_app';

interface Ticket {
  runId: string;
  channelPath: string;
  ticket: string;
  grant: { provider: string; model: string; credentialSecret: string; websocketUrl: string };
}

/** One hedged ticket attempt's outcome (only `transport` lets the other attempts carry on). */
type TicketAttemptResult =
  | { kind: 'ok'; ticket: Ticket }
  | { kind: 'http'; status: number; code: string; message: string }
  | { kind: 'invalid'; message: string }
  | { kind: 'transport'; timeout: boolean; message: string; code?: number }
  | { kind: 'cancelled' };

/** @ohos.net.http BusinessError code for an operation timeout (curl CURLE_OPERATION_TIMEDOUT). */
const HTTP_TIMEOUT_CODE = 2300028;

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
    private readonly recording: { store: RecordingStore; id: string } | null = null,
  ) {}

  private recorder: LocalRecorder | null = null;
  private capturedBytes = 0;

  /** Id of the local recording kept for this run, or '' when none. */
  get recordingId(): string {
    return this.recordingDiscarded ? '' : (this.recorder?.id ?? '');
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
      if (Object.keys(extra).length > 0 && this.auth && this.recording)
        this.recording.store.update(this.auth.ownerId, this.recording.id, extra);
      return;
    }
    this.recorderSealed = true;
    this.recorderSealedComplete = complete;
    recorder.finish(complete, extra);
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
      'host capture: handover after %{public}d bytes, host offset %{public}d, overlap %{public}d ms, host %{public}d of %{public}d ms',
      this.capturedBytes,
      offset,
      overlapMs,
      Math.round(link.writtenBytes() / CAPTURE_BYTES_PER_MS),
      Math.round(Date.now() - hostFirstSampleAt),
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
      this.fail('请先打开 Pressay 登录', 'error', 'authentication_failed');
      return false;
    }
    if (!this.store.hasDataSendingConsent(auth.ownerId)) {
      this.needsApp = true;
      this.fail('请先打开 Pressay 完成数据发送同意');
      return false;
    }
    this.auth = { ownerId: auth.ownerId, accessToken: auth.accessToken };
    const encoder = codec.open();
    if (encoder === null) {
      this.fail('音频编码不可用');
      return false;
    }
    this.encoder = encoder;
    this.startedAt = Date.now();
    try {
      await this.openMicrophone();
    } catch {
      this.needsApp = true;
      this.fail(
        '无法使用麦克风：请在 Pressay 里允许麦克风权限',
        'error',
        'microphone_permission_denied',
      );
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
    if (!auth) return this.fail('请先打开 Pressay 登录');
    const now = this.store.authSnapshot();
    if (now.ownerId !== auth.ownerId || now.accessToken !== auth.accessToken)
      return this.fail('账户已变化，请重试');
    if (!this.store.hasDataSendingConsent(auth.ownerId))
      return this.fail('请先打开 Pressay 完成数据发送同意');
    this.confirmed = true;
    this.mode = mode;
    this.fileCapabilityKnown = (account ?? Promise.resolve(null)).then(
      (snapshot) => {
        // Android `requestQuotaSnapshot` updates fileRecoveryEnabled only from a successful `/me`.
        if (snapshot) this.serverFileCapability = snapshot.realtime;
      },
      () => undefined,
    );
    const preferences = this.store.preferences(auth.ownerId);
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
        mode === 'command' ? 'command' : 'dictation',
      );
      for (const chunk of this.preReady) this.recorder?.append(chunk);
    }
    this.callbacks.onPhase('listening');
    // The 20 s pre-buffer budget counts from the press (Android connectionDeadlineAt).
    this.schedule(
      () => this.fail('连接超时，请重试', 'timeout'),
      Math.max(1000, CONNECT_TIMEOUT_MS - (Date.now() - this.startedAt)),
      'connect',
    );
    this.armDurationTimers();
    // One requestId for the whole run: hedged attempts must carry the same one so the server never issues a
    // second credential.
    this.ticketRequestId = util.generateRandomUUID(false);
    this.diagnostics.reportRealtime('grant');
    const outcome = await this.requestTicket(auth.accessToken);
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
        if (outcome.status === 401) this.needsApp = true;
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
        outcome.kind === 'cancelled' ? '无法连接 Pressay，请稍后重试' : outcome.message,
        'error',
        this.needsApp ? 'authentication_failed' : 'service_unavailable',
      );
      return;
    }
    // Re-check before going out: if the account changed during the round trip, drop this ticket.
    const latest = this.store.authSnapshot();
    if (latest.ownerId !== auth.ownerId || latest.accessToken !== auth.accessToken) {
      this.diagnostics.reportRealtime('prepare', 'cancelled');
      return this.fail('账户已变化，请重试');
    }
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
    const live = this.draftRevision > 0 ? this.formatted : '';
    const frozen = this.draftRevision > 0 ? this.acceptedRawChars : 0;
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
    this.stopping = true;
    this.stoppedAt = Date.now();
    await this.finishHostCapture();
    if (this.terminated) return;
    this.stopped = true;
    await this.closeMicrophone();
    if (this.terminated) return;
    this.callbacks.onPhase('refining');
    if (this.fileMode) {
      void this.recoverFromFile();
      return;
    }
    this.schedule(() => this.fail('整理超时，请重试', 'timeout'), TERMINAL_TIMEOUT_MS, 'terminal');
    if (this.active) this.finishProvider();
    // Fallback race (all clients' armFallbackTimer): counted from stop, whether the ticket has arrived or not
    // (a stop before the ticket keeps the utterance and waits for the connection). When it fires, the file
    // transcription starts racing the realtime path, which is not torn down; the first ASR result wins.
    if (this.canRecoverFile())
      this.schedule(
        () => this.startFileRace(),
        speechFallbackDelayMs(this.stoppedAt - this.startedAt),
        'fallback',
      );
  }

  cancel(): void {
    if (this.terminated) return;
    if (this.pressayReady) this.pressaySocket?.send(JSON.stringify({ type: 'cancel' }));
    // Pending realtime step, provider finish, and file attempt all end as `cancelled` (freeze in close()).
    this.sealRecording(this.stopped, { cancelled: true });
    this.close();
    this.callbacks.onPhase('idle');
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
    if (this.stopped || bytes.length === 0) return;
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
      if (!this.drain(false)) this.fail('发送音频失败，请重试');
      return;
    }
    // Buffer audio until the connections are ready (up to 20 seconds), then drain in order so the start is
    // never lost. Past that, fail rather than silently drop speech (Android).
    if (this.preReadyBytes + bytes.length > PRE_READY_MAX_BYTES) {
      if (this.confirmed) this.fail('连接超时，请重试', 'timeout');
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
        if (this.pressayReady) this.pressaySocket?.send(JSON.stringify({ type: 'asr_started' }));
      }
      offset += sourceBytes;
    }
    this.pending = this.pending.slice(offset);
    return true;
  }

  private sendAudio(pcm: Uint8Array): boolean {
    const pages = codec.write(
      this.encoder!,
      pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength),
    );
    if (pages === null) return false;
    if (pages.byteLength > 0) this.providerSocket?.send(pages);
    return true;
  }

  // MARK: Ticket and connections

  /**
   * POST /api/v1/speech/runs, hedged (contracts `hedgeTicketRequest`, SPEECH_TICKET budget): the same requestId on
   * every attempt, each on its own http instance (a new connection) with the remaining budget as its
   * connect/read timeout; the first HTTP answer wins and the other requests are destroyed.
   */
  private async requestTicket(accessToken: string): Promise<TicketAttemptResult> {
    const body = JSON.stringify({
      requestId: this.ticketRequestId,
      supportedProviderIds: SUPPORTED_PROVIDER_IDS,
    });
    const hedge = hedgeTicketRequest<TicketAttemptResult>(
      (_attempt, timeoutMs) => this.sendTicketAttempt(accessToken, body, timeoutMs),
      {
        classify: (result) =>
          result.kind === 'transport' || result.kind === 'cancelled' ? 'transport' : 'settle',
        timedOut: () => ({
          kind: 'transport',
          timeout: true,
          message: '无法连接 Pressay（timeout）',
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
        },
        extraData: body,
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
      })
      .then(
        (response): TicketAttemptResult => {
          destroy();
          return parseTicketResponse(response.responseCode, String(response.result));
        },
        (error: Error & { code?: number }): TicketAttemptResult => {
          destroy();
          return {
            kind: 'transport',
            code: error?.code,
            timeout: error?.code === HTTP_TIMEOUT_CODE,
            message: `无法连接 Pressay（${error?.message || 'network'}）`,
          };
        },
      );
    return { promise, cancel: destroy };
  }

  private openConnections(ticket: Ticket): void {
    const adapter = createProviderAdapter(ticket.grant.provider);
    if (!adapter) return this.fail('语音服务暂不可用');
    const host = hostOf(ticket.grant.websocketUrl);
    if (!ticket.grant.websocketUrl.startsWith('wss://') || !adapter.isTrustedHost(host))
      return this.fail('语音服务地址不可信');
    this.adapter = adapter;
    this.runId = ticket.runId;
    this.diagnostics.reportRealtime('connect');
    this.openPressaySocket(ticket);
    this.openProviderSocket(ticket, adapter);
  }

  private openPressaySocket(ticket: Ticket): void {
    const socket = webSocket.createWebSocket();
    this.pressaySocket = socket;
    const url = `${API_BASE_URL.replace(/^http/, 'ws')}${ticket.channelPath}?ticket=${encodeURIComponent(ticket.ticket)}`;
    socket.on('open', () => {
      if (this.pressaySocket !== socket) return;
      // The run identity is already encoded in the channel path (issued by the server); start only declares
      // the configuration.
      socket.send(JSON.stringify({ type: 'start', config: this.config }));
    });
    socket.on('message', (_error, data) => {
      if (this.pressaySocket !== socket || typeof data !== 'string') return;
      try {
        this.onPressayMessage(JSON.parse(data) as Record<string, unknown>);
      } catch {
        this.fail('服务响应异常，请重试');
      }
    });
    socket.on('error', () => {
      if (this.pressaySocket === socket) this.fail('与 Pressay 的连接中断，请重试');
    });
    socket.on('close', () => {
      if (this.pressaySocket === socket && !this.terminated)
        this.fail('与 Pressay 的连接中断，请重试');
    });
    socket.connect(url, { header: { 'X-DF-Client': this.clientHeader } });
  }

  private openProviderSocket(ticket: Ticket, adapter: ProviderAdapter): void {
    const input: ProviderSessionInput = {
      model: ticket.grant.model,
      credentialSecret: ticket.grant.credentialSecret,
      websocketUrl: ticket.grant.websocketUrl,
      sampleRateHz: SAMPLE_RATE,
      // Injected vocabulary → provider bias terms: surface forms only; misheard forms go only to cloud
      // refinement and are never fed to ASR.
      terms: (this.config.vocabulary as { word: string }[]).map((entry) => entry.word),
      languageHints: this.config.spokenLanguages as string[],
    };
    const socket = webSocket.createWebSocket();
    this.providerSocket = socket;
    socket.on('open', () => {
      if (this.providerSocket !== socket) return;
      for (const message of adapter.openMessages(input)) socket.send(message);
      if (adapter.readyOnOpen) this.onProviderReady();
    });
    socket.on('message', (_error, data) => {
      if (this.providerSocket !== socket || typeof data !== 'string') return;
      try {
        for (const event of adapter.decode(JSON.parse(data) as Record<string, unknown>))
          this.onProviderEvent(event);
      } catch {
        this.fail('语音识别异常，请重试');
      }
    });
    socket.on('error', () => {
      if (this.providerSocket !== socket) return;
      this.diagnostics.endFinish('error');
      this.fail('语音识别连接失败，请重试');
    });
    socket.on('close', () => {
      if (this.providerSocket === socket && !this.providerFinalized && !this.terminated) {
        this.diagnostics.endFinish('closed');
        this.fail('语音识别连接中断，请重试');
      }
    });
    socket.connect(adapter.buildUrl(input), { header: adapter.headers(input) });
  }

  private onPressayMessage(message: Record<string, unknown>): void {
    switch (message.type) {
      case 'ready':
        this.pressayReady = true;
        this.maybeActivate();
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
        const refined = typeof message.refinedText === 'string' ? message.refinedText : '';
        if (!refined.trim()) return this.fail('没有得到结果，请重试');
        const done = this.callbacks.onDone;
        this.sealRecording(true);
        this.abandonFileTask();
        const result: RunResult = {
          text: refined,
          transcript: this.committedRaw + this.pendingSegment,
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
        this.callbacks.onPhase('idle');
        done(result);
        break;
      }
      case 'error': {
        const reason = String(message.reason ?? '');
        // No speech heard (same meaning as Android PressayChannelOutcomePolicy.isSilentEmpty): end quietly,
        // not a failure.
        if (reason === 'no_speech_detected') {
          this.diagnostics.reportRealtime(this.diagnostics.realtimeStep, 'empty');
          this.discardSilentRecording();
          this.abandonFileTask();
          this.close();
          this.callbacks.onPhase('idle');
          this.callbacks.onEmpty?.();
          return;
        }
        this.fail(voiceErrorMessage(reason), reason === 'quota_exhausted' ? 'rejected' : 'error');
        break;
      }
      default:
        break;
    }
  }

  private onProviderReady(): void {
    this.providerReady = true;
    this.maybeActivate();
  }

  private onProviderEvent(event: ProviderDecodeEvent): void {
    if (this.terminated) return;
    switch (event.kind) {
      case 'ready':
        this.onProviderReady();
        break;
      case 'transcript': {
        if (!this.pressayReady) return;
        const message: Record<string, unknown> = {
          type: event.isFinal ? 'transcript_final' : 'transcript_partial',
          text: event.text,
        };
        // The contract defines language only on transcript_final.
        if (event.isFinal && event.language) message.language = event.language;
        if (event.isFinal) this.sentFinalLength += event.text.length;
        this.pressaySocket?.send(JSON.stringify(message));
        break;
      }
      case 'finalized':
        if (!this.finishRequested) return this.fail('语音识别提前结束，请重试');
        this.providerFinalized = true;
        this.diagnostics.endFinish('finalized');
        // A complete final covering the whole recording (every frame plus the tail went out before finish).
        this.diagnostics.reportRealtime('finish', this.sentFinalLength > 0 ? 'succeeded' : 'empty');
        this.claimRealtimeWin();
        this.sendStop();
        break;
      case 'failure':
        this.diagnostics.endFinish('error');
        this.fail('语音识别失败，请重试');
        break;
      default:
        break;
    }
  }

  /** Both connections are ready: send the silence boundary and drain the pre-buffered audio; if already
   * stopped, finish immediately. */
  private maybeActivate(): void {
    if (this.active || !this.pressayReady || !this.providerReady || this.terminated) return;
    this.active = true;
    this.clearTimer('connect');
    this.diagnostics.reportRealtime('stream');
    if (!this.sendAudio(new Uint8Array(BOUNDARY_SILENCE_BYTES)))
      return this.fail('音频编码失败', 'error', 'audio_encoding_failed');
    for (const chunk of this.preReady) this.appendPending(chunk);
    this.preReady = [];
    this.preReadyBytes = 0;
    if (!this.drain(false)) return this.fail('发送音频失败，请重试');
    if (this.stopped) this.finishProvider();
  }

  private finishProvider(): void {
    if (this.finishRequested || this.providerFinalized || !this.active) return;
    this.finishRequested = true;
    this.diagnostics.reportRealtime('finish');
    if (!this.drain(true)) return this.fail('发送音频失败，请重试');
    const tail = codec.finish(this.encoder!);
    if (tail === null) return this.fail('音频编码失败', 'error', 'audio_encoding_failed');
    if (tail.byteLength > 0) this.providerSocket?.send(tail);
    for (const message of this.adapter!.finishMessages()) this.providerSocket?.send(message);
    // asrFinishWaitMs counts from the provider finish until this attempt ends.
    this.diagnostics.beginFinish();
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
    if (!force && this.committedRaw.length < this.sentFinalLength) {
      if (!this.stopWaiting) {
        this.stopWaiting = true;
        this.schedule(() => this.sendStop(true), FINAL_ECHO_WAIT_MS, 'finalEcho');
      }
      return;
    }
    this.stopWaiting = false;
    this.stopSent = true;
    this.pressaySocket?.send(JSON.stringify({ type: 'stop' }));
  }

  private emitLive(): void {
    const live = this.draftRevision > 0 ? this.formatted : '';
    const frozen = this.draftRevision > 0 ? this.acceptedRawChars : 0;
    this.callbacks.onLive(live, this.committedRaw.slice(frozen) + this.pendingSegment);
  }

  // MARK: Teardown

  /**
   * The realtime branch failed (`result` is its diagnostics result at the current step). With a file attempt
   * already racing, only realtime is dropped and the file finishes the run; otherwise the run continues from the
   * local recording when it can, or fails.
   */
  private fail(
    message: string,
    result: RealtimeAsrResult = 'error',
    reason: RunFailureReason = 'service_unavailable',
    /** false: the run ends here even if the local recording could still be transcribed (offline). */
    allowFile = true,
  ): void {
    if (this.terminated) return;
    // The first specific cause is what a later run_failed reports (a file fallback may fail afterwards).
    if (this.failureReason === 'service_unavailable') this.failureReason = reason;
    this.diagnostics.failRealtime(result);
    if (result === 'timeout') this.diagnostics.endFinish('timeout');
    // The racing file attempt already found no speech: with realtime gone too, end quietly like a no-speech run.
    if (this.fileEmpty && this.fileAttempt === null) {
      this.discardSilentRecording();
      this.close();
      this.callbacks.onPhase('idle');
      this.callbacks.onEmpty?.();
      return;
    }
    // A blocked build gets nothing more from the server: a racing file attempt is cancelled, not finished.
    if (this.failureCode === 'client_unsupported') this.cancelFileAttempt();
    if (this.fileAttempt !== null && !this.fileMode) {
      if (!this.fileFailureMessage) this.fileFailureMessage = message;
      this.dropRealtime();
      // The racing file attempt is now the only path: announce the backup like file mode does.
      if (!this.fallbackAnnounced) {
        this.fallbackAnnounced = true;
        this.callbacks.onFallback?.(this.quotaBackup);
      }
      return;
    }
    // The realtime path broke but the local recording is intact: finish the run from the file instead
    // (Android `canRecoverFile` → `recoverFile`). A blocked build gets nothing more from the server.
    if (allowFile && this.failureCode !== 'client_unsupported' && this.canRecoverFile()) {
      this.enterFileMode(message);
      return;
    }
    // The audio stays for file transcription from History; it is complete only if the user had stopped.
    this.sealRecording(this.stopped);
    // A run that failed within a moment of the tap (e.g. the server could not be reached) holds no dictation
    // worth retrying: keeping it would only leave an unfinished row in History.
    const recorder = this.recorder;
    if (
      recorder &&
      this.auth &&
      this.recording &&
      shortRecordingDiscarded(recorder.sampleCount, SAMPLE_RATE)
    ) {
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
  private fallbackAnnounced = false;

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
    this.ticketHedge?.cancel();
    this.ticketHedge = null;
    for (const name of ['connect', 'terminal', 'fallback', 'finalEcho']) this.clearTimer(name);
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
  private fileFailureMessage = '';

  /** `/me` `speechFileCapabilities.enabled` for this run's account; null until (unless) the server answered. */
  private serverFileCapability: boolean | null = null;
  private fileCapabilityKnown: Promise<void> = Promise.resolve();

  private canRecoverFile(): boolean {
    return (
      fileRecoveryAllowed({
        confirmed: this.confirmed,
        localRecording: this.recorder !== null,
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
  private enterFileMode(message: string): void {
    hilog.warn(0x5052, 'PressayIme', 'realtime failed, continuing from the local recording');
    this.fileMode = true;
    this.fileFailureMessage = message;
    this.clearAllTimers();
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
  private async recoverFromFile(): Promise<void> {
    if (this.terminated || this.fileAttempt !== null) return;
    const attempt: FileAttempt = { cancelled: false, session: null };
    this.fileAttempt = attempt;
    // Android announces the backup when the file path takes over (`announceSpeechFallback`), once per run; a
    // race against a still-live realtime path is silent.
    if (this.fileMode && !this.fallbackAnnounced) {
      this.fallbackAnnounced = true;
      this.callbacks.onFallback?.(this.quotaBackup);
    }
    this.fileTimer = setTimeout(
      () => this.endFileAttempt(attempt, null, 'timeout'),
      FILE_RECOVERY_TIMEOUT_MS,
    );
    this.sealRecording(true);
    this.diagnostics.beginFile();
    try {
      const result = await this.recoverRun(attempt);
      this.endFileAttempt(attempt, result === null ? 'no_speech' : result);
    } catch (error) {
      hilog.warn(
        0x5052,
        'PressayIme',
        'file recovery failed: %{public}s',
        String((error as Error)?.message ?? error),
      );
      this.endFileAttempt(attempt, null, fileFailureResult(error, attempt.cancelled));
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
    const done = this.callbacks.onDone;
    if (outcome === 'no_speech') this.discardSilentRecording();
    this.close();
    this.callbacks.onPhase('idle');
    if (outcome === null)
      this.callbacks.onFailed(
        this.fileFailureMessage || '口述没有完成，请重试',
        this.recoveryForKeyboard(),
        this.failureReason,
      );
    else if (outcome !== 'no_speech') done(outcome);
    else this.callbacks.onEmpty?.();
  }

  /** Grant → upload → complete → refine as text (same steps as the main app's file-recovery.ts). */
  private async recoverRun(attempt: FileAttempt): Promise<RunResult | null> {
    const auth = this.auth!;
    const recordings = this.recording!.store;
    const id = this.recording!.id;
    const stillCurrent = (): boolean => {
      const now = this.store.authSnapshot();
      return (
        !this.terminated &&
        !attempt.cancelled &&
        now.ownerId === auth.ownerId &&
        now.accessToken === auth.accessToken
      );
    };
    const manifest = recordings.read(auth.ownerId, id);
    if (!manifest || manifest.state !== 'sealed' || manifest.cancelled)
      throw new FileAttemptError('recording_invalid');
    if (!manifest.sampleCount) throw new FileAttemptError('recording_empty');
    const requestId = manifest.attemptRequestId ?? id;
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
      recordings.audioFile(auth.ownerId, id),
      grant,
      terms,
      spoken,
      stillCurrent,
      (session) => {
        attempt.session = session;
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
    if (!this.claimFileWin(attempt)) throw new FileAttemptError('cancelled');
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
      const refined = await this.refineFileTranscript(taskId, text, auth.accessToken);
      return {
        text: refined.text,
        transcript: text,
        quality: refined.quality,
        runId: refined.runId,
        wordCount: refined.wordCount,
        detectedLanguage: refined.detectedLanguage,
        durationMs,
        recordingId: id,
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
        recordingId: id,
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
      { requestId: `${taskId}-text`, fileTaskId: taskId, fileTranscript: transcript },
      accessToken,
    );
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

  private async postJson(
    path: string,
    body: Record<string, unknown>,
    accessToken: string,
  ): Promise<Record<string, unknown>> {
    const request = http.createHttp();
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
      if (response.responseCode < 200 || response.responseCode >= 300)
        throw new Error(`http_${response.responseCode}`);
      return JSON.parse(String(response.result)) as Record<string, unknown>;
    } finally {
      request.destroy();
    }
  }

  private clearAllTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    this.namedTimers.clear();
  }

  private close(): void {
    this.terminated = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    this.namedTimers.clear();
    this.ticketHedge?.cancel();
    this.ticketHedge = null;
    // The losing (or orphaned) file attempt is dropped: its result can never reach the keyboard.
    this.cancelFileAttempt();
    // Terminal snapshot: what asrDiagnostics() reports on the run-terminal product events.
    const diagnostics = this.diagnostics.freeze();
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

function ticketFailureMessage(body: string): string {
  try {
    const payload = JSON.parse(body) as { code?: string; message?: string };
    if (payload.code === 'quota_exhausted') return '本期额度已用完，请打开 Pressay 查看';
    if (payload.code === 'client_unsupported') return '当前版本已不受支持，请更新 Pressay';
  } catch {
    /* non-JSON response */
  }
  return '语音服务暂不可用，请稍后重试';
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
  if (status === 401)
    return { kind: 'http', status, code: '', message: '登录已过期，请打开 Pressay 重新登录' };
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
      return { kind: 'invalid', message: '语音服务暂不可用' };
    return { kind: 'ok', ticket };
  } catch {
    return { kind: 'invalid', message: '语音服务暂不可用' };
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
  if (code === HTTP_TIMEOUT_CODE) return 'timeout';
  if (message === 'file_rejected' || /^http_(401|403|429)$/.test(message)) return 'rejected';
  if (message === 'recording_unavailable') return 'cancelled';
  if (/^http_\d+$/.test(message) || message === 'grant_unavailable') return 'unavailable';
  return 'error';
}

function voiceErrorMessage(reason: string): string {
  if (reason === 'quota_exhausted') return '本期额度已用完，请打开 Pressay 查看';
  if (reason === 'upstream_unavailable') return '语音服务暂时不可用，请稍后重试';
  return '口述没有完成，请重试';
}
