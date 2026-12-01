import type {
  SpeechErrorCode,
  SpeechFinalEvent,
  SpeechPartialEvent,
  SpeechProvider,
  SpeechRecognitionContext,
} from '../contract.js';

/** 供应商协议解码出的标准事件；顺序即交付顺序。 */
export type ProviderEvent =
  | { readonly type: 'ready' }
  | { readonly type: 'audio_progress'; readonly processedAudioMs: number }
  | ({ readonly type: 'partial' } & SpeechPartialEvent)
  | ({ readonly type: 'final' } & SpeechFinalEvent)
  | { readonly type: 'finalized' }
  | {
      readonly type: 'error';
      readonly code: SpeechErrorCode;
      readonly message: string;
      readonly retryable: boolean;
    };

export interface ProviderSessionConfig {
  readonly provider: SpeechProvider;
  readonly model: string;
  readonly languageHintsStrict?: boolean;
  readonly enableEndpointDetection?: boolean;
  readonly credentialSecret: string;
  readonly websocketUrl: string;
  readonly sampleRateHz: number;
  readonly languageHints: readonly string[];
  readonly context?: SpeechRecognitionContext;
}

/**
 * 每个流一个实例的供应商协议状态机。
 * 只做协议编解码；队列、超时、终态与事件抑制由共享流负责。
 */
export interface ProviderSession {
  /** 提供处理进度的 Adapter 声明输入采样率，供流校验进度上界。 */
  readonly audioProgressSampleRateHz?: number;
  readonly binaryMessages?: boolean;
  /**
   * 返回完整连接 URL 字符串。受信任客户端跨 Electron、浏览器与 React Native
   * 运行；RN 内建 URL polyfill 的属性 getter 会直接抛错，协议层因此
   * 不得依赖 WHATWG URL 对象。
   */
  buildUrl(): string;
  headers(): Record<string, string> | undefined;
  /**
   * 无法设置连接期 header 的 runtime（浏览器）承载同一凭据的子协议列表。
   * 缺席表示该供应商在这类 runtime 上没有握手鉴权通路；能设 header 的 runtime 不读取它。
   */
  subprotocols?(): readonly string[] | undefined;
  /** WebSocket open 后立即发送的初始化消息。 */
  openMessages(): readonly string[];
  /** true 表示初始化消息发出即就绪；false 表示等待 decode 产出 ready 事件。 */
  readyOnOpen(): boolean;
  /** null 表示供应商协议适配器正在合并过短的客户端帧。 */
  encodeAudio(frame: Uint8Array): Uint8Array | string | null;
  /** finish 前排空供应商适配器内的音频尾帧。 */
  flushAudio?(): Uint8Array | string | null;
  /** finish 屏障需要发送的供应商消息序列。 */
  finishMessages(): readonly (string | Uint8Array)[];
  /** 解析一条供应商消息；provider payload 不得越过本边界。 */
  decode(value: unknown): readonly ProviderEvent[];
  /** 只有供应商协议能解释正常关闭是否代表结束确认。 */
  decodeClose?(code?: number): readonly ProviderEvent[];
}
