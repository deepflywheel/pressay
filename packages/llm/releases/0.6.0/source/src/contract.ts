// 公开契约：packages/llm/control-plane/calls.md 的类型投影。
// 请求只承载业务参数；provider、模型、endpoint、凭据与超时全部来自 env（env.md）。

export type LlmProvider = 'bailian' | 'bedrock';

export type LlmErrorCode =
  | 'invalid_config'
  | 'invalid_request'
  | 'unauthorized'
  | 'rate_limited'
  | 'timeout'
  | 'unavailable'
  | 'invalid_response'
  | 'aborted';

/**
 * 错误只含 code、retryable、安全摘要与无正文诊断；结构上不含 provider 正文、请求体、
 * 凭据、Prompt、Completion 或 tool 参数（calls.md / data.md）。
 * retryable 只说明产品可以发起新调用；当前调用已终止，且可能已计费。
 */
export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly retryable: boolean;
  readonly diagnostics?: LlmCallDiagnostics;

  constructor(code: LlmErrorCode, message: string, retryable: boolean, diagnostics?: LlmCallDiagnostics) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.retryable = retryable;
    if (diagnostics) this.diagnostics = diagnostics;
  }
}

/**
 * 能力差异显式声明；漏读时按空 citation 规则安全降级（calls.md）。
 * 可选能力位由 adapter 完整声明；消费方替身可不读，缺省一律按 false 保守处理。
 * 组合合法性的唯一判定入口是 `unsupported()`；产品在构造请求前查询，
 * adapter 在发送前用同一判定 fail-fast，不各自复制规则。
 */
export interface LlmCapabilities {
  readonly search: boolean;
  readonly vision: boolean;
  readonly tools?: boolean;
  readonly jsonOutput?: boolean;
  /** search 与自定义 tools / toolChoice / tool 会话状态同一调用组合。 */
  readonly searchWithTools?: boolean;
  /** search 与多模态 user 消息同一调用组合。 */
  readonly searchWithVision?: boolean;
}

export interface LlmIdentity {
  readonly provider: LlmProvider;
  readonly model: string;
  readonly profile?: string;
  readonly capabilities: LlmCapabilities;
}

export interface LlmToolCall {
  readonly id: string;
  readonly name: string;
  /** JSON 文本原样透传；解析与 schema 校验归产品。 */
  readonly arguments: string;
}

export type LlmUserContentPart =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image';
      readonly data: Uint8Array;
      readonly mimeType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
    };

export type LlmMessage =
  | {
      readonly role: 'system';
      readonly content: string;
      /** 可显式缓存的固定前缀长度，按 JavaScript UTF-16 代码单元计。 */
      readonly cachePrefixLength?: number;
    }
  | { readonly role: 'user'; readonly content: string | readonly LlmUserContentPart[] }
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly toolCalls?: readonly LlmToolCall[];
    }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly content: string };

export interface LlmTool {
  readonly name: string;
  readonly description?: string;
  /** JSON Schema object；包只透传，不校验业务语义。 */
  readonly parameters: Record<string, unknown>;
}

/** auto 允许模型自行判断；required 要求供应商托管搜索实际执行。 */
export interface LlmSearchOptions {
  readonly mode: 'auto' | 'required';
}

export interface LlmRequest {
  readonly messages: readonly LlmMessage[];
  readonly tools?: readonly LlmTool[];
  readonly toolChoice?: 'auto' | { readonly name: string };
  readonly responseFormat?: 'text' | 'json_object';
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
  readonly signal?: AbortSignal;
  /**
   * 托管网页检索是请求字段而非独立方法（calls.md）：省略即不检索。
   * 不得与自定义 tools、json_object 或 tool 消息同用。
   */
  readonly search?: LlmSearchOptions;
}

/** 供应商缺失字段时保持 undefined，不猜造精确值（calls.md）。 */
export interface LlmUsage {
  /** 非缓存普通输入；完整输入 = inputTokens + cacheReadInputTokens + cacheWriteInputTokens。 */
  readonly inputTokens?: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
}

/** `other` 只用于供应商引入本包未知的新 finish 语义；不映射为伪 `stop`。 */
export type LlmFinishReason =
  | 'stop'
  | 'length'
  | 'tool_calls'
  | 'content_filter'
  | 'other';

export interface LlmCitation {
  readonly url: string;
  readonly title?: string;
  readonly quote?: string;
}

/** 无正文的非流式调用诊断；字段缺失表示未知（calls.md）。 */
export interface LlmCallDiagnostics {
  readonly durationMs: number;
  readonly providerLatencyMs?: number;
  readonly sdkAttempts?: number;
  readonly sdkRetryDelayMs?: number;
  readonly requestId?: string;
}

export interface LlmResult {
  readonly diagnostics?: LlmCallDiagnostics;
  readonly text: string;
  readonly toolCalls: readonly LlmToolCall[];
  readonly finishReason: LlmFinishReason;
  readonly usage: LlmUsage;
  /** 未启用 search 或供应商未返回 citation 时为空数组。 */
  readonly citations: readonly LlmCitation[];
  /** 只由真实网页 citation 推导，不由模型自述或调用参数推导。 */
  readonly searched: boolean;
}

/** @deprecated 改用 LlmCitation。 */
export type LlmGroundingCitation = LlmCitation;

/** @deprecated 改用 `generate({ ...request, search: { mode } })`。 */
export interface LlmGroundingRequest extends LlmRequest {
  readonly searchMode: 'auto' | 'required';
}

/** @deprecated 改用 LlmResult（citations 与 searched 已并入）。 */
export interface LlmGroundingResult {
  readonly text: string;
  readonly citations: readonly LlmCitation[];
  readonly searched: boolean;
  readonly finishReason: LlmFinishReason;
  readonly usage: LlmUsage;
}

export type LlmStreamEvent =
  | { readonly type: 'text_delta'; readonly text: string }
  | {
      readonly type: 'tool_call_delta';
      /** 同一 tool call 的所有 delta 共享同一 index；id 与 name 至少出现一次。 */
      readonly index: number;
      readonly id?: string;
      readonly name?: string;
      readonly argumentsDelta: string;
    }
  | { readonly type: 'usage'; readonly usage: LlmUsage }
  | {
      readonly type: 'finish';
      readonly finishReason: LlmFinishReason;
      /** 与 LlmResult 同构：同一份 citation 不变量不在两条路径上各写一遍。 */
      readonly citations: readonly LlmCitation[];
      readonly searched: boolean;
    };

export interface LlmRuntime {
  readonly identity: LlmIdentity;
  generate(request: LlmRequest): Promise<LlmResult>;
  /** 事件顺序保证：finish 恰好一次且是最后一个事件；usage（若有）先于 finish。 */
  stream(request: LlmRequest): AsyncIterable<LlmStreamEvent>;
  /** @deprecated 语义等同 `generate({ ...request, search: { mode: searchMode } })`；迁移完成后移除。 */
  ground?(request: LlmGroundingRequest): Promise<LlmGroundingResult>;
}

function hasImageParts(request: LlmRequest): boolean {
  return request.messages.some(
    (message) =>
      message.role === 'user' &&
      Array.isArray(message.content) &&
      message.content.some((part) => part.type === 'image'),
  );
}

function hasToolState(request: LlmRequest): boolean {
  return (
    Boolean(request.tools?.length) ||
    Boolean(request.toolChoice) ||
    request.messages.some(
      (message) =>
        message.role === 'tool' ||
        (message.role === 'assistant' && Boolean(message.toolCalls?.length)),
    )
  );
}

/**
 * 请求与能力组合的唯一合法性判定（calls.md）：不合法时返回原因，合法返回 null。
 * adapter 在发送前据此以 `invalid_request` fail-fast；产品在构造请求前
 * 查询同一判定选择路径（如按 searchWithTools 决定是否合并检索与工具调用）。
 * 可选能力位缺省按 false 保守处理，不做有损降级。
 */
export function unsupported(
  capabilities: LlmCapabilities,
  request: LlmRequest,
): string | null {
  if (request.tools?.length && !capabilities.tools) {
    return '当前 provider 组合不支持自定义 tools';
  }
  if (request.responseFormat === 'json_object' && !capabilities.jsonOutput) {
    return '当前 provider 组合不支持 json_object 输出格式';
  }
  if (hasImageParts(request) && !capabilities.vision) {
    return '当前 provider 组合不支持图片输入';
  }
  if (request.search) {
    if (!capabilities.search) return '当前 provider 组合不支持托管检索';
    if (hasToolState(request) && !capabilities.searchWithTools) {
      return '当前 provider 组合不支持 search 与 tools 同用';
    }
    if (hasImageParts(request) && !capabilities.searchWithVision) {
      return '当前 provider 组合不支持 search 与多模态消息同用';
    }
    if (request.responseFormat === 'json_object') {
      return '当前规范不支持 search 与 json_object 同用';
    }
  }
  return null;
}
