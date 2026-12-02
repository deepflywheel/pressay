// Public Contract: Type projection in packages/llm/docs/model-invocation.md.
// The request only carries business parameters; provider, model, endpoint, credentials, and timeout all come from the env.

export type LlmProvider = 'bailian' | 'bedrock' | 'openai-compatible';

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
 * Error contains only code, retryable, security summary, and no text diagnosis; structurally does not contain provider text, request body.
 * Credential, Prompt, Completion, or tool parameters.
 * Retryable indicates that the product can initiate a new call; the current call has been terminated, and may have incurred charges.
 */
export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly retryable: boolean;
  readonly diagnostics?: LlmCallDiagnostics;

  constructor(
    code: LlmErrorCode,
    message: string,
    retryable: boolean,
    diagnostics?: LlmCallDiagnostics,
  ) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.retryable = retryable;
    if (diagnostics) this.diagnostics = diagnostics;
  }
}

/**
 * Explicitly declare ability differences; safely downgrade in case of missed reading according to the null citation rule.
 * Optional capability bits are fully declared by the adapter; the consumer proxy can be omitted, and by default, they are treated as false.
 * The only entry point for combining legality is `unsupported()`; the product queries before constructing requests.
 * The adapter uses the same judgment before sending, which is fail-fast, without copying rules separately.
 */
export interface LlmCapabilities {
  readonly search: boolean;
  readonly vision: boolean;
  readonly tools?: boolean;
  readonly jsonOutput?: boolean;
  /** Same call combination as search and custom tools / toolChoice / tool session state. */
  readonly searchWithTools?: boolean;
  /** Search and multi-modal user message same call combination. */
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
  /** JSON text is passed through unchanged; parsing and schema validation are handled by the product. */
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
      /** Explicitly cacheable fixed prefix length, measured in JavaScript UTF-16 code units. */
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
  /** JSON Schema object; the package only supports pass-through without verifying business semantics. */
  readonly parameters: Record<string, unknown>;
}

/** auto allows the model to make its own decisions; required requires the provider to host the actual execution of the search. */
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
   * Web hosting retrieval is a request field, not an independent method: Omitting it means no retrieval.
   * Must not be used together with custom tools, json_object, or tool messages.
   */
  readonly search?: LlmSearchOptions;
}

/** Keep undefined when the provider field is missing, do not guess an exact value. */
export interface LlmUsage {
  /** Non-cached regular input; complete input = inputTokens + cacheReadInputTokens + cacheWriteInputTokens. */
  readonly inputTokens?: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
}

/** `other` Is only used by providers to introduce new finish semantics that are unknown to this package; does not map to pseudo-`stop`. */
export type LlmFinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'other';

export interface LlmCitation {
  readonly url: string;
  readonly title?: string;
  readonly quote?: string;
}

/** Non-streaming call diagnosis; missing fields indicate unknown. */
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
  /** Empty array when search is not enabled or the provider does not return a citation. */
  readonly citations: readonly LlmCitation[];
  /** Derived only from real web citations, not inferred from model self-description or call parameters. */
  readonly searched: boolean;
}

/** @deprecated Use LlmCitation. */
export type LlmGroundingCitation = LlmCitation;

/** @deprecated Use `generate({ ...request, search: { mode } })`. */
export interface LlmGroundingRequest extends LlmRequest {
  readonly searchMode: 'auto' | 'required';
}

/** @deprecated Use LlmResult, which includes citations and searched. */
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
      /** All deltas for the same tool call share the same index; the id and name appear at least once. */
      readonly index: number;
      readonly id?: string;
      readonly name?: string;
      readonly argumentsDelta: string;
    }
  | { readonly type: 'usage'; readonly usage: LlmUsage }
  | {
      readonly type: 'finish';
      readonly finishReason: LlmFinishReason;
      /** Isomorphic to LlmResult: The same citation invariant is not written twice in two different paths. */
      readonly citations: readonly LlmCitation[];
      readonly searched: boolean;
    };

export interface LlmRuntime {
  readonly identity: LlmIdentity;
  generate(request: LlmRequest): Promise<LlmResult>;
  /** Event sequence guarantee: finish occurs exactly once and is the last event; usage (if any) occurs before finish. */
  stream(request: LlmRequest): AsyncIterable<LlmStreamEvent>;
  /** @deprecated Use `generate({ ...request, search: { mode: searchMode } })`. Remove this entry point after migration. */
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
 * Unique legitimacy check for request and capability combination: Returns the reason if illegal, null if legal.
 * The adapter will fail-fast with `invalid_request` before sending; the product constructs the request accordingly.
 * Query the same decision-making path (e.g., whether to merge retrieval with tool calls based on searchWithTools).
 * The default value of the optional capability bit is treated as false, without any detrimental degradation.
 */
export function unsupported(capabilities: LlmCapabilities, request: LlmRequest): string | null {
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
