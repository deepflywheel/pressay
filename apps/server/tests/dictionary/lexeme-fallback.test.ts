import { LlmError, type LlmRequest } from '@deepflywheel/llm';
import { describe, expect, it, vi } from 'vitest';
import {
  extractLexemes,
  LexemeUnavailableError,
} from '../../src/modules/dictionary/lexeme-engine.js';
import { getFullRefineRuntimes } from '../../src/integrations/llm/refine-provider.js';
import { createFakeLlmRuntime } from '../helpers/llm-runtime-fake.js';

/**
 * Dictionary learning tries every configured text model in priority order and stops at the first usable answer.
 * See the dictionary feature document, "Judgment and Indexing".
 */

const observation = {
  insertedText: '我们用 cloud code 写代码',
  before: { fullFieldContent: '我们用 cloud code 写代码' },
  after: { fullFieldContent: '我们用 Claude Code 写代码' },
};
const LEARNED = '[{"kind":"name","word":"Claude Code","heardAs":"cloud code"}]';
const usage = { inputTokens: 40, outputTokens: 8 };

const answering = (model: string, text: string) =>
  createFakeLlmRuntime({ model, respond: () => ({ text, usage }) });
const failing = (model: string, error = new LlmError('unavailable', '上游 503', true)) =>
  createFakeLlmRuntime({
    model,
    respond: () => {
      throw error;
    },
  });
/** Never returns on its own; only ends when its signal aborts. */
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

describe('写后学词按编号依次回退', () => {
  it('首路给出合格结论时只调用一路', async () => {
    const first = answering('terra', LEARNED);
    const second = answering('sonnet', LEARNED);
    const onUsage = vi.fn();

    await expect(extractLexemes({ ...observation, onUsage }, [first, second])).resolves.toEqual([
      { word: 'Claude Code', heardAs: 'cloud code' },
    ]);
    expect(second.requests).toHaveLength(0);
    expect(onUsage.mock.calls).toEqual([[usage, 'terra']]);
  });

  it('首路失败后，后备模型收到相同的写入文字、前后快照和应用名，均不含应用标识符', async () => {
    const first = failing('terra');
    const backup = answering('qwen', '[]');
    const application = { name: 'Example Notes', identifier: 'com.example.private-window' };
    const input = {
      ...observation,
      application,
      before: { fullFieldContent: '前文：' + observation.before.fullFieldContent },
      after: { fullFieldContent: '新前文：' + observation.after.fullFieldContent },
    };
    await extractLexemes(input, [first, backup]);
    for (const runtime of [first, backup]) {
      expect(runtime.requests).toHaveLength(1);
      const request = JSON.stringify(runtime.requests[0]);
      for (const value of [
        input.insertedText,
        input.before.fullFieldContent,
        input.after.fullFieldContent,
        application.name,
      ]) {
        expect(request).toContain(value);
      }
      expect(request).not.toContain(application.identifier);
    }
  });

  it('合规的空数组算成功，不再调用后续模型', async () => {
    const second = answering('sonnet', LEARNED);

    await expect(extractLexemes(observation, [answering('terra', '[]'), second])).resolves.toEqual(
      [],
    );
    expect(second.requests).toHaveLength(0);
  });

  it('[dictionary.falls-back-in-priority-order] 生产同类配置：两路 Bedrock 均失败时百炼独立完成，每路调用各自结算', async () => {
    const terra = failing('us.openai.gpt-6.1-terra');
    const sonnet = failing(
      'us.anthropic.claude-sonnet-5-5',
      new LlmError('rate_limited', '限流', true),
    );
    const qwen = answering('qwen3.8-flash', LEARNED);
    const onUsage = vi.fn();

    await expect(
      extractLexemes({ ...observation, onUsage }, [terra, sonnet, qwen]),
    ).resolves.toEqual([{ word: 'Claude Code', heardAs: 'cloud code' }]);
    expect(onUsage.mock.calls).toEqual([
      [{}, 'us.openai.gpt-6.1-terra'],
      [{}, 'us.anthropic.claude-sonnet-5-5'],
      [usage, 'qwen3.8-flash'],
    ]);
  });

  it('身份或参数类失败同样换下一路——下一路是独立的供应商配置', async () => {
    const terra = failing('terra', new LlmError('unauthorized', '凭据失效', false));

    await expect(
      extractLexemes(observation, [terra, answering('qwen', LEARNED)]),
    ).resolves.toHaveLength(1);
  });

  it('输出读不出数组时换下一路', async () => {
    const qwen = answering('qwen', LEARNED);

    await expect(
      extractLexemes(observation, [answering('terra', '这次没有可收的词。'), qwen]),
    ).resolves.toHaveLength(1);
    expect(qwen.requests).toHaveLength(1);
  });

  it('给出候选但全部未通过不变式时换下一路；保留任一条即算成功', async () => {
    const fabricated = '[{"kind":"name","word":"Claude Desktop","heardAs":"cloud code"}]';
    const qwen = answering('qwen', LEARNED);

    await expect(
      extractLexemes(observation, [answering('terra', fabricated), qwen]),
    ).resolves.toEqual([{ word: 'Claude Code', heardAs: 'cloud code' }]);
    expect(qwen.requests).toHaveLength(1);

    const partial = `[{"kind":"name","word":"Claude Desktop","heardAs":"cloud code"},${LEARNED.slice(1)}`;
    const untouched = answering('qwen', LEARNED);

    await expect(
      extractLexemes(observation, [answering('terra', partial), untouched]),
    ).resolves.toHaveLength(1);
    expect(untouched.requests).toHaveLength(0);
  });

  it('挂起的一路只占剩余时限的均分份额，后续模型仍有时间完成', async () => {
    const stuck = hanging('terra');
    const qwen = answering('qwen', LEARNED);

    await expect(
      extractLexemes(observation, [stuck, qwen], { budgetMs: 60 }),
    ).resolves.toHaveLength(1);
    expect(stuck.requests[0]?.signal?.aborted).toBe(true);
  });

  it('[dictionary.all-failed-maps-to-unavailable] 全部为上游失败时按现有失败路径报不可用', async () => {
    const onUsage = vi.fn();

    await expect(
      extractLexemes({ ...observation, onUsage }, [
        failing('terra'),
        failing('sonnet'),
        failing('qwen'),
      ]),
    ).rejects.toBeInstanceOf(LexemeUnavailableError);
    expect(onUsage.mock.calls.map((call) => call[1])).toEqual(['terra', 'sonnet', 'qwen']);
    await expect(
      extractLexemes(observation, [hanging('terra')], { budgetMs: 20 }),
    ).rejects.toBeInstanceOf(LexemeUnavailableError);
    await expect(extractLexemes(observation, [])).rejects.toBeInstanceOf(LexemeUnavailableError);
  });

  it('全部用尽且有模型给过不合格答复时，与单模型答复不合格一样返回空数组', async () => {
    await expect(
      extractLexemes(observation, [failing('terra'), answering('qwen', '无法判断')]),
    ).resolves.toEqual([]);
  });

  it('只有一路时保持单模型行为', async () => {
    await expect(extractLexemes(observation, [answering('terra', LEARNED)])).resolves.toHaveLength(
      1,
    );
    await expect(extractLexemes(observation, [answering('terra', '无法判断')])).resolves.toEqual(
      [],
    );
    await expect(extractLexemes(observation, [failing('terra')])).rejects.toBeInstanceOf(
      LexemeUnavailableError,
    );
  });

  it('调用方中止按中止返回，不换下一路', async () => {
    const caller = new AbortController();
    const qwen = answering('qwen', LEARNED);
    const pending = extractLexemes({ ...observation, signal: caller.signal }, [
      hanging('terra'),
      qwen,
    ]);
    caller.abort(new Error('调用方中止'));

    await expect(pending).rejects.toThrow('调用方中止');
    expect(qwen.requests).toHaveLength(0);
  });

  it('非上游错误是缺陷而不是故障，不映射为不可用', async () => {
    const broken = createFakeLlmRuntime({
      model: 'terra',
      respond: () => {
        throw new TypeError('bug');
      },
    });

    await expect(extractLexemes(observation, [broken])).rejects.toBeInstanceOf(TypeError);
  });
});

describe('写后学词复用已配置的文本模型列表', () => {
  it('编号配置几路就纳入几路，按编号升序', () => {
    const env = {
      NODE_ENV: 'test',
      PRESSAY_LLM_1_PROVIDER: 'openai-compatible',
      PRESSAY_LLM_1_MODEL: 'first-model',
      PRESSAY_LLM_1_BASE_URL: 'https://first.example.com/v1',
      PRESSAY_LLM_2_PROVIDER: 'openai-compatible',
      PRESSAY_LLM_2_MODEL: 'second-model',
      PRESSAY_LLM_2_BASE_URL: 'https://second.example.com/v1',
    };

    expect(getFullRefineRuntimes(env).map((runtime) => runtime.identity.model)).toEqual([
      'first-model',
      'second-model',
    ]);
  });
});
