// Bedrock backup retry:
// Which failed switching areas, when can switching be done for streaming, what is returned if both areas fail, how time limits are allocated, which model is used for metering.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmError, type LlmRequest, type LlmRuntime, type LlmStreamEvent } from '@deepflywheel/llm';

import { createFakeLlmRuntime } from '../../helpers/llm-runtime-fake.js';

const { logServerEvent } = vi.hoisted(() => ({ logServerEvent: vi.fn() }));
vi.mock('../../../src/platform/logger.js', () => ({ logServerEvent }));

import { captureAlarmMetrics } from '../../helpers/alarm-metrics.js';
import {
  completeRefinePrompt,
  getBoundedRuntime,
  getFullRaceRuntime,
  getRefineRuntime,
} from '../../../src/integrations/llm/refine-provider.js';
import {
  applyRegionFallback,
  LlmFallbackConfigError,
  withRegionFallback,
  type FallbackPlan,
} from '../../../src/integrations/llm/region-fallback.js';

const MODEL = 'us.openai.gpt-6.1-sol';
const REQUEST: LlmRequest = { messages: [{ role: 'user', content: 'hi' }] };

const BEDROCK_ENV = {
  DF_LLM_PROVIDER: 'bedrock',
  DF_LLM_MODEL: MODEL,
  DF_LLM_REGION: 'us-west-2',
  DF_LLM_TIMEOUT_MS: '20000',
  DF_LLM_REASONING_EFFORT: 'low',
};

function plan(fallback: LlmRuntime, budgetMs = 20_000): FallbackPlan {
  return {
    primaryRegion: 'us-west-2',
    fallbackRegion: 'us-east-1',
    budgetMs,
    profile: 'default',
    fallback,
  };
}

function failing(error: unknown, model = MODEL): LlmRuntime & { calls: number } {
  const runtime = createFakeLlmRuntime({
    provider: 'bedrock',
    model,
    respond: () => {
      throw error;
    },
  });
  let calls = 0;
  return {
    identity: runtime.identity,
    get calls() {
      return calls;
    },
    async generate(request) {
      calls += 1;
      return runtime.generate(request);
    },
    stream() {
      calls += 1;
      return streamThenFail([], error).stream(REQUEST);
    },
  };
}

/** Stream that delivers the given event first and then throws an error; generate is not used in streaming test cases. */
function streamThenFail(events: readonly LlmStreamEvent[], error: unknown): LlmRuntime {
  const base = createFakeLlmRuntime({ provider: 'bedrock', model: MODEL });
  return {
    identity: base.identity,
    generate: base.generate.bind(base),
    async *stream() {
      for (const event of events) yield event;
      throw error;
    },
  };
}

async function collect(stream: AsyncIterable<LlmStreamEvent>): Promise<LlmStreamEvent[]> {
  const events: LlmStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function lastFallbackAttrs(): Record<string, unknown> {
  const call = logServerEvent.mock.calls.at(-1);
  expect(call?.[1].eventName).toBe('llm.region.fallback');
  return call?.[1].attrs as Record<string, unknown>;
}

const metrics = captureAlarmMetrics();

beforeEach(() => {
  logServerEvent.mockClear();
});

describe('区域级失败分类', () => {
  it.each([
    ['rate_limited', 'ThrottlingException'],
    ['timeout', 'ModelTimeoutException'],
    ['unavailable', 'ServiceUnavailable / InternalServer / 网络错误'],
  ] as const)('%s（%s）换备区重试一次', async (code, _source) => {
    const primary = failing(new LlmError(code, 'x', true));
    const fallback = createFakeLlmRuntime({
      provider: 'bedrock',
      model: MODEL,
      respond: () => ({ text: 'east' }),
    });
    const result = await withRegionFallback(primary, plan(fallback)).generate(REQUEST);

    expect(result.text).toBe('east');
    expect(primary.calls).toBe(1);
    expect(fallback.requests).toHaveLength(1);
    expect(lastFallbackAttrs()).toMatchObject({
      'llm.outcome': 'fallback_succeeded',
      'llm.served.endpoint': 'us-east-1',
      'llm.primary.endpoint': 'us-west-2',
      'llm.primary.code': code,
    });
    expect(metrics.counts()).toEqual([['LlmRegionFallback', { Outcome: 'succeeded' }]]);
  });

  it.each([
    ['invalid_request', false],
    ['unauthorized', false],
    ['invalid_config', false],
    ['invalid_response', false],
    ['aborted', false],
    // Even if a non-regional code is marked as retryable, switching regions will not improve the situation.
    ['invalid_request', true],
  ] as const)('%s（retryable=%s）不换区、原样抛出', async (code, retryable) => {
    const error = new LlmError(code, 'x', retryable);
    const fallback = createFakeLlmRuntime({ provider: 'bedrock', model: MODEL });

    await expect(withRegionFallback(failing(error), plan(fallback)).generate(REQUEST)).rejects.toBe(
      error,
    );
    expect(fallback.requests).toHaveLength(0);
    expect(logServerEvent).not.toHaveBeenCalled();
    expect(metrics.counts()).toEqual([]);
  });

  it('内容安全拦截是正常结果而非失败，不换区', async () => {
    const primary = createFakeLlmRuntime({
      provider: 'bedrock',
      model: MODEL,
      respond: () => ({ finishReason: 'content_filter' }),
    });
    const fallback = createFakeLlmRuntime({ provider: 'bedrock', model: MODEL });
    const result = await withRegionFallback(primary, plan(fallback)).generate(REQUEST);

    expect(result.finishReason).toBe('content_filter');
    expect(fallback.requests).toHaveLength(0);
  });

  it('非 LlmError 与调用方已中止都不换区', async () => {
    const fallback = createFakeLlmRuntime({ provider: 'bedrock', model: MODEL });
    const bug = new TypeError('bug');

    await expect(withRegionFallback(failing(bug), plan(fallback)).generate(REQUEST)).rejects.toBe(
      bug,
    );
    const controller = new AbortController();
    controller.abort();
    const error = new LlmError('unavailable', 'x', true);

    await expect(
      withRegionFallback(failing(error), plan(fallback)).generate({
        ...REQUEST,
        signal: controller.signal,
      }),
    ).rejects.toBe(error);
    expect(fallback.requests).toHaveLength(0);
  });
});

describe('两区都失败与时限', () => {
  it('备区也失败时还原主区失败语义，并记下备区失败码', async () => {
    const primaryError = new LlmError('unavailable', 'west', true);
    const fallback = failing(new LlmError('rate_limited', 'east', true));

    await expect(
      withRegionFallback(failing(primaryError), plan(fallback)).generate(REQUEST),
    ).rejects.toBe(primaryError);
    expect(fallback.calls).toBe(1);
    expect(lastFallbackAttrs()).toMatchObject({
      'llm.outcome': 'fallback_failed',
      'llm.served.endpoint': 'none',
      'llm.primary.code': 'unavailable',
      'llm.fallback.code': 'rate_limited',
    });
    expect(metrics.counts()).toEqual([['LlmRegionFallback', { Outcome: 'failed' }]]);
  });

  it('主区耗掉过半时限后不再换区', async () => {
    vi.useFakeTimers();
    try {
      const primaryError = new LlmError('timeout', 'west', true);
      const primary: LlmRuntime = {
        ...failing(primaryError),
        async generate() {
          vi.advanceTimersByTime(10_001);
          throw primaryError;
        },
      };
      const fallback = createFakeLlmRuntime({ provider: 'bedrock', model: MODEL });

      await expect(withRegionFallback(primary, plan(fallback)).generate(REQUEST)).rejects.toBe(
        primaryError,
      );
      expect(fallback.requests).toHaveLength(0);
      expect(lastFallbackAttrs()).toMatchObject({ 'llm.outcome': 'fallback_skipped_budget' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('备区只拿剩余时限：时限到点即中止并还原主区失败', async () => {
    vi.useFakeTimers();
    try {
      const primaryError = new LlmError('unavailable', 'west', true);
      let fallbackSignal: AbortSignal | undefined;
      const fallback: LlmRuntime = {
        ...failing(primaryError),
        generate(request) {
          fallbackSignal = request.signal;
          return new Promise((_, reject) => {
            request.signal?.addEventListener('abort', () =>
              reject(new LlmError('aborted', 'deadline', false)),
            );
          });
        },
      };
      const pending = withRegionFallback(failing(primaryError), plan(fallback, 1_000)).generate(
        REQUEST,
      );
      const settled = expect(pending).rejects.toBe(primaryError);
      await vi.advanceTimersByTimeAsync(999);

      expect(fallbackSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await settled;

      expect(fallbackSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('备区进行中调用方中止，返回中止而不是主区失败', async () => {
    const primaryError = new LlmError('unavailable', 'west', true);
    const controller = new AbortController();
    const aborted = new LlmError('aborted', 'caller', false);
    const fallback: LlmRuntime = {
      ...failing(primaryError),
      async generate() {
        controller.abort();
        throw aborted;
      },
    };

    await expect(
      withRegionFallback(failing(primaryError), plan(fallback)).generate({
        ...REQUEST,
        signal: controller.signal,
      }),
    ).rejects.toBe(aborted);
  });
});

describe('流式', () => {
  const finish: LlmStreamEvent = {
    type: 'finish',
    finishReason: 'stop',
    citations: [],
    searched: false,
  };

  it('首个事件前失败可换区，只交出备区内容', async () => {
    const primary = streamThenFail([], new LlmError('unavailable', 'west', true));
    const fallback = createFakeLlmRuntime({
      provider: 'bedrock',
      model: MODEL,
      respond: () => ({ text: 'east' }),
    });
    const events = await collect(withRegionFallback(primary, plan(fallback)).stream(REQUEST));

    expect(events.filter((event) => event.type === 'text_delta')).toEqual([
      { type: 'text_delta', text: 'east' },
    ]);
    expect(events.at(-1)?.type).toBe('finish');
    expect(lastFallbackAttrs()).toMatchObject({
      'llm.mode': 'stream',
      'llm.outcome': 'fallback_succeeded',
    });
  });

  it('已交出内容后失败不换区，原样抛出，避免重复输出', async () => {
    const error = new LlmError('unavailable', 'west', true);
    const primary = streamThenFail([{ type: 'text_delta', text: 'west' }], error);
    const fallback = createFakeLlmRuntime({
      provider: 'bedrock',
      model: MODEL,
      respond: () => ({ text: 'east' }),
    });
    const seen: LlmStreamEvent[] = [];

    await expect(
      (async () => {
        for await (const event of withRegionFallback(primary, plan(fallback)).stream(REQUEST))
          seen.push(event);
      })(),
    ).rejects.toBe(error);
    expect(seen).toEqual([{ type: 'text_delta', text: 'west' }]);
    expect(fallback.requests).toHaveLength(0);
    expect(logServerEvent).not.toHaveBeenCalled();
  });

  it('备区开始输出后再失败，按备区失败原样抛出', async () => {
    const primaryError = new LlmError('unavailable', 'west', true);
    const fallbackError = new LlmError('unavailable', 'east', true);
    const primary = streamThenFail([], primaryError);
    const fallback = streamThenFail([{ type: 'text_delta', text: 'east' }], fallbackError);

    await expect(collect(withRegionFallback(primary, plan(fallback)).stream(REQUEST))).rejects.toBe(
      fallbackError,
    );
  });

  it('两区都在首个事件前失败，还原主区失败', async () => {
    const primaryError = new LlmError('rate_limited', 'west', true);
    const primary = streamThenFail([], primaryError);
    const fallback = streamThenFail([], new LlmError('unavailable', 'east', true));

    await expect(collect(withRegionFallback(primary, plan(fallback)).stream(REQUEST))).rejects.toBe(
      primaryError,
    );
    expect(lastFallbackAttrs()).toMatchObject({
      'llm.outcome': 'fallback_failed',
      'llm.fallback.code': 'unavailable',
    });
  });

  it('主区正常结束不触发换区', async () => {
    const primary = createFakeLlmRuntime({
      provider: 'bedrock',
      model: MODEL,
      respond: () => ({ text: 'west' }),
    });
    const fallback = createFakeLlmRuntime({ provider: 'bedrock', model: MODEL });
    const events = await collect(withRegionFallback(primary, plan(fallback)).stream(REQUEST));

    expect(events).toContainEqual({ type: 'text_delta', text: 'west' });
    expect(events).toContainEqual(finish);
    expect(fallback.requests).toHaveLength(0);
  });
});

describe('计量', () => {
  it('备区成功的用量按同一模型上报，成本口径不变', async () => {
    const primary = failing(new LlmError('unavailable', 'west', true));
    const usage = { inputTokens: 10, outputTokens: 5 };
    const fallback = createFakeLlmRuntime({
      provider: 'bedrock',
      model: MODEL,
      respond: () => ({ text: 'east', usage }),
    });
    const onUsage = vi.fn();
    const text = await completeRefinePrompt(
      {
        messages: [
          { role: 'system', content: '' },
          { role: 'user', content: '' },
        ],
        onUsage,
      },
      withRegionFallback(primary, plan(fallback)),
    );

    expect(text).toBe('east');
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(usage, MODEL);
  });
});

describe('env 组装', () => {
  it('未配置备区时三个入口原样返回共享包 runtime', () => {
    const env = { ...BEDROCK_ENV, DF_LLM_FULL_RACE_MODEL: 'us.xai.grok-4.7' };
    const runtime = getRefineRuntime(env);

    expect(runtime).toBe(getRefineRuntime(env));
    expect(applyRegionFallback(runtime!, env)).toBe(runtime);
    expect(getBoundedRuntime(env)?.identity.model).toBe(MODEL);
    expect(getFullRaceRuntime(env)?.identity.model).toBe('us.xai.grok-4.7');
  });

  it('配置备区后三个入口都包装，身份不变且同一配置复用同一包装', () => {
    const env = {
      ...BEDROCK_ENV,
      PRESSAY_LLM_FALLBACK_REGION: 'us-east-1',
      DF_LLM_FULL_RACE_MODEL: 'us.xai.grok-4.7',
      DF_LLM_FULL_RACE_TIMEOUT_MS: '15000',
    };
    const runtime = getRefineRuntime(env);

    expect(runtime?.identity).toMatchObject({ provider: 'bedrock', model: MODEL });
    expect(getRefineRuntime(env)).toBe(runtime);
    expect(getBoundedRuntime(env)?.identity.model).toBe(MODEL);
    expect(getFullRaceRuntime(env)?.identity.model).toBe('us.xai.grok-4.7');
  });

  it('备区配置错误一律抛出，不伪装成未启用', () => {
    expect(() =>
      getRefineRuntime({ ...BEDROCK_ENV, PRESSAY_LLM_FALLBACK_REGION: 'eu-west-1' }),
    ).toThrow(LlmFallbackConfigError);
    expect(() =>
      getRefineRuntime({ ...BEDROCK_ENV, PRESSAY_LLM_FALLBACK_REGION: 'us-west-2' }),
    ).toThrow(LlmFallbackConfigError);
    const { DF_LLM_TIMEOUT_MS: _omitted, ...noTimeout } = BEDROCK_ENV;

    expect(() =>
      getRefineRuntime({ ...noTimeout, PRESSAY_LLM_FALLBACK_REGION: 'us-east-1' }),
    ).toThrow(LlmFallbackConfigError);
    expect(() =>
      getRefineRuntime({
        DF_LLM_PROVIDER: 'bailian',
        DF_LLM_MODEL: 'qwen-plus',
        DF_LLM_API_KEY: 'k',
        PRESSAY_LLM_FALLBACK_REGION: 'us-east-1',
        DF_LLM_BASE_URL:
          'https://ws-8l2l258lf5qrkzwt.us-east-1.maas.aliyuncs.com/compatible-mode/v1',
      }),
    ).toThrow(LlmFallbackConfigError);
  });

  it.each(['none', ''])('取值 %j 视为未启用（美东接管写 none，Dev 不配置）', (value) => {
    const runtime = getRefineRuntime({
      ...BEDROCK_ENV,
      DF_LLM_REGION: 'us-east-1',
      PRESSAY_LLM_FALLBACK_REGION: value,
    });

    expect(runtime).toBe(getRefineRuntime({ ...BEDROCK_ENV, DF_LLM_REGION: 'us-east-1' }));
  });
});
