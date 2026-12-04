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
 * First-version scope: non-segmented flow only (no X-DF-Speech-Flow: segmented header); no reconnect
 * resumption, file fallback, quota continuation, or dictation context.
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
export const API_BASE_URL = bundleManager.getBundleInfoForSelfSync(
  bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION,
).appInfo?.debug === true
  ? 'http://127.0.0.1:10040'
  : 'https://api.pressay.ai';
const SAMPLE_RATE = 16_000;
/** 200ms silence boundary before the first frame (same value as Android BOUNDARY_SILENCE_BYTES). */
const BOUNDARY_SILENCE_BYTES = (SAMPLE_RATE * 2) / 5;
const PRE_READY_MAX_BYTES = SAMPLE_RATE * 2 * 20;
const CONNECT_TIMEOUT_MS = 20_000;
const TERMINAL_TIMEOUT_MS = 30_000;
const MAX_DURATION_MS = 10 * 60 * 1000;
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
  /** Recording length, from the microphone opening to the stop. */
  durationMs: number;
}

export interface VoiceSessionCallbacks {
  onPhase(phase: VoicePhase): void;
  /** Live preview: the refined part plus the not-yet-refined tail. */
  onLive(formatted: string, tail: string): void;
  onLevel(level: number): void;
  onDone(result: RunResult): void;
  onFailed(message: string): void;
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

  constructor(
    private readonly store: PressayStore,
    private readonly clientHeader: string,
    private readonly systemLocale: string,
    private readonly callbacks: VoiceSessionCallbacks,
    private readonly mode: RunMode = 'dictation',
    /** Translation target (an account translation language); ignored outside translation. */
    private readonly outputLanguage: string | null = null,
  ) {}

  get running(): boolean {
    return !this.terminated && (this.capturer !== null || this.pressaySocket !== null);
  }

  async start(): Promise<void> {
    const auth = this.store.authSnapshot();
    if (!auth.accessToken || !auth.ownerId) return this.fail('请先打开 Pressay 登录');
    if (!this.store.hasDataSendingConsent(auth.ownerId))
      return this.fail('请先打开 Pressay 完成数据发送同意');
    const preferences = this.store.preferences(auth.ownerId);
    const spoken = Array.isArray(preferences.spokenLanguages)
      ? preferences.spokenLanguages.filter((v) => typeof v === 'string')
      : [];
    this.config = {
      mode: this.mode === 'command' ? 'command' : 'dictation',
      outputLanguage:
        this.mode === 'translation' && this.outputLanguage ? this.outputLanguage : 'auto',
      displayLocale: this.store.displayLocale(this.systemLocale),
      spokenLanguages: spoken.length > 0 ? spoken : ['zh', 'en'],
      vocabulary: this.store.vocabulary(auth.ownerId),
    };
    const encoder = codec.open();
    if (encoder === null) return this.fail('音频编码不可用');
    this.encoder = encoder;
    try {
      await this.openMicrophone();
    } catch {
      return this.fail('无法使用麦克风：请在 Pressay 里允许麦克风权限');
    }
    this.startedAt = Date.now();
    this.callbacks.onPhase('listening');
    this.schedule(() => this.fail('连接超时，请重试'), CONNECT_TIMEOUT_MS, 'connect');
    this.schedule(() => this.stop(), MAX_DURATION_MS);
    try {
      const ticket = await this.requestTicket(auth.accessToken);
      if (this.terminated) return;
      // Re-check before going out: if the account changed during the round trip, drop this ticket.
      const now = this.store.authSnapshot();
      if (now.ownerId !== auth.ownerId || now.accessToken !== auth.accessToken)
        return this.fail('账户已变化，请重试');
      this.openConnections(ticket);
    } catch (error) {
      this.fail(
        error instanceof Error && error.message ? error.message : '无法连接 Pressay，请稍后重试',
      );
    }
  }

  /** Stop recording: seal the audio, flush the tail frame and the provider's finalize frame; send stop only
   * after the provider finalizes. */
  async stop(): Promise<void> {
    if (this.stopped || this.terminated) return;
    this.stopped = true;
    this.stoppedAt = Date.now();
    await this.closeMicrophone();
    this.callbacks.onPhase('refining');
    this.schedule(() => this.fail('整理超时，请重试'), TERMINAL_TIMEOUT_MS);
    if (this.active) this.finishProvider();
  }

  cancel(): void {
    if (this.terminated) return;
    if (this.pressayReady) this.pressaySocket?.send(JSON.stringify({ type: 'cancel' }));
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
    this.callbacks.onLevel(level(bytes));
    if (this.active) {
      this.appendPending(bytes);
      if (!this.drain(false)) this.fail('发送音频失败，请重试');
      return;
    }
    // Buffer audio until the connections are ready (up to 20 seconds), then drain in order so the start is
    // never lost.
    if (this.preReadyBytes + bytes.length > PRE_READY_MAX_BYTES) return;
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
            throw new Error(ticketFailureMessage(String(response.result)));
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
        const result: RunResult = {
          text: refined,
          transcript: this.committedRaw + this.pendingSegment,
          quality: String(message.quality ?? 'formatted'),
          runId: this.runId,
          wordCount:
            typeof message.wordCount === 'number' && Number.isInteger(message.wordCount) && message.wordCount >= 0
              ? message.wordCount
              : -1,
          detectedLanguage:
            typeof message.detectedLanguage === 'string' ? message.detectedLanguage : null,
          durationMs: Math.max(0, (this.stoppedAt || Date.now()) - this.startedAt),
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
    this.close();
    this.callbacks.onPhase('idle');
    this.callbacks.onFailed(message);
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

function voiceErrorMessage(reason: string): string {
  if (reason === 'quota_exhausted') return '本期额度已用完，请打开 Pressay 查看';
  if (reason === 'upstream_unavailable') return '语音服务暂时不可用，请稍后重试';
  return '口述没有完成，请重试';
}
