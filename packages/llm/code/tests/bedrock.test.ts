// Bedrock Converse adapter conformance: Injects the BedrockCommandSender dummy.
// Validation of specification subset translation, stream event aggregation, error mapping, and pre-sending failures.

import { describe, expect, it, vi } from 'vitest';
import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
} from '@aws-sdk/client-bedrock-runtime';

import { LlmError, type LlmRequest, type LlmStreamEvent } from '../src/contract.js';
import {
  createBedrockAdapter,
  type BedrockCommandSender,
  bedrockCapabilities,
} from '../src/providers/bedrock.js';

const TEXT_REQUEST: LlmRequest = {
  messages: [
    { role: 'system', content: '你是测试助手。' },
    { role: 'user', content: '返回 OK' },
  ],
  temperature: 0.2,
  maxOutputTokens: 128,
};

function createSender(respond: (command: unknown) => unknown): {
  sender: BedrockCommandSender;
  commands: unknown[];
} {
  const commands: unknown[] = [];
  return {
    commands,
    sender: {
      send: (async (command: unknown, options?: { abortSignal?: AbortSignal }) => {
        void options;
        commands.push(command);
        return respond(command);
      }) as BedrockCommandSender['send'],
    },
  };
}

function createAdapter(
  respond: (command: unknown) => unknown,
  model = 'us.amazon.nova-2-lite-v1:0',
) {
  const { sender, commands } = createSender(respond);
  const adapter = createBedrockAdapter({
    region: 'us-west-2',
    model,
    timeoutMs: 5_000,
    client: sender,
  });
  return { adapter, commands };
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

function namedError(name: string): Error {
  const error = new Error('provider detail');
  error.name = name;
  return error;
}

describe('Bedrock application inference profile', () => {
  it('generate 和 stream 使用分账 ARN，同时保留 Terra 推理策略和工具能力', async () => {
    const arn = 'arn:aws:bedrock:us-west-2:123456789012:application-inference-profile/testprofile1';
    const { sender, commands } = createSender((command) =>
      command instanceof ConverseStreamCommand
        ? {
            stream: (async function* () {
              yield { messageStop: { stopReason: 'end_turn' } };
            })(),
          }
        : {
            output: { message: { role: 'assistant', content: [{ text: 'OK' }] } },
            stopReason: 'end_turn',
          },
    );
    const adapter = createBedrockAdapter({
      region: 'us-west-2',
      model: 'us.openai.gpt-6.1-terra',
      inferenceProfileArn: arn,
      reasoningEffort: 'none',
      timeoutMs: 5_000,
      client: sender,
    });
    await adapter.generate(TEXT_REQUEST);
    await collect(adapter.stream(TEXT_REQUEST));
    expect(commands).toHaveLength(2);
    for (const command of commands as (ConverseCommand | ConverseStreamCommand)[]) {
      expect(command.input.modelId).toBe(arn);
      expect(command.input.additionalModelRequestFields).toEqual({ reasoning: { effort: 'none' } });
      expect(command.input.inferenceConfig?.temperature).toBeUndefined();
    }
    expect(() =>
      createBedrockAdapter({
        region: 'us-west-2',
        model: 'us.openai.gpt-6.1-terra',
        inferenceProfileArn: arn.replace('us-west-2', 'us-east-1'),
        timeoutMs: 5_000,
        client: sender,
      }),
    ).toThrow(LlmError);
  });
});

describe('bedrock generate', () => {
  it.each([
    [
      'us.anthropic.claude-sonnet-5-5',
      [{ text: '固定规则' }, { cachePoint: { type: 'default' } }, { text: '\n\n语言和词条' }],
    ],
    ['us.openai.gpt-6.1-terra', [{ text: '固定规则\n\n语言和词条' }]],
  ])('%s 在非流式与流式请求中按模型映射系统缓存边界', async (model, expected) => {
    const { adapter, commands } = createAdapter(
      (command) =>
        command instanceof ConverseStreamCommand
          ? {
              stream: (async function* () {
                yield { messageStop: { stopReason: 'end_turn' } };
              })(),
            }
          : { output: { message: { content: [{ text: 'OK' }] } }, stopReason: 'end_turn' },
      model,
    );
    const request: LlmRequest = {
      messages: [
        { role: 'system', content: '固定规则\n\n语言和词条', cachePrefixLength: '固定规则'.length },
        { role: 'user', content: '返回 OK' },
      ],
    };

    await adapter.generate(request);
    await collect(adapter.stream(request));
    expect(commands).toHaveLength(2);
    for (const command of commands as (ConverseCommand | ConverseStreamCommand)[]) {
      expect(command.input.system).toEqual(expected);
      expect(command.input.messages).toEqual([{ role: 'user', content: [{ text: '返回 OK' }] }]);
    }
  });

  it('缓存完整系统消息时省略空尾部，越界断点在发送前拒绝', async () => {
    const { adapter, commands } = createAdapter(
      () => ({
        output: { message: { content: [{ text: 'OK' }] } },
        stopReason: 'end_turn',
      }),
      'us.anthropic.claude-sonnet-5-5',
    );
    const content = '固定规则';
    const request = (cachePrefixLength: number): LlmRequest => ({
      messages: [
        { role: 'system', content, cachePrefixLength },
        { role: 'user', content: '返回 OK' },
      ],
    });
    await expectLlmError(adapter.generate(request(content.length + 1)), 'invalid_request');
    expect(commands).toHaveLength(0);
    await adapter.generate(request(content.length));
    expect((commands[0] as ConverseCommand).input.system).toEqual([
      { text: content },
      { cachePoint: { type: 'default' } },
    ]);
  });

  it.each([
    {
      inputTokens: 2,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 3803,
      outputTokens: 5,
      totalTokens: 3810,
    },
    {
      inputTokens: 2,
      cacheReadInputTokens: 3803,
      cacheWriteInputTokens: 0,
      outputTokens: 5,
      totalTokens: 3810,
    },
  ])('实测 GPT-6 usage 在非流式和流式调用中原样保留：%j', async (usage) => {
    const { adapter } = createAdapter((command) =>
      command instanceof ConverseStreamCommand
        ? {
            stream: (async function* () {
              yield { messageStop: { stopReason: 'end_turn' } };
              yield { metadata: { usage } };
            })(),
          }
        : {
            output: { message: { role: 'assistant', content: [{ text: 'OK' }] } },
            stopReason: 'end_turn',
            usage,
          },
    );
    expect((await adapter.generate(TEXT_REQUEST)).usage).toEqual(usage);
    expect(await collect(adapter.stream(TEXT_REQUEST))).toContainEqual({ type: 'usage', usage });
    expect(usage.totalTokens - usage.outputTokens).toBe(
      usage.inputTokens + usage.cacheReadInputTokens + usage.cacheWriteInputTokens,
    );
  });

  it.each([
    ['us.openai.gpt-5.6-sol', { reasoning: { effort: 'none' } }],
    ['us.openai.gpt-5.6-terra', { reasoning: { effort: 'none' } }],
    ['us.openai.gpt-5.6-luna', { reasoning: { effort: 'none' } }],
    ['us.openai.gpt-6-sol', { reasoning: { effort: 'none' } }],
    ['us.openai.gpt-6-luna', { reasoning: { effort: 'none' } }],
    ['us.openai.gpt-6.1-sol', { reasoning: { effort: 'low' } }],
    ['us.openai.gpt-6.1-terra', { reasoning: { effort: 'none' } }],
    ['global.openai.gpt-6.1-terra', { reasoning: { effort: 'none' } }],
    ['us.xai.grok-4.7', { reasoning: { effort: 'low' } }],
    ['global.xai.grok-4.7', { reasoning: { effort: 'low' } }],
    [
      'us.anthropic.claude-sonnet-5-5',
      { thinking: { type: 'between_tools' }, output_config: { effort: 'medium' } },
    ],
    [
      'global.anthropic.claude-sonnet-5-5',
      { thinking: { type: 'between_tools' }, output_config: { effort: 'medium' } },
    ],
    ['us.amazon.nova-2-lite-v1:0', { reasoningConfig: { type: 'disabled' } }],
  ] as const)('%s 缺省推理在普通与流式请求中显式使用最低档位', async (model, fields) => {
    const { sender, commands } = createSender((command) =>
      command instanceof ConverseStreamCommand
        ? {
            stream: (async function* () {
              yield { messageStop: { stopReason: 'end_turn' } };
            })(),
          }
        : { output: { message: { content: [{ text: 'OK' }] } }, stopReason: 'end_turn' },
    );
    const adapter = createBedrockAdapter({
      region: 'us-west-2',
      model,
      timeoutMs: 5000,
      client: sender,
    });
    await adapter.generate(TEXT_REQUEST);
    await collect(adapter.stream(TEXT_REQUEST));
    expect(commands).toHaveLength(2);
    for (const command of commands as Array<ConverseCommand | ConverseStreamCommand>) {
      expect(command.input.additionalModelRequestFields).toEqual(fields);
    }
  });

  it('未登记默认推理策略的模型在组装时拒绝，不能采用供应商默认档位', () => {
    const { sender, commands } = createSender(() => {
      throw new Error('不应发送');
    });
    expect(() =>
      createBedrockAdapter({
        region: 'us-west-2',
        model: 'unknown.reasoning-model',
        timeoutMs: 5000,
        client: sender,
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
    expect(commands).toHaveLength(0);
  });

  it.each([
    ['us.openai.gpt-6-sol', 'none', { reasoning: { effort: 'none' } }],
    ['us.openai.gpt-6-sol', 'low', { reasoning: { effort: 'low' } }],
    ['us.openai.gpt-6.1-sol', 'low', { reasoning: { effort: 'low' } }],
    ['us.openai.gpt-6.1-terra', 'none', { reasoning: { effort: 'none' } }],
    ['us.openai.gpt-6.1-terra', 'low', { reasoning: { effort: 'low' } }],
    ['global.openai.gpt-6.1-terra', 'none', { reasoning: { effort: 'none' } }],
    ['us.xai.grok-4.7', 'low', { reasoning: { effort: 'low' } }],
    ['global.xai.grok-4.7', 'low', { reasoning: { effort: 'low' } }],
    [
      'global.anthropic.claude-sonnet-5-5',
      'none',
      { thinking: { type: 'between_tools' }, output_config: { effort: 'medium' } },
    ],
    ['us.amazon.nova-2-lite-v1:0', 'none', { reasoningConfig: { type: 'disabled' } }],
    [
      'us.amazon.nova-2-lite-v1:0',
      'low',
      { reasoningConfig: { type: 'enabled', maxReasoningEffort: 'low' } },
    ],
  ] as const)(
    '%s 显式推理覆盖 %s 在非流与流路径使用同一字段',
    async (model, reasoningEffort, fields) => {
      const { sender, commands } = createSender((command) =>
        command instanceof ConverseStreamCommand
          ? {
              stream: (async function* () {
                yield { messageStop: { stopReason: 'end_turn' } };
              })(),
            }
          : { output: { message: { content: [{ text: 'OK' }] } }, stopReason: 'end_turn' },
      );
      const adapter = createBedrockAdapter({
        region: 'us-west-2',
        model,
        timeoutMs: 5000,
        reasoningEffort,
        client: sender,
      });
      await adapter.generate(TEXT_REQUEST);
      await collect(adapter.stream(TEXT_REQUEST));
      expect(commands).toHaveLength(2);
      for (const command of commands as Array<ConverseCommand | ConverseStreamCommand>) {
        expect(command.input.additionalModelRequestFields).toEqual(fields);
        expect(command.input.inferenceConfig).toEqual(
          model.includes('.amazon.nova-')
            ? { temperature: 0.2, maxTokens: 128 }
            : { maxTokens: 128 },
        );
      }
    },
  );

  it.each([
    ['us.openai.gpt-6.1-sol', 'none'],
    ['us.xai.grok-4.7', 'none'],
    ['global.anthropic.claude-sonnet-5-5', 'low'],
    ['unknown.reasoning-model', 'none'],
  ] as const)('%s 不支持的推理覆盖 %s 在组装时拒绝，不回退默认', (model, reasoningEffort) => {
    const { sender, commands } = createSender(() => {
      throw new Error('不应发送');
    });
    expect(() =>
      createBedrockAdapter({
        region: 'us-west-2',
        model,
        timeoutMs: 5000,
        reasoningEffort,
        client: sender,
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
    expect(commands).toHaveLength(0);
  });

  it('翻译 system/messages/inferenceConfig 并解析文本、finish 与 usage', async () => {
    const { adapter, commands } = createAdapter(() => ({
      output: { message: { role: 'assistant', content: [{ text: 'OK' }] } },
      stopReason: 'end_turn',
      usage: {
        inputTokens: 10,
        outputTokens: 2,
        totalTokens: 20,
        cacheReadInputTokens: 3,
        cacheWriteInputTokens: 5,
      },
    }));
    const result = await adapter.generate(TEXT_REQUEST);

    const command = commands[0] as ConverseCommand;
    expect(command).toBeInstanceOf(ConverseCommand);
    expect(command.input).toMatchObject({
      modelId: 'us.amazon.nova-2-lite-v1:0',
      system: [{ text: '你是测试助手。' }],
      messages: [{ role: 'user', content: [{ text: '返回 OK' }] }],
      inferenceConfig: { temperature: 0.2, maxTokens: 128 },
    });

    expect(result.text).toBe('OK');
    expect(result.finishReason).toBe('stop');
    expect(result.usage).toEqual({
      inputTokens: 10,
      outputTokens: 2,
      cacheReadInputTokens: 3,
      cacheWriteInputTokens: 5,
      totalTokens: 20,
    });
  });

  it.each([
    'us.openai.gpt-5.6-sol',
    'us.openai.gpt-6-sol',
    'us.openai.gpt-6-luna',
    'us.openai.gpt-6.1-sol',
    'global.anthropic.claude-sonnet-5-5',
    'us.xai.grok-4.7',
    'global.xai.grok-4.7',
  ])('%s Converse 省略 temperature 并保留 maxTokens', async (model) => {
    const { adapter, commands } = createAdapter(
      () => ({
        output: { message: { content: [{ text: 'OK' }] } },
        stopReason: 'end_turn',
      }),
      model,
    );

    await adapter.generate(TEXT_REQUEST);

    const command = commands[0] as ConverseCommand;
    expect(command.input.inferenceConfig).toEqual({ maxTokens: 128 });
  });

  it.each(['us.xai.grok-4.7', 'global.xai.grok-4.7'])(
    '%s ConverseStream 省略 temperature 并保留 maxTokens',
    async (model) => {
      const { adapter, commands } = createAdapter(
        () => ({
          stream: (async function* () {
            yield { messageStop: { stopReason: 'end_turn' } };
          })(),
        }),
        model,
      );

      await collect(adapter.stream(TEXT_REQUEST));

      const command = commands[0] as ConverseStreamCommand;
      expect(command.input.inferenceConfig).toEqual({ maxTokens: 128 });
      expect(command.input.additionalModelRequestFields).toEqual({ reasoning: { effort: 'low' } });
    },
  );

  it.each(['us.openai.gpt-5.6-luna', 'us.openai.gpt-6-sol', 'us.openai.gpt-6-luna'])(
    '%s 缺省关闭隐藏推理，Nova 同样显式关闭',
    async (model) => {
      const gpt = createAdapter(
        () => ({
          output: { message: { content: [{ text: 'OK' }] } },
          stopReason: 'end_turn',
        }),
        model,
      );
      await gpt.adapter.generate(TEXT_REQUEST);
      expect((gpt.commands[0] as ConverseCommand).input.additionalModelRequestFields).toEqual({
        reasoning: { effort: 'none' },
      });

      const nova = createAdapter(() => ({
        output: { message: { content: [{ text: 'OK' }] } },
        stopReason: 'end_turn',
      }));
      await nova.adapter.generate(TEXT_REQUEST);
      expect((nova.commands[0] as ConverseCommand).input.additionalModelRequestFields).toEqual({
        reasoningConfig: { type: 'disabled' },
      });
    },
  );

  it('search 能力按模型声明：Nova 为真，GPT-5.6 为假且带 search 的请求发送前被拒绝', async () => {
    expect(bedrockCapabilities('us.amazon.nova-2-lite-v1:0').search).toBe(true);
    expect(bedrockCapabilities('us.openai.gpt-5.6-sol').search).toBe(false);
    const { adapter, commands } = createAdapter(() => {
      throw new Error('不应发送');
    }, 'us.openai.gpt-5.6-sol');
    await expect(
      adapter.generate({ ...TEXT_REQUEST, search: { mode: 'auto' } }),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'invalid_request',
    });
    expect(commands).toHaveLength(0);
  });

  it('stopReason 全量映射', async () => {
    const cases: readonly [string, string][] = [
      ['end_turn', 'stop'],
      ['stop_sequence', 'stop'],
      ['max_tokens', 'length'],
      ['tool_use', 'tool_calls'],
      ['content_filtered', 'content_filter'],
      ['guardrail_intervened', 'content_filter'],
      ['something_new', 'other'],
    ];
    for (const [raw, mapped] of cases) {
      const { adapter } = createAdapter(() => ({
        output: { message: { content: [{ text: 'x' }] } },
        stopReason: raw,
      }));
      const result = await adapter.generate(TEXT_REQUEST);
      expect(result.finishReason).toBe(mapped);
    }
  });

  it('解析 toolUse blocks 为 toolCalls（arguments 序列化为 JSON 文本）', async () => {
    const { adapter, commands } = createAdapter(() => ({
      output: {
        message: {
          content: [
            { text: '' },
            { toolUse: { toolUseId: 'tool-1', name: 'search', input: { q: 'x' } } },
          ],
        },
      },
      stopReason: 'tool_use',
    }));
    const result = await adapter.generate({
      ...TEXT_REQUEST,
      tools: [{ name: 'search', description: '检索', parameters: { type: 'object' } }],
    });
    const command = commands[0] as ConverseCommand;
    expect(command.input.toolConfig).toEqual({
      tools: [
        {
          toolSpec: {
            name: 'search',
            description: '检索',
            inputSchema: { json: { type: 'object' } },
          },
        },
      ],
    });
    expect(result.toolCalls).toEqual([{ id: 'tool-1', name: 'search', arguments: '{"q":"x"}' }]);
    expect(result.finishReason).toBe('tool_calls');
  });

  it('assistant toolCalls 与 tool 结果翻译为 toolUse/toolResult 回环，连续 tool 消息合并', async () => {
    const { adapter, commands } = createAdapter(() => ({
      output: { message: { content: [{ text: 'done' }] } },
      stopReason: 'end_turn',
    }));
    await adapter.generate({
      messages: [
        { role: 'user', content: '查两件事' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 't1', name: 'search', arguments: '{"q":"a"}' },
            { id: 't2', name: 'search', arguments: '{"q":"b"}' },
          ],
        },
        { role: 'tool', toolCallId: 't1', content: 'ra' },
        { role: 'tool', toolCallId: 't2', content: 'rb' },
      ],
    });
    const command = commands[0] as ConverseCommand;
    const messages = command.input.messages ?? [];
    expect(messages).toHaveLength(3);
    expect(messages[1]?.content).toEqual([
      { toolUse: { toolUseId: 't1', name: 'search', input: { q: 'a' } } },
      { toolUse: { toolUseId: 't2', name: 'search', input: { q: 'b' } } },
    ]);
    expect(messages[2]?.role).toBe('user');
    expect(messages[2]?.content).toEqual([
      { toolResult: { toolUseId: 't1', content: [{ text: 'ra' }] } },
      { toolResult: { toolUseId: 't2', content: [{ text: 'rb' }] } },
    ]);
  });

  it('json_object 输出格式在发送前失败，不做有损降级', async () => {
    const { adapter, commands } = createAdapter(() => ({}));
    await expectLlmError(
      adapter.generate({ ...TEXT_REQUEST, responseFormat: 'json_object' }),
      'invalid_request',
      false,
    );
    expect(commands).toHaveLength(0);
  });

  it('assistant toolCalls.arguments 非 JSON object 时发送前失败', async () => {
    const { adapter, commands } = createAdapter(() => ({}));
    await expectLlmError(
      adapter.generate({
        messages: [
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 't', name: 'f', arguments: 'not-json' }],
          },
        ],
      }),
      'invalid_request',
      false,
    );
    expect(commands).toHaveLength(0);
  });

  it('AWS 异常映射为固定错误分类，且消息不含 provider 正文', async () => {
    const cases: readonly [string, string, boolean][] = [
      ['ThrottlingException', 'rate_limited', true],
      ['AccessDeniedException', 'unauthorized', false],
      ['ExpiredTokenException', 'unauthorized', false],
      ['ValidationException', 'invalid_request', false],
      ['ModelTimeoutException', 'timeout', true],
      ['ServiceUnavailableException', 'unavailable', true],
      ['SomethingElseException', 'unavailable', true],
    ];
    for (const [name, code, retryable] of cases) {
      const { adapter } = createAdapter(() => {
        throw namedError(name);
      });
      const error = await expectLlmError(adapter.generate(TEXT_REQUEST), code, retryable);
      expect(error.message).not.toContain('provider detail');
    }
  });

  it('缺 output.message.content 时抛 invalid_response', async () => {
    const { adapter } = createAdapter(() => ({ stopReason: 'end_turn' }));
    await expectLlmError(adapter.generate(TEXT_REQUEST), 'invalid_response', false);
  });
});

describe('bedrock ground', () => {
  it('enables only nova_grounding and normalizes native citation blocks', async () => {
    const { adapter, commands } = createAdapter(() => ({
      output: {
        message: {
          content: [
            {
              citationsContent: {
                content: [{ text: 'Grounded answer' }],
                citations: [
                  {
                    title: 'AWS source',
                    sourceContent: [{ text: 'Quoted evidence' }],
                    location: {
                      web: { url: 'https://aws.amazon.com/source', domain: 'aws.amazon.com' },
                    },
                  },
                  {
                    title: 'Unsafe source',
                    location: { web: { url: 'http://example.com' } },
                  },
                ],
              },
            },
          ],
        },
      },
      stopReason: 'end_turn',
      usage: { inputTokens: 8, outputTokens: 3, totalTokens: 11 },
    }));

    const result = await adapter.ground({
      ...TEXT_REQUEST,
      searchMode: 'required',
    });
    const command = commands[0] as ConverseCommand;
    expect(command.input.toolConfig).toEqual({
      tools: [{ systemTool: { name: 'nova_grounding' } }],
    });
    expect(result.text).toBe('Grounded answer');
    expect(result.searched).toBe(true);
    expect(result.citations).toEqual([
      {
        url: 'https://aws.amazon.com/source',
        title: 'AWS source',
        quote: 'Quoted evidence',
      },
    ]);
  });
});

describe('bedrock stream', () => {
  it('翻译流事件：text/toolUse delta、usage 先于 finish、finish 恰好一次', async () => {
    const { adapter, commands } = createAdapter(() => ({
      stream: (async function* () {
        yield { messageStart: { role: 'assistant' } };
        yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: '你' } } };
        yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: '好' } } };
        yield {
          contentBlockStart: {
            contentBlockIndex: 1,
            start: { toolUse: { toolUseId: 'tool-1', name: 'search' } },
          },
        };
        yield {
          contentBlockDelta: {
            contentBlockIndex: 1,
            delta: { toolUse: { input: '{"q":"x"}' } },
          },
        };
        yield { messageStop: { stopReason: 'tool_use' } };
        yield {
          metadata: { usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 } },
        };
      })(),
    }));
    const events = await collect(
      adapter.stream({
        ...TEXT_REQUEST,
        tools: [{ name: 'search', parameters: { type: 'object' } }],
      }),
    );

    expect(commands[0]).toBeInstanceOf(ConverseStreamCommand);
    expect(events).toEqual([
      { type: 'text_delta', text: '你' },
      { type: 'text_delta', text: '好' },
      { type: 'tool_call_delta', index: 1, id: 'tool-1', name: 'search', argumentsDelta: '' },
      { type: 'tool_call_delta', index: 1, argumentsDelta: '{"q":"x"}' },
      { type: 'usage', usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 } },
      { type: 'finish', finishReason: 'tool_calls', citations: [], searched: false },
    ]);
  });

  it.each(['us.openai.gpt-5.6-luna', 'us.openai.gpt-6-sol', 'us.openai.gpt-6-luna'])(
    '%s 的流式调用同样固定关闭隐藏推理',
    async (model) => {
      const { adapter, commands } = createAdapter(
        () => ({
          stream: (async function* () {
            yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'OK' } } };
            yield { messageStop: { stopReason: 'end_turn' } };
            yield { metadata: { usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 } } };
          })(),
        }),
        model,
      );
      await collect(adapter.stream(TEXT_REQUEST));

      const command = commands[0] as ConverseStreamCommand;
      expect(command.input.additionalModelRequestFields).toEqual({ reasoning: { effort: 'none' } });
      expect(command.input.inferenceConfig).toEqual({ maxTokens: 128 });
    },
  );

  it('流结束但没有 stopReason 时抛 invalid_response', async () => {
    const { adapter } = createAdapter(() => ({
      stream: (async function* () {
        yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'x' } } };
      })(),
    }));
    await expectLlmError(collect(adapter.stream(TEXT_REQUEST)), 'invalid_response', false);
  });

  it('持续交付事件的长流不会被总生成时长切断', async () => {
    vi.useFakeTimers();
    const waitForProviderEvent = (signal: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 15);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('aborted', 'AbortError'));
          },
          { once: true },
        );
      });
    const sender: BedrockCommandSender = {
      send: (async (_command: unknown, options?: { abortSignal?: AbortSignal }) => {
        const signal = options?.abortSignal;
        if (!signal) throw new Error('missing abort signal');
        return {
          stream: (async function* () {
            await waitForProviderEvent(signal);
            yield {
              contentBlockDelta: {
                contentBlockIndex: 0,
                delta: { text: '长' },
              },
            };
            await waitForProviderEvent(signal);
            yield {
              contentBlockDelta: {
                contentBlockIndex: 0,
                delta: { text: '文' },
              },
            };
            await waitForProviderEvent(signal);
            yield { messageStop: { stopReason: 'end_turn' } };
          })(),
        };
      }) as BedrockCommandSender['send'],
    };
    const adapter = createBedrockAdapter({
      region: 'us-west-2',
      model: 'us.amazon.nova-2-lite-v1:0',
      timeoutMs: 30,
      client: sender,
    });

    try {
      const pending = collect(adapter.stream(TEXT_REQUEST));
      await vi.advanceTimersByTimeAsync(45);
      await expect(pending).resolves.toEqual([
        { type: 'text_delta', text: '长' },
        { type: 'text_delta', text: '文' },
        { type: 'finish', finishReason: 'stop', citations: [], searched: false },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('流内服务异常事件映射为错误且不再交付 finish', async () => {
    const { adapter } = createAdapter(() => ({
      stream: (async function* () {
        yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'x' } } };
        yield { throttlingException: { message: 'slow down' } };
      })(),
    }));
    const events: LlmStreamEvent[] = [];
    await expectLlmError(
      (async () => {
        for await (const event of adapter.stream(TEXT_REQUEST)) events.push(event);
      })(),
      'rate_limited',
      true,
    );
    expect(events).toEqual([{ type: 'text_delta', text: 'x' }]);
  });

  it('json_object 在发送前失败', async () => {
    const { adapter, commands } = createAdapter(() => ({}));
    await expectLlmError(
      collect(adapter.stream({ ...TEXT_REQUEST, responseFormat: 'json_object' })),
      'invalid_request',
      false,
    );
    expect(commands).toHaveLength(0);
  });

  it('调用方取消映射为 aborted，超时映射为 timeout', async () => {
    const controller = new AbortController();
    const hangingSender: BedrockCommandSender = {
      send: ((_command: unknown, options?: { abortSignal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options?.abortSignal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        })) as BedrockCommandSender['send'],
    };
    const adapter = createBedrockAdapter({
      region: 'us-west-2',
      model: 'us.amazon.nova-2-lite-v1:0',
      timeoutMs: 5_000,
      client: hangingSender,
    });
    const pending = adapter.generate({ ...TEXT_REQUEST, signal: controller.signal });
    controller.abort();
    await expectLlmError(pending, 'aborted', false);

    const timeoutAdapter = createBedrockAdapter({
      region: 'us-west-2',
      model: 'us.amazon.nova-2-lite-v1:0',
      timeoutMs: 30,
      client: hangingSender,
    });
    await expectLlmError(timeoutAdapter.generate(TEXT_REQUEST), 'timeout', true);
  });
});

describe('Bedrock 非流式诊断', () => {
  const response = { output: { message: { content: [{ text: 'OK' }] } }, stopReason: 'end_turn' };
  it('成功投影供应商耗时与 SDK 元数据，不透传正文或任意字段', async () => {
    const { adapter } = createAdapter(() => ({
      ...response,
      metrics: { latencyMs: 123 },
      $metadata: {
        requestId: 'request-123',
        attempts: 2,
        totalRetryDelay: 50,
        secret: 'private payload',
      },
    }));
    const result = await adapter.generate(TEXT_REQUEST);
    expect(result.diagnostics).toEqual({
      durationMs: expect.any(Number),
      providerLatencyMs: 123,
      sdkAttempts: 2,
      sdkRetryDelayMs: 50,
      requestId: 'request-123',
    });
    expect(result.diagnostics!.durationMs).toBeGreaterThanOrEqual(0);
  });
  it('失败仍保留 SDK 诊断且不泄漏异常正文', async () => {
    const { adapter, commands } = createAdapter(() => {
      throw Object.assign(namedError('ThrottlingException'), {
        $metadata: { requestId: 'failed-123', attempts: 1, totalRetryDelay: 0 },
      });
    });
    const error = await expectLlmError(adapter.generate(TEXT_REQUEST), 'rate_limited', true);
    expect(error.diagnostics).toEqual({
      durationMs: expect.any(Number),
      requestId: 'failed-123',
      sdkAttempts: 1,
      sdkRetryDelayMs: 0,
    });
    expect(JSON.stringify(error)).not.toContain('provider detail');
    expect(commands).toHaveLength(1);
  });
  it.each([undefined, { requestId: 'private body\n', attempts: -1, totalRetryDelay: NaN }])(
    '缺失或非法元数据保持未知',
    async (metadata) => {
      const { adapter } = createAdapter(() => ({
        ...response,
        metrics: { latencyMs: Infinity },
        $metadata: metadata,
      }));
      expect((await adapter.generate(TEXT_REQUEST)).diagnostics).toEqual({
        durationMs: expect.any(Number),
      });
    },
  );
  it('无效响应保留发送诊断', async () => {
    const { adapter } = createAdapter(() => ({
      $metadata: { requestId: 'invalid-123' },
      metrics: { latencyMs: 0 },
    }));
    const error = await expectLlmError(adapter.generate(TEXT_REQUEST), 'invalid_response');
    expect(error.diagnostics).toMatchObject({ requestId: 'invalid-123', providerLatencyMs: 0 });
  });
  it('实际 SDK 客户端显式关闭隐式重试', async () => {
    let attempts: number | undefined;
    const spy = vi.spyOn(BedrockRuntimeClient.prototype, 'send').mockImplementation(async function (
      this: BedrockRuntimeClient,
    ) {
      attempts = await this.config.maxAttempts();
      return response;
    });
    try {
      const adapter = createBedrockAdapter({
        region: 'us-west-2',
        model: 'us.openai.gpt-6-sol',
        timeoutMs: 1000,
      });
      await adapter.generate(TEXT_REQUEST);
      expect(attempts).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
