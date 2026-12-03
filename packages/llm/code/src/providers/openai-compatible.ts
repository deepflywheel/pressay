// OpenAI-compatible base: shared by any provider that exposes the Chat Completions protocol
// Request construction, response/stream normalization, and error mapping; generate and stream are only at the transport layer bifurcation.
// Provider differences are expressed through three parameters: capability declaration, fixed protocol field (extraParams), and
// Private managed search hook; vendor private fields do not cross their respective adapters.

import OpenAI from 'openai';

import {
  LlmError,
  type LlmCapabilities,
  type LlmFinishReason,
  type LlmRequest,
  type LlmResult,
  type LlmStreamEvent,
  type LlmToolCall,
  type LlmUsage,
} from '../contract.js';
import {
  assertSupported,
  createCallSignal,
  createStreamCallSignal,
  invalidResponse,
  isAbortLike,
  nextStreamEvent,
  validateRequest,
} from './protocol.js';

export function toOpenAIMessages(
  request: LlmRequest,
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  return request.messages.map((message) => {
    switch (message.role) {
      case 'system':
        return { role: 'system', content: message.content };
      case 'user':
        return {
          role: 'user',
          content:
            typeof message.content === 'string'
              ? message.content
              : message.content.map((part) =>
                  part.type === 'text'
                    ? { type: 'text' as const, text: part.text }
                    : {
                        type: 'image_url' as const,
                        image_url: {
                          url: `data:${part.mimeType};base64,${Buffer.from(part.data).toString('base64')}`,
                        },
                      },
                ),
        };
      case 'assistant':
        return {
          role: 'assistant',
          content: message.content,
          ...(message.toolCalls?.length
            ? {
                tool_calls: message.toolCalls.map((call) => ({
                  id: call.id,
                  type: 'function' as const,
                  function: { name: call.name, arguments: call.arguments },
                })),
              }
            : {}),
        };
      case 'tool':
        return {
          role: 'tool',
          tool_call_id: message.toolCallId,
          content: message.content,
        };
    }
  });
}

export function toOpenAITools(
  request: LlmRequest,
): OpenAI.Chat.Completions.ChatCompletionTool[] | undefined {
  if (!request.tools?.length) return undefined;
  return request.tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      ...(tool.description !== undefined ? { description: tool.description } : {}),
      parameters: tool.parameters,
    },
  }));
}

export function toOpenAIFinishReason(
  raw: string | null | undefined,
  hasToolCalls = false,
): LlmFinishReason | null {
  // Partially compatible implementation (observed in Bailian) returns "stop" after the forced tool call is successful.
  // When a tool call occurs, the semantic specification should be determined by the actual output, rather than reflecting differences between providers.
  if (raw === 'stop' && hasToolCalls) return 'tool_calls';
  switch (raw) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'tool_calls':
      return 'tool_calls';
    case 'content_filter':
      return 'content_filter';
    case null:
    case undefined:
      return null;
    default:
      return 'other';
  }
}

export function toOpenAIUsage(raw: OpenAI.CompletionUsage | null | undefined): LlmUsage {
  if (!raw) return {};
  const cached = raw.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    ...(typeof raw.prompt_tokens === 'number' ? { inputTokens: raw.prompt_tokens - cached } : {}),
    ...(typeof raw.completion_tokens === 'number' ? { outputTokens: raw.completion_tokens } : {}),
    cacheReadInputTokens: cached,
    cacheWriteInputTokens: 0,
    ...(typeof raw.total_tokens === 'number' ? { totalTokens: raw.total_tokens } : {}),
  };
}

/** HTTP/SDK Error Unified Mapping; The message only describes the category, without carrying the provider's text. */
export function mapOpenAICompatibleError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (isAbortLike(error)) {
    // Aborted / timeout determined by the CallSignal from the calling side; only a default handling is provided here.
    return new LlmError('aborted', '调用已中止', false);
  }
  if (error instanceof OpenAI.APIConnectionTimeoutError) {
    return new LlmError('timeout', '供应商连接超时', true);
  }
  if (error instanceof OpenAI.APIConnectionError) {
    return new LlmError('unavailable', '无法连接供应商', true);
  }
  if (error instanceof OpenAI.APIError) {
    const status = typeof error.status === 'number' ? error.status : undefined;
    if (status === 401 || status === 403) {
      return new LlmError('unauthorized', `供应商拒绝凭据（HTTP ${status}）`, false);
    }
    if (status === 429) {
      return new LlmError('rate_limited', '供应商限流（HTTP 429）', true);
    }
    if (status === 408 || status === 504) {
      return new LlmError('timeout', `供应商超时（HTTP ${status}）`, true);
    }
    if (status !== undefined && status >= 400 && status < 500) {
      return new LlmError('invalid_request', `供应商拒绝请求（HTTP ${status}）`, false);
    }
    return new LlmError('unavailable', `供应商不可用（HTTP ${status ?? '未知'}）`, true);
  }
  return new LlmError('unavailable', '供应商调用发生未知网络错误', true);
}

export interface OpenAICompatibleSearchTransport {
  generate(request: LlmRequest): Promise<LlmResult>;
  stream(request: LlmRequest): AsyncIterable<LlmStreamEvent>;
}

export interface OpenAICompatibleCoreConfig {
  readonly client: OpenAI;
  readonly model: string;
  readonly timeoutMs: number;
  readonly capabilities: LlmCapabilities;
  /** Fixed protocol fields (such as bailian enable_thinking:false); sent with each request, not exposed to the product. */
  readonly extraParams?: Record<string, unknown>;
  readonly maxTokenField?: 'max_tokens' | 'max_completion_tokens';
  readonly omitTemperature?: boolean;
  /** Provider private managed retrieval transfer; capability bit declaration must be provided when searching. */
  readonly search?: OpenAICompatibleSearchTransport;
}

export function createOpenAICompatibleCore(config: OpenAICompatibleCoreConfig) {
  function buildParams(request: LlmRequest) {
    const tools = toOpenAITools(request);
    return {
      model: config.model,
      messages: toOpenAIMessages(request),
      ...(tools ? { tools } : {}),
      ...(request.toolChoice === 'auto'
        ? { tool_choice: 'auto' as const }
        : request.toolChoice
          ? {
              tool_choice: {
                type: 'function' as const,
                function: { name: request.toolChoice.name },
              },
            }
          : {}),
      ...(request.responseFormat === 'json_object'
        ? { response_format: { type: 'json_object' as const } }
        : {}),
      ...(request.temperature !== undefined && !config.omitTemperature
        ? { temperature: request.temperature }
        : {}),
      ...(request.maxOutputTokens !== undefined
        ? { [config.maxTokenField ?? 'max_tokens']: request.maxOutputTokens }
        : {}),
      ...(config.extraParams ?? {}),
    };
  }

  async function generate(request: LlmRequest): Promise<LlmResult> {
    validateRequest(request);
    assertSupported(config.capabilities, request);
    if (request.search) {
      if (!config.search) throw invalidResponse('adapter 声明了 search 能力但未提供检索传输');
      return config.search.generate(request);
    }
    const call = createCallSignal(request, config.timeoutMs);
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await config.client.chat.completions.create(
        { ...buildParams(request), stream: false },
        { signal: call.signal },
      );
    } catch (error) {
      throw call.signal.aborted ? call.abortError() : mapOpenAICompatibleError(error);
    }
    const choice = completion.choices?.[0];
    if (!choice?.message) {
      throw invalidResponse('供应商响应缺少 choices[0].message');
    }
    const toolCalls: LlmToolCall[] = [];
    for (const raw of choice.message.tool_calls ?? []) {
      if (raw.type !== 'function') continue;
      toolCalls.push({
        id: raw.id,
        name: raw.function.name,
        arguments: raw.function.arguments,
      });
    }
    const finishReason = toOpenAIFinishReason(choice.finish_reason, toolCalls.length > 0);
    if (!finishReason) {
      throw invalidResponse('供应商响应缺少 finish_reason');
    }
    return {
      text: choice.message.content ?? '',
      toolCalls,
      finishReason,
      usage: toOpenAIUsage(completion.usage),
      citations: [],
      searched: false,
    };
  }

  async function* stream(request: LlmRequest): AsyncIterable<LlmStreamEvent> {
    validateRequest(request);
    assertSupported(config.capabilities, request);
    if (request.search) {
      if (!config.search) throw invalidResponse('adapter 声明了 search 能力但未提供检索传输');
      yield* config.search.stream(request);
      return;
    }
    const call = createStreamCallSignal(request, config.timeoutMs);
    let finishReason: LlmFinishReason | null = null;
    let usage: LlmUsage | null = null;
    let hasToolCalls = false;
    try {
      call.arm();
      const chunks = await config.client.chat.completions.create(
        {
          ...buildParams(request),
          stream: true,
          stream_options: { include_usage: true },
        },
        { signal: call.signal },
      );
      call.disarm();
      const iterator = chunks[Symbol.asyncIterator]();
      let iteratorDone = false;
      try {
        while (true) {
          const next = await nextStreamEvent(iterator, call);
          if (next.done) {
            iteratorDone = true;
            break;
          }
          const chunk = next.value;
          const choice = chunk.choices?.[0];
          if (choice?.delta?.content) {
            yield { type: 'text_delta', text: choice.delta.content };
          }
          for (const toolCall of choice?.delta?.tool_calls ?? []) {
            hasToolCalls = true;
            yield {
              type: 'tool_call_delta',
              index: toolCall.index,
              ...(toolCall.id !== undefined ? { id: toolCall.id } : {}),
              ...(toolCall.function?.name !== undefined ? { name: toolCall.function.name } : {}),
              argumentsDelta: toolCall.function?.arguments ?? '',
            };
          }
          const chunkFinish = toOpenAIFinishReason(choice?.finish_reason, hasToolCalls);
          if (chunkFinish) finishReason = chunkFinish;
          if (chunk.usage) usage = toOpenAIUsage(chunk.usage);
        }
      } finally {
        if (!iteratorDone) await iterator.return?.();
      }
    } catch (error) {
      throw call.signal.aborted ? call.abortError() : mapOpenAICompatibleError(error);
    } finally {
      call.dispose();
    }
    if (!finishReason) {
      throw invalidResponse('供应商流结束但未交付 finish_reason');
    }
    if (usage) yield { type: 'usage', usage };
    yield { type: 'finish', finishReason, citations: [], searched: false };
  }

  return { generate, stream };
}

export const OPENAI_COMPATIBLE_CAPABILITIES: LlmCapabilities = {
  search: false,
  vision: false,
  tools: true,
  jsonOutput: true,
};

export function createOpenAICompatibleAdapter(config: {
  readonly model: string;
  readonly timeoutMs: number;
  readonly baseUrl: string;
  readonly apiKey?: string;
}) {
  const { model, timeoutMs, baseUrl, apiKey } = config;
  const host = new URL(baseUrl).hostname;
  const firstPartyOpenAI =
    host === 'api.openai.com' ||
    (/^bedrock-(runtime\.[a-z0-9-]+\.amazonaws\.com|mantle\.[a-z0-9-]+\.api\.aws)$/u.test(host) &&
      /(?:^|\.)openai\.gpt-/u.test(model));
  const core = createOpenAICompatibleCore({
    client: new OpenAI({
      baseURL: baseUrl,
      apiKey: apiKey ?? 'local',
      maxRetries: 0,
      logLevel: 'off',
      // Forward only the protocol headers and the credential for this endpoint.
      fetch: (url, options) => {
        const original = new Headers(options?.headers);
        const headers = new Headers();
        for (const name of ['accept', 'content-type']) {
          const value = original.get(name);
          if (value) headers.set(name, value);
        }
        if (apiKey) headers.set('authorization', `Bearer ${apiKey}`);
        return globalThis.fetch(url, { ...options, headers, redirect: 'error' });
      },
    }),
    model,
    timeoutMs,
    capabilities: OPENAI_COMPATIBLE_CAPABILITIES,
    ...(firstPartyOpenAI
      ? {
          maxTokenField: 'max_completion_tokens',
          omitTemperature: /(?:^|\.)gpt-[56](?:\b|\.)/u.test(model),
        }
      : {}),
  });
  return {
    ...core,
    async ground() {
      throw new LlmError(
        'invalid_request',
        'Managed search is unavailable for this provider',
        false,
      );
    },
  };
}
