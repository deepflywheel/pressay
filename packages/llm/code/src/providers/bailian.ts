// Bailian Adapter = OpenAI-compatible base + DashScope private retrieval plugin.
// The base holds message/tool mapping, normalization, and error mapping; this document only retains the unique facts of Bailian.
// The endpoint host allowlist and enable_thinking:false protocol policy apply here. The specified subset excludes reasoning,
// Not branched with the model name), search transmission of the native Multimodal Generation API, and capability declaration.

import OpenAI from 'openai';

import {
  LlmError,
  type LlmCapabilities,
  type LlmCitation,
  type LlmFinishReason,
  type LlmGroundingRequest,
  type LlmGroundingResult,
  type LlmRequest,
  type LlmResult,
  type LlmStreamEvent,
  type LlmToolCall,
  type LlmUsage,
} from '../contract.js';
import {
  createCallSignal,
  createStreamCallSignal,
  invalidResponse,
  readSseData,
} from './protocol.js';
import {
  createOpenAICompatibleCore,
  mapOpenAICompatibleError,
  toOpenAIFinishReason,
  toOpenAITools,
} from './openai-compatible.js';

export const BAILIAN_DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

/**
 * Finalized Combination: Retrieving via Private Multimodal Generation API, which natively accepts user image parts
 * In the OpenAI-style tools/tool_choice, the search can be used together with multimodal messages and tools.
 */
export const BAILIAN_CAPABILITIES: LlmCapabilities = {
  search: true,
  vision: true,
  tools: true,
  jsonOutput: true,
  searchWithTools: true,
  searchWithVision: true,
};

/**
 * Legal Hosts: Beijing/International Site DashScope, and Localized MAAS Endpoint
 * (For example: *.cn-beijing.maas.aliyuncs.com in the CN Realm); This helps prevent the environment from directing requests to any arbitrary address.
 */
const BAILIAN_ALLOWED_HOSTS = new Set(['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com']);
const BAILIAN_ALLOWED_HOST_SUFFIX = '.maas.aliyuncs.com';

export function assertBailianBaseUrl(baseUrl: string): void {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    throw new LlmError('invalid_config', 'DF_LLM_BASE_URL 不是合法 URL', false);
  }
  if (!BAILIAN_ALLOWED_HOSTS.has(host) && !host.endsWith(BAILIAN_ALLOWED_HOST_SUFFIX)) {
    throw new LlmError('invalid_config', 'DF_LLM_BASE_URL 不在百炼 endpoint 白名单内', false);
  }
}

export interface BailianAdapterConfig {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs: number;
  /** For conformance testing within the package; product testing involves the entire LlmRuntime substitute. */
  readonly fetch?: typeof globalThis.fetch;
}

type DashScopeSearchResult = {
  index?: number;
  title?: string;
  url?: string;
  snippet?: string;
  content?: string;
};

/** Same structure as OpenAI; the first frame in streaming incremental updates has an id/name, while subsequent frames have an empty string for the id and only the arguments segment. */
type DashScopeToolCall = {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
};

type DashScopeGenerationPayload = {
  code?: string;
  message?: string;
  output?: {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | Array<{ text?: string }>;
        tool_calls?: DashScopeToolCall[];
      };
    }>;
    search_info?: { search_results?: DashScopeSearchResult[] };
  };
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
};

// Retrieve and transmit by using Multimodal Generation endpoint: adapter capability matrix unconditionally declared
// vision:true, indicating a commitment to only multi-modal native model formats; the text-based model is not served by this endpoint service.
// Also not a valid deployment for this adapter.
function nativeGenerationUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = '/api/v1/services/aigc/multimodal-generation/generation';
  url.search = '';
  url.hash = '';
  return url.toString();
}

/** DashScope will deliver business errors via HTTP 200 with a code/message in the payload (including within the SSE stream). It is necessary to map these errors immediately without any delay. */
function dashScopeErrorFromPayload(payload: DashScopeGenerationPayload): LlmError | null {
  const code = payload.code?.trim();
  if (!code) return null;
  if (/^Throttling/i.test(code) || code === 'LimitRequests') {
    return new LlmError('rate_limited', `供应商限流（${code}）`, true);
  }
  if (code === 'InvalidApiKey' || code === 'AccessDenied' || code === 'Unauthorized') {
    return new LlmError('unauthorized', `供应商拒绝凭据（${code}）`, false);
  }
  if (code === 'InternalError' || /^ServiceUnavailable/i.test(code)) {
    return new LlmError('unavailable', `供应商不可用（${code}）`, true);
  }
  return new LlmError('invalid_request', `供应商拒绝检索请求（${code}）`, false);
}

/** Non-streamed complete tool calls; entries without an ID or name are not valid calls and will be discarded without attempting to guess them. */
function dashScopeToolCalls(raw: DashScopeToolCall[] | undefined): LlmToolCall[] {
  const calls: LlmToolCall[] = [];
  for (const call of raw ?? []) {
    if (!call.id || !call.function?.name) continue;
    calls.push({
      id: call.id,
      name: call.function.name,
      arguments: call.function.arguments ?? '',
    });
  }
  return calls;
}

/** Multimodal endpoint text is content parts; normalized to plain text, compatible with string format. */
function dashScopeMessageText(content: string | Array<{ text?: string }> | undefined): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => part.text ?? '').join('');
  }
  return '';
}

function toGenerationUsage(raw: DashScopeGenerationPayload['usage']): LlmUsage {
  return {
    ...(typeof raw?.input_tokens === 'number' ? { inputTokens: raw.input_tokens } : {}),
    ...(typeof raw?.output_tokens === 'number' ? { outputTokens: raw.output_tokens } : {}),
    ...(typeof raw?.total_tokens === 'number' ? { totalTokens: raw.total_tokens } : {}),
  };
}

/** Request body for the native Generation API; shared with generate and stream, only forked at the transport layer. */
function buildDashScopeSearchBody(
  request: LlmRequest,
  model: string,
  incremental: boolean,
): string {
  const mode = request.search?.mode ?? 'auto';
  const tools = toOpenAITools(request);
  return JSON.stringify({
    model,
    input: {
      // The message body of the multimodal endpoint is composed of content parts: the text part is designated as a text part.
      // User image bytes as data URL image part (same encoding as OpenAI-compatible base);
      // The tool conversation history follows the OpenAI-style format of tool_calls / tool_call_id.
      messages: request.messages.map((message) => ({
        role: message.role,
        content:
          typeof message.content === 'string'
            ? [{ text: message.content }]
            : message.content.map((part) =>
                part.type === 'text'
                  ? { text: part.text }
                  : {
                      image: `data:${part.mimeType};base64,${Buffer.from(part.data).toString('base64')}`,
                    },
              ),
        ...(message.role === 'assistant' && message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
        ...(message.role === 'tool' ? { tool_call_id: message.toolCallId } : {}),
      })),
    },
    parameters: {
      result_format: 'message',
      enable_search: true,
      enable_thinking: false,
      ...(incremental ? { incremental_output: true } : {}),
      // tools / tool_choice is identical to OpenAI-compatible, with reused base mapping.
      ...(tools ? { tools } : {}),
      ...(request.toolChoice === 'auto'
        ? { tool_choice: 'auto' }
        : request.toolChoice
          ? {
              tool_choice: {
                type: 'function',
                function: { name: request.toolChoice.name },
              },
            }
          : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.maxOutputTokens !== undefined ? { max_tokens: request.maxOutputTokens } : {}),
      search_options: {
        forced_search: mode === 'required',
        search_strategy: mode === 'required' ? 'max' : 'turbo',
        enable_source: true,
        enable_citation: true,
        citation_format: '[ref_<number>]',
      },
    },
  });
}

/** search_info may be distributed across multiple events; add it to sink after deduplication by URL. */
function collectDashScopeCitations(
  payload: DashScopeGenerationPayload,
  sink: LlmCitation[],
  seenUrls: Set<string>,
): void {
  for (const source of payload.output?.search_info?.search_results ?? []) {
    if (!source.url?.startsWith('https://') || seenUrls.has(source.url)) {
      continue;
    }
    seenUrls.add(source.url);
    const quote = source.snippet ?? source.content;
    sink.push({
      url: source.url,
      ...(source.title ? { title: source.title } : {}),
      ...(quote ? { quote } : {}),
    });
  }
}

function mapDashScopeHttpStatus(status: number): LlmError {
  if (status === 401 || status === 403) {
    return new LlmError('unauthorized', `供应商拒绝凭据（HTTP ${status}）`, false);
  }
  if (status === 429) {
    return new LlmError('rate_limited', '供应商限流（HTTP 429）', true);
  }
  if (status === 408 || status === 504) {
    return new LlmError('timeout', `供应商超时（HTTP ${status}）`, true);
  }
  if (status >= 400 && status < 500) {
    return new LlmError('invalid_request', `供应商拒绝请求（HTTP ${status}）`, false);
  }
  return new LlmError('unavailable', `供应商不可用（HTTP ${status}）`, true);
}

export function createBailianAdapter(config: BailianAdapterConfig) {
  assertBailianBaseUrl(config.baseUrl);
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
    maxRetries: 0,
    timeout: config.timeoutMs,
    ...(config.fetch ? { fetch: config.fetch } : {}),
  });
  const fetchImpl = config.fetch ?? globalThis.fetch;

  /** One-time call with search: DashScope native Multimodal Generation API. */
  async function generateWithSearch(request: LlmRequest): Promise<LlmResult> {
    const call = createCallSignal(request, config.timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(nativeGenerationUrl(config.baseUrl), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: buildDashScopeSearchBody(request, config.model, false),
        signal: call.signal,
      });
    } catch (error) {
      if (call.signal.aborted) throw call.abortError();
      throw error instanceof LlmError ? error : new LlmError('unavailable', '无法连接供应商', true);
    }
    if (!response.ok) throw mapDashScopeHttpStatus(response.status);

    let payload: DashScopeGenerationPayload;
    try {
      payload = (await response.json()) as DashScopeGenerationPayload;
    } catch {
      throw invalidResponse('供应商检索响应不是合法 JSON');
    }
    const payloadError = dashScopeErrorFromPayload(payload);
    if (payloadError) throw payloadError;
    const choice = payload.output?.choices?.[0];
    if (!choice) {
      throw invalidResponse('供应商检索响应缺少 choices[0]');
    }
    const text = dashScopeMessageText(choice.message?.content);
    const toolCalls = dashScopeToolCalls(choice.message?.tool_calls);
    if (!text.trim() && toolCalls.length === 0) {
      throw invalidResponse('供应商检索响应缺少正文');
    }
    const finishReason = toOpenAIFinishReason(choice.finish_reason, toolCalls.length > 0);
    if (!finishReason) {
      throw invalidResponse('供应商检索响应缺少 finish_reason');
    }
    const citations: LlmCitation[] = [];
    collectDashScopeCitations(payload, citations, new Set());
    return {
      text,
      toolCalls,
      finishReason,
      usage: toGenerationUsage(payload.usage),
      citations,
      searched: citations.length > 0,
    };
  }

  /**
   * Streaming call with search: SSE version of DashScope's native Multimodal Generation API.
   * Incremental_output delivers incremental text; search_info may appear in any event.
   * The aggregated and deduplicated data is carried by the finish event.
   */
  async function* streamWithSearch(request: LlmRequest): AsyncIterable<LlmStreamEvent> {
    const call = createStreamCallSignal(request, config.timeoutMs);
    const citations: LlmCitation[] = [];
    const seenUrls = new Set<string>();
    let finishReason: LlmFinishReason | null = null;
    let usage: LlmUsage | null = null;
    let hasToolCalls = false;
    try {
      call.arm();
      let response: Response;
      try {
        response = await fetchImpl(nativeGenerationUrl(config.baseUrl), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
            'X-DashScope-SSE': 'enable',
          },
          body: buildDashScopeSearchBody(request, config.model, true),
          signal: call.signal,
        });
      } catch (error) {
        if (call.signal.aborted) throw call.abortError();
        throw error instanceof LlmError
          ? error
          : new LlmError('unavailable', '无法连接供应商', true);
      }
      call.disarm();
      if (!response.ok) throw mapDashScopeHttpStatus(response.status);
      if (!response.body) {
        throw invalidResponse('供应商未返回事件流');
      }

      for await (const data of readSseData(response.body, call)) {
        let payload: DashScopeGenerationPayload;
        try {
          payload = JSON.parse(data) as DashScopeGenerationPayload;
        } catch {
          throw invalidResponse('供应商流事件不是合法 JSON');
        }
        const payloadError = dashScopeErrorFromPayload(payload);
        if (payloadError) throw payloadError;
        const choice = payload.output?.choices?.[0];
        const delta = dashScopeMessageText(choice?.message?.content);
        if (delta.length > 0) {
          yield { type: 'text_delta', text: delta };
        }
        for (const toolCall of choice?.message?.tool_calls ?? []) {
          hasToolCalls = true;
          yield {
            type: 'tool_call_delta',
            index: toolCall.index ?? 0,
            // The subsequent incremental frame id is an empty string and should not be considered as a new id for delivery.
            ...(toolCall.id ? { id: toolCall.id } : {}),
            ...(toolCall.function?.name !== undefined ? { name: toolCall.function.name } : {}),
            argumentsDelta: toolCall.function?.arguments ?? '',
          };
        }
        collectDashScopeCitations(payload, citations, seenUrls);
        const chunkFinish = toOpenAIFinishReason(
          // DashScope: The finish_reason is a string 'null', which cannot be mapped to other.
          choice?.finish_reason === 'null' ? null : choice?.finish_reason,
          hasToolCalls,
        );
        if (chunkFinish) finishReason = chunkFinish;
        if (payload.usage) usage = toGenerationUsage(payload.usage);
      }
    } catch (error) {
      if (call.signal.aborted) throw call.abortError();
      throw error instanceof LlmError ? error : mapOpenAICompatibleError(error);
    } finally {
      call.dispose();
    }
    if (!finishReason) {
      throw invalidResponse('供应商流结束但未交付 finish_reason');
    }
    if (usage) yield { type: 'usage', usage };
    yield {
      type: 'finish',
      finishReason,
      citations,
      searched: citations.length > 0,
    };
  }

  const core = createOpenAICompatibleCore({
    client,
    model: config.model,
    timeoutMs: config.timeoutMs,
    capabilities: BAILIAN_CAPABILITIES,
    extraParams: { enable_thinking: false },
    search: { generate: generateWithSearch, stream: streamWithSearch },
  });

  /** @deprecated Use generate({ ...request, search }). Remove after migration. */
  async function ground(request: LlmGroundingRequest): Promise<LlmGroundingResult> {
    const { searchMode, ...rest } = request;
    return core.generate({ ...rest, search: { mode: searchMode } });
  }

  return { generate: core.generate, stream: core.stream, ground };
}
