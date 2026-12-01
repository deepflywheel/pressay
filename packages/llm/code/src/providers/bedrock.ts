// AWS Bedrock Converse adapter: Internally uses the official AWS SDK, only translating a subset of the specifications;
// The region and credentials come from the deployment environment (AWS credential chain) and are not exposed to requests.
// Converse does not support a universal JSON output format. JSON Objects will fail explicitly before being sent, without any loss of performance.

import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
  type ContentBlock,
  type Citation,
  type ConverseCommandOutput,
  type ConverseStreamCommandOutput,
  type Message,
  type SystemContentBlock,
  type Tool,
  type TokenUsage,
  type ToolUseBlock,
} from '@aws-sdk/client-bedrock-runtime';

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
import { bedrockDiagnostics } from './bedrock-diagnostics.js';
import {
  assertSupported,
  createCallSignal,
  createStreamCallSignal,
  invalidRequest,
  invalidResponse,
  isAbortLike,
  nextStreamEvent,
  validateRequest,
} from './protocol.js';

/** Converse does not have a universal JSON output format; retrieval is performed through the Nova system tool and is not used with custom tools or multi-modal approaches. */
export const BEDROCK_CAPABILITIES: LlmCapabilities = {
  search: true,
  vision: true,
  tools: true,
  jsonOutput: false,
  searchWithTools: false,
  searchWithVision: false,
};

/** `nova_grounding` Only present in the Nova model; other models (including GPT-5.6) will reject the entire request if received by the system tool. */
function supportsNovaGrounding(model: string): boolean {
  return /(?:^|\.)amazon\.nova-/u.test(model);
}

/** Capability matrix according to model declaration: search is only true for Nova. The caller decides whether to include retrieval based on this. */
export function bedrockCapabilities(model: string): LlmCapabilities {
  return { ...BEDROCK_CAPABILITIES, search: supportsNovaGrounding(model) };
}

export interface BedrockCommandSender {
  send(
    command: ConverseCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<ConverseCommandOutput>;
  send(
    command: ConverseStreamCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<ConverseStreamCommandOutput>;
}

export interface BedrockAdapterConfig {
  readonly region: string;
  readonly model: string;
  readonly inferenceProfileArn?: string;
  readonly timeoutMs: number;
  readonly reasoningEffort?: 'none' | 'low';
  /** For conformance testing within the package; product testing involves the entire LlmRuntime substitute. */
  readonly client?: BedrockCommandSender;
}

const GPT_WITHOUT_REASONING =
  /(?:^|\.)openai\.gpt-(?:5\.6-(?:sol|terra|luna)|6-(?:sol|luna)|6\.1-terra)$/u;
const GPT_WITH_REQUIRED_REASONING = /(?:^|\.)openai\.gpt-6\.1-sol$/u;
const CLAUDE_SONNET_5_5 = /(?:^|\.)anthropic\.claude-sonnet-5-5$/u;
const GROK_WITHOUT_TEMPERATURE = /(?:^|\.)xai\.grok-4\.\d+$/u;
const NOVA_WITH_REASONING_CONFIG = /(?:^|\.)amazon\.nova-2-lite-v1:0$/u;

function supportsTemperature(model: string): boolean {
  return (
    !GPT_WITHOUT_REASONING.test(model) &&
    !GPT_WITH_REQUIRED_REASONING.test(model) &&
    !CLAUDE_SONNET_5_5.test(model) &&
    !GROK_WITHOUT_TEMPERATURE.test(model)
  );
}

/** Default reasoning for Package explicit adjudication: Priority to close; use low when closure is not possible; does not follow the provider's default. */
function modelRequestFields(model: string, effort?: 'none' | 'low') {
  const requiresReasoning =
    GPT_WITH_REQUIRED_REASONING.test(model) || GROK_WITHOUT_TEMPERATURE.test(model);
  const selectedEffort = effort ?? (requiresReasoning ? 'low' : 'none');
  if (GPT_WITHOUT_REASONING.test(model) || (requiresReasoning && selectedEffort === 'low')) {
    return { additionalModelRequestFields: { reasoning: { effort: selectedEffort } } };
  }
  if (CLAUDE_SONNET_5_5.test(model) && selectedEffort === 'none') {
    return {
      additionalModelRequestFields: {
        thinking: { type: 'between_tools' },
        output_config: { effort: 'medium' },
      },
    };
  }
  if (NOVA_WITH_REASONING_CONFIG.test(model)) {
    return {
      additionalModelRequestFields: {
        reasoningConfig:
          selectedEffort === 'none'
            ? { type: 'disabled' }
            : { type: 'enabled', maxReasoningEffort: 'low' },
      },
    };
  }
  throw new LlmError(
    'invalid_config',
    '当前 Bedrock 模型未登记推理策略或不支持指定的推理档位',
    false,
  );
}

interface ConverseInput {
  readonly system: SystemContentBlock[] | undefined;
  readonly messages: Message[];
  readonly tools: Tool[] | undefined;
}

type BedrockDocument = NonNullable<ToolUseBlock['input']>;

function parseToolArguments(call: LlmToolCall): BedrockDocument {
  try {
    const parsed: unknown = JSON.parse(call.arguments || '{}');
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('not an object');
    }
    return parsed as BedrockDocument;
  } catch {
    throw invalidRequest('assistant toolCalls.arguments 必须是 JSON object 文本');
  }
}

function toConverseInput(request: LlmRequest, supportsSystemCache: boolean): ConverseInput {
  const system: SystemContentBlock[] = [];
  const messages: Message[] = [];
  for (const message of request.messages) {
    switch (message.role) {
      case 'system': {
        const boundary = supportsSystemCache ? message.cachePrefixLength : undefined;
        if (boundary === undefined) {
          system.push({ text: message.content });
          break;
        }
        system.push(
          { text: message.content.slice(0, boundary) },
          { cachePoint: { type: 'default' } },
        );
        const suffix = message.content.slice(boundary);
        if (suffix) system.push({ text: suffix });
        break;
      }
      case 'user':
        messages.push({
          role: 'user',
          content:
            typeof message.content === 'string'
              ? [{ text: message.content }]
              : message.content.map((part): ContentBlock => {
                  if (part.type === 'text') return { text: part.text };
                  const format = part.mimeType.slice('image/'.length) as
                    | 'jpeg'
                    | 'png'
                    | 'gif'
                    | 'webp';
                  return { image: { format, source: { bytes: part.data } } };
                }),
        });
        break;
      case 'assistant': {
        const content: ContentBlock[] = [];
        if (message.content) content.push({ text: message.content });
        for (const call of message.toolCalls ?? []) {
          content.push({
            toolUse: {
              toolUseId: call.id,
              name: call.name,
              input: parseToolArguments(call),
            },
          });
        }
        messages.push({ role: 'assistant', content });
        break;
      }
      case 'tool': {
        // Converse requires that toolResult be located within user message; consecutive tool messages should be merged into the same line.
        const previous = messages.at(-1);
        const block: ContentBlock = {
          toolResult: {
            toolUseId: message.toolCallId,
            content: [{ text: message.content }],
          },
        };
        if (previous?.role === 'user' && previous.content?.some((part) => part.toolResult)) {
          previous.content.push(block);
        } else {
          messages.push({ role: 'user', content: [block] });
        }
        break;
      }
    }
  }
  let tools: Tool[] | undefined;
  if (request.tools?.length) {
    tools = [];
    for (const tool of request.tools) {
      tools.push({
        toolSpec: {
          name: tool.name,
          ...(tool.description !== undefined ? { description: tool.description } : {}),
          inputSchema: { json: tool.parameters as BedrockDocument },
        },
      });
    }
  }
  return { system: system.length ? system : undefined, messages, tools };
}

function toFinishReason(raw: string | undefined): LlmFinishReason | null {
  switch (raw) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool_calls';
    case 'content_filtered':
    case 'guardrail_intervened':
      return 'content_filter';
    case undefined:
      return null;
    default:
      return 'other';
  }
}

function toUsage(raw: TokenUsage | undefined): LlmUsage {
  if (!raw) return {};
  return {
    ...(typeof raw.inputTokens === 'number' ? { inputTokens: raw.inputTokens } : {}),
    ...(typeof raw.outputTokens === 'number' ? { outputTokens: raw.outputTokens } : {}),
    ...(typeof raw.cacheReadInputTokens === 'number'
      ? { cacheReadInputTokens: raw.cacheReadInputTokens }
      : {}),
    ...(typeof raw.cacheWriteInputTokens === 'number'
      ? { cacheWriteInputTokens: raw.cacheWriteInputTokens }
      : {}),
    ...(typeof raw.totalTokens === 'number' ? { totalTokens: raw.totalTokens } : {}),
  };
}

/** AWS SDK errors mapped by exception name; the message only describes the category, without the provider details. */
function mapBedrockError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (isAbortLike(error)) {
    return new LlmError('aborted', '调用已中止', false);
  }
  const name = error instanceof Error ? error.name : '';
  switch (name) {
    case 'ThrottlingException':
    case 'ServiceQuotaExceededException':
      return new LlmError('rate_limited', '供应商限流', true);
    case 'AccessDeniedException':
    case 'UnrecognizedClientException':
    case 'ExpiredTokenException':
    case 'CredentialsProviderError':
      return new LlmError('unauthorized', '供应商拒绝当前 AWS 身份', false);
    case 'ValidationException':
    case 'ResourceNotFoundException':
      return new LlmError('invalid_request', '供应商拒绝请求参数或模型', false);
    case 'ModelTimeoutException':
      return new LlmError('timeout', '供应商模型超时', true);
    case 'ModelNotReadyException':
    case 'ModelErrorException':
    case 'ServiceUnavailableException':
    case 'InternalServerException':
      return new LlmError('unavailable', '供应商暂不可用', true);
    default:
      return new LlmError('unavailable', '供应商调用发生未知错误', true);
  }
}

function toWebCitation(citation: Citation): LlmCitation | null {
  const url = citation.location?.web?.url;
  if (!url?.startsWith('https://')) return null;
  const quote = citation.sourceContent
    ?.flatMap((part) => (typeof part.text === 'string' ? [part.text] : []))
    .join('\n');
  return {
    url,
    ...(citation.title ? { title: citation.title } : {}),
    ...(quote ? { quote } : {}),
  };
}

export function createBedrockAdapter(config: BedrockAdapterConfig) {
  // AWS ApplicationInferenceProfile ARN format; the target and client must be in the same Region.
  if (config.inferenceProfileArn !== undefined) {
    const arn =
      /^arn:aws(?:-us-gov|-cn)?:bedrock:([a-z0-9-]+):[0-9]{12}:application-inference-profile\/[a-zA-Z0-9-:.]+$/u.exec(
        config.inferenceProfileArn,
      );
    if (!arn || arn[1] !== config.region) {
      throw new LlmError(
        'invalid_config',
        '应用推理配置必须是同 Region 的 application-inference-profile ARN',
        false,
      );
    }
  }
  const invocationTarget = config.inferenceProfileArn ?? config.model;
  const requestFields = modelRequestFields(config.model, config.reasoningEffort);
  const client: BedrockCommandSender =
    config.client ??
    new BedrockRuntimeClient({
      region: config.region,
      maxAttempts: 1,
      // The Bedrock SDK creates a new HTTP/2 session every time it is used by default; the official connection pool reuses and handles expired sessions.
      requestHandler: { disableConcurrentStreams: false },
    });

  function inferenceConfig(request: LlmRequest) {
    return {
      ...(request.temperature !== undefined && supportsTemperature(config.model)
        ? { temperature: request.temperature }
        : {}),
      ...(request.maxOutputTokens !== undefined ? { maxTokens: request.maxOutputTokens } : {}),
    };
  }

  /** Search only for Nova nova_grounding system tool, no other system tools available. */
  function toolConfig(request: LlmRequest, input: ConverseInput) {
    if (request.search) {
      return { toolConfig: { tools: [{ systemTool: { name: 'nova_grounding' } }] } };
    }
    return input.tools
      ? {
          toolConfig: {
            tools: input.tools,
            ...(request.toolChoice === 'auto'
              ? { toolChoice: { auto: {} } }
              : request.toolChoice
                ? { toolChoice: { tool: { name: request.toolChoice.name } } }
                : {}),
          },
        }
      : {};
  }

  const capabilities = bedrockCapabilities(config.model);
  const supportsSystemCache = CLAUDE_SONNET_5_5.test(config.model);

  async function generate(request: LlmRequest): Promise<LlmResult> {
    validateRequest(request);
    assertSupported(capabilities, request);
    const call = createCallSignal(request, config.timeoutMs);
    const input = toConverseInput(request, supportsSystemCache);
    const startedAt = performance.now();
    let output: ConverseCommandOutput | undefined;
    try {
      output = await client.send(
        new ConverseCommand({
          modelId: invocationTarget,
          ...(input.system ? { system: input.system } : {}),
          messages: input.messages,
          ...toolConfig(request, input),
          inferenceConfig: inferenceConfig(request),
          ...requestFields,
        }),
        { abortSignal: call.signal },
      );
      const content = output.output?.message?.content;
      if (!content) {
        throw invalidResponse('供应商响应缺少 output.message.content');
      }
      const textParts: string[] = [];
      const toolCalls: LlmToolCall[] = [];
      const citations: LlmCitation[] = [];
      const seenUrls = new Set<string>();
      for (const block of content) {
        if (typeof block.text === 'string') textParts.push(block.text);
        if (block.toolUse?.toolUseId && block.toolUse.name) {
          toolCalls.push({
            id: block.toolUse.toolUseId,
            name: block.toolUse.name,
            arguments: JSON.stringify(block.toolUse.input ?? {}),
          });
        }
        if (block.citationsContent) {
          for (const part of block.citationsContent.content ?? []) {
            if (typeof part.text === 'string') textParts.push(part.text);
          }
          for (const raw of block.citationsContent.citations ?? []) {
            const citation = toWebCitation(raw);
            if (!citation || seenUrls.has(citation.url)) continue;
            seenUrls.add(citation.url);
            citations.push(citation);
          }
        }
      }
      const finishReason = toFinishReason(output.stopReason);
      if (!finishReason) {
        throw invalidResponse('供应商响应缺少 stopReason');
      }
      const text = textParts.join('');
      if (request.search && !text.trim()) {
        throw invalidResponse('供应商检索响应缺少正文');
      }
      return {
        text,
        toolCalls,
        finishReason,
        usage: toUsage(output.usage),
        citations,
        searched: citations.length > 0,
        diagnostics: bedrockDiagnostics(output, startedAt),
      };
    } catch (error) {
      const mapped = call.signal.aborted
        ? call.abortError()
        : error instanceof LlmError
          ? error
          : mapBedrockError(error);
      throw new LlmError(
        mapped.code,
        mapped.message,
        mapped.retryable,
        bedrockDiagnostics(output ?? error, startedAt),
      );
    }
  }

  async function* stream(request: LlmRequest): AsyncIterable<LlmStreamEvent> {
    validateRequest(request);
    assertSupported(capabilities, request);
    const call = createStreamCallSignal(request, config.timeoutMs);
    const input = toConverseInput(request, supportsSystemCache);
    const citations: LlmCitation[] = [];
    const seenUrls = new Set<string>();
    let finishReason: LlmFinishReason | null = null;
    let usage: LlmUsage | null = null;
    try {
      call.arm();
      const output = await client.send(
        new ConverseStreamCommand({
          modelId: invocationTarget,
          ...(input.system ? { system: input.system } : {}),
          messages: input.messages,
          ...toolConfig(request, input),
          inferenceConfig: inferenceConfig(request),
          ...requestFields,
        }),
        { abortSignal: call.signal },
      );
      call.disarm();
      if (!output.stream) {
        throw invalidResponse('供应商未返回事件流');
      }
      const iterator = output.stream[Symbol.asyncIterator]();
      let iteratorDone = false;
      try {
        while (true) {
          const next = await nextStreamEvent(iterator, call);
          if (next.done) {
            iteratorDone = true;
            break;
          }
          const event = next.value;
          const start = event.contentBlockStart;
          if (start?.start?.toolUse && start.contentBlockIndex !== undefined) {
            yield {
              type: 'tool_call_delta',
              index: start.contentBlockIndex,
              ...(start.start.toolUse.toolUseId !== undefined
                ? { id: start.start.toolUse.toolUseId }
                : {}),
              ...(start.start.toolUse.name !== undefined ? { name: start.start.toolUse.name } : {}),
              argumentsDelta: '',
            };
          }
          const delta = event.contentBlockDelta;
          if (delta?.delta?.text) {
            yield { type: 'text_delta', text: delta.delta.text };
          }
          // Streaming citation arrives via CitationsDelta; location is isomorphic to non-streaming.
          const citationDelta = delta?.delta?.citation;
          if (citationDelta) {
            const url = citationDelta.location?.web?.url;
            if (url?.startsWith('https://') && !seenUrls.has(url)) {
              seenUrls.add(url);
              const quote = citationDelta.sourceContent
                ?.flatMap((part) => (typeof part.text === 'string' ? [part.text] : []))
                .join('\n');
              citations.push({
                url,
                ...(citationDelta.title ? { title: citationDelta.title } : {}),
                ...(quote ? { quote } : {}),
              });
            }
          }
          if (delta?.delta?.toolUse?.input !== undefined && delta.contentBlockIndex !== undefined) {
            yield {
              type: 'tool_call_delta',
              index: delta.contentBlockIndex,
              argumentsDelta: delta.delta.toolUse.input,
            };
          }
          if (event.messageStop) {
            const mapped = toFinishReason(event.messageStop.stopReason);
            if (mapped) finishReason = mapped;
          }
          if (event.metadata?.usage) {
            usage = toUsage(event.metadata.usage);
          }
          if (event.internalServerException || event.serviceUnavailableException) {
            throw new LlmError('unavailable', '供应商流内报告服务异常', true);
          }
          if (event.throttlingException) {
            throw new LlmError('rate_limited', '供应商流内报告限流', true);
          }
          if (event.validationException) {
            throw new LlmError('invalid_request', '供应商流内报告请求非法', false);
          }
          if (event.modelStreamErrorException) {
            throw new LlmError('unavailable', '供应商流内报告模型错误', true);
          }
        }
      } finally {
        if (!iteratorDone) await iterator.return?.();
      }
    } catch (error) {
      throw call.signal.aborted ? call.abortError() : mapBedrockError(error);
    } finally {
      call.dispose();
    }
    if (!finishReason) {
      throw invalidResponse('供应商流结束但未交付 stopReason');
    }
    if (usage) yield { type: 'usage', usage };
    yield {
      type: 'finish',
      finishReason,
      citations,
      searched: citations.length > 0,
    };
  }

  /** @deprecated Use generate({ ...request, search }). Remove after migration. */
  async function ground(request: LlmGroundingRequest): Promise<LlmGroundingResult> {
    const { searchMode, ...rest } = request;
    return generate({ ...rest, search: { mode: searchMode } });
  }

  return { generate, stream, ground };
}
