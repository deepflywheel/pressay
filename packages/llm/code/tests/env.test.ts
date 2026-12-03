import { describe, expect, it, vi } from 'vitest';

import { getLlmFromEnv } from '../src/env.js';
import { LlmError } from '../src/contract.js';

const BAILIAN_ENV = {
  DF_LLM_PROVIDER: 'bailian',
  DF_LLM_MODEL: 'qwen-plus',
  DF_LLM_API_KEY: 'sk-test-key',
};

function expectInvalidConfig(env: Record<string, string | undefined>, profile?: string): LlmError {
  try {
    getLlmFromEnv({ env, ...(profile !== undefined ? { profile } : {}) });
  } catch (error) {
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).code).toBe('invalid_config');
    return error as LlmError;
  }
  throw new Error('应当抛出 invalid_config');
}

describe('getLlmFromEnv', () => {
  it.each([
    ['http://127.0.0.1:11434/v1', 'local-model', undefined, 'max_tokens'],
    ['https://api.deepseek.com', 'deepseek-flash', 'test-endpoint-key', 'max_tokens'],
    [
      'https://bedrock-runtime.us-west-2.amazonaws.com/openai/v1',
      'us.openai.gpt-6.1-terra',
      'test-bedrock-key',
      'max_completion_tokens',
    ],
  ])(
    'uses the configured Chat Completions endpoint %s and only its own credential',
    async (baseUrl, model, key, tokenField) => {
      vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'Authorization: Bearer unrelated\nX-Private: ignored');
      const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({
          choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
        }),
      );
      try {
        const runtime = getLlmFromEnv({
          env: {
            DF_LLM_PROVIDER: 'openai-compatible',
            DF_LLM_MODEL: model,
            DF_LLM_BASE_URL: baseUrl,
            DF_LLM_API_KEY: key,
          },
        });
        const result = await runtime.generate({
          messages: [{ role: 'user', content: 'Return OK.' }],
          maxOutputTokens: 16,
        });
        expect(result.text).toBe('OK');
        const [url, request] = mockFetch.mock.calls[0]!;
        expect(String(url)).toBe(`${baseUrl}/chat/completions`);
        expect(new Headers(request?.headers).get('Authorization')).toBe(
          key ? `Bearer ${key}` : null,
        );
        expect(new Headers(request?.headers).has('X-Private')).toBe(false);
        expect(JSON.parse(String(request?.body))).toMatchObject({ model, [tokenField]: 16 });
      } finally {
        mockFetch.mockRestore();
        vi.unstubAllEnvs();
      }
    },
  );

  it('推理覆盖拒绝非法档位、未知模型、不能关闭的 GPT-6.1 与百炼', () => {
    const env = {
      DF_LLM_PROVIDER: 'bedrock',
      DF_LLM_MODEL: 'us.openai.gpt-6.1-sol',
      DF_LLM_REGION: 'us-west-2',
    };
    expectInvalidConfig({ ...env, DF_LLM_REASONING_EFFORT: 'none' });
    expectInvalidConfig({ ...env, DF_LLM_REASONING_EFFORT: 'typo' });
    expectInvalidConfig({ ...env, DF_LLM_MODEL: 'unknown', DF_LLM_REASONING_EFFORT: 'low' });
    expectInvalidConfig({ ...BAILIAN_ENV, DF_LLM_REASONING_EFFORT: 'none' });
  });

  it('推理覆盖参与缓存指纹并遵循 profile 覆盖', () => {
    const env = {
      DF_LLM_PROVIDER: 'bedrock',
      DF_LLM_MODEL: 'us.openai.gpt-6-sol',
      DF_LLM_REGION: 'us-west-2',
    };
    const original = getLlmFromEnv({ env });
    const low = getLlmFromEnv({ env: { ...env, DF_LLM_REASONING_EFFORT: 'low' } });
    expect(low).not.toBe(original);
    const profileEnv = {
      ...env,
      DF_LLM_MODEL: 'us.openai.gpt-6.1-sol',
      DF_LLM_REASONING_EFFORT: 'none',
      DF_LLM_NOTE_REASONING_EFFORT: 'low',
    };
    expect(getLlmFromEnv({ env: profileEnv, profile: 'note' }).identity.model).toBe(
      'us.openai.gpt-6.1-sol',
    );
    expectInvalidConfig(profileEnv);
  });

  it('应用推理配置按 profile 覆盖并参与缓存，身份仍为底层模型', () => {
    const env = {
      DF_LLM_PROVIDER: 'bedrock',
      DF_LLM_MODEL: 'us.openai.gpt-6.1-terra',
      DF_LLM_REGION: 'us-west-2',
    };
    const arn = 'arn:aws:bedrock:us-west-2:123456789012:application-inference-profile/testprofile1';
    const original = getLlmFromEnv({ env });
    const configured = getLlmFromEnv({ env: { ...env, DF_LLM_INFERENCE_PROFILE_ARN: arn } });
    expect(configured).not.toBe(original);
    expect(configured.identity.model).toBe(env.DF_LLM_MODEL);
    expect(getLlmFromEnv({ env: { ...env, DF_LLM_INFERENCE_PROFILE_ARN: arn } })).toBe(configured);
    const overridden = getLlmFromEnv({
      profile: 'note',
      env: {
        ...env,
        DF_LLM_INFERENCE_PROFILE_ARN: arn.replace('us-west-2', 'us-east-1'),
        DF_LLM_NOTE_INFERENCE_PROFILE_ARN: arn,
      },
    });
    expect(overridden.identity.profile).toBe('note');
    for (const value of [
      'not-an-arn',
      arn.replace('us-west-2', 'us-east-1'),
      arn.replace('application-inference-profile', 'inference-profile'),
    ]) {
      expectInvalidConfig({ ...env, DF_LLM_INFERENCE_PROFILE_ARN: value });
    }
    expectInvalidConfig({ ...BAILIAN_ENV, DF_LLM_INFERENCE_PROFILE_ARN: arn });
  });

  it('缺 DF_LLM_PROVIDER 时抛 invalid_config', () => {
    expectInvalidConfig({});
  });

  it('provider 值非法时抛 invalid_config', () => {
    expectInvalidConfig({ ...BAILIAN_ENV, DF_LLM_PROVIDER: 'openai' });
  });

  it('缺 DF_LLM_MODEL 时抛 invalid_config', () => {
    expectInvalidConfig({ ...BAILIAN_ENV, DF_LLM_MODEL: undefined });
  });

  it('百炼缺 DF_LLM_API_KEY 时抛 invalid_config', () => {
    expectInvalidConfig({ ...BAILIAN_ENV, DF_LLM_API_KEY: undefined });
  });

  it('DF_LLM_TIMEOUT_MS 非正整数时抛 invalid_config', () => {
    expectInvalidConfig({ ...BAILIAN_ENV, DF_LLM_TIMEOUT_MS: 'abc' });
    expectInvalidConfig({ ...BAILIAN_ENV, DF_LLM_TIMEOUT_MS: '-1' });
  });

  it('bedrock 缺 DF_LLM_REGION 时抛 invalid_config', () => {
    expectInvalidConfig({ DF_LLM_PROVIDER: 'bedrock', DF_LLM_MODEL: 'us.amazon.nova-2-lite-v1:0' });
  });

  it('百炼 base URL 不在白名单时抛 invalid_config', () => {
    expectInvalidConfig({ ...BAILIAN_ENV, DF_LLM_BASE_URL: 'https://evil.example.com/v1' });
    expectInvalidConfig({ ...BAILIAN_ENV, DF_LLM_BASE_URL: 'not-a-url' });
  });

  it('百炼白名单接受 DashScope 北京/国际站与 MAAS 地域宿主', () => {
    for (const baseUrl of [
      'https://dashscope.aliyuncs.com/compatible-mode/v1',
      'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      'https://foo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    ]) {
      const runtime = getLlmFromEnv({ env: { ...BAILIAN_ENV, DF_LLM_BASE_URL: baseUrl } });
      expect(runtime.identity.provider).toBe('bailian');
    }
  });

  it('identity 暴露 provider/model/profile 且不含凭据', () => {
    const runtime = getLlmFromEnv({ env: BAILIAN_ENV });
    expect(runtime.identity).toEqual({
      provider: 'bailian',
      model: 'qwen-plus',
      capabilities: {
        search: true,
        vision: true,
        tools: true,
        jsonOutput: true,
        searchWithTools: true,
        searchWithVision: true,
      },
    });
    expect(JSON.stringify(runtime.identity)).not.toContain('sk-test-key');
  });

  it('profile 覆盖块生效且未覆盖的键回落默认块', () => {
    const runtime = getLlmFromEnv({
      env: { ...BAILIAN_ENV, DF_LLM_NOTE_MODEL: 'qwen3.5-plus' },
      profile: 'note',
    });
    expect(runtime.identity).toEqual({
      provider: 'bailian',
      model: 'qwen3.5-plus',
      profile: 'note',
      capabilities: {
        search: true,
        vision: true,
        tools: true,
        jsonOutput: true,
        searchWithTools: true,
        searchWithVision: true,
      },
    });
  });

  it('不同 profile 可以指向不同 provider', () => {
    const runtime = getLlmFromEnv({
      env: {
        ...BAILIAN_ENV,
        DF_LLM_HEAVY_PROVIDER: 'bedrock',
        DF_LLM_HEAVY_MODEL: 'us.amazon.nova-2-lite-v1:0',
        DF_LLM_HEAVY_REGION: 'us-west-2',
      },
      profile: 'heavy',
    });
    expect(runtime.identity.provider).toBe('bedrock');
    expect(runtime.identity.model).toBe('us.amazon.nova-2-lite-v1:0');
  });

  it('profile 命名非法时抛 invalid_config', () => {
    expectInvalidConfig(BAILIAN_ENV, 'no-good');
    expectInvalidConfig(BAILIAN_ENV, '1abc');
  });

  it('相同配置返回记忆化 runtime，配置变化后重建', () => {
    const first = getLlmFromEnv({ env: BAILIAN_ENV });
    const second = getLlmFromEnv({ env: { ...BAILIAN_ENV } });
    expect(second).toBe(first);
    const third = getLlmFromEnv({ env: { ...BAILIAN_ENV, DF_LLM_MODEL: 'qwen-max' } });
    expect(third).not.toBe(first);
  });

  it('错误消息不包含 env 中的凭据值', () => {
    const error = expectInvalidConfig({
      DF_LLM_PROVIDER: 'bailian',
      DF_LLM_API_KEY: 'sk-secret-value',
    });
    expect(error.message).not.toContain('sk-secret-value');
  });
});
