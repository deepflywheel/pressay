import { LlmError, type LlmRequest } from '@deepflywheel/llm';
import { describe, expect, it, vi } from 'vitest';
import { executeCommandPriorityRace } from '../../src/modules/writing/command-race.js';
import {
  RewriteInstructionUnclearError,
  RewriteUnavailableError,
} from '../../src/modules/writing/rewrite-engine.js';
import { createFakeLlmRuntime } from '../helpers/llm-runtime-fake.js';

const input = { text: '今天下午三点开会。', instruction: '翻译成英文', vocabulary: [] };
const usage = { inputTokens: 40, outputTokens: 8 };
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
/** After a delay of ms, provide the rewritten result of the path. */
const after = (model: string, ms: number, text = `${model} result`) =>
  createFakeLlmRuntime({
    model,
    respond: async (request: LlmRequest) => {
      await sleep(ms, request.signal);
      return { text, usage };
    },
  });
const rejected = (model: string) =>
  createFakeLlmRuntime({
    model,
    respond: () => {
      throw new LlmError('invalid_request', '供应商拒绝请求参数或模型', false);
    },
  });
const hanging = (model: string) =>
  createFakeLlmRuntime({
    model,
    respond: (request: LlmRequest) =>
      new Promise((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
          once: true,
        });
      }),
  });

describe('指令三路优先级竞速（与口述分段同一逻辑）', () => {
  it('优先等待内最高优先级到达即采纳，即使低优先级更早完成', async () => {
    const result = await executeCommandPriorityRace(
      input,
      [after('terra', 40), after('sonnet', 5), after('qwen', 1)],
      { priorityWaitMs: 500, hardTimeoutMs: 2_000 },
    );

    expect(result.text).toBe('terra result');
    expect(result.llmUsage).toEqual({ model: 'terra', ...usage });
    // Two routes settled according to their respective actual usage amounts, completed earlier than the winning party.
    expect(result.raceUsage).toEqual([
      { model: 'sonnet', ...usage },
      { model: 'qwen', ...usage },
    ]);
  });

  it('优先等待到期后取已有最高优先级结果，在途的一路按胜方用量估算', async ({ onTestFinished }) => {
    // Node's native AbortSignal.timeout runs outside Vitest's virtual clock.
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), ms);
      return controller.signal;
    });
    onTestFinished(() => {
      timeout.mockRestore();
      vi.useRealTimers();
    });
    const terra = hanging('terra');
    const pending = executeCommandPriorityRace(
      input,
      [terra, after('sonnet', 5), after('qwen', 1)],
      { priorityWaitMs: 30, hardTimeoutMs: 2_000 },
    );
    await vi.advanceTimersByTimeAsync(29);
    expect(terra.requests[0]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;

    expect(result.text).toBe('sonnet result');
    expect(result.raceUsage).toEqual([
      { model: 'terra', ...usage, estimatedCallCount: 1 },
      { model: 'qwen', ...usage },
    ]);
    expect(terra.requests[0]?.signal?.aborted).toBe(true);
  });

  it('更高优先级全部失败时提前采纳当前最佳结果', async () => {
    const started = Date.now();
    const result = await executeCommandPriorityRace(
      input,
      [rejected('terra'), after('sonnet', 5), after('qwen', 1)],
      { priorityWaitMs: 5_000, hardTimeoutMs: 10_000 },
    );

    expect(result.text).toBe('sonnet result');
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(result.raceUsage).toEqual([{ model: 'terra' }, { model: 'qwen', ...usage }]);
  });

  it('全部失败时指令不明确优先于服务不可用；硬上限到期即失败', async () => {
    const unclear = createFakeLlmRuntime({
      model: 'qwen',
      respond: () => ({ text: '__PRESSAY_EDIT_UNCLEAR__' }),
    });

    await expect(
      executeCommandPriorityRace(input, [rejected('terra'), rejected('sonnet'), unclear], {
        hardTimeoutMs: 2_000,
      }),
    ).rejects.toBeInstanceOf(RewriteInstructionUnclearError);
    await expect(
      executeCommandPriorityRace(input, [rejected('terra'), rejected('sonnet'), rejected('qwen')], {
        hardTimeoutMs: 2_000,
      }),
    ).rejects.toBeInstanceOf(RewriteUnavailableError);
    await expect(
      executeCommandPriorityRace(input, [hanging('terra'), hanging('sonnet'), hanging('qwen')], {
        priorityWaitMs: 10,
        hardTimeoutMs: 50,
      }),
    ).rejects.toBeInstanceOf(RewriteUnavailableError);
  });

  it('硬上限到期时即使某路已判定指令不明确也按服务不可用', async () => {
    const unclear = createFakeLlmRuntime({
      model: 'terra',
      respond: () => ({ text: '__PRESSAY_EDIT_UNCLEAR__' }),
    });

    await expect(
      executeCommandPriorityRace(input, [unclear, hanging('sonnet'), hanging('qwen')], {
        priorityWaitMs: 10,
        hardTimeoutMs: 50,
      }),
    ).rejects.toBeInstanceOf(RewriteUnavailableError);
  });
});
