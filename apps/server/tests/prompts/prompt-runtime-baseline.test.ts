import { readFileSync } from 'node:fs';
import type { LlmRequest } from '@deepflywheel/llm';
import { describe, expect, it, vi } from 'vitest';

import { buildDictationPrompt } from '../../src/prompts/index.js';
import { formatDraftRevision } from '../../src/modules/speech-runs/draft-engine.js';
import { executeRewrite } from '../../src/modules/writing/rewrite-engine.js';
import * as logger from '../../src/platform/logger.js';
import { createFakeLlmRuntime } from '../helpers/llm-runtime-fake.js';

function promptRequest({ messages, temperature, maxOutputTokens }: LlmRequest) {
  return { messages, temperature, maxOutputTokens };
}

const vocabulary = [{ word: '星澜', heardAs: ['星蓝'] }];

describe('模型调用边界的 Prompt 基线', () => {
  it('scopes punctuation to dictation and defers the right boundary until stop', () => {
    const input = {
      outputLanguage: 'auto',
      vocabulary,
      previous: 'Earlier.',
      raw: 'Hello',
      finalTail: true,
      dictationContext: { input: { before: 'Hi', after: '.' } },
    };
    const system = (overrides: Partial<Parameters<typeof buildDictationPrompt>[0]>) =>
      buildDictationPrompt({ ...input, ...overrides })[0]!.content;
    expect(system({})).toEqual(system({ punctuationStyle: 'smart' }));
    expect(system({})).toContain('日常聊天');
    expect(system({ punctuationStyle: 'full' })).toContain('简短陈述句也加句号');
    const omit = system({ punctuationStyle: 'omitFinalPeriod' });
    expect(omit).toContain('只省略整篇口述末尾的句号');
    expect(omit).toContain('保留与后文断句所需的标点');
    expect(omit).toContain('明确口述的标点优先');
    expect(omit).toContain('input.before');
    expect(omit).toContain('input.after');
    expect(system({ finalTail: false, punctuationStyle: 'full' })).toEqual(
      system({ finalTail: false }),
    );
    expect(system({ outputLanguage: 'ja', punctuationStyle: 'full' })).toEqual(
      system({ outputLanguage: 'ja' }),
    );
  });

  it.each([
    {
      name: '普通段',
      finalTail: false,
      outputLanguage: 'auto',
      newRaw: '发给星蓝团队。下周如果',
      rest: '下周如果',
    },
    {
      name: '末段',
      finalTail: true,
      outputLanguage: 'auto',
      newRaw: '下周如果有空就发给星蓝团队。',
      rest: '',
    },
    {
      name: '显式翻译',
      finalTail: true,
      outputLanguage: 'ja',
      newRaw: '下周发给星蓝团队。',
      rest: '',
    },
  ])(
    '分段口述及翻译的 $name 发给三个模型相同的消息',
    async ({ finalTail, outputLanguage, newRaw, rest }) => {
      const reply = JSON.stringify({
        rest,
        edits: [],
        text: outputLanguage === 'ja' ? '星澜チームに送ります。' : '交付正文。',
      });
      const runtimes = ['primary', 'secondary', 'tertiary'].map((model) =>
        createFakeLlmRuntime({ model, respond: () => ({ text: reply }) }),
      );
      const [primary, secondary, tertiary] = runtimes;
      await formatDraftRevision(
        {
          baseRevision: 1,
          rawHistory: '原始前文。',
          formattedSnapshot: '整理前文。',
          newRaw,
          finalTail,
          outputLanguage,
          displayLocale: 'zh-CN',
          vocabulary,
          context: { appId: 'sample.editor', input: { before: '上下文' } },
          segmented: { priorityExpired: AbortSignal.abort() },
        },
        primary!,
        null,
        secondary!,
        tertiary!,
      );

      expect(primary!.requests.map(promptRequest)).toMatchSnapshot();
      expect(secondary!.requests.map(promptRequest)).toEqual(primary!.requests.map(promptRequest));
      expect(tertiary!.requests.map(promptRequest)).toEqual(primary!.requests.map(promptRequest));
    },
  );

  it.each([
    {
      name: '口述',
      outputLanguage: 'auto',
      newRaw: '下周发给星澜团队。',
      text: '下周发给星澜团队。',
    },
    {
      name: '翻译',
      outputLanguage: 'ja',
      newRaw: '下周发给星澜团队。',
      text: '来週、星澜チームに送ります。',
    },
  ])(
    '旧客户端$name 的有限轮与升级后的完整轮使用固定消息',
    async ({ outputLanguage, newRaw, text }) => {
      const bounded = createFakeLlmRuntime({
        model: 'bounded',
        respond: () => ({ text: '["need_full_context","","需要前文"]' }),
      });
      const full = createFakeLlmRuntime({
        model: 'full',
        respond: () => ({
          text: JSON.stringify(['insert_after', '<EOF>', text]),
        }),
      });

      await expect(
        formatDraftRevision(
          {
            baseRevision: 0,
            rawHistory: '',
            formattedSnapshot: '',
            newRaw,
            tier: 'bounded',
            outputLanguage,
            displayLocale: 'zh-CN',
            vocabulary,
            context: { appId: 'sample.editor', input: { before: '上下文' } },
          },
          full,
          bounded,
          null,
          null,
        ),
      ).resolves.toMatchObject({ formattedText: text });

      expect(bounded.requests.map(promptRequest)).toHaveLength(1);
      expect(bounded.requests[0]?.messages[0]?.content).not.toContain('## 分段输出');
      expect(full.requests[0]?.messages[0]?.content).not.toContain('## 分段输出');
      expect(full.requests.map(promptRequest)).toHaveLength(1);
      expect({
        bounded: bounded.requests.map(promptRequest),
        full: full.requests.map(promptRequest),
      }).toMatchSnapshot();
    },
  );

  it('口述和翻译使用 Markdown 中的成稿规则和分段协议，并在词典章节填入词条', () => {
    const rawPolicy = readFileSync(
      new URL('../../src/prompts/dictation.md', import.meta.url),
      'utf8',
    );
    const ordinary = buildDictationPrompt({
      outputLanguage: 'auto',
      vocabulary,
      previous: '',
      raw: '',
      finalTail: false,
    });
    const translation = buildDictationPrompt({
      outputLanguage: 'ja',
      vocabulary,
      previous: '',
      raw: '',
      finalTail: true,
    });

    const ordinaryMessage = ordinary.find((message) => message.role === 'system')!;
    const translationMessage = translation.find((message) => message.role === 'system')!;
    const ordinarySystem = ordinaryMessage.content;
    const [fixedPolicy, settings] = rawPolicy.split('{{languageSettings}}');

    expect(settings).toBe('\n\n{{punctuation}}\n\n{{vocabulary}}\n');
    for (const { content: system, cachePrefixLength } of [ordinaryMessage, translationMessage]) {
      expect(cachePrefixLength).toBe(fixedPolicy!.trimEnd().length);
      expect(system.slice(0, cachePrefixLength)).toBe(fixedPolicy!.trimEnd());
      expect(system.slice(cachePrefixLength)).toMatch(/^\n\n\{"outputLanguage"/u);
      expect(system.slice(cachePrefixLength)).toContain('<<<\n星蓝 → 星澜\n>>>');
      expect(system).toContain('每项为 `[操作, 原样锚点, 内容]`');
      expect(system).toContain('<<<\n星蓝 → 星澜\n>>>');
      expect(system).not.toMatch(/{{(?:vocabulary|languageSettings|punctuation)}}/);
    }
    const emptySystem = buildDictationPrompt({
      outputLanguage: 'auto',
      vocabulary: [],
      previous: '',
      raw: '',
      finalTail: false,
    }).find((message) => message.role === 'system');

    expect(ordinarySystem?.startsWith(emptySystem!.content.trimEnd())).toBe(true);
    expect(emptySystem?.content).not.toContain('{{vocabulary}}');
    expect(emptySystem?.content).not.toContain('<<<');
    expect(ordinarySystem).toContain('["replace","陈星先到了","陈兴先到了"]');
    expect(ordinarySystem).toContain('{"rest":"","edits":[],"text":"陈兴先到了。"}');
  });

  it('普通段保留未完尾部，末段处理全部转录并启用 ASR 推断纠错', () => {
    const options = { outputLanguage: 'auto', vocabulary };
    const raw = '下周三发桌面版。移动版如果';
    const ordinary = buildDictationPrompt({ ...options, previous: '', raw, finalTail: false });
    const final = buildDictationPrompt({ ...options, previous: '', raw, finalTail: true });
    const ordinarySystem = ordinary.find((message) => message.role === 'system')!;
    const finalSystem = final.find((message) => message.role === 'system')!;

    expect(final.slice(1, -1)).toEqual(ordinary.slice(1, -1));
    expect(finalSystem.content.startsWith(ordinarySystem.content.trimEnd())).toBe(true);
    expect(ordinarySystem.content).not.toContain('仅在近音候选明显更符合用户原意时修正 ASR 错词');
    expect(finalSystem.content).toContain(
      '最后一轮，综合所有可用上下文，仅在近音候选明显更符合用户原意时修正 ASR 错词。',
    );
    expect(finalSystem.content).toContain('普通段示例');
    expect(finalSystem.content).toContain('末段示例：输出 {"rest":""');
    expect(finalSystem.content).toContain('普通段将仍需等下文的原文尾部逐字放入这里');
    expect(finalSystem.content).toContain('末段必须为空');
    expect(ordinary.at(-1)?.content).toBe(JSON.stringify({ scope: 'continuing', raw }));
    expect(final.at(-1)?.content).toBe(JSON.stringify({ scope: 'final', raw }));
  });

  it('显式翻译使用分段字段，并接受已纠正姓名的目标语言正文', async () => {
    const raw = '陈新先到了。陈新的新是星星的星。';
    const messages = buildDictationPrompt({
      outputLanguage: 'en',
      vocabulary,
      previous: '',
      raw,
      finalTail: true,
    });
    const system = messages[0]?.content;

    expect(system).toContain('锚点取自已翻译稿，内容按目标语言成稿');
    expect(system).toContain('翻译也保留原文后缀');
    expect(system).not.toMatch(/NEW_RAW|Patch/);

    const reply = { rest: '', edits: [], text: 'Chen Xing arrived first.' };
    const [primary, secondary, tertiary] = ['primary', 'secondary', 'tertiary'].map((model) =>
      createFakeLlmRuntime({ model, respond: () => ({ text: JSON.stringify(reply) }) }),
    );

    await expect(
      formatDraftRevision(
        {
          baseRevision: 0,
          rawHistory: '',
          formattedSnapshot: '',
          newRaw: raw,
          finalTail: true,
          outputLanguage: 'en',
          vocabulary,
          segmented: { priorityExpired: AbortSignal.abort() },
        },
        primary!,
        null,
        secondary!,
        tertiary!,
      ),
    ).resolves.toMatchObject({ formattedText: reply.text });
  });

  it('HTTP 语音指令向模型发送一条包含指令和选区的用户消息', async () => {
    using logged = vi.spyOn(logger, 'logServerEvent');
    const runtime = createFakeLlmRuntime({
      respond: () => ({ text: '{"delivery":"replace","text":"周三发布。"}' }),
    });
    const text = '  下周三发布。\n';

    await expect(
      executeRewrite(
        {
          text,
          instruction: '把日期写短些。',
          vocabulary,
          semantics: 'writing',
          displayLocale: 'zh-TW',
        },
        runtime,
      ),
    ).resolves.toMatchObject({ text: '  周三发布。\n', delivery: 'replace' });

    const requests = runtime.requests.map(promptRequest);

    expect(requests).toHaveLength(1);
    expect(requests).toMatchSnapshot();

    const [system, user] = runtime.requests[0]!.messages;

    expect(logged).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({
        eventName: 'writing.rewrite.completed',
        attrs: expect.objectContaining({
          system_chars: String(system?.content).length,
          user_chars: String(user?.content).length,
        }),
      }),
    );
  });
});
