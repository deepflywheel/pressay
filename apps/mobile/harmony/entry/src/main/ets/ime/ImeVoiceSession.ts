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
const CONNECT_TIMEOUT_MS = 20_000;
const TERMINAL_TIMEOUT_MS = 30_000;
const MAX_DURATION_MS = 10 * 60 * 1000;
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
   * `code` names a failure the keyboard offers a way out of: `quota_exhausted` (Upgrade Pro) or
   * `client_unsupported` (this build is blocked: update).
   */
  onFailed(message: string, code?: 'quota_exhausted' | 'client_unsupported'): void;
  /** The run carries on from the local recording, slower (Android `onSpeechFallback`); `quota` when the free
   * quota ran out. */
  onFallback?(quota: boolean): void;
}

/** A ticket refusal with the server's machine-readable code. */
class TicketError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

interface Ticket {
  runId: string;
  channelPath: string;
  ticket: string;
  grant: { provider: string; model: string; credentialSecret: string; websocketUrl: string };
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

  /** Id of the local recording kept for this run, or '' when none. */
  get recordingId(): string {
    return this.recorder?.id ?? '';
  }

  /** Seal the local recording once; later calls do nothing. */
  private sealRecording(complete: boolean, extra: Record<string, unknown> = {}): void {
    const recorder = this.recorder;
    if (!recorder) return;
    this.recorderSealed = true;
    recorder.finish(complete, extra);
  }
  private recorderSealed = false;

  get running(): boolean {
    return !this.terminated && (this.capturer !== null || this.pressaySocket !== null);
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
    if (!auth.accessToken || !auth.ownerId) {
      this.fail('请先打开 Pressay 登录');
      return false;
    }
    if (!this.store.hasDataSendingConsent(auth.ownerId)) {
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
      this.fail('无法使用麦克风：请在 Pressay 里允许麦克风权限');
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
  async confirm(mode: RunMode, outputLanguage: string | null = null): Promise<void> {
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
      () => this.fail('连接超时，请重试'),
      Math.max(1000, CONNECT_TIMEOUT_MS - (Date.now() - this.startedAt)),
      'connect',
    );
    this.schedule(() => this.stop(), Math.max(0, MAX_DURATION_MS - (Date.now() - this.startedAt)));
    try {
      const ticket = await this.requestTicket(auth.accessToken);
      if (this.terminated) return;
      // Re-check before going out: if the account changed during the round trip, drop this ticket.
      const latest = this.store.authSnapshot();
      if (latest.ownerId !== auth.ownerId || latest.accessToken !== auth.accessToken)
        return this.fail('账户已变化，请重试');
      this.openConnections(ticket);
    } catch (error) {
      if (error instanceof TicketError) this.failureCode = error.code;
      // Out of free quota: the run goes on from the local recording (the server allows file recovery for a
      // quota-backup client), announced as the slower backup with an upgrade offer.
      if (this.failureCode === 'quota_exhausted') this.quotaBackup = true;
      this.fail(
        error instanceof Error && error.message ? error.message : '无法连接 Pressay，请稍后重试',
      );
    }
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
    if (this.stopped || this.terminated) return;
    if (!this.confirmed) return this.cancel();
    this.stopped = true;
    this.stoppedAt = Date.now();
    await this.closeMicrophone();
    this.callbacks.onPhase('refining');
    if (this.fileMode) {
      void this.recoverFromFile();
      return;
    }
    this.schedule(() => this.fail('整理超时，请重试'), TERMINAL_TIMEOUT_MS);
    if (this.active) this.finishProvider();
  }

  cancel(): void {
    if (this.terminated) return;
    if (this.pressayReady) this.pressaySocket?.send(JSON.stringify({ type: 'cancel' }));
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
      if (this.confirmed) this.fail('连接超时，请重试');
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

  private requestTicket(accessToken: string): Promise<Ticket> {
    const request = http.createHttp();
    const body = {
      requestId: util.generateRandomUUID(false),
      supportedProviderIds: SUPPORTED_PROVIDER_IDS,
    };
    return request
      .request(`${API_BASE_URL}/api/v1/speech/runs`, {
        method: http.RequestMethod.POST,
        header: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: `Bearer ${accessToken}`,
          'X-DF-Client': this.clientHeader,
          'X-DF-Client-Capabilities': 'quota-backup',
        },
        extraData: JSON.stringify(body),
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 15_000,
        readTimeout: 15_000,
      })
      .then(
        (response) => {
          request.destroy();
          if (response.responseCode === 401) throw new Error('登录已过期，请打开 Pressay 重新登录');
          if (response.responseCode < 200 || response.responseCode >= 300)
            throw new TicketError(
              ticketFailureMessage(String(response.result)),
              ticketFailureCode(String(response.result)),
            );
          const payload = JSON.parse(String(response.result)) as Record<string, unknown>;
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
            throw new Error('语音服务暂不可用');
          return ticket;
        },
        (error: Error) => {
          request.destroy();
          throw new Error(`无法连接 Pressay（${error.message || 'network'}）`);
        },
      );
  }

  private openConnections(ticket: Ticket): void {
    const adapter = createProviderAdapter(ticket.grant.provider);
    if (!adapter) return this.fail('语音服务暂不可用');
    const host = hostOf(ticket.grant.websocketUrl);
    if (!ticket.grant.websocketUrl.startsWith('wss://') || !adapter.isTrustedHost(host))
      return this.fail('语音服务地址不可信');
    this.adapter = adapter;
    this.runId = ticket.runId;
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
      if (this.providerSocket === socket) this.fail('语音识别连接失败，请重试');
    });
    socket.on('close', () => {
      if (this.providerSocket === socket && !this.providerFinalized && !this.terminated)
        this.fail('语音识别连接中断，请重试');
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
          this.sealRecording(true, { noSpeech: true });
          this.close();
          this.callbacks.onPhase('idle');
          return;
        }
        this.fail(voiceErrorMessage(reason));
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
        this.sendStop();
        break;
      case 'failure':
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
    if (!this.sendAudio(new Uint8Array(BOUNDARY_SILENCE_BYTES))) return this.fail('音频编码失败');
    for (const chunk of this.preReady) this.appendPending(chunk);
    this.preReady = [];
    this.preReadyBytes = 0;
    if (!this.drain(false)) return this.fail('发送音频失败，请重试');
    if (this.stopped) this.finishProvider();
  }

  private finishProvider(): void {
    if (this.finishRequested || this.providerFinalized || !this.active) return;
    this.finishRequested = true;
    if (!this.drain(true)) return this.fail('发送音频失败，请重试');
    const tail = codec.finish(this.encoder!);
    if (tail === null) return this.fail('音频编码失败');
    if (tail.byteLength > 0) this.providerSocket?.send(tail);
    for (const message of this.adapter!.finishMessages()) this.providerSocket?.send(message);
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
        this.schedule(() => this.sendStop(true), FINAL_ECHO_WAIT_MS);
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

  private fail(message: string): void {
    if (this.terminated) return;
    // The realtime path broke but the local recording is intact: finish the run from the file instead
    // (Android `canRecoverFile` → `recoverFile`). A blocked build gets nothing more from the server.
    if (this.failureCode !== 'client_unsupported' && this.canRecoverFile()) {
      this.enterFileMode(message);
      return;
    }
    // The audio stays for file transcription from History; it is complete only if the user had stopped.
    this.sealRecording(this.stopped);
    this.close();
    this.callbacks.onPhase('idle');
    this.callbacks.onFailed(message, this.failureCodeForKeyboard());
  }

  /** Machine-readable code of the ticket refusal that ended (or diverted) this run, '' when none. */
  private failureCode = '';
  /** The ticket was refused for quota: the file recovery is the free plan's slower backup. */
  private quotaBackup = false;
  private fallbackAnnounced = false;

  private failureCodeForKeyboard(): 'quota_exhausted' | 'client_unsupported' | undefined {
    return this.failureCode === 'quota_exhausted' || this.failureCode === 'client_unsupported'
      ? this.failureCode
      : undefined;
  }

  // MARK: File recovery (Android `PressayFileRecovery`)

  /** Realtime failed; the run continues on the local recording. */
  private fileMode = false;
  private fileFailureMessage = '';

  private canRecoverFile(): boolean {
    return (
      this.confirmed &&
      !this.fileMode &&
      this.auth !== null &&
      this.recorder !== null &&
      !this.recorderSealed &&
      this.recording !== null
    );
  }

  /**
   * Drop the realtime connections but keep the mic and the recorder. Still listening: the user goes on talking
   * and stop() starts the recovery; already stopped: recover now.
   */
  private enterFileMode(message: string): void {
    hilog.warn(0x5052, 'PressayIme', 'realtime failed, continuing from the local recording');
    this.fileMode = true;
    this.fileFailureMessage = message;
    this.clearAllTimers();
    this.active = false;
    this.preReady = [];
    this.preReadyBytes = 0;
    this.pending = new Uint8Array(0);
    const pressay = this.pressaySocket;
    const provider = this.providerSocket;
    this.pressaySocket = null;
    this.providerSocket = null;
    pressay?.close().catch(() => undefined);
    provider?.close().catch(() => undefined);
    if (this.stopped) {
      void this.recoverFromFile();
      return;
    }
    this.schedule(() => this.stop(), Math.max(0, MAX_DURATION_MS - (Date.now() - this.startedAt)));
  }

  private async recoverFromFile(): Promise<void> {
    this.clearAllTimers();
    // Android announces the backup when the file attempt starts (`announceSpeechFallback`), once per run.
    if (!this.fallbackAnnounced) {
      this.fallbackAnnounced = true;
      this.callbacks.onFallback?.(this.quotaBackup);
    }
    this.schedule(() => this.endFileRecovery(null), FILE_RECOVERY_TIMEOUT_MS);
    this.sealRecording(true);
    try {
      const result = await this.recoverRun();
      if (this.terminated) return;
      this.endFileRecovery(result === null ? 'no_speech' : result);
    } catch (error) {
      hilog.warn(
        0x5052,
        'PressayIme',
        'file recovery failed: %{public}s',
        String((error as Error)?.message ?? error),
      );
      if (!this.terminated) this.endFileRecovery(null);
    }
  }

  /** Settle the run: a result, quiet "no speech", or (null) the original failure. */
  private endFileRecovery(outcome: RunResult | 'no_speech' | null): void {
    if (this.terminated) return;
    const done = this.callbacks.onDone;
    this.close();
    this.callbacks.onPhase('idle');
    if (outcome === null)
      this.callbacks.onFailed(
        this.fileFailureMessage || '口述没有完成，请重试',
        this.failureCodeForKeyboard(),
      );
    else if (outcome !== 'no_speech') done(outcome);
  }

  /** Grant → upload → complete → refine as text (same steps as the main app's file-recovery.ts). */
  private async recoverRun(): Promise<RunResult | null> {
    const auth = this.auth!;
    const recordings = this.recording!.store;
    const id = this.recording!.id;
    const stillCurrent = (): boolean => {
      const now = this.store.authSnapshot();
      return (
        !this.terminated && now.ownerId === auth.ownerId && now.accessToken === auth.accessToken
      );
    };
    const manifest = recordings.read(auth.ownerId, id);
    if (!manifest || manifest.state !== 'sealed' || manifest.cancelled || !manifest.sampleCount)
      throw new Error('recording_unavailable');
    const requestId = manifest.attemptRequestId ?? id;
    recordings.update(auth.ownerId, id, { attemptRequestId: requestId });
    const granted = await this.postJson(
      '/api/v1/speech/files/grant',
      { requestId },
      auth.accessToken,
    );
    const task = granted.task as Record<string, unknown> | undefined;
    const grant = granted.grant as Record<string, unknown> | undefined;
    if (
      !task ||
      task.requestId !== requestId ||
      task.status !== 'running' ||
      !grant ||
      !stillCurrent()
    )
      throw new Error('grant_unavailable');
    const taskId = String(task.id);
    recordings.update(auth.ownerId, id, { taskId });
    const spoken = (this.config.spokenLanguages as string[] | undefined) ?? [];
    const terms = Array.isArray(granted.terms) ? (granted.terms as unknown[]) : [];
    const text = await transcribeRecordingFile(
      recordings.audioFile(auth.ownerId, id),
      grant,
      terms,
      spoken,
      stillCurrent,
    );
    // Durable text before Complete: a lost report never causes another upload.
    recordings.update(auth.ownerId, id, {
      ...(text.trim() ? { recoveredText: text } : {}),
      state: 'recovered',
      noSpeech: !text.trim(),
      cancelled: false,
    });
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

function voiceErrorMessage(reason: string): string {
  if (reason === 'quota_exhausted') return '本期额度已用完，请打开 Pressay 查看';
  if (reason === 'upstream_unavailable') return '语音服务暂时不可用，请稍后重试';
  return '口述没有完成，请重试';
}
