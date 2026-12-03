import { LlmError } from '@deepflywheel/llm';
import { describe, expect, it, vi } from 'vitest';
import {
  formatDraftRevision,
  type DraftCallTiming,
} from '../../src/modules/speech-runs/draft-engine.js';
import { captureAlarmMetrics } from '../helpers/alarm-metrics.js';
import { createFakeLlmRuntime } from '../helpers/llm-runtime-fake.js';

const input = {
  baseRevision: 1,
  rawHistory: '我们周三发布',
  formattedSnapshot: '我们周三发布。',
  newRaw: '不对改成周四',
  outputLanguage: 'auto',
  vocabulary: [],
};
const valid = '["replace","周三","周四"]';

it('runs four numbered branches concurrently and prefers the higher-priority qualified result', async () => {
  const lower = createFakeLlmRuntime({ respond: () => ({ text: '["replace","周三","周五"]' }) });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const primary = createFakeLlmRuntime({
    respond: async () => {
      await pending;
      return { text: valid };
    },
  });
  const cancelled = createFakeLlmRuntime({
    respond: (request) =>
      new Promise((_resolve, reject) =>
        request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
          once: true,
        }),
      ),
  });
  const winner = vi.fn();
  const promise = formatDraftRevision(
    { ...input, onFullRaceWinner: winner },
    [primary, cancelled, cancelled, lower],
    null,
    null,
    null,
  );
  try {
    await vi.waitFor(() => {
      expect(lower.requests).toHaveLength(1);
      expect(cancelled.requests).toHaveLength(2);
    });
    expect(winner).not.toHaveBeenCalled();
  } finally {
    release();
  }
  expect((await promise).formattedText).toBe('我们周四发布。');
  expect(winner).toHaveBeenCalledExactlyOnceWith('primary');
  expect(cancelled.requests.every((request) => request.signal?.aborted)).toBe(true);
});

describe('full 双请求竞速', () => {
  it.each([
    { scenario: '单路响应', race: false },
    { scenario: '两路竞速', race: true },
  ])('输出长度只取最终合格原始响应，不含修复前输出或败方（$scenario）', async ({ race }) => {
    let count = 0;
    const raw = ` \n${valid}\n `;
    const primary = createFakeLlmRuntime({
      respond: () => ({ text: ++count === 1 ? 'invalid' : raw }),
    });
    const secondary = createFakeLlmRuntime({
      respond: (request) =>
        new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
            once: true,
          });
        }),
    });
    const result = await formatDraftRevision(input, primary, null, race ? secondary : null);

    expect(primary.requests).toHaveLength(2);
    expect(result.formattedText).toBe('我们周四发布。');
    expect(result.fullOutputChars).toBe(raw.length);
  });
  it('同一 GPT runtime 发出两个独立请求，第二请求可胜出并取消第一请求', async () => {
    let count = 0;
    const model = createFakeLlmRuntime({
      model: 'us.openai.gpt-6-sol',
      respond: () => {
        if (++count === 1) return new Promise(() => {});
        return { text: valid };
      },
    });
    const winner = vi.fn();
    const result = await formatDraftRevision(
      { ...input, onFullRaceWinner: winner },
      model,
      null,
      model,
    );

    expect(result.formattedText).toBe('我们周四发布。');
    expect(result.fullOutputChars).toBe(valid.length);
    expect(model.requests).toHaveLength(2);
    expect(model.requests.map((request) => request.maxOutputTokens)).toEqual([4096, 4096]);
    expect(model.requests[0]?.signal).not.toBe(model.requests[1]?.signal);
    expect(model.requests[0]?.signal?.aborted).toBe(true);
    expect(winner).toHaveBeenCalledExactlyOnceWith('secondary');
  });
  it('同模型并发完成时，拒绝记录仍指向产生非法输出的请求', async () => {
    const calls: DraftCallTiming[] = [];
    const rejections: { callStartMs?: number; attempt: number }[] = [];
    const bad = createFakeLlmRuntime({
      model: 'us.openai.gpt-6-sol',
      respond: () => ({ text: 'invalid' }),
    });
    const good = createFakeLlmRuntime({
      model: 'us.openai.gpt-6-sol',
      respond: () => ({ text: valid }),
    });
    await formatDraftRevision(
      {
        ...input,
        onModelCall: (call) => {
          calls.push(call);
        },
        onPatchRejected: (event) => {
          rejections.push(event);
        },
      },
      bad,
      null,
      good,
    );

    expect(rejections.length).toBeGreaterThan(0);
    expect(rejections[0]?.callStartMs).toBe(calls[0]?.startMs);
    expect(rejections[0]?.callStartMs).not.toBe(calls[1]?.startMs);
  });
  it('先通过校验者返回，取消慢模型，不等待慢请求', async () => {
    const slow = createFakeLlmRuntime({ respond: () => new Promise(() => {}) });
    const fast = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    const result = await formatDraftRevision(input, slow, null, fast);

    expect(result.formattedText).toBe('我们周四发布。');
    expect(slow.requests[0]?.signal?.aborted).toBe(true);
    expect(fast.requests[0]?.messages).toEqual(slow.requests[0]?.messages);
  });
  it('竞速败方取消记为 cancelled，真实调用错误仍为 failed', async () => {
    const calls: DraftCallTiming[] = [];
    const work: Promise<unknown>[] = [];
    const slow = createFakeLlmRuntime({
      respond: (request) =>
        new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
            once: true,
          });
        }),
    });
    const fast = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    const result = await formatDraftRevision(
      {
        ...input,
        onModelCall: (call) => calls.push(call),
        onModelWork: (pending) => work.push(pending),
      },
      slow,
      null,
      fast,
    );
    await Promise.allSettled(work);

    expect(calls.map((call) => call.outcome).sort()).toEqual(['cancelled', 'completed']);
    expect(calls.find((call) => call.outcome === 'cancelled')?.outputChars).toBeNull();
    expect(result.fullOutputChars).toBe(valid.length);
    const broken = createFakeLlmRuntime({
      respond: () => {
        throw new Error('provider unavailable');
      },
    });
    calls.length = 0;
    await formatDraftRevision(
      { ...input, onModelCall: (call) => calls.push(call) },
      broken,
      null,
      fast,
    );

    expect(calls.map((call) => call.outcome).sort()).toEqual(['completed', 'failed']);
  });
  it('竞速取消后的迟到成功响应仍记为 cancelled', async () => {
    const calls: DraftCallTiming[] = [];
    const work: Promise<unknown>[] = [];
    let finishSlow!: (value: { text: string }) => void;
    const slow = createFakeLlmRuntime({
      respond: () =>
        new Promise((resolve) => {
          finishSlow = resolve;
        }),
    });
    const fast = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    await formatDraftRevision(
      {
        ...input,
        onModelCall: (call) => calls.push(call),
        onModelWork: (pending) => work.push(pending),
      },
      slow,
      null,
      fast,
    );
    finishSlow({ text: valid });
    await Promise.allSettled(work);

    expect(calls.map((call) => call.outcome).sort()).toEqual(['cancelled', 'completed']);
  });
  it('供应商超时与其他调用错误分别记录', async () => {
    const calls: DraftCallTiming[] = [];
    const slow = createFakeLlmRuntime({
      respond: () => {
        throw new LlmError('timeout', 'timed out', true);
      },
    });
    const fast = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    await formatDraftRevision(
      { ...input, onModelCall: (call) => calls.push(call) },
      slow,
      null,
      fast,
    );

    expect(calls.map((call) => call.outcome).sort()).toEqual(['completed', 'timeout']);
  });
  it('上层超时信号中止在途调用时记录 timeout', async () => {
    const calls: DraftCallTiming[] = [];
    const slow = createFakeLlmRuntime({
      respond: (request) =>
        new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
            once: true,
          });
        }),
    });

    await expect(
      formatDraftRevision(
        { ...input, signal: AbortSignal.timeout(10), onModelCall: (call) => calls.push(call) },
        slow,
        null,
        null,
      ),
    ).rejects.toThrow();
    expect(calls.map((call) => call.outcome)).toEqual(['timeout']);
  });
  it.each(['length', 'content_filter', 'tool_calls', 'other'] as const)(
    '%s 即使正文可解析也不能胜出',
    async (finishReason) => {
      const bad = createFakeLlmRuntime({ respond: () => ({ text: valid, finishReason }) });
      const good = createFakeLlmRuntime({
        respond: async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return { text: valid };
        },
      });

      expect((await formatDraftRevision(input, bad, null, good)).formattedText).toBe(
        '我们周四发布。',
      );
      expect(bad.requests).toHaveLength(2);
    },
  );
  it.each(['不是 JSON', '["replace","不存在","周四"]'])(
    '快模型输出 %s 被拒绝后继续等有效结果',
    async (text) => {
      const rejected = vi.fn();
      const bad = createFakeLlmRuntime({ respond: () => ({ text }) });
      const good = createFakeLlmRuntime({
        respond: async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return { text: valid };
        },
      });
      const result = await formatDraftRevision(
        { ...input, onPatchRejected: rejected },
        bad,
        null,
        good,
      );

      expect(result.formattedText).toBe('我们周四发布。');
      expect(rejected).toHaveBeenCalledTimes(2);
    },
  );
  it('一方供应商失败不打断另一方；全部失败才拒绝', async () => {
    const failed = createFakeLlmRuntime({
      respond: () => {
        throw new Error('provider unavailable');
      },
    });
    const good = createFakeLlmRuntime({ respond: () => ({ text: valid }) });

    expect((await formatDraftRevision(input, failed, null, good)).formattedText).toBe(
      '我们周四发布。',
    );
    await expect(formatDraftRevision(input, failed, null, failed)).rejects.toThrow(
      'provider unavailable',
    );
  });
  it('外部取消传播到两个分支，迟到响应不能修复或返回', async () => {
    const controller = new AbortController();
    const model = createFakeLlmRuntime({
      respond: async () => {
        controller.abort();
        return { text: valid };
      },
    });

    await expect(
      formatDraftRevision({ ...input, signal: controller.signal }, model, null, model),
    ).rejects.toThrow();
    expect(model.requests.every((request) => request.signal?.aborted)).toBe(true);
  });
  it('有限上下文成功不启动 full 竞速，升级时启动；每次调用用量独立回报', async () => {
    const bounded = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    const primary = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    const secondary = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    await formatDraftRevision({ ...input, tier: 'bounded' }, primary, bounded, secondary);

    expect(primary.requests).toHaveLength(0);
    expect(secondary.requests).toHaveLength(0);
    const calls = vi.fn();
    const work: Promise<unknown>[] = [];
    const escalate = createFakeLlmRuntime({
      respond: () => ({ text: '["need_full_context","回改",""]' }),
    });
    await formatDraftRevision(
      {
        ...input,
        tier: 'bounded',
        onModelCall: calls,
        onModelWork: (pending) => {
          work.push(pending);
        },
      },
      primary,
      escalate,
      secondary,
    );
    await Promise.allSettled(work);

    expect(primary.requests).toHaveLength(1);
    expect(secondary.requests).toHaveLength(1);
    expect(primary.requests[0]?.maxOutputTokens).toBe(4096);
    expect(secondary.requests[0]?.maxOutputTokens).toBe(4096);
    expect(calls).toHaveBeenCalledTimes(3);
  });
});

describe('竞速用量估算', () => {
  it.each([
    { scenario: '主路胜出', secondary: false },
    { scenario: '备用路胜出', secondary: true },
  ])('$scenario时，最终用量排除该路修复前的响应', async ({ secondary }) => {
    let attempt = 0;
    const winner = createFakeLlmRuntime({
      respond: () => ({
        text: ++attempt === 1 ? 'invalid' : valid,
        usage:
          attempt === 1
            ? { inputTokens: 99, outputTokens: 88 }
            : {
                inputTokens: 10,
                outputTokens: 5,
                cacheReadInputTokens: 2,
                cacheWriteInputTokens: 3,
              },
      }),
    });
    const loser = createFakeLlmRuntime({
      model: 'loser',
      respond: (request) =>
        new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
            once: true,
          });
        }),
    });
    const work: Promise<unknown>[] = [];
    const estimate = vi.fn();
    await formatDraftRevision(
      { ...input, onModelWork: (pending) => work.push(pending), onModelUsageEstimate: estimate },
      secondary ? loser : winner,
      null,
      secondary ? winner : loser,
    );
    await Promise.allSettled(work);

    expect(estimate).toHaveBeenCalledExactlyOnceWith('loser', {
      inputTokens: 10,
      outputTokens: 5,
      cacheReadInputTokens: 2,
      cacheWriteInputTokens: 3,
    });
  });
  it('没有胜者或胜者缺失用量不估算', async () => {
    const estimate = vi.fn();
    const work: Promise<unknown>[] = [];
    const failed = createFakeLlmRuntime({
      respond: () => {
        throw new Error('upstream');
      },
    });
    const options = {
      ...input,
      onModelUsageEstimate: estimate,
      onModelWork: (pending: Promise<unknown>) => work.push(pending),
    };

    await expect(formatDraftRevision(options, failed, null, failed)).rejects.toThrow();
    const missing = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    await formatDraftRevision(options, missing, null, failed);
    await Promise.allSettled(work);

    expect(estimate).not.toHaveBeenCalled();
  });
  it('败方修复的每次缺失用量均估算，已有真实用量不复制', async () => {
    let attempt = 0;
    const loser = createFakeLlmRuntime({
      respond: () => {
        if (++attempt === 1) return { text: 'invalid', usage: { inputTokens: 7 } };
        throw new Error('upstream');
      },
    });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const winner = createFakeLlmRuntime({
      respond: async () => {
        await pending;
        return { text: valid, usage: { inputTokens: 10, outputTokens: 5 } };
      },
    });
    const estimate = vi.fn();
    const calls: DraftCallTiming[] = [];
    const work: Promise<unknown>[] = [];
    const result = formatDraftRevision(
      {
        ...input,
        onModelUsageEstimate: estimate,
        onModelCall: (call) => calls.push(call),
        onModelWork: (value) => work.push(value),
      },
      winner,
      null,
      loser,
    );
    await vi.waitFor(() => expect(loser.requests).toHaveLength(2));
    release();
    await result;
    await Promise.allSettled(work);

    expect(estimate).toHaveBeenCalledExactlyOnceWith('fake-model', {
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(calls.filter((call) => call.inputTokens === 7)).toHaveLength(1);
  });
});

describe('竞速告警指标', () => {
  const metrics = captureAlarmMetrics();
  const sorted = () =>
    metrics
      .counts()
      .map((entry) => JSON.stringify(entry))
      .sort();

  it('双方各计自己的结果，被对手取消的调用不计，不竞速时不计', async () => {
    const work: Promise<unknown>[] = [];
    const broken = createFakeLlmRuntime({
      respond: () => {
        throw new Error('provider unavailable');
      },
    });
    const fast = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    await formatDraftRevision(
      { ...input, onModelWork: (pending) => work.push(pending) },
      broken,
      null,
      fast,
    );
    await Promise.allSettled(work);

    expect(sorted()).toEqual([
      JSON.stringify(['LlmRaceCall', { Side: 'primary', Outcome: 'failed' }]),
      JSON.stringify(['LlmRaceCall', { Side: 'race', Outcome: 'completed' }]),
    ]);

    const slow = createFakeLlmRuntime({
      respond: (request) =>
        new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
            once: true,
          });
        }),
    });
    const before = metrics.counts().length;
    work.length = 0;
    await formatDraftRevision(
      { ...input, onModelWork: (pending) => work.push(pending) },
      slow,
      null,
      fast,
    );
    await Promise.allSettled(work);

    expect(metrics.counts().slice(before)).toEqual([
      ['LlmRaceCall', { Side: 'race', Outcome: 'completed' }],
    ]);

    const afterRace = metrics.counts().length;
    await formatDraftRevision(input, fast, null, null);

    expect(metrics.counts()).toHaveLength(afterRace);
  });
});

describe('full 三请求竞速', () => {
  it.each([0, 1, 2])('第 %i 路可独立胜出、两败方取消且只采用合格结果', async (winnerIndex) => {
    const work: Promise<unknown>[] = [];
    const calls: DraftCallTiming[] = [];
    const winner = vi.fn();
    const models = [0, 1, 2].map((index) =>
      createFakeLlmRuntime({
        model: `model-${index}`,
        respond: (request) =>
          index === winnerIndex
            ? { text: valid, usage: { inputTokens: 10, outputTokens: 3 } }
            : new Promise((_resolve, reject) =>
                request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
                  once: true,
                }),
              ),
      }),
    );
    const estimates = vi.fn();
    const result = await formatDraftRevision(
      {
        ...input,
        onFullRaceWinner: winner,
        onModelUsageEstimate: estimates,
        onModelWork: (pending) => work.push(pending),
        onModelCall: (call) => calls.push(call),
      },
      models[0],
      null,
      models[1],
      models[2],
    );
    await Promise.allSettled(work);

    expect(result.formattedText).toBe('我们周四发布。');
    expect(winner).toHaveBeenCalledExactlyOnceWith(
      ['primary', 'secondary', 'tertiary'][winnerIndex],
    );
    expect(calls.filter((call) => call.outcome === 'cancelled')).toHaveLength(2);
    expect(estimates).toHaveBeenCalledTimes(2);
    for (const [index, model] of models.entries()) {
      expect(model.requests).toHaveLength(1);
      expect(model.requests[0]?.messages).toEqual(models[winnerIndex]!.requests[0]?.messages);
      if (index !== winnerIndex)
        expect(estimates).toHaveBeenCalledWith(`model-${index}`, {
          inputTokens: 10,
          outputTokens: 3,
        });
    }
  });

  it('两路请求失败后第三路仍可修复并胜出，失败方用量不被覆盖', async () => {
    const work: Promise<unknown>[] = [];
    const estimate = vi.fn();
    const bad = createFakeLlmRuntime({
      model: 'bad',
      respond: () => {
        throw new Error('unavailable');
      },
    });
    const rejected = createFakeLlmRuntime({
      model: 'rejected',
      respond: () => ({ text: 'invalid', usage: { inputTokens: 20 } }),
    });
    let attempts = 0;
    const third = createFakeLlmRuntime({
      model: 'third',
      respond: async () => {
        await Promise.resolve();
        return {
          text: ++attempts === 1 ? 'invalid' : valid,
          usage: { inputTokens: 10, outputTokens: 3 },
        };
      },
    });
    const result = await formatDraftRevision(
      { ...input, onModelWork: (pending) => work.push(pending), onModelUsageEstimate: estimate },
      bad,
      null,
      rejected,
      third,
    );
    await Promise.allSettled(work);

    expect(result.formattedText).toBe('我们周四发布。');
    expect(third.requests).toHaveLength(2);
    expect(rejected.requests).toHaveLength(2);
    expect(estimate).toHaveBeenCalledExactlyOnceWith('bad', { inputTokens: 10, outputTokens: 3 });
  });

  it('三路机械拒绝各只修复一次，全部失败保持原错误类型', async () => {
    const models = [0, 1, 2].map((index) =>
      createFakeLlmRuntime({ model: `model-${index}`, respond: () => ({ text: 'invalid' }) }),
    );

    await expect(
      formatDraftRevision(input, models[0], null, models[1], models[2]),
    ).rejects.not.toBeInstanceOf(AggregateError);
    expect(models.map((model) => model.requests.length)).toEqual([2, 2, 2]);
  });

  it('共用 15 秒截止并中止三路，不为第三路重置时限', async () => {
    vi.useFakeTimers();
    try {
      const models = [0, 1, 2].map((index) =>
        createFakeLlmRuntime({
          model: `model-${index}`,
          respond: (request) =>
            new Promise((_resolve, reject) =>
              request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
                once: true,
              }),
            ),
        }),
      );
      const timeout = AbortSignal.timeout;
      const controller = new AbortController();
      const timer = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), ms);
        return controller.signal;
      });
      const pending = formatDraftRevision(input, models[0], null, models[1], models[2]);
      const rejected = expect(pending).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(15_000);
      await rejected;

      expect(timer).toHaveBeenCalledExactlyOnceWith(15_000);
      expect(models.every((model) => model.requests[0]?.signal?.aborted)).toBe(true);
      timer.mockRestore();

      expect(AbortSignal.timeout).toBe(timeout);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('bounded 成功不启动完整上下文三路，升级才同时调用三路', async () => {
    const models = [0, 1].map((index) =>
      createFakeLlmRuntime({ model: `model-${index}`, respond: () => ({ text: valid }) }),
    );
    const bounded = createFakeLlmRuntime({ respond: () => ({ text: valid }) });
    await formatDraftRevision({ ...input, tier: 'bounded' }, models[0], bounded, models[1], null);

    expect(models.map((model) => model.requests.length)).toEqual([0, 0]);
    const upgrade = createFakeLlmRuntime({
      respond: () => ({ text: '["need_full_context","修改前文",""]' }),
    });
    const third = createFakeLlmRuntime({ model: 'model-2', respond: () => ({ text: valid }) });
    await formatDraftRevision({ ...input, tier: 'bounded' }, models[0], upgrade, models[1], null);

    expect(models.map((model) => model.requests.length)).toEqual([1, 1]);
    // When configured with Bailian, it first participates in two-way competition in a limited context round (1 time), and after upgrading, it participates in a full context round (a total of 2 times).
    const hanging = createFakeLlmRuntime({
      respond: (request) =>
        new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
            once: true,
          });
        }),
    });
    await formatDraftRevision({ ...input, tier: 'bounded' }, hanging, upgrade, null, third);

    expect(third.requests).toHaveLength(2);
  });
});
