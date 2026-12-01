import {
  SpeechError,
  type SpeechFinishResult,
  type SpeechStream,
  type SpeechStreamHandlers,
  type SpeechStreamSummary,
} from './contract.js';
import type { ProviderEvent, ProviderSession } from './providers/protocol.js';
import { SOCKET_OPEN, type SpeechSocket, type SpeechSocketFactory } from './transport/socket.js';

const DEFAULT_MAX_PENDING_FRAMES = 1_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 8_000;

export interface InternalStreamInput {
  readonly session: ProviderSession;
  readonly handlers: SpeechStreamHandlers;
  readonly maxPendingFrames?: number;
  readonly connectTimeoutMs?: number;
  readonly maxDurationMs?: number;
  readonly socketFactory: SpeechSocketFactory;
}

export function validateStreamOptions(options: {
  readonly sampleRateHz: number;
  readonly languageHints?: readonly string[];
  readonly maxPendingFrames?: number;
  readonly connectTimeoutMs?: number;
}): void {
  const sampleRateValid =
    Number.isInteger(options.sampleRateHz) &&
    options.sampleRateHz >= 8_000 &&
    options.sampleRateHz <= 48_000;
  const hints = options.languageHints ?? [];
  const hintsValid =
    hints.length <= 8 &&
    hints.every((hint) => {
      try {
        return Intl.getCanonicalLocales(hint).length === 1;
      } catch {
        return false;
      }
    });
  const limitsValid =
    (options.maxPendingFrames === undefined ||
      (Number.isInteger(options.maxPendingFrames) && options.maxPendingFrames > 0)) &&
    (options.connectTimeoutMs === undefined ||
      (Number.isFinite(options.connectTimeoutMs) && options.connectTimeoutMs > 0));
  if (!sampleRateValid || !hintsValid || !limitsValid) {
    throw new SpeechError('invalid_config', '语音流输入无效', false);
  }
}

/**
 * Provider-independent flow lifecycle: Connection and readiness, bounded queue, finish barrier, final state summary.
 * Protocol encoding and decoding are entirely delegated to ProviderSession; events are suppressed after the final state.
 */
export class InternalSpeechStream implements SpeechStream {
  readonly ready: Promise<void>;
  get supportsAudioProgress(): boolean {
    return this.session.audioProgressSampleRateHz !== undefined;
  }

  private readonly session: ProviderSession;
  private readonly handlers: SpeechStreamHandlers;
  private readonly maxPendingFrames: number;
  private readonly socketFactory: SpeechSocketFactory;
  private socket: SpeechSocket | null = null;
  private pendingFrames: Uint8Array[] = [];
  private isReady = false;
  private readySettled = false;
  private resolveReady!: () => void;
  private rejectReady!: (error: SpeechError) => void;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;

  private durationTimer: ReturnType<typeof setTimeout> | null = null;

  private finishPromise: Promise<SpeechFinishResult> | null = null;
  private settleFinish: ((result: SpeechFinishResult) => void) | null = null;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;
  private finishRequested = false;
  private finishSent = false;
  private finalized = false;

  private ended = false;
  private readonly startedAtMs = Date.now();
  private audioBytes = 0;
  private submittedAudioMs = 0;
  private processedAudioMs = 0;
  private finalCount = 0;

  constructor(input: InternalStreamInput) {
    this.session = input.session;
    this.handlers = input.handlers;
    this.socketFactory = input.socketFactory;
    this.maxPendingFrames = input.maxPendingFrames ?? DEFAULT_MAX_PENDING_FRAMES;
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    // The consumer can rely solely on handlers; no unhandled rejections should occur if it does not wait for readiness.
    this.ready.catch(() => {});
    this.connect(input.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);
    if (input.maxDurationMs !== undefined) {
      this.durationTimer = setTimeout(() => {
        this.apply({
          type: 'error',
          code: 'closed',
          message: '语音流达到授权时长上限',
          retryable: false,
        });
      }, input.maxDurationMs);
    }
  }

  private connect(connectTimeoutMs: number): void {
    let socket: SpeechSocket;
    try {
      const headers = this.session.headers();
      socket = this.socketFactory(this.session.buildUrl(), headers, this.session.subprotocols?.());
    } catch {
      // Construction phase synchronization failure is postponed to microtask, ensuring that the caller gets the stream reference before receiving the final state.
      queueMicrotask(() =>
        this.failBeforeReady(new SpeechError('invalid_config', '语音连接地址无效', false)),
      );
      return;
    }
    this.socket = socket;
    this.connectTimer = setTimeout(() => {
      socket.terminate();
      this.failBeforeReady(new SpeechError('connect_timeout', '语音供应商连接超时', true));
    }, connectTimeoutMs);
    socket.onOpen(() => {
      for (const message of this.session.openMessages()) socket.send(message);
      if (this.session.readyOnOpen()) this.markReady();
    });
    socket.onMessage((raw) => this.handleMessage(raw));
    socket.onError(() => {
      const error = new SpeechError('unavailable', '语音供应商连接失败', true);
      if (!this.readySettled) {
        this.failBeforeReady(error);
        return;
      }
      this.handlers.onError?.(error);
      this.endOnce('error', 'unavailable');
    });
    socket.onClose((code) => this.handleClose(code));
  }

  private markReady(): void {
    if (this.isReady || this.ended) return;
    this.isReady = true;
    this.readySettled = true;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    try {
      for (const frame of this.pendingFrames) {
        const payload = this.encodeAudio(frame);
        if (payload !== null) this.socket?.send(payload);
      }
    } catch (error) {
      this.isReady = false;
      this.readySettled = false;
      this.failBeforeReady(
        error instanceof SpeechError
          ? error
          : new SpeechError('closed', '供应商拒绝待发送音频', true),
      );
      return;
    }
    this.pendingFrames = [];
    this.resolveReady();
    this.sendFinishIfReady();
  }

  private handleMessage(raw: string | Uint8Array): void {
    if (this.ended) return;
    let value: unknown;
    try {
      value =
        typeof raw === 'string'
          ? JSON.parse(raw)
          : this.session.binaryMessages
            ? raw
            : JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return;
    }
    try {
      for (const event of this.session.decode(value)) this.apply(event);
    } catch {
      this.apply({
        type: 'error',
        code: 'unavailable',
        message: '语音供应商协议响应无效',
        retryable: true,
      });
    }
  }

  private apply(event: ProviderEvent): void {
    if (this.ended) return;
    switch (event.type) {
      case 'audio_progress': {
        const rate = this.session.audioProgressSampleRateHz;
        if (
          !rate ||
          this.finalized ||
          !Number.isFinite(event.processedAudioMs) ||
          event.processedAudioMs <= this.processedAudioMs ||
          event.processedAudioMs > this.submittedAudioMs
        )
          return;
        this.processedAudioMs = event.processedAudioMs;
        this.handlers.onAudioProgress?.({ processedAudioMs: this.processedAudioMs });
        return;
      }
      case 'ready':
        this.markReady();
        return;
      case 'partial': {
        if (this.finalized) return;
        const { type: _type, ...payload } = event;
        this.handlers.onPartial?.(payload);
        return;
      }
      case 'final': {
        if (this.finalized) return;
        this.finalCount += 1;
        const { type: _type, ...payload } = event;
        this.handlers.onFinal?.(payload);
        return;
      }
      case 'finalized':
        if (this.finalized) return;
        this.finalized = true;
        if (this.finishPromise) this.endOnce('finalized');
        return;
      case 'error': {
        const error = new SpeechError(event.code, event.message, event.retryable);
        if (!this.readySettled) {
          this.failBeforeReady(error);
          return;
        }
        this.handlers.onError?.(error);
        this.endOnce('error', event.code);
        return;
      }
    }
  }

  private handleClose(code?: number): void {
    if (this.ended) return;
    for (const event of this.session.decodeClose?.(code) ?? []) this.apply(event);
    if (this.ended) return;
    if (!this.readySettled) {
      this.failBeforeReady(new SpeechError('unavailable', '语音供应商连接失败', true));
      return;
    }
    const error = new SpeechError('closed', '语音供应商连接已关闭', true);
    this.handlers.onError?.(error);
    this.endOnce('closed', 'closed');
  }

  sendAudio(frame: Uint8Array, submittedAudioMs = this.submittedAudioMs): boolean {
    // Do not mask the lifecycle error of the caller as received; the real-time thread does not need to handle exceptions.
    if (this.finishRequested || this.ended) return false;
    if (!Number.isFinite(submittedAudioMs) || submittedAudioMs < this.submittedAudioMs) {
      this.apply({
        type: 'error',
        code: 'invalid_config',
        message: '音频时长无效',
        retryable: false,
      });
      return false;
    }
    if (!this.isReady || this.socket?.readyState !== SOCKET_OPEN) {
      if (this.pendingFrames.length >= this.maxPendingFrames) {
        const error = new SpeechError('queue_overflow', '语音待发送队列已满', true);
        if (!this.readySettled) {
          this.failBeforeReady(error);
          return false;
        }
        this.handlers.onError?.(error);
        this.endOnce('error', 'queue_overflow');
        return false;
      }
      this.pendingFrames.push(frame.slice());
      this.audioBytes += frame.byteLength;
      this.submittedAudioMs = submittedAudioMs;
      return true;
    }
    try {
      const payload = this.encodeAudio(frame);
      if (payload !== null) this.socket.send(payload);
      this.audioBytes += frame.byteLength;
      this.submittedAudioMs = submittedAudioMs;
      return true;
    } catch (cause) {
      const error =
        cause instanceof SpeechError
          ? cause
          : new SpeechError('closed', '语音供应商连接已关闭', true);
      this.handlers.onError?.(error);
      this.endOnce('error', error.code);
      return false;
    }
  }

  finish(timeoutMs: number): Promise<SpeechFinishResult> {
    if (this.finishPromise) return this.finishPromise;
    if (this.ended) {
      return Promise.resolve(this.finalized ? 'finalized' : 'closed');
    }
    this.finishRequested = true;
    this.finishPromise = new Promise<SpeechFinishResult>((resolve) => {
      this.settleFinish = resolve;
    });
    if (this.finalized) {
      this.endOnce('finalized');
      return this.finishPromise;
    }
    this.finishTimer = setTimeout(() => {
      this.socket?.terminate();
      this.endOnce('finish_timeout');
    }, timeoutMs);
    this.sendFinishIfReady();
    return this.finishPromise;
  }

  private sendFinishIfReady(): void {
    if (
      !this.finishRequested ||
      this.finishSent ||
      !this.isReady ||
      this.socket?.readyState !== SOCKET_OPEN
    ) {
      return;
    }
    this.finishSent = true;
    try {
      const tail = this.session.flushAudio?.();
      if (tail !== undefined && tail !== null) this.socket.send(tail);
      for (const message of this.session.finishMessages()) this.socket.send(message);
    } catch (cause) {
      const error =
        cause instanceof SpeechError
          ? cause
          : new SpeechError('closed', '语音供应商结束请求失败', true);
      this.apply({
        type: 'error',
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      });
    }
  }

  private encodeAudio(frame: Uint8Array): Uint8Array | string | null {
    return frame.byteLength ? this.session.encodeAudio(frame) : null;
  }

  abort(): void {
    this.endOnce('aborted');
  }

  private failBeforeReady(error: SpeechError): void {
    if (this.readySettled) return;
    this.readySettled = true;
    this.rejectReady(error);
    this.endOnce('error', error.code);
  }

  private endOnce(
    reason: SpeechStreamSummary['reason'],
    errorCode?: SpeechStreamSummary['errorCode'],
  ): void {
    if (this.ended) return;
    this.ended = true;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.connectTimer = null;
    this.finishTimer = null;
    if (this.durationTimer) clearTimeout(this.durationTimer);
    this.durationTimer = null;
    this.pendingFrames = [];
    if (!this.readySettled) {
      this.readySettled = true;
      this.rejectReady(new SpeechError('closed', '语音流已结束', false));
    }
    if (this.settleFinish) {
      this.settleFinish(
        reason === 'finalized' ? 'finalized' : reason === 'finish_timeout' ? 'timeout' : 'closed',
      );
      this.settleFinish = null;
    }
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState <= SOCKET_OPEN) socket.close();
    this.handlers.onEnd?.({
      reason,
      ...(errorCode ? { errorCode } : {}),
      durationMs: Math.max(0, Date.now() - this.startedAtMs),
      audioBytes: this.audioBytes,
      finalCount: this.finalCount,
    });
  }
}
