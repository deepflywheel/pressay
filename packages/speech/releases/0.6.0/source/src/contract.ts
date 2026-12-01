import { z } from 'zod/v3';
import type { z as LegacyZod } from 'zod-compat';

export const speechProviderSchema = z.enum(['soniox', 'bailian']);
export type SpeechProvider = z.infer<typeof speechProviderSchema>;

export const speechRegionSchema = z.enum(['us', 'eu', 'apac', 'cn']);
export type SpeechRegion = z.infer<typeof speechRegionSchema>;

/**
 * server 签发、实际采音 runtime 消费的自描述短期连接能力。
 *
 * 方向是 server → client，因此不 strict：已发布客户端剥离并忽略未知字段，
 * server 端新增 grant 字段不构成破坏性变更；语义变化仍必须升 `version`。
 */
const speechClientGrantObjectSchema = z
  .object({
    version: z.literal(1),
    provider: speechProviderSchema,
    model: z.string().min(1).max(120),
    region: speechRegionSchema,
    credentialSecret: z.string().min(16),
    websocketUrl: z.string().url(),
    expiresAt: z.string().datetime(),
    maxSessionSeconds: z.number().int().positive().max(10_800),
  });

export type SpeechClientGrant = z.infer<typeof speechClientGrantObjectSchema>;

// 不向消费方暴露具体 ZodObject 类的私有缓存类型，保留跨 Zod 3 声明版本的组合兼容。
export const speechClientGrantSchema = speechClientGrantObjectSchema as unknown as LegacyZod.ZodType<SpeechClientGrant>;

/** 旧版调用方迁移期兼容面；新产品不得签发或持久化这种缺少绑定事实的 grant。 */
export const legacySpeechClientGrantSchema = z
  .object({
    credentialSecret: z.string().min(16),
    websocketUrl: z.string().url(),
    expiresAt: z.string().datetime(),
  })
  .strict();
export type LegacySpeechClientGrant = z.infer<typeof legacySpeechClientGrantSchema>;

export interface SpeechRecognitionContext {
  /** 用户显式词典或当前任务专名；不得从剪贴板、联系人或目标应用隐式采集。 */
  readonly terms?: readonly string[];
  /** 当前任务的用户可见说明；供应商不支持时 Adapter 可以忽略。 */
  readonly description?: string;
}

export type SpeechErrorCode =
  | 'invalid_config'
  | 'invalid_grant'
  | 'grant_unsupported'
  | 'unauthorized'
  | 'connect_timeout'
  | 'rate_limited'
  | 'unavailable'
  | 'audio_encoding_failed'
  | 'queue_overflow'
  | 'closed';

/** provider-neutral 错误：不携带供应商响应正文或凭据。 */
export class SpeechError extends Error {
  constructor(
    readonly code: SpeechErrorCode,
    message: string,
    /** 仅表示产品可以新建 session 重试；当前流一律终止。 */
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'SpeechError';
  }
}

/** 当前未稳定尾部的完整替换值；不含已交付的 final 文本，不持久化。 */
export interface SpeechPartialEvent {
  readonly text: string;
  readonly startMs?: number;
  readonly endMs?: number;
}

/** 新增的不可变稳定片段；产品自行拼接累计 transcript。 */
export interface SpeechFinalEvent {
  readonly text: string;
  readonly language?: string;
  readonly startMs?: number;
  readonly endMs?: number;
}

export type SpeechFinishResult = 'finalized' | 'closed' | 'timeout';

/** 供应商累计处理进度，包含稳定与非稳定文字；不是网络 ACK。 */
export interface SpeechAudioProgressEvent {
  readonly processedAudioMs: number;
}

/** 流终态摘要：仅时长/字节/计数与错误类别，不含任何音频或文本内容。 */
export interface SpeechStreamSummary {
  readonly reason: 'finalized' | 'closed' | 'finish_timeout' | 'aborted' | 'error';
  readonly errorCode?: SpeechErrorCode;
  readonly durationMs: number;
  readonly audioBytes: number;
  readonly finalCount: number;
}

/**
 * 类型化回调。连接建立前的失败只通过 `SpeechStream.ready` 拒绝表达；
 * 就绪后的失败只通过 `onError` 交付。`onEnd` 在任何终态下恰好调用一次。
 */
export interface SpeechStreamHandlers {
  readonly onAudioProgress?: (event: SpeechAudioProgressEvent) => void;
  readonly onPartial?: (event: SpeechPartialEvent) => void;
  readonly onFinal?: (event: SpeechFinalEvent) => void;
  readonly onError?: (error: SpeechError) => void;
  readonly onEnd?: (summary: SpeechStreamSummary) => void;
}

export interface SpeechStream {
  readonly supportsAudioProgress: boolean;
  /** 供应商连接与初始化完成后 resolve；此前产品不得宣称语音 active。 */
  readonly ready: Promise<void>;
  /**
   * 提交连续 Ogg Opus 编码块；产品负责事先编码，并在 finish 前提交全部尾页。
   * submittedAudioMs 是产品累计提交给编码器的 PCM 时长，供处理进度校验使用。
   * finish、终态或队列溢出后返回 false，且仍以 `ready`/`onError` 交付具体故障。
   */
  sendAudio(frame: Uint8Array, submittedAudioMs?: number): boolean;
  /**
   * 一次性结束屏障：排空音频、执行供应商 finalize 协议、先交付全部 final。
   * 幂等；重复调用返回首次的 Promise。timeout 时中止当前流，不伪造 final。
   */
  finish(timeoutMs: number): Promise<SpeechFinishResult>;
  /** 立即停止发送并释放连接，不等待 final。 */
  abort(): void;
}
