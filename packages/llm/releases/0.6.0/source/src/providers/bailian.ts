// 百炼 adapter = OpenAI-compatible 基座 + DashScope 私有检索插件（adapters.md）。
// 基座持有消息/工具映射、归一化与错误映射；本文件只保留百炼独有事实：
// endpoint host 白名单、enable_thinking:false 协议策略（规范子集不含 reasoning，
// 不随模型名分叉）、原生 Multimodal Generation API 的 search 传输，以及能力声明。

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

export const BAILIAN_DEFAULT_BASE_URL =
  'https://dashscope.aliyuncs.com/compatible-mode/v1';

/**
 * 百炼当前组合：检索经私有 Multimodal Generation API，该端点原生接受 user 图片 part
 * 与 OpenAI 形态的 tools / tool_choice，因此 search 可与多模态消息、tools 同用。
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
 * 合法宿主：北京/国际站 DashScope，以及地域化 MAAS endpoint
 * （如 CN Realm 的 *.cn-beijing.maas.aliyuncs.com）；防止 env 把请求指向任意地址。
 */
const BAILIAN_ALLOWED_HOSTS = new Set([
  'dashscope.aliyuncs.com',
  'dashscope-intl.aliyuncs.com',
]);
const BAILIAN_ALLOWED_HOST_SUFFIX = '.maas.aliyuncs.com';

export function assertBailianBaseUrl(baseUrl: string): void {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    throw new LlmError('invalid_config', 'DF_LLM_BASE_URL 不是合法 URL', false);
  }
  if (
    !BAILIAN_ALLOWED_HOSTS.has(host) &&
    !host.endsWith(BAILIAN_ALLOWED_HOST_SUFFIX)
  ) {
    throw new LlmError(
      'invalid_config',
      'DF_LLM_BASE_URL 不在百炼 endpoint 白名单内',
      false,
    );
  }
}

export interface BailianAdapterConfig {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs: number;
  /** 仅供包内 conformance 测试注入；产品测试注入整个 LlmRuntime 替身。 */
  readonly fetch?: typeof globalThis.fetch;
}

type DashScopeSearchResult = {
  index?: number;
  title?: string;
  url?: string;
  snippet?: string;
  content?: string;
};

/** 与 OpenAI 同形；流式增量里首帧带 id/name，后续帧 id 为空串、只带 arguments 片段。 */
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

// 检索传输固定使用 Multimodal Generation 端点：adapter 能力矩阵无条件声明
// vision:true，即只承诺多模态原生模型形态；文本代模型不在该端点服务，
// 也不属于本 adapter 的合法部署（adapters.md）。
function nativeGenerationUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = '/api/v1/services/aigc/multimodal-generation/generation';
  url.search = '';
  url.hash = '';
  return url.toString();
}

/** DashScope 会以 HTTP 200 + 载荷内 code/message 交付业务错误（含 SSE 流内），必须立即映射，不得空转。 */
function dashScopeErrorFromPayload(
  payload: DashScopeGenerationPayload,
): LlmError | null {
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

/** 非流式完整 tool calls；缺 id 或 name 的条目不是合法调用，直接丢弃而不猜造。 */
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

/** Multimodal 端点正文是 content parts；归一回纯文本，兼容 string 形态。 */
function dashScopeMessageText(
  content: string | Array<{ text?: string }> | undefined,
): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => part.text ?? '').join('');
  }
  return '';
}

function toGenerationUsage(
  raw: DashScopeGenerationPayload['usage'],
): LlmUsage {
  return {
    ...(typeof raw?.input_tokens === 'number'
      ? { inputTokens: raw.input_tokens }
      : {}),
    ...(typeof raw?.output_tokens === 'number'
      ? { outputTokens: raw.output_tokens }
      : {}),
    ...(typeof raw?.total_tokens === 'number'
      ? { totalTokens: raw.total_tokens }
      : {}),
  };
}

/** 原生 Generation API 的请求体；generate 与 stream 共用，只在传输层分叉（adapters.md）。 */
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
      // Multimodal 端点的消息正文是 content parts：文本作 text part，
      // user 图片字节作 data URL image part（与 OpenAI-compatible 基座同一编码）；
      // 工具会话历史沿用 OpenAI 形态的 tool_calls / tool_call_id。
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
      // tools / tool_choice 与 OpenAI-compatible 同形，复用基座映射。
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
      ...(request.temperature !== undefined
        ? { temperature: request.temperature }
        : {}),
      ...(request.maxOutputTokens !== undefined
        ? { max_tokens: request.maxOutputTokens }
        : {}),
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

/** search_info 可能分布在多个事件中；按 URL 去重后追加进 sink。 */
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

  /** 带 search 的一次性调用：DashScope 原生 Multimodal Generation API（adapters.md）。 */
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
      throw error instanceof LlmError
        ? error
        : new LlmError('unavailable', '无法连接供应商', true);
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
    const finishReason = toOpenAIFinishReason(
      choice.finish_reason,
      toolCalls.length > 0,
    );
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
   * 带 search 的流式调用：DashScope 原生 Multimodal Generation API 的 SSE 形态。
   * incremental_output 交付正文增量；search_info 可能出现在任意事件，
   * 聚合去重后由 finish 事件同构携带（calls.md）。
   */
  async function* streamWithSearch(
    request: LlmRequest,
  ): AsyncIterable<LlmStreamEvent> {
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
            // 后续增量帧 id 为空串，不得当作新 id 交付。
            ...(toolCall.id ? { id: toolCall.id } : {}),
            ...(toolCall.function?.name !== undefined
              ? { name: toolCall.function.name }
              : {}),
            argumentsDelta: toolCall.function?.arguments ?? '',
          };
        }
        collectDashScopeCitations(payload, citations, seenUrls);
        const chunkFinish = toOpenAIFinishReason(
          // DashScope 未完成时 finish_reason 是字符串 'null'，不能映射为 other。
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

  /** @deprecated 语义等同 generate({ ...request, search })；迁移完成后移除（calls.md）。 */
  async function ground(
    request: LlmGroundingRequest,
  ): Promise<LlmGroundingResult> {
    const { searchMode, ...rest } = request;
    return core.generate({ ...rest, search: { mode: searchMode } });
  }

  return { generate: core.generate, stream: core.stream, ground };
}
