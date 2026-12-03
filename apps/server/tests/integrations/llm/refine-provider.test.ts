// Access Interface: Identity/configuration determination uses DF_LLM_* environment injection.
// Call the LlmRuntime proxy; another full-linkage probe case
// Verify the actual destination of the deployment environment.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmRequest, LlmRuntime } from '@deepflywheel/llm';
import { createFakeLlmRuntime } from '../../helpers/llm-runtime-fake.js';

import {
  assertLlmRegion,
  completeRefinePrompt,
  getBoundedRuntime,
  getFullRaceRuntime,
  getFullBailianRuntime,
  getFullRefineRuntimes,
  getNumberedRefineRuntimes,
  getRefineRuntime,
  getRefineRuntimeIdentity,
  isRefineProviderConfigured,
  LlmRegionViolationError,
  probeRefineProvider,
  RefineNotConfiguredError,
} from '../../../src/integrations/llm/refine-provider.js';

const BAILIAN_ENV = {
  DF_LLM_PROVIDER: 'bailian',
  DF_LLM_MODEL: 'qwen-plus',
  DF_LLM_API_KEY: 'test-key',
  DF_LLM_BASE_URL: 'https://ws-8l2l258lf5qrkzwt.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
};

it('orders sparse numbered branches numerically and uses the first as the default', () => {
  const env = {
    PRESSAY_LLM_10_MODEL: 'ten',
    PRESSAY_LLM_10_PROVIDER: 'openai-compatible',
    PRESSAY_LLM_2_BASE_URL: 'http://127.0.0.1:11434/v1',
    PRESSAY_LLM_2_MODEL: 'two',
    PRESSAY_LLM_10_BASE_URL: 'https://example.test/v1',
    PRESSAY_LLM_2_PROVIDER: 'openai-compatible',
    PRESSAY_LLM_1_PROVIDER: 'bedrock',
    PRESSAY_LLM_1_MODEL: 'us.openai.gpt-6.1-terra',
    PRESSAY_LLM_REGION: 'us-west-2',
    PRESSAY_LLM_100_PROVIDER: 'openai-compatible',
    PRESSAY_LLM_100_MODEL: 'one hundred',
    PRESSAY_LLM_100_BASE_URL: 'https://other.example.test/v1',
  };
  expect(getFullRefineRuntimes(env).map(({ identity }) => identity.model)).toEqual([
    'us.openai.gpt-6.1-terra',
    'two',
    'ten',
    'one hundred',
  ]);
  expect(getRefineRuntime(env)?.identity.model).toBe(env.PRESSAY_LLM_1_MODEL);
  expect(
    getBoundedRuntime({ ...env, PRESSAY_LLM_BOUNDED_MODEL: 'us.openai.gpt-6-sol' })?.identity.model,
  ).toBe('us.openai.gpt-6-sol');
});

it('validates each numbered branch without inheriting an endpoint from another branch', () => {
  expect(() =>
    getNumberedRefineRuntimes({
      PRESSAY_LLM_1_PROVIDER: 'openai-compatible',
      PRESSAY_LLM_1_MODEL: 'first',
      PRESSAY_LLM_1_BASE_URL: 'https://example.test/v1',
      PRESSAY_LLM_4_PROVIDER: 'openai-compatible',
      PRESSAY_LLM_4_MODEL: 'fourth',
    }),
  ).toThrow('Missing PRESSAY_LLM_4_BASE_URL');
});

it('调用失败仍报告实际模型与未知用量，预先取消不发起调用', async () => {
  const onUsage = vi.fn();
  const runtime = createFakeLlmRuntime({
    model: 'bounded-model',
    respond: () => {
      throw new Error('upstream');
    },
  });

  await expect(
    completeRefinePrompt(
      {
        messages: [
          { role: 'system', content: '' },
          { role: 'user', content: '' },
        ],
        onUsage,
      },
      runtime,
    ),
  ).rejects.toThrow('upstream');
  expect(onUsage).toHaveBeenCalledExactlyOnceWith({}, 'bounded-model');
  const controller = new AbortController();
  controller.abort();

  await expect(
    completeRefinePrompt(
      {
        messages: [
          { role: 'system', content: '' },
          { role: 'user', content: '' },
        ],
        onUsage,
        signal: controller.signal,
      },
      runtime,
    ),
  ).rejects.toThrow();
  expect(runtime.requests).toHaveLength(1);
  expect(onUsage).toHaveBeenCalledTimes(1);
});

const BEDROCK_ENV = {
  DF_LLM_PROVIDER: 'bedrock',
  DF_LLM_MODEL: 'us.openai.gpt-6.1-terra',
  DF_LLM_BOUNDED_MODEL: 'us.openai.gpt-6.1-terra',
  DF_LLM_REGION: 'us-west-2',
  DF_LLM_REASONING_EFFORT: 'none',
  DF_LLM_BOUNDED_REASONING_EFFORT: 'none',
};

function fakeRuntime(respond: (request: LlmRequest) => string): {
  runtime: LlmRuntime;
  requests: LlmRequest[];
} {
  const requests: LlmRequest[] = [];
  return {
    requests,
    runtime: createFakeLlmRuntime({
      provider: 'bailian',
      model: 'qwen-plus',
      respond: (request) => {
        requests.push(request);
        return { text: respond(request) };
      },
    }),
  };
}

describe('文本改写供应商', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('竞速覆盖块显式启用，沿用美国地域守卫且错误配置不静默关闭', () => {
    expect(getFullRaceRuntime(BEDROCK_ENV)).toBeNull();
    const env = {
      ...BEDROCK_ENV,
      DF_LLM_FULL_RACE_MODEL: 'us.anthropic.claude-sonnet-5-5',
      DF_LLM_FULL_RACE_REASONING_EFFORT: 'none',
    };

    expect(getFullRaceRuntime(env)?.identity.model).toBe('us.anthropic.claude-sonnet-5-5');
    expect(() => getFullRaceRuntime({ ...env, DF_LLM_FULL_RACE_REGION: 'eu-west-1' })).toThrow(
      LlmRegionViolationError,
    );
    expect(() => getFullRaceRuntime({ ...env, DF_LLM_FULL_RACE_PROVIDER: 'invalid' })).toThrow();
  });

  it('美国通道对全部入口收窄检索能力，并在发送前拒绝不支持的请求', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const runtimes = [
      getRefineRuntime(BAILIAN_ENV),
      getBoundedRuntime(BAILIAN_ENV),
      getFullRaceRuntime({ ...BAILIAN_ENV, DF_LLM_FULL_RACE_MODEL: 'qwen3.8-flash' }),
      getFullBailianRuntime({
        ...BAILIAN_ENV,
        DF_LLM_FULL_RACE_BAILIAN_MODEL: 'qwen3.8-flash',
        DF_LLM_FULL_RACE_BAILIAN_BASE_URL: BAILIAN_ENV.DF_LLM_BASE_URL,
      }),
    ];
    const request: LlmRequest = {
      messages: [{ role: 'user', content: 'test' }],
      search: { mode: 'auto' },
    };
    for (const runtime of runtimes) {
      expect(runtime?.identity.capabilities).toMatchObject({
        search: false,
        searchWithTools: false,
        searchWithVision: false,
      });
      await expect(runtime!.generate(request)).rejects.toMatchObject({ code: 'invalid_request' });
      const stream = runtime!.stream(request)[Symbol.asyncIterator]();
      await expect(stream.next()).rejects.toMatchObject({ code: 'invalid_request' });
      await expect(
        runtime!.ground!({ messages: request.messages, searchMode: 'auto' }),
      ).rejects.toMatchObject({ code: 'invalid_request' });
    }

    expect(fetch).not.toHaveBeenCalled();
    expect(getRefineRuntime(BAILIAN_ENV)).toBe(getRefineRuntime(BAILIAN_ENV));
  });

  it('运行身份完全由 DF_LLM_* env 决定', () => {
    expect(getRefineRuntimeIdentity(BAILIAN_ENV)).toEqual({
      provider: 'bailian',
      model: 'qwen-plus',
    });
    expect(getRefineRuntimeIdentity(BEDROCK_ENV)).toEqual({
      provider: 'bedrock',
      model: 'us.openai.gpt-6.1-terra',
    });
    expect(getBoundedRuntime(BEDROCK_ENV)?.identity).toMatchObject({
      provider: 'bedrock',
      model: 'us.openai.gpt-6.1-terra',
    });
    expect(
      getBoundedRuntime({
        ...BEDROCK_ENV,
        DF_LLM_BOUNDED_MODEL: 'us.openai.gpt-6-luna',
      })?.identity.model,
    ).toBe('us.openai.gpt-6-luna');
  });

  it('未配置 DF_LLM_* 时判定为未配置且不抛错（dev 常态）', () => {
    expect(getRefineRuntime({})).toBeNull();
    expect(isRefineProviderConfigured({})).toBe(false);
    expect(getRefineRuntimeIdentity({})).toBeNull();
    expect(isRefineProviderConfigured(BAILIAN_ENV)).toBe(true);
  });

  it('整理请求默认 temperature 0.2 / 4096 上限，并修剪输出', async () => {
    const { runtime, requests } = fakeRuntime(() => '  整理结果  ');

    await expect(
      completeRefinePrompt(
        {
          messages: [
            { role: 'system', content: '整理口述' },
            { role: 'user', content: '测试文本' },
          ],
        },
        runtime,
      ),
    ).resolves.toBe('整理结果');
    expect(requests[0]).toMatchObject({
      temperature: 0.2,
      maxOutputTokens: 4096,
      messages: [
        { role: 'system', content: '整理口述' },
        { role: 'user', content: '测试文本' },
      ],
    });
  });

  it('探针以零温度验证标记回显，意外内容即失败', async () => {
    const good = fakeRuntime(() => '"PRESSAY_REFINE_MODEL_VERIFIED"');

    await expect(probeRefineProvider(good.runtime)).resolves.toEqual({
      provider: 'bailian',
      model: 'qwen-plus',
    });
    expect(good.requests[0]).toMatchObject({ temperature: 0, maxOutputTokens: 64 });

    const bad = fakeRuntime(() => '我可以帮你整理文本');

    await expect(probeRefineProvider(bad.runtime)).rejects.toThrow(/意外内容/);
  });

  it('未配置时调用与探针抛 RefineNotConfiguredError', async () => {
    await expect(
      completeRefinePrompt(
        {
          messages: [
            { role: 'system', content: 's' },
            { role: 'user', content: 'u' },
          ],
        },
        null,
      ),
    ).rejects.toBeInstanceOf(RefineNotConfiguredError);
    await expect(probeRefineProvider(null)).rejects.toBeInstanceOf(RefineNotConfiguredError);
  });

  it('全链路探针：env 指向的百炼 endpoint 与模型真实进入 HTTP 请求', async () => {
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        expect(String(input)).toBe(
          'https://ws-8l2l258lf5qrkzwt.us-east-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
        );
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer probe-key');
        const body = JSON.parse(String(init?.body)) as {
          model: string;
          temperature: number;
          stream: boolean;
        };
        expect(body).toMatchObject({
          model: 'qwen-plus',
          temperature: 0,
          stream: false,
        });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: 'PRESSAY_REFINE_MODEL_VERIFIED' },
                finish_reason: 'stop',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const runtime = getRefineRuntime({ ...BAILIAN_ENV, DF_LLM_API_KEY: 'probe-key' });

    await expect(probeRefineProvider(runtime)).resolves.toEqual({
      provider: 'bailian',
      model: 'qwen-plus',
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

// All Bailian entrances use the American Space Guard, and missing addresses are not allowed to fall into the Beijing default settings of the shared package.
describe('LLM 地域不变量', () => {
  it.each([
    ['development', 'ws-8l2l258lf5qrkzwt'],
    ['production', 'ws-8wm8wsyap1zsei1j'],
  ])('%s 只接受所属美国空间', (stage, workspace) => {
    const base = `https://${workspace}.us-east-1.maas.aliyuncs.com/compatible-mode/v1`;
    const env = { ...BAILIAN_ENV, NODE_ENV: stage, DF_LLM_BASE_URL: base };

    expect(() => assertLlmRegion(env)).not.toThrow();
    const other =
      workspace === 'ws-8l2l258lf5qrkzwt' ? 'ws-8wm8wsyap1zsei1j' : 'ws-8l2l258lf5qrkzwt';

    expect(() =>
      assertLlmRegion({ ...env, DF_LLM_BASE_URL: base.replace(workspace, other) }),
    ).toThrow(LlmRegionViolationError);
  });

  it.each([
    undefined,
    '',
    'invalid-url',
    'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'https://llm-jrpxqaf0lerrarha.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    'https://ws-voy103xaiji56tlq.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
    'https://evil.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
    'http://ws-8l2l258lf5qrkzwt.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
    `${BAILIAN_ENV.DF_LLM_BASE_URL}?x=1`,
    `${BAILIAN_ENV.DF_LLM_BASE_URL}#x`,
    BAILIAN_ENV.DF_LLM_BASE_URL.replace('https://', 'https://user:pass@'),
    BAILIAN_ENV.DF_LLM_BASE_URL.replace('.com/', '.com:443/'),
  ])('拒绝缺失、非美国、Global 默认空间或携带额外 URL 信息的地址 %s', (base) => {
    expect(() => getRefineRuntime({ ...BAILIAN_ENV, DF_LLM_BASE_URL: base })).toThrow(
      LlmRegionViolationError,
    );
  });

  it.each([
    ['默认', getRefineRuntime, {}],
    [
      '有限上下文',
      getBoundedRuntime,
      { DF_LLM_BOUNDED_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    ],
    [
      '第二条 full',
      getFullRaceRuntime,
      {
        DF_LLM_FULL_RACE_MODEL: 'qwen3.8-flash',
        DF_LLM_FULL_RACE_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      },
    ],
  ] as const)('%s 在构造入口拒绝越界覆盖', (_name, factory, overrides) => {
    expect(() =>
      factory({
        ...BAILIAN_ENV,
        DF_LLM_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        ...overrides,
      }),
    ).toThrow(LlmRegionViolationError);
  });

  it('Bedrock 继续只接受美国地域', () => {
    expect(() => assertLlmRegion({ ...BEDROCK_ENV, DF_LLM_REGION: 'ap-northeast-1' })).toThrow(
      LlmRegionViolationError,
    );
    expect(() => assertLlmRegion(BEDROCK_ENV)).not.toThrow();
  });
});

describe('百炼第三路配置隔离', () => {
  const env = {
    ...BEDROCK_ENV,
    PRESSAY_LLM_FALLBACK_REGION: 'us-east-1',
    DF_LLM_INFERENCE_PROFILE_ARN: 'bedrock-only',
    DF_LLM_API_KEY: 'third-key',
    DF_LLM_FULL_RACE_BAILIAN_MODEL: 'qwen3.8-flash',
    DF_LLM_FULL_RACE_BAILIAN_BASE_URL:
      'https://ws-8l2l258lf5qrkzwt.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
  };
  it('未配置不启用，显式配置错误不得静默关闭', () => {
    expect(getFullBailianRuntime(BEDROCK_ENV)).toBeNull();
    expect(getFullBailianRuntime(env)?.identity.provider).toBe('bailian');
    expect(() =>
      getFullBailianRuntime({ ...env, DF_LLM_FULL_RACE_BAILIAN_BASE_URL: '' }),
    ).toThrow();
    expect(() => getFullBailianRuntime({ ...env, DF_LLM_API_KEY: '' })).toThrow();
    expect(() =>
      getFullBailianRuntime({
        ...env,
        DF_LLM_FULL_RACE_BAILIAN_BASE_URL: 'https://evil.cn-beijing.maas.aliyuncs.com/v1',
      }),
    ).toThrow(LlmRegionViolationError);
    expect(() =>
      getFullBailianRuntime({
        ...env,
        DF_LLM_FULL_RACE_BAILIAN_BASE_URL: 'https://dashscope-intl.aliyuncs.com/v1',
      }),
    ).toThrow(LlmRegionViolationError);
  });
  it('keeps the fixed Bailian provider even when retired settings disagree', () => {
    const runtime = getFullBailianRuntime({
      ...env,
      PRESSAY_LLM_FULL_RACE_BAILIAN_PROVIDER: 'bailian',
      DF_LLM_FULL_RACE_BAILIAN_PROVIDER: 'bedrock',
    });
    expect(runtime?.identity).toMatchObject({ provider: 'bailian', model: 'qwen3.8-flash' });
  });
  it.each([
    ['development', 'ws-8l2l258lf5qrkzwt'],
    ['production', 'ws-8wm8wsyap1zsei1j'],
  ])(
    '%s 的 Bedrock 默认配置不污染百炼，HTTP 使用独立美国空间与凭据且关闭思考',
    async (stage, workspace) => {
      // Use a fresh adapter so it captures the fetch mock for this test.
      const apiKey = `third-http-${stage}`;
      const configured = {
        ...env,
        NODE_ENV: stage,
        DF_LLM_API_KEY: apiKey,
        DF_LLM_FULL_RACE_BAILIAN_BASE_URL: `https://${workspace}.us-east-1.maas.aliyuncs.com/compatible-mode/v1`,
      };
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe(
          `${configured.DF_LLM_FULL_RACE_BAILIAN_BASE_URL}/chat/completions`,
        );
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${apiKey}`);
        expect(JSON.parse(String(init?.body))).toMatchObject({
          model: 'qwen3.8-flash',
          enable_thinking: false,
        });
        return new Response(
          JSON.stringify({
            choices: [
              { message: { content: 'PRESSAY_REFINE_MODEL_VERIFIED' }, finish_reason: 'stop' },
            ],
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      try {
        await expect(probeRefineProvider(getFullBailianRuntime(configured))).resolves.toEqual({
          provider: 'bailian',
          model: 'qwen3.8-flash',
        });
        expect(fetchMock).toHaveBeenCalledOnce();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});
