// Bailian Adapter Compliance: Injects the necessary commands, ensuring that the requests are processed using the actual OpenAI SDK.
// Serialization and SSE parsing path (adapters verification requirement).

import { describe, expect, it } from 'vitest';

import { LlmError, type LlmRequest, type LlmStreamEvent } from '../src/contract.js';
import { createBailianAdapter } from '../src/providers/bailian.js';

const BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sseResponse(chunks: readonly unknown[]): Response {
  const body =
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

interface CapturedRequest {
  url: string;
  body: Record<string, unknown>;
  authorization: string | null;
}

function createAdapter(respond: (captured: CapturedRequest) => Response | Promise<Response>) {
  const captured: CapturedRequest[] = [];
  const adapter = createBailianAdapter({
    apiKey: 'sk-test-key',
    baseUrl: BASE_URL,
    model: 'qwen-plus',
    timeoutMs: 5_000,
    fetch: async (input, init) => {
      const request: CapturedRequest = {
        url: String(input),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        authorization: new Headers(init?.headers).get('authorization'),
      };
      captured.push(request);
      return respond(request);
    },
  });
  return { adapter, captured };
}

const TEXT_REQUEST: LlmRequest = {
  messages: [
    { role: 'system', content: '你是测试助手。' },
    { role: 'user', content: '返回 OK' },
  ],
  temperature: 0.2,
  maxOutputTokens: 128,
};

function completionPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'cmpl-1',
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: 'OK', tool_calls: [] },
        finish_reason: 'stop',
      },
    ],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 2,
      total_tokens: 12,
      prompt_tokens_details: { cached_tokens: 4 },
    },
    ...overrides,
  };
}

async function collect(stream: AsyncIterable<LlmStreamEvent>): Promise<LlmStreamEvent[]> {
  const events: LlmStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

async function expectLlmError(
  promise: Promise<unknown>,
  code: string,
  retryable?: boolean,
): Promise<LlmError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(LlmError);
    const llmError = error as LlmError;
    expect(llmError.code).toBe(code);
    if (retryable !== undefined) expect(llmError.retryable).toBe(retryable);
    return llmError;
  }
  throw new Error(`应当抛出 ${code}`);
}

describe('bailian generate', () => {
  it.each([0, 3456])('实测 qwen usage 扣除缓存读取 %i，完整输入保持不变', async (cached) => {
    const { adapter } = createAdapter(() =>
      jsonResponse(
        completionPayload({
          usage: {
            prompt_tokens: 4242,
            completion_tokens: 1,
            total_tokens: 4243,
            prompt_tokens_details: { cached_tokens: cached },
          },
        }),
      ),
    );
    const { usage } = await adapter.generate(TEXT_REQUEST);
    expect(usage).toEqual({
      inputTokens: 4242 - cached,
      cacheReadInputTokens: cached,
      cacheWriteInputTokens: 0,
      outputTokens: 1,
      totalTokens: 4243,
    });
  });

  it('发送规范请求并解析文本、finish 与 usage（含 cached tokens）', async () => {
    const { adapter, captured } = createAdapter(() => jsonResponse(completionPayload()));
    const result = await adapter.generate({
      ...TEXT_REQUEST,
      messages: [
        { role: 'system', content: '你是测试助手。', cachePrefixLength: 3 },
        { role: 'user', content: '返回 OK' },
      ],
    });

    expect(captured[0]?.url).toBe(`${BASE_URL}/chat/completions`);
    expect(captured[0]?.authorization).toBe('Bearer sk-test-key');
    expect(captured[0]?.body).toMatchObject({
      model: 'qwen-plus',
      temperature: 0.2,
      max_tokens: 128,
      stream: false,
      messages: [
        { role: 'system', content: '你是测试助手。' },
        { role: 'user', content: '返回 OK' },
      ],
    });
    expect(captured[0]?.body['messages']).toEqual(TEXT_REQUEST.messages);
    expect(captured[0]?.body).not.toHaveProperty('cache_control');
    expect(captured[0]?.body['enable_thinking']).toBe(false);

    expect(result.text).toBe('OK');
    expect(result.finishReason).toBe('stop');
    expect(result.toolCalls).toEqual([]);
    expect(result.usage).toEqual({
      inputTokens: 6,
      outputTokens: 2,
      cacheReadInputTokens: 4,
      cacheWriteInputTokens: 0,
      totalTokens: 12,
    });
  });

  it('json_object 输出格式透传 response_format', async () => {
    const { adapter, captured } = createAdapter(() =>
      jsonResponse(
        completionPayload({
          choices: [
            { index: 0, message: { role: 'assistant', content: '{"a":1}' }, finish_reason: 'stop' },
          ],
        }),
      ),
    );
    const result = await adapter.generate({ ...TEXT_REQUEST, responseFormat: 'json_object' });
    expect(captured[0]?.body['response_format']).toEqual({ type: 'json_object' });
    expect(result.text).toBe('{"a":1}');
  });

  it('解析完整 tool calls，并把百炼 stop 归一为 tool_calls', async () => {
    const { adapter, captured } = createAdapter(() =>
      jsonResponse(
        completionPayload({
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'search', arguments: '{"q":"x"}' },
                  },
                ],
              },
              finish_reason: 'stop',
            },
          ],
        }),
      ),
    );
    const result = await adapter.generate({
      ...TEXT_REQUEST,
      tools: [{ name: 'search', description: '检索', parameters: { type: 'object' } }],
    });
    expect(captured[0]?.body['tools']).toEqual([
      {
        type: 'function',
        function: { name: 'search', description: '检索', parameters: { type: 'object' } },
      },
    ]);
    expect(result.finishReason).toBe('tool_calls');
    expect(result.toolCalls).toEqual([{ id: 'call_1', name: 'search', arguments: '{"q":"x"}' }]);
  });

  it('usage 缺失时保持未知，不猜造', async () => {
    const { adapter } = createAdapter(() => jsonResponse(completionPayload({ usage: undefined })));
    const result = await adapter.generate(TEXT_REQUEST);
    expect(result.usage).toEqual({});
  });

  it('HTTP 错误映射为固定错误分类', async () => {
    const cases: readonly [number, string, boolean][] = [
      [401, 'unauthorized', false],
      [403, 'unauthorized', false],
      [429, 'rate_limited', true],
      [400, 'invalid_request', false],
      [500, 'unavailable', true],
      [503, 'unavailable', true],
    ];
    for (const [status, code, retryable] of cases) {
      const { adapter } = createAdapter(() =>
        jsonResponse({ error: { message: 'SECRET-PROVIDER-DETAIL' } }, status),
      );
      const error = await expectLlmError(adapter.generate(TEXT_REQUEST), code, retryable);
      // Error summary does not carry the provider's text and request content.
      expect(error.message).not.toContain('SECRET-PROVIDER-DETAIL');
      expect(error.message).not.toContain('返回 OK');
    }
  });

  it('缺 choices 时抛 invalid_response', async () => {
    const { adapter } = createAdapter(() => jsonResponse({ id: 'x', choices: [] }));
    await expectLlmError(adapter.generate(TEXT_REQUEST), 'invalid_response', false);
  });

  it('请求发送前校验：空 messages 与非法 temperature 拒绝且不发请求', async () => {
    const { adapter, captured } = createAdapter(() => jsonResponse(completionPayload()));
    await expectLlmError(adapter.generate({ messages: [] }), 'invalid_request', false);
    await expectLlmError(
      adapter.generate({ ...TEXT_REQUEST, temperature: 3 }),
      'invalid_request',
      false,
    );
    expect(captured).toHaveLength(0);
  });

  it('超时映射为 timeout 且 retryable', async () => {
    const adapter = createBailianAdapter({
      apiKey: 'sk-test-key',
      baseUrl: BASE_URL,
      model: 'qwen-plus',
      timeoutMs: 30,
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    });
    await expectLlmError(adapter.generate(TEXT_REQUEST), 'timeout', true);
  });

  it('调用方取消映射为 aborted', async () => {
    const controller = new AbortController();
    const { adapter } = createAdapter(
      (_captured) =>
        new Promise((_resolve, reject) => {
          controller.signal.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
          controller.abort();
        }),
    );
    await expectLlmError(
      adapter.generate({ ...TEXT_REQUEST, signal: controller.signal }),
      'aborted',
      false,
    );
  });
});

describe('bailian ground', () => {
  it('uses the native DashScope search API and returns only real HTTPS sources', async () => {
    const { adapter, captured } = createAdapter(() =>
      jsonResponse({
        output: {
          choices: [
            {
              message: {
                content: [{ text: '[ANSWER]Result[/ANSWER][JUDGMENT]Mine[/JUDGMENT]' }],
              },
              finish_reason: 'stop',
            },
          ],
          search_info: {
            search_results: [
              { title: 'Official', url: 'https://example.com/a', snippet: 'Evidence' },
              { title: 'Duplicate', url: 'https://example.com/a' },
              { title: 'Unsafe', url: 'http://example.com/b' },
            ],
          },
        },
        usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
      }),
    );

    const result = await adapter.ground({
      ...TEXT_REQUEST,
      searchMode: 'required',
    });

    expect(captured[0]?.url).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
    expect(captured[0]?.body).toMatchObject({
      model: 'qwen-plus',
      parameters: {
        enable_search: true,
        search_options: {
          forced_search: true,
          search_strategy: 'max',
          enable_source: true,
          enable_citation: true,
        },
      },
    });
    expect(result.searched).toBe(true);
    expect(result.citations).toEqual([
      { url: 'https://example.com/a', title: 'Official', quote: 'Evidence' },
    ]);
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 4, totalTokens: 14 });
  });

  it('never infers searched=true when DashScope returns no source list', async () => {
    const { adapter } = createAdapter(() =>
      jsonResponse({
        output: {
          choices: [{ message: { content: [{ text: 'Answer' }] }, finish_reason: 'stop' }],
        },
      }),
    );
    const result = await adapter.ground({ ...TEXT_REQUEST, searchMode: 'auto' });
    expect(result.searched).toBe(false);
    expect(result.citations).toEqual([]);
  });

  it('carries tool conversation state in OpenAI shape (tool_calls / tool_call_id)', async () => {
    const { adapter, captured } = createAdapter(() =>
      jsonResponse({
        output: {
          choices: [{ message: { content: [{ text: '结果是 result' }] }, finish_reason: 'stop' }],
        },
      }),
    );
    await adapter.ground({
      messages: [
        { role: 'user', content: 'look it up' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call-1', name: 'lookup', arguments: '{}' }],
        },
        { role: 'tool', toolCallId: 'call-1', content: 'result' },
      ],
      searchMode: 'required',
    });
    expect((captured[0]?.body as { input: { messages: unknown[] } }).input.messages).toEqual([
      { role: 'user', content: [{ text: 'look it up' }] },
      {
        role: 'assistant',
        content: [{ text: '' }],
        tool_calls: [
          { id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{}' } },
        ],
      },
      { role: 'tool', content: [{ text: 'result' }], tool_call_id: 'call-1' },
    ]);
  });
});

describe('bailian stream', () => {
  it('交付 text_delta 序列，usage 先于 finish，finish 恰好一次且最后', async () => {
    const { adapter, captured } = createAdapter(() =>
      sseResponse([
        { choices: [{ index: 0, delta: { role: 'assistant', content: '你' } }] },
        { choices: [{ index: 0, delta: { content: '好' } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        {
          choices: [],
          usage: {
            prompt_tokens: 5,
            prompt_tokens_details: { cached_tokens: 4 },
            completion_tokens: 2,
            total_tokens: 7,
          },
        },
      ]),
    );
    const events = await collect(adapter.stream(TEXT_REQUEST));

    expect(captured[0]?.body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
      enable_thinking: false,
    });
    expect(events).toEqual([
      { type: 'text_delta', text: '你' },
      { type: 'text_delta', text: '好' },
      {
        type: 'usage',
        usage: {
          inputTokens: 1,
          cacheReadInputTokens: 4,
          cacheWriteInputTokens: 0,
          outputTokens: 2,
          totalTokens: 7,
        },
      },
      { type: 'finish', finishReason: 'stop', citations: [], searched: false },
    ]);
  });

  it('tool call delta 跨 chunk 可稳定聚合，并把百炼 stop 归一为 tool_calls', async () => {
    const { adapter } = createAdapter(() =>
      sseResponse([
        {
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'search', arguments: '' } },
                ],
              },
            },
          ],
        },
        {
          choices: [
            { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"q":' } }] } },
          ],
        },
        {
          choices: [
            { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } },
          ],
        },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    );
    const events = await collect(
      adapter.stream({
        ...TEXT_REQUEST,
        tools: [{ name: 'search', parameters: { type: 'object' } }],
      }),
    );

    const toolDeltas = events.filter((event) => event.type === 'tool_call_delta');
    expect(toolDeltas[0]).toEqual({
      type: 'tool_call_delta',
      index: 0,
      id: 'call_1',
      name: 'search',
      argumentsDelta: '',
    });
    const aggregated = toolDeltas.map((event) => event.argumentsDelta).join('');
    expect(aggregated).toBe('{"q":"x"}');
    expect(events.filter((event) => event.type === 'finish')).toEqual([
      { type: 'finish', finishReason: 'tool_calls', citations: [], searched: false },
    ]);
    expect(events.at(-1)?.type).toBe('finish');
  });

  it('流结束但没有 finish_reason 时抛 invalid_response', async () => {
    const { adapter } = createAdapter(() =>
      sseResponse([{ choices: [{ index: 0, delta: { content: '半' } }] }]),
    );
    const events: LlmStreamEvent[] = [];
    await expectLlmError(
      (async () => {
        for await (const event of adapter.stream(TEXT_REQUEST)) events.push(event);
      })(),
      'invalid_response',
      false,
    );
    // The delivered delta was not retracted, but the process did not complete after an error.
    expect(events).toEqual([{ type: 'text_delta', text: '半' }]);
  });

  it('流中 HTTP 错误映射与非流一致', async () => {
    const { adapter } = createAdapter(() => jsonResponse({ error: { message: 'x' } }, 429));
    await expectLlmError(collect(adapter.stream(TEXT_REQUEST)), 'rate_limited', true);
  });

  it('流式超时映射为 timeout', async () => {
    const adapter = createBailianAdapter({
      apiKey: 'sk-test-key',
      baseUrl: BASE_URL,
      model: 'qwen-plus',
      timeoutMs: 30,
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    });
    await expectLlmError(collect(adapter.stream(TEXT_REQUEST)), 'timeout', true);
  });
});

describe('bailian search（字段化检索）', () => {
  const searchResponseBody = {
    output: {
      choices: [
        {
          message: { content: [{ text: '有据回答 [ref_1]' }] },
          finish_reason: 'stop',
        },
      ],
      search_info: {
        search_results: [{ title: 'Official', url: 'https://example.com/a', snippet: 'Evidence' }],
      },
    },
    usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
  };

  it('generate({ search }) 走原生检索 API 并同构返回 citations', async () => {
    const { adapter, captured } = createAdapter(() => jsonResponse(searchResponseBody));
    const result = await adapter.generate({
      ...TEXT_REQUEST,
      search: { mode: 'required' },
    });
    expect(captured[0]?.url).toContain('/multimodal-generation/generation');
    expect(captured[0]?.body).toMatchObject({
      parameters: { enable_search: true, search_options: { forced_search: true } },
    });
    expect((captured[0]?.body as { input: { messages: unknown[] } }).input.messages).toEqual([
      { role: 'system', content: [{ text: '你是测试助手。' }] },
      { role: 'user', content: [{ text: '返回 OK' }] },
    ]);
    expect(result.searched).toBe(true);
    expect(result.citations).toEqual([
      { url: 'https://example.com/a', title: 'Official', quote: 'Evidence' },
    ]);
    expect(result.toolCalls).toEqual([]);
  });

  it('generate({ search }) 承载 user 图片 part：以 data URL image part 送入 Multimodal 端点', async () => {
    const { adapter, captured } = createAdapter(() => jsonResponse(searchResponseBody));
    const result = await adapter.generate({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', data: new Uint8Array([1, 2, 3]), mimeType: 'image/png' },
            { type: 'text', text: '这张图是什么？' },
          ],
        },
      ],
      search: { mode: 'auto' },
    });
    expect(captured[0]?.url).toContain('/multimodal-generation/generation');
    expect((captured[0]?.body as { input: { messages: unknown[] } }).input.messages).toEqual([
      {
        role: 'user',
        content: [{ image: 'data:image/png;base64,AQID' }, { text: '这张图是什么？' }],
      },
    ]);
    expect(result.searched).toBe(true);
  });

  it('普通 generate 不检索：citations 恒为空且 searched=false', async () => {
    const { adapter } = createAdapter(() => jsonResponse(completionPayload()));
    const result = await adapter.generate(TEXT_REQUEST);
    expect(result.citations).toEqual([]);
    expect(result.searched).toBe(false);
  });

  it('stream({ search }) 走 SSE：交付增量并由 finish 同构携带去重后的 citations', async () => {
    const frames = [
      {
        output: {
          choices: [{ message: { content: [{ text: '有据' }] }, finish_reason: 'null' }],
          search_info: {
            search_results: [
              { title: 'Official', url: 'https://example.com/a', snippet: 'Evidence' },
            ],
          },
        },
      },
      {
        output: {
          choices: [{ message: { content: [{ text: '回答' }] }, finish_reason: 'null' }],
          search_info: {
            search_results: [
              { title: 'Duplicate', url: 'https://example.com/a' },
              { title: 'Unsafe', url: 'http://example.com/b' },
            ],
          },
        },
      },
      {
        output: {
          choices: [{ message: { content: [] }, finish_reason: 'stop' }],
        },
        usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
      },
    ];
    const body = frames
      .map((frame, index) => `id:${index}\nevent:result\ndata:${JSON.stringify(frame)}\n\n`)
      .join('');
    const { adapter, captured } = createAdapter(
      () =>
        new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    );

    const events = await collect(adapter.stream({ ...TEXT_REQUEST, search: { mode: 'required' } }));

    expect(captured[0]?.url).toContain('/multimodal-generation/generation');
    expect(captured[0]?.body).toMatchObject({
      parameters: { incremental_output: true, enable_search: true },
    });
    expect(events).toEqual([
      { type: 'text_delta', text: '有据' },
      { type: 'text_delta', text: '回答' },
      {
        type: 'usage',
        usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 },
      },
      {
        type: 'finish',
        finishReason: 'stop',
        citations: [{ url: 'https://example.com/a', title: 'Official', quote: 'Evidence' }],
        searched: true,
      },
    ]);
  });

  it('SSE 流内错误载荷立即映射为对应 LlmError，而非空转到流结束', async () => {
    const body = `id:0\nevent:error\ndata:${JSON.stringify({
      code: 'InvalidParameter',
      message: 'url error, please check url',
    })}\n\n`;
    const { adapter } = createAdapter(
      () =>
        new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    );
    await expectLlmError(
      collect(adapter.stream({ ...TEXT_REQUEST, search: { mode: 'auto' } })),
      'invalid_request',
      false,
    );
  });

  it('非流式检索的 HTTP 200 错误载荷同样立即映射', async () => {
    const { adapter } = createAdapter(() =>
      jsonResponse({ code: 'Throttling.RateQuota', message: 'rate exceeded' }),
    );
    await expectLlmError(
      adapter.generate({ ...TEXT_REQUEST, search: { mode: 'auto' } }),
      'rate_limited',
      true,
    );
  });

  it('generate({ search, tools }) 透传 OpenAI 形态 tools / tool_choice，并把带 tool_calls 的 stop 归一为 tool_calls', async () => {
    const { adapter, captured } = createAdapter(() =>
      jsonResponse({
        output: {
          choices: [
            {
              message: {
                content: [],
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'edit', arguments: '{"markdown":"有据 [ref_1]"}' },
                  },
                ],
              },
              finish_reason: 'stop',
            },
          ],
          search_info: searchResponseBody.output.search_info,
        },
      }),
    );
    const result = await adapter.generate({
      ...TEXT_REQUEST,
      search: { mode: 'auto' },
      tools: [{ name: 'edit', parameters: { type: 'object' } }],
      toolChoice: { name: 'edit' },
    });
    expect(captured[0]?.url).toContain('/multimodal-generation/generation');
    expect(captured[0]?.body).toMatchObject({
      parameters: {
        enable_search: true,
        tools: [{ type: 'function', function: { name: 'edit', parameters: { type: 'object' } } }],
        tool_choice: { type: 'function', function: { name: 'edit' } },
      },
    });
    expect(result.toolCalls).toEqual([
      { id: 'call_1', name: 'edit', arguments: '{"markdown":"有据 [ref_1]"}' },
    ]);
    expect(result.finishReason).toBe('tool_calls');
    expect(result.searched).toBe(true);
  });

  it('stream({ search, tools }) 交付 tool_call_delta：首帧带 id/name，后续空串 id 不交付，finish 归一为 tool_calls', async () => {
    const frames = [
      {
        output: {
          choices: [
            {
              message: {
                content: [],
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'edit', arguments: '' },
                  },
                ],
              },
              finish_reason: 'null',
            },
          ],
          search_info: searchResponseBody.output.search_info,
        },
      },
      {
        output: {
          choices: [
            {
              message: {
                content: [],
                tool_calls: [
                  { index: 0, id: '', type: 'function', function: { arguments: '{"markdown":' } },
                ],
              },
              finish_reason: 'null',
            },
          ],
        },
      },
      {
        output: {
          choices: [
            {
              message: {
                content: [],
                tool_calls: [
                  { index: 0, id: '', type: 'function', function: { arguments: '"ok"}' } },
                ],
              },
              finish_reason: 'stop',
            },
          ],
        },
        usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
      },
    ];
    const body = frames
      .map((frame, index) => `id:${index}\nevent:result\ndata:${JSON.stringify(frame)}\n\n`)
      .join('');
    const { adapter, captured } = createAdapter(
      () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );

    const events = await collect(
      adapter.stream({
        ...TEXT_REQUEST,
        search: { mode: 'auto' },
        tools: [{ name: 'edit', parameters: { type: 'object' } }],
        toolChoice: 'auto',
      }),
    );

    expect(captured[0]?.body).toMatchObject({
      parameters: { incremental_output: true, enable_search: true, tool_choice: 'auto' },
    });
    expect(events).toEqual([
      { type: 'tool_call_delta', index: 0, id: 'call_1', name: 'edit', argumentsDelta: '' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"markdown":' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '"ok"}' },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 } },
      {
        type: 'finish',
        finishReason: 'tool_calls',
        citations: [{ url: 'https://example.com/a', title: 'Official', quote: 'Evidence' }],
        searched: true,
      },
    ]);
  });

  it('deprecated ground() 与 generate({ search }) 行为等价', async () => {
    const { adapter } = createAdapter(() => jsonResponse(searchResponseBody));
    const viaGround = await adapter.ground({ ...TEXT_REQUEST, searchMode: 'required' });
    const { adapter: adapter2 } = createAdapter(() => jsonResponse(searchResponseBody));
    const viaGenerate = await adapter2.generate({
      ...TEXT_REQUEST,
      search: { mode: 'required' },
    });
    expect(viaGround.text).toBe(viaGenerate.text);
    expect(viaGround.citations).toEqual(viaGenerate.citations);
    expect(viaGround.searched).toBe(viaGenerate.searched);
  });
});
