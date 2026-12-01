import { LlmError, type LlmRequest } from '@deepflywheel/llm';
import { describe, expect, it, vi } from 'vitest';
import { formatDraftRevision } from '../../../src/modules/speech-runs/draft-engine.js';
import {
  extractLexemes,
  LexemeUnavailableError,
} from '../../../src/modules/dictionary/lexeme-engine.js';
import { boundedRaceBranches, raceRuntimes } from '../../../src/integrations/llm/race.js';
import {
  executeRewriteRace,
  RewriteInstructionUnclearError,
  RewriteUnavailableError,
} from '../../../src/modules/writing/rewrite-engine.js';
import { createFakeLlmRuntime } from '../../helpers/llm-runtime-fake.js';

/** Upstream unavailable route: behaves the same as when Bedrock is rejected, immediately failing with LlmError. */
const rejected = (model = 'primary-model') =>
  createFakeLlmRuntime({
    model,
    respond: () => {
      throw new LlmError('invalid_request', '供应商拒绝请求参数或模型', false);
    },
  });
/** Never-return journey: Only ends when canceled. */
const hanging = (model = 'primary-model') =>
  createFakeLlmRuntime({
    model,
    respond: (request: LlmRequest) =>
      new Promise((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => reject(request.signal?.reason), {
          once: true,
        });
      }),
  });
const usage = { inputTokens: 40, outputTokens: 8 };

describe('两路竞速编排', () => {
  it('先成功者胜出并取消在途的一路，自行失败的一路单独列出', async () => {
    const slow = hanging();
    const fast = createFakeLlmRuntime({ model: 'bailian-model' });
    const settled = await raceRuntimes(
      boundedRaceBranches(slow, fast),
      async (runtime, signal) => (await runtime.generate({ messages: [], signal })).text,
    );

    expect(settled).toMatchObject({ winner: 1, cancelled: [0], failed: [] });
    expect(slow.requests[0]?.signal?.aborted).toBe(true);

    const afterFailure = await raceRuntimes(
      boundedRaceBranches(rejected(), fast),
      async (runtime, signal) => {
        // Let the failed path settle down first, then allow the successful path to proceed.
        if (runtime === fast) await new Promise((resolve) => setTimeout(resolve, 5));
        return (await runtime.generate({ messages: [], signal })).text;
      },
    );

    expect(afterFailure).toMatchObject({ winner: 1, cancelled: [], failed: [0] });
  });
  it('全部失败按 pickError 选错，缺省取原有一路的错误；调用方中止按中止返回', async () => {
    const branches = boundedRaceBranches(rejected(), rejected('bailian-model'));
    const run = async (runtime: (typeof branches)[number]['runtime'], signal: AbortSignal) =>
      (await runtime.generate({ messages: [], signal })).text;

    await expect(raceRuntimes(branches, run)).rejects.toBeInstanceOf(LlmError);
    await expect(
      raceRuntimes(branches, run, { pickError: () => new Error('选中的错误') }),
    ).rejects.toThrow('选中的错误');
    const caller = new AbortController();
    const pending = raceRuntimes(boundedRaceBranches(hanging(), hanging('bailian-model')), run, {
      signal: caller.signal,
    });
    caller.abort(new Error('调用方中止'));

    await expect(pending).rejects.toThrow('调用方中止');
    await expect(raceRuntimes([], run)).rejects.toThrow('至少需要一个分支');
  });
  it('未配置百炼时只有原有一路', () => {
    const primary = createFakeLlmRuntime();

    expect(boundedRaceBranches(primary, null)).toEqual([{ runtime: primary, side: 'primary' }]);
  });
});

describe('词汇学习两路竞速', () => {
  const observation = {
    insertedText: '我们用 cloud code 写代码',
    before: { fullFieldContent: '我们用 cloud code 写代码' },
    after: { fullFieldContent: '我们用 Claude Code 写代码' },
  };
  it('原有一路被上游拒绝时由百炼给出判定，两路各结算一条', async () => {
    const bailian = createFakeLlmRuntime({
      model: 'bailian-model',
      respond: () => ({ text: '[{"word":"Claude Code","heardAs":"cloud code"}]', usage }),
    });
    const onUsage = vi.fn();
    const result = await extractLexemes(
      { ...observation, onUsage },
      boundedRaceBranches(rejected(), bailian),
    );

    expect(result).toEqual([{ word: 'Claude Code', heardAs: 'cloud code' }]);
    expect(onUsage.mock.calls).toEqual([
      [usage, 'bailian-model'],
      [{}, 'primary-model'],
    ]);
  });
  it('被取消的一路按胜方用量估算；两路都失败才报不可用', async () => {
    const bailian = createFakeLlmRuntime({
      model: 'bailian-model',
      respond: () => ({ text: '[]', usage }),
    });
    const onUsage = vi.fn();

    expect(
      await extractLexemes({ ...observation, onUsage }, boundedRaceBranches(hanging(), bailian)),
    ).toEqual([]);
    expect(onUsage.mock.calls).toEqual([
      [usage, 'bailian-model'],
      [usage, 'primary-model'],
    ]);
    const failedUsage = vi.fn();

    await expect(
      extractLexemes(
        { ...observation, onUsage: failedUsage },
        boundedRaceBranches(rejected(), rejected('bailian-model')),
      ),
    ).rejects.toBeInstanceOf(LexemeUnavailableError);
    expect(failedUsage.mock.calls.map((call) => call[1])).toEqual([
      'primary-model',
      'bailian-model',
    ]);
    await expect(extractLexemes(observation, [])).rejects.toBeInstanceOf(LexemeUnavailableError);
  });
});

describe('指令改写两路竞速', () => {
  const input = { text: '今天下午三点开会。', instruction: '翻译成英文', vocabulary: [] };
  it('原有一路被上游拒绝时由百炼完成改写，失败的一路结算一条无用量记录', async () => {
    const bailian = createFakeLlmRuntime({
      model: 'bailian-model',
      respond: () => ({ text: 'The meeting is at 3 PM today.', usage }),
    });
    const result = await executeRewriteRace(input, boundedRaceBranches(rejected(), bailian));

    expect(result.text).toBe('The meeting is at 3 PM today.');
    expect(result.llmUsage).toEqual({ model: 'bailian-model', ...usage });
    expect(result.raceUsage).toEqual([{ model: 'primary-model' }]);
  });
  it('被取消的一路按胜方用量估算；单路时不经竞速', async () => {
    const bailian = createFakeLlmRuntime({
      model: 'bailian-model',
      respond: () => ({ text: 'The meeting is at 3 PM today.', usage }),
    });
    const result = await executeRewriteRace(input, boundedRaceBranches(hanging(), bailian));

    expect(result.raceUsage).toEqual([{ model: 'primary-model', ...usage }]);

    const single = await executeRewriteRace(input, boundedRaceBranches(bailian, null));

    expect(single.raceUsage).toBeUndefined();
  });
  it('全部失败时指令不明确优先于服务不可用', async () => {
    const unclear = createFakeLlmRuntime({
      model: 'bailian-model',
      respond: () => ({ text: '__PRESSAY_EDIT_UNCLEAR__' }),
    });

    await expect(
      executeRewriteRace(input, boundedRaceBranches(rejected(), unclear)),
    ).rejects.toBeInstanceOf(RewriteInstructionUnclearError);
    await expect(
      executeRewriteRace(input, boundedRaceBranches(rejected(), rejected('bailian-model'))),
    ).rejects.toBeInstanceOf(RewriteUnavailableError);
  });
});

describe('有限上下文轮两路竞速', () => {
  const input = {
    baseRevision: 1,
    rawHistory: '我们周三发布',
    formattedSnapshot: '我们周三发布。',
    newRaw: '不对改成周四',
    outputLanguage: 'auto',
    vocabulary: [],
    tier: 'bounded' as const,
  };
  const valid = '["replace","周三","周四"]';
  it('原有一路被上游拒绝时百炼的 Patch 生效，不升级到完整上下文轮', async () => {
    const full = createFakeLlmRuntime({ model: 'full-model' });
    const bailian = createFakeLlmRuntime({
      model: 'bailian-model',
      respond: () => ({ text: valid, usage }),
    });
    const result = await formatDraftRevision(input, full, rejected('bounded-model'), null, bailian);

    expect(result.formattedText).toBe('我们周四发布。');
    expect(result.metrics.tier).toBe('bounded');
    expect(full.requests).toHaveLength(0);
    expect(bailian.requests).toHaveLength(1);
  });
  it('被取消的一路按胜方用量估算并纳入结算等待；两路都失败时上抛原有一路的错误', async () => {
    const bailian = createFakeLlmRuntime({
      model: 'bailian-model',
      respond: () => ({ text: valid, usage }),
    });
    const estimate = vi.fn();
    const work = vi.fn();
    await formatDraftRevision(
      { ...input, onModelUsageEstimate: estimate, onModelWork: work },
      createFakeLlmRuntime({ model: 'full-model' }),
      hanging('bounded-model'),
      null,
      bailian,
    );

    expect(estimate).toHaveBeenCalledExactlyOnceWith('bounded-model', usage);
    expect(work).toHaveBeenCalledTimes(2);
    await expect(
      formatDraftRevision(
        input,
        createFakeLlmRuntime({ model: 'full-model' }),
        rejected('bounded-model'),
        null,
        rejected('bailian-model'),
      ),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
});

describe('百炼不可用而原有一路正常：三处仍由原有一路完成', () => {
  const primaryUsage = { inputTokens: 30, outputTokens: 6 };
  it('词汇学习：百炼被拒或挂起都不影响原有一路的判定', async () => {
    const observation = {
      insertedText: '我们用 cloud code 写代码',
      before: { fullFieldContent: '我们用 cloud code 写代码' },
      after: { fullFieldContent: '我们用 Claude Code 写代码' },
    };
    const primary = () =>
      createFakeLlmRuntime({
        model: 'primary-model',
        respond: () => ({
          text: '[{"word":"Claude Code","heardAs":"cloud code"}]',
          usage: primaryUsage,
        }),
      });
    for (const bailian of [rejected('bailian-model'), hanging('bailian-model')]) {
      const onUsage = vi.fn();
      expect(
        await extractLexemes({ ...observation, onUsage }, boundedRaceBranches(primary(), bailian)),
      ).toEqual([{ word: 'Claude Code', heardAs: 'cloud code' }]);
      expect(onUsage.mock.calls[0]).toEqual([primaryUsage, 'primary-model']);
      expect(bailian.requests).toHaveLength(1);
    }
  });
  it('指令改写：百炼被拒或挂起都不影响原有一路的改写', async () => {
    const input = { text: '今天下午三点开会。', instruction: '翻译成英文', vocabulary: [] };
    const primary = () =>
      createFakeLlmRuntime({
        model: 'primary-model',
        respond: () => ({ text: 'The meeting is at 3 PM today.', usage: primaryUsage }),
      });
    const afterReject = await executeRewriteRace(
      input,
      boundedRaceBranches(primary(), rejected('bailian-model')),
    );

    expect(afterReject.llmUsage).toEqual({ model: 'primary-model', ...primaryUsage });
    const stuck = hanging('bailian-model');
    const afterHang = await executeRewriteRace(input, boundedRaceBranches(primary(), stuck));

    expect(afterHang.text).toBe('The meeting is at 3 PM today.');
    expect(afterHang.raceUsage).toEqual([{ model: 'bailian-model', ...primaryUsage }]);
    expect(stuck.requests[0]?.signal?.aborted).toBe(true);
  });
  it('有限上下文轮：百炼被拒或挂起都不影响原有一路的 Patch', async () => {
    const input = {
      baseRevision: 1,
      rawHistory: '我们周三发布',
      formattedSnapshot: '我们周三发布。',
      newRaw: '不对改成周四',
      outputLanguage: 'auto',
      vocabulary: [],
      tier: 'bounded' as const,
    };
    for (const bailian of [rejected('bailian-model'), hanging('bailian-model')]) {
      const bounded = createFakeLlmRuntime({
        model: 'bounded-model',
        respond: () => ({ text: '["replace","周三","周四"]', usage: primaryUsage }),
      });
      const result = await formatDraftRevision(
        input,
        createFakeLlmRuntime({ model: 'full-model' }),
        bounded,
        null,
        bailian,
      );
      expect(result.formattedText).toBe('我们周四发布。');
      expect(result.metrics.tier).toBe('bounded');
    }
  });
});
