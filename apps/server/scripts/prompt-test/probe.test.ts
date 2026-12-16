import { createServer, request } from 'node:http';
import { connect, createServer as createHttp2Server } from 'node:http2';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { main, primaryLlmKey } from './probe.mjs';

import {
  parseCases,
  runCase,
  latency,
  summarize,
  probePassed,
  upstreamRetryable,
  UPSTREAM_RETRY_LIMIT,
} from './engine.mjs';
import { observeHttp } from './http.mjs';
import { createFakeLlmRuntime } from '../../tests/helpers/llm-runtime-fake.js';
import { makeBoundedSystem, makeFullSystem } from '../../src/modules/speech-runs/draft-engine.js';
import { buildLegacyCommandPrompt } from '../../src/prompts-legacy/command.js';
import { dominantScript } from '../../src/modules/writing/language-integrity.js';

describe('Prompt 探针的统计分母', () => {
  it('单模型评测不从 Dev 环境隐式启动 full 竞速分支', async () => {
    vi.stubEnv('DF_LLM_FULL_RACE_MODEL', '不合法的隐式竞速模型');
    vi.stubEnv('DF_LLM_FULL_RACE_BAILIAN_MODEL', '不合法的隐式第三路模型');
    vi.stubEnv('DF_LLM_PROVIDER', 'bedrock');
    vi.stubEnv('DF_LLM_REGION', 'us-east-1');
    const runtime = createFakeLlmRuntime({
      respond: () => ({ text: '["insert_after","<EOF>","你好。"]' }),
    });
    try {
      const item = parseCases([
        { id: 'no-race', mode: 'dictation', deltas: ['你好'], stopTail: true },
      ])[0]!;
      const row = await runCase(item, runtime);

      expect(row.completed).toBe(true);
      expect(runtime.requests).toHaveLength(1);
      expect(row.calls).toHaveLength(1);
      expect(row.calls[0]!.completed).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('隐式改口专项集同时覆盖撤回、原话保全、跨段修订和翻译，且不复用提示词示例', () => {
    const cases = parseCases(
      JSON.parse(readFileSync(new URL('./implicit-correction.json', import.meta.url), 'utf8')),
    );
    const ids = new Set(cases.map((item) => item.id));
    expect(ids.size).toBe(cases.length);
    for (const id of [
      'date',
      'quote',
      'reading',
      'invalid',
      'uncertain',
      'new-event',
      'role',
      'hosts',
      'question',
    ]) {
      expect(ids.has(`implicit/${id}`)).toBe(true);
    }
    expect(cases.some((item) => item.mode === 'dictation' && item.initialDraft)).toBe(true);
    expect(cases.some((item) => item.mode === 'dictation' && item.outputLanguage === 'en')).toBe(
      true,
    );
    const prompt = makeFullSystem({ outputLanguage: 'auto', vocabulary: [] });
    for (const item of cases) {
      if (item.mode !== 'dictation') throw new Error(item.id);
      expect(item.reviewCriteria?.trim()).toBeTruthy();
      expect(item.mustMatch?.length).toBeGreaterThan(0);
      expect(prompt).not.toContain((item.initialDraft?.rawHistory ?? '') + item.deltas.join(''));
    }
  });
  it('发版内容集覆盖改口语义、口述不误译、翻译、指令创作、简繁字形与 9 分钟分批长文本', () => {
    const cases = parseCases(
      JSON.parse(readFileSync(new URL('./release-content.json', import.meta.url), 'utf8')),
    );
    const capabilities = new Set(cases.map((item) => item.capability));

    for (const capability of [
      'semantics',
      'dictation-literal',
      'zh-en',
      'compose',
      'glyph',
      'long',
    ])
      expect(capabilities, capability).toContain(capability);
    // Every case states machine checks; semantics still need the per-case review the release requires.
    for (const item of cases) {
      expect(item.reviewCriteria, item.id).toMatch(/逐例人工或 Agent 复核/u);
      expect(
        (item.mustContain?.length ?? 0) + (item.mustMatch?.length ?? 0),
        item.id,
      ).toBeGreaterThan(0);
    }
    const long = cases.filter((item) => item.capability === 'long');
    expect(
      long.map((item) => [item.locale, item.mode === 'dictation' ? item.outputLanguage : null]),
    ).toEqual([
      ['zh-CN', undefined],
      ['zh-TW', undefined],
      ['zh-CN', 'en-US'],
    ]);
    for (const item of long) {
      if (item.mode !== 'dictation') throw new Error('长文本必须是口述');
      // Eighteen 30-second batches cover the nine-minute recording limit.
      expect(item.deltas).toHaveLength(18);
      expect(item.stopTail).toBe(true);
    }
    expect(
      cases.flatMap((item) =>
        item.mode === 'dictation' && item.outputLanguage ? [item.outputLanguage] : [],
      ),
    ).toEqual(expect.arrayContaining(['en-US', 'ja', 'zh-CN']));
  });
  it('正式发版集是中英文各 56 条，全部直接走 full 尾轮，含已有草稿纠正', async () => {
    const cases = parseCases(
      JSON.parse(readFileSync(new URL('./full-regression.json', import.meta.url), 'utf8')),
    );

    expect(cases).toHaveLength(112);
    expect(
      new Set(
        cases.map((item) =>
          item.mode === 'dictation'
            ? (item.initialDraft?.rawHistory ?? '') + item.deltas.join('')
            : item.text,
        ),
      ).size,
    ).toBe(112);
    for (const locale of ['zh-CN', 'en-US']) {
      expect(cases.filter((item) => item.locale === locale)).toHaveLength(56);
      for (const capability of ['fillers', 'correction', 'unordered', 'ordered']) {
        expect(
          cases.filter((item) => item.locale === locale && item.capability === capability).length,
        ).toBeGreaterThanOrEqual(12);
      }
    }

    expect(cases.filter((item) => item.mode === 'dictation' && item.initialDraft)).toHaveLength(38);
    expect(cases.filter((item) => item.name === '已有草稿与短口头禅尾句')).toHaveLength(10);
    expect(cases.filter((item) => item.name === '已有列表的事项或顺序纠正')).toHaveLength(6);
    for (const capability of [
      'invalid-content/delete-content',
      'invalid-content/empty-replace',
      'invalid-content/boundary-operation',
    ]) {
      for (const locale of ['zh-CN', 'en-US']) {
        const group = cases.filter(
          (item) => item.capability === capability && item.locale === locale,
        );
        expect(group).toHaveLength(2);
        expect(
          group.every(
            (item) => item.mode === 'dictation' && item.initialDraft && item.reviewCriteria,
          ),
        ).toBe(true);
      }
    }

    expect(
      cases.every((item) => item.mode === 'dictation' && item.deltas.length === 1 && item.stopTail),
    ).toBe(true);
    const bounded = createFakeLlmRuntime({
      respond: () => {
        throw new Error('不应调用 bounded');
      },
    });
    const runtime = createFakeLlmRuntime({ respond: () => ({ text: '[]' }) });
    const item = cases.find((item) => item.mode === 'dictation' && item.initialDraft)!;
    const row = await runCase(item, runtime, bounded);

    expect(row.calls.every((call) => call.tier === 'full')).toBe(true);
    expect(bounded.requests).toHaveLength(0);
    expect(runtime.requests[0]!.messages[0]).toEqual({
      role: 'system',
      cachePrefixLength: expect.any(Number),
      content: makeFullSystem({ outputLanguage: 'auto', displayLocale: 'zh-CN', vocabulary: [] }),
    });
  });

  it('清单分类不追加样式约束，未限定样式的编号与项目符号均保留供语义评审', async () => {
    const cases = parseCases(
      JSON.parse(readFileSync(new URL('./full-regression.json', import.meta.url), 'utf8')),
    );
    const lists = cases.filter((item) => item.capability === 'unordered');

    expect(lists).toHaveLength(24);
    for (const item of lists) {
      expect(item.reviewCriteria).toContain('未限定样式时编号与项目符号均可');
      expect(item.reviewCriteria).toContain('仅按口述明确限定的列表样式和顺序评审');
    }
    for (const [id, contents] of [
      ['zh-CN/unordered/06', ['网络费用', '停车位', '能否养宠物']],
      ['zh-CN/unordered/12', ['人物关系', '故事背景', '我喜欢的句子']],
    ] as const) {
      const item = cases.find((candidate) => candidate.id === id)!;
      for (const numbered of [false, true]) {
        const output = contents
          .map((text, index) => `${numbered ? `${index + 1}.` : '-'} ${text}`)
          .join('\n');
        const runtime = createFakeLlmRuntime({
          respond: () => ({ text: JSON.stringify(['insert_after', '<EOF>', output]) }),
        });
        const row = await runCase(item, runtime);
        expect(row.formattedText).toBe(output);
        expect(row.screeningPassed).toBe(true);
        expect(row.reviewStatus).toBe('pending');
        expect(JSON.stringify(runtime.requests)).not.toContain(item.reviewCriteria!);
      }
    }
    const noNumbers = cases.find((item) => item.id === 'zh-CN/unordered/11')!;

    expect(noNumbers.mode === 'dictation' && noNumbers.deltas.join('')).toContain('不要编号');
    const bullets = cases.find((item) => item.id === 'en-US/unordered/01')!;

    expect(bullets.mode === 'dictation' && bullets.deltas.join('')).toContain(
      'with bullets, no numbers',
    );
  });

  it('只有显式预期清空的样例允许空成稿，且预期不进入模型 Prompt', async () => {
    for (const expectEmpty of [undefined, true]) {
      const runtime = createFakeLlmRuntime({
        respond: () => ({ text: '["delete","待撤回。",""]' }),
      });
      const item = parseCases([
        {
          id: 'clear',
          mode: 'dictation',
          deltas: ['整句撤回'],
          stopTail: true,
          initialDraft: { rawHistory: '待撤回。', formattedSnapshot: '待撤回。' },
          ...(expectEmpty ? { expectEmpty } : {}),
        },
      ])[0]!;
      const row = await runCase(item, runtime);
      expect(row.completed).toBe(true);
      expect(row.formattedText).toBe('');
      expect(row.screeningPassed).toBe(expectEmpty === true);
      expect(JSON.stringify(runtime.requests)).not.toContain('expectEmpty');
    }
    const item = parseCases([
      { id: 'clear-mismatch', mode: 'dictation', deltas: ['撤回'], expectEmpty: true },
    ])[0]!;
    const runtime = createFakeLlmRuntime({
      respond: () => ({ text: '["insert_after","<EOF>","多余内容"]' }),
    });

    expect((await runCase(item, runtime)).violations).toContain('预期清空但结果非空');
  });

  it('invalid_content 在修复成功后仍计入拒绝次数和受影响执行', async () => {
    let attempt = 0;
    const runtime = createFakeLlmRuntime({
      respond: () => ({
        text: ++attempt === 1 ? '["insert_after","<EOF>",""]' : '["insert_after","<EOF>","你好。"]',
      }),
    });
    const item = parseCases([
      { id: 'invalid-content', mode: 'dictation', deltas: ['你好'], stopTail: true },
    ])[0]!;
    const row = await runCase(item, runtime);

    expect(row.completed).toBe(true);
    expect(row.calls.map((call) => call.maxOutputTokens)).toEqual([4096, 4096]);
    expect(row.rejectedOutputs).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'invalid_content', attempt: 1 })]),
    );
    expect(summarize([row]).patchRejections).toEqual({
      total: 1,
      affectedExecutions: 1,
      affectedCases: 1,
      byCode: { invalid_content: 1 },
    });
    for (const call of row.calls)
      call.http.push({ startedAt: '', status: 200, succeeded: true, elapsedMs: 10 });

    expect(probePassed([row], true, false)).toBe(true);
    expect(probePassed([row], true, true)).toBe(false);
    expect(summarize([row, row]).patchRejections).toEqual({
      total: 2,
      affectedExecutions: 2,
      affectedCases: 1,
      byCode: { invalid_content: 2 },
    });
    const clean = { ...row, rejectedOutputs: [] };

    expect(probePassed([clean], true, true)).toBe(true);
    expect(probePassed([clean], false, true)).toBe(false);
    expect(probePassed([{ ...clean, calls: [] }], true, true)).toBe(false);
  });
  it('发版回归只为上游未响应、不可用或限流重跑；Patch 拒绝与内容失败不重跑，被重跑的执行仍参与判定', () => {
    const failed = {
      rejectedOutputs: [] as Array<{
        attempt: number;
        code: string;
        output: string;
        revision: number;
      }>,
    };
    for (const error of [
      'LlmError:aborted',
      'LlmError:timeout',
      'LlmError:unavailable',
      'LlmError:rate_limited',
    ]) {
      expect(upstreamRetryable({ ...failed, error })).toBe(true);
    }
    for (const error of ['LlmError:invalid_response', 'LlmError:invalid_request', 'Error']) {
      expect(upstreamRetryable({ ...failed, error })).toBe(false);
    }

    expect(upstreamRetryable({ rejectedOutputs: [] })).toBe(false);
    expect(
      upstreamRetryable({
        error: 'LlmError:aborted',
        rejectedOutputs: [{ attempt: 1, code: 'invalid_content', output: '', revision: 1 }],
      }),
    ).toBe(false);
    expect(UPSTREAM_RETRY_LIMIT).toBe(2);

    const ok = {
      id: 'x',
      completed: true,
      elapsedMs: 1500,
      screeningPassed: true,
      reviewStatus: 'pending' as const,
      calls: [
        {
          completed: true,
          elapsedMs: 1500,
          http: [{ startedAt: '', status: 200, succeeded: true, elapsedMs: 1500 }],
        },
      ],
      rejectedOutputs: [] as Array<{ code: string }>,
    };
    const timedOut = {
      ...ok,
      completed: false,
      elapsedMs: 15000,
      screeningPassed: false,
      reviewStatus: 'execution_failed' as const,
      calls: [
        {
          completed: false,
          elapsedMs: 15000,
          http: [{ startedAt: '', status: null, succeeded: false, elapsedMs: 15000 }],
        },
      ],
    };
    // Rerun successful: The final result is qualified and passed. The failed run is only counted in the API statistics.
    expect(probePassed([ok], true, true, [ok, timedOut])).toBe(true);
    // Exhaustive rerun still fails: Blocked.
    expect(probePassed([timedOut], true, true, [timedOut, timedOut, timedOut])).toBe(false);
    // If the rerun execution encounters a patch rejection or incomplete observations, it will also be blocked.
    expect(
      probePassed([ok], true, true, [
        ok,
        { ...timedOut, rejectedOutputs: [{ code: 'invalid_content' }] },
      ]),
    ).toBe(false);
    expect(
      probePassed([ok], true, true, [
        ok,
        { ...timedOut, calls: [{ completed: false, elapsedMs: 15000, http: [] }] },
      ]),
    ).toBe(false);
  });
  it('完整和指令请求均读取当前源码的 Prompt，不接受测试 Prompt 副本', async () => {
    const context = { outputLanguage: 'auto', displayLocale: 'zh-CN' as const, vocabulary: [] };
    for (const stopTail of [false, true]) {
      const runtime = createFakeLlmRuntime({
        respond: () => ({ text: '[["insert_after","<EOF>","你好。"]]' }),
      });
      const item = parseCases([
        { id: 'current', mode: 'dictation', locale: 'zh-CN', deltas: ['你好'], stopTail },
      ])[0]!;
      const row = await runCase(item, runtime);
      expect(row.completed).toBe(true);
      expect(runtime.requests[0]!.messages[0]).toEqual({
        role: 'system',
        cachePrefixLength: expect.any(Number),
        content: makeFullSystem(context),
      });
    }
    const item = parseCases([
      { id: 'current-command', mode: 'command', text: '你好', instruction: '翻译成英文' },
    ])[0]!;
    const runtime = createFakeLlmRuntime({ respond: () => ({ text: 'Hello' }) });
    await runCase(item, runtime);
    const messages = buildLegacyCommandPrompt({
      text: '你好',
      instruction: '翻译成英文',
      vocabulary: [],
      draftScript: dominantScript('你好'),
    });

    expect(runtime.requests[0]!.messages).toEqual(messages);
    expect(() => parseCases([{ ...item, system: '私有测试 Prompt' }])).toThrow();
  });
  it('文本探针的完整单段听写直接走完整上下文，不调用有限上下文 runtime', async () => {
    const runtime = createFakeLlmRuntime({
      respond: () => ({ text: '["insert_after","<EOF>","你好。"]' }),
    });
    const bounded = createFakeLlmRuntime({
      respond: () => {
        throw new Error('文本探针不应调用有限上下文');
      },
    });
    const item = parseCases([{ id: 'full-only', mode: 'dictation', deltas: ['你好'] }])[0]!;
    const row = await runCase(item, runtime, bounded);

    expect(row.completed).toBe(true);
    expect(row.calls.map((call) => call.tier)).toEqual(['full']);
    expect(bounded.requests).toHaveLength(0);
    expect(row.revisions.every((revision) => revision.metrics.escalated === false)).toBe(true);
  });

  it.each(['text', 'production'] as const)(
    '%s 路由的分批听写先走有限上下文，尾批走完整上下文',
    async (dictationRoute) => {
      const context = { outputLanguage: 'auto', displayLocale: 'zh-CN' as const, vocabulary: [] };
      const runtime = createFakeLlmRuntime({
        respond: () => ({ text: '["insert_after","<EOF>","你好。"]' }),
      });
      const bounded = createFakeLlmRuntime({
        respond: () => ({ text: '["insert_after","<EOF>","你好。"]' }),
      });
      const item = parseCases([
        {
          id: 'production-route',
          mode: 'dictation',
          locale: 'zh-CN',
          deltas: ['你好', '再见'],
          stopTail: true,
        },
      ])[0]!;
      const row = await runCase(item, runtime, bounded, { dictationRoute });

      expect(row.completed).toBe(true);
      expect(row.calls.map((call) => call.tier)).toEqual(['bounded', 'full']);
      expect(bounded.requests[0]!.messages[0]).toEqual({
        role: 'system',
        content: makeBoundedSystem(context),
      });
    },
  );

  it('质量评测的单批输入保留生产有限上下文路由', async () => {
    const runtime = createFakeLlmRuntime({
      respond: () => ({ text: '["insert_after","<EOF>","你好。"]' }),
    });
    const item = parseCases([{ id: 'quality-single', mode: 'dictation', deltas: ['你好'] }])[0]!;
    const row = await runCase(item, runtime, runtime, { dictationRoute: 'production' });

    expect(row.completed).toBe(true);
    expect(row.calls.map((call) => call.tier)).toEqual(['bounded']);
  });

  it('固定集只有三语 27 个合成用例，保留听写分批与指令覆盖', () => {
    const cases = parseCases(
      JSON.parse(readFileSync(new URL('./onboarding.json', import.meta.url), 'utf8')),
    );

    expect(cases).toHaveLength(27);
    for (const locale of ['zh-CN', 'zh-TW', 'en-US']) {
      expect(cases.filter((item) => item.locale === locale)).toHaveLength(9);
    }

    expect(cases.filter((item) => item.mode === 'command')).toHaveLength(9);
    expect(cases.filter((item) => item.mode === 'dictation' && item.stopTail)).toHaveLength(9);
    expect(cases.every((item) => item.reviewCriteria)).toBe(true);
  });
  it('空样本不造零值，偶数中位数取中间两项均值', () => {
    expect(latency([])).toEqual({ samples: 0, minMs: null, medianMs: null, maxMs: null });
    expect(latency([900, 100, 300, 200])).toEqual({
      samples: 4,
      minMs: 100,
      medianMs: 250,
      maxMs: 900,
    });
    expect(latency([900, 100, 200]).medianMs).toBe(200);
  });

  it('重复 ID、空集合、无效模式与空听写批次在付费调用前失败', () => {
    const item = { id: 'a', mode: 'dictation', deltas: ['你好'] };
    for (const value of [[], [item, item], [{ ...item, deltas: [] }], [{ ...item, mode: 'bad' }]]) {
      expect(() => parseCases(value)).toThrow();
    }
  });

  it('成稿沿用真实引擎并计入修复，评分条件不泄漏到 Prompt', async () => {
    const runtime = createFakeLlmRuntime({ respond: () => ({ text: '这不是合法 Patch' }) });
    const item = parseCases([
      { id: 'a', mode: 'dictation', deltas: ['你好'], reviewCriteria: '秘密评分规则' },
    ])[0]!;
    const row = await runCase(item, runtime, runtime);

    expect(row.completed).toBe(false);
    expect(row.calls.length).toBeGreaterThan(1);
    expect(row.calls.every((call) => call.completed)).toBe(true);
    expect(JSON.stringify(runtime.requests)).not.toContain('秘密评分规则');
    const stats = summarize([row]);

    expect(stats.caseLatencyMs.samples).toBe(0);
    expect(stats.failedCaseLatencyMs.samples).toBe(1);
    expect(stats.api.succeeded).toBe(0);
    expect(stats.api.observationComplete).toBe(false);
    expect(stats.api.successRate).toBeNull();
  });

  it('正常返回但筛查失败仍计入正常延迟，不伪称语义达标', async () => {
    const runtime = createFakeLlmRuntime({ respond: () => ({ text: 'Hello' }) });
    const item = parseCases([
      { id: 'a', mode: 'command', text: '你好', instruction: '翻译成英文', mustContain: ['world'] },
    ])[0]!;
    const row = await runCase(item, runtime, runtime);

    expect(row.completed).toBe(true);
    expect(row.screeningPassed).toBe(false);
    expect(row.reviewStatus).toBe('pending');
    expect(summarize([row]).caseLatencyMs.samples).toBe(1);
  });

  it('显式输出预算下限应用于实际调用并落入记录，不缩小原有预算', async () => {
    const item = parseCases([{ id: 'budget', mode: 'dictation', deltas: ['你好'] }])[0]!;
    for (const minOutputTokens of [undefined, 1, 4096, 8192]) {
      const runtime = createFakeLlmRuntime({
        respond: () => ({ text: '["insert_after","<EOF>","你好。"]' }),
      });
      const row = await runCase(
        item,
        runtime,
        runtime,
        minOutputTokens === undefined ? {} : { minOutputTokens },
      );
      expect(row.completed).toBe(true);
      expect(runtime.requests[0]!.maxOutputTokens).toBe(Math.max(4096, minOutputTokens ?? 0));
      expect(row.calls[0]!.maxOutputTokens).toBe(runtime.requests[0]!.maxOutputTokens);
    }
  });

  it('API 成功次数按 HTTP 状态统计，重试与成稿是否合格不混用分母', async () => {
    const runtime = createFakeLlmRuntime({ respond: () => ({ text: 'Hello' }) });
    const item = parseCases([
      { id: 'a', mode: 'command', text: '你好', instruction: '翻译成英文' },
    ])[0]!;
    const row = await runCase(item, runtime);
    row.calls[0]!.http.push(
      { startedAt: '', status: 500, succeeded: false, elapsedMs: 10 },
      { startedAt: '', status: 200, succeeded: true, elapsedMs: 20 },
    );

    expect(summarize([row]).api).toEqual({
      attempted: 2,
      succeeded: 1,
      failed: 1,
      observationComplete: true,
      successRate: 0.5,
    });
    expect(summarize([row]).modelCalls).toBe(1);
    expect(summarize([row]).cases).toBe(1);
  });
});

describe('HTTP 请求观测', () => {
  it('覆盖当前 Bedrock SDK 的 HTTP/2，多次 stream 不合并成一次连接', async () => {
    const server = createHttp2Server();
    server.on('stream', (stream, headers) => {
      stream.respond({ ':status': headers[':path'] === '/retry' ? 503 : 200 });
      stream.end('invalid JSON');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('缺少端口');
    const client = connect(`http://127.0.0.1:${address.port}`);
    const observer = observeHttp(() => true);
    try {
      for (const pathname of ['/retry', '/ok']) {
        const stream = client.request({ ':path': pathname, authorization: 'secret-test-token' });
        stream.resume();
        await once(stream, 'end');
      }

      expect(observer.attempts.map((row) => row.status)).toEqual([503, 200]);
      expect(observer.attempts.every((row) => row.elapsedMs !== null)).toBe(true);
      expect(JSON.stringify(observer.attempts)).not.toContain('secret-test-token');
    } finally {
      observer.stop();
      client.close();
      await once(client, 'close');
      server.close();
      await once(server, 'close');
    }
  });

  it('逐个记录真实请求：500 后重试、2xx 无效正文、断连，不保存请求头凭据', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/reset') {
        req.socket.destroy();
        return;
      }
      res.writeHead(req.url === '/retry' ? 500 : 200);
      res.end('invalid JSON');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('缺少端口');
    const observer = observeHttp(() => true);
    const send = (pathname: string) =>
      new Promise<void>((resolve) => {
        const req = request(
          {
            hostname: '127.0.0.1',
            port: address.port,
            path: pathname,
            headers: { authorization: 'secret-test-token' },
          },
          (res) => {
            res.resume();
            res.on('end', resolve);
          },
        );
        req.on('error', () => resolve());
        req.end();
      });
    try {
      await send('/retry');
      await send('/ok');
      await send('/reset');
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(observer.attempts).toHaveLength(3);
      expect(observer.attempts.map((row) => row.status)).toEqual([500, 200, null]);
      expect(observer.attempts.filter((row) => row.succeeded)).toHaveLength(1);
      expect(JSON.stringify(observer.attempts)).not.toContain('secret-test-token');
    } finally {
      observer.stop();
      server.close();
      await once(server, 'close');
    }
  });
});

describe('模型比较的地域边界', () => {
  it('发版计划固定 112 例和 GPT-6.1 Terra / none，环境过滤器不能缩减集合', async () => {
    vi.stubEnv('DF_DICTATION_QUALITY_FILTER', '不存在的样本');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await main(['--dry-run', '--suite', 'full-regression']);

      expect(log).toHaveBeenCalledWith(expect.stringContaining('112 例 × 1 轮 × 1 模型'));
      expect(log).toHaveBeenCalledWith(expect.stringContaining('模型：us.openai.gpt-6.1-terra'));
      expect(log).toHaveBeenCalledWith(expect.stringContaining('推理：none（发版固定配置）'));
      for (const args of [
        ['--models', 'us.other.model'],
        ['--filter', 'fillers'],
        ['--cases', '/unused.json'],
        ['--min-output-tokens', '4096'],
        ['--reasoning-effort', 'low'],
      ]) {
        await expect(main(['--dry-run', '--suite', 'full-regression', ...args])).rejects.toThrow();
      }
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  it.each(['low', ''])('发版实测拒绝推理配置 %s，不发送请求', async (effort) => {
    vi.stubEnv('DF_LLM_REASONING_EFFORT', effort);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await expect(main(['--suite', 'full-regression'])).rejects.toThrow(
        'PRESSAY_LLM_REASONING_EFFORT=none',
      );
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  it('The numbered configuration takes the release reasoning effort and model from its primary branch', async () => {
    expect(primaryLlmKey({ DF_LLM_MODEL: 'a' }, 'MODEL')).toBe('DF_LLM_MODEL');
    expect(
      primaryLlmKey({ DF_LLM_10_MODEL: 'c', DF_LLM_2_MODEL: 'b', DF_LLM_MODEL: 'a' }, 'MODEL'),
    ).toBe('DF_LLM_2_MODEL');
    vi.stubEnv('DF_LLM_REASONING_EFFORT', 'none');
    vi.stubEnv('PRESSAY_LLM_1_REASONING_EFFORT', 'low');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await expect(main(['--suite', 'full-regression'])).rejects.toThrow(
        'PRESSAY_LLM_1_REASONING_EFFORT=none',
      );
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  it('显式推理档位在计划中可见，非法档位在真实调用前拒绝', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await main(['--dry-run', '--models', 'us.openai.gpt-6-sol', '--reasoning-effort', 'none']);

      expect(log).toHaveBeenCalledWith(expect.stringContaining('推理：none'));
      await expect(main(['--dry-run', '--reasoning-effort', 'typo'])).rejects.toThrow(
        /none 或 low/,
      );
    } finally {
      log.mockRestore();
    }
  });

  it('文本与质量评测入口在计划中明确区分听写路由', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await main(['--dry-run']);

      expect(log).toHaveBeenCalledWith('听写路由：单批直接完整上下文，分批沿用生产路由');
      log.mockClear();
      await main(['--dry-run', '--suite', 'quality']);

      expect(log).toHaveBeenCalledWith('听写路由：沿用生产分批路由');
      log.mockClear();
      await main(['--dry-run'], 'quality');

      expect(log).toHaveBeenCalledWith('听写路由：沿用生产分批路由');
    } finally {
      log.mockRestore();
    }
  });

  it('默认拒绝 Global 推理配置', async () => {
    await expect(
      main(['--dry-run', '--models', 'global.anthropic.claude-sonnet-5-5']),
    ).rejects.toThrow(/allow-global/);
  });

  it('显式允许内置合成 onboarding 集使用 Global 配置', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await main(['--dry-run', '--allow-global', '--models', 'global.anthropic.claude-sonnet-5-5']);

      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('global.anthropic.claude-sonnet-5-5'),
      );
    } finally {
      log.mockRestore();
    }
  });

  it('输出预算参数校验在调用前完成，dry-run 显示所选预算', async () => {
    for (const value of ['0', '-1', '1.5', '32769', 'NaN']) {
      await expect(main(['--dry-run', '--min-output-tokens', value])).rejects.toThrow(
        /min-output-tokens/,
      );
    }
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await main(['--dry-run', '--min-output-tokens', '4096']);

      expect(log).toHaveBeenCalledWith('输出预算下限：4096 token');
    } finally {
      log.mockRestore();
    }
  });

  it('Global 例外拒绝自定义正文和非 onboarding 集', async () => {
    for (const args of [
      ['--cases', '/unused/cases.json'],
      ['--suite', 'quality'],
    ]) {
      await expect(
        main([
          '--dry-run',
          '--allow-global',
          '--models',
          'global.anthropic.claude-sonnet-5-5',
          ...args,
        ]),
      ).rejects.toThrow(/内置合成 onboarding/);
    }
  });
});

it('写作拒绝探针只认可产品拒绝，不把正常正文或上游故障算作拒绝成功', async () => {
  const item = parseCases([
    {
      id: 'reject-writing',
      mode: 'command',
      semantics: 'writing',
      text: '',
      instruction: '查询最新汇率',
      expectRejected: true,
    },
  ])[0]!;
  const refusal = await runCase(
    item,
    createFakeLlmRuntime({ respond: () => ({ text: '{"fail":"capability_unavailable"}' }) }),
  );

  expect(refusal.completed).toBe(true);
  expect(refusal.screeningPassed).toBe(true);

  const answered = await runCase(
    item,
    createFakeLlmRuntime({ respond: () => ({ text: '{"delivery":"insert","text":"虚构报价"}' }) }),
  );

  expect(answered.screeningPassed).toBe(false);

  const unavailable = await runCase(
    item,
    createFakeLlmRuntime({
      respond: () => {
        throw new Error('upstream failed');
      },
    }),
  );

  expect(unavailable.completed).toBe(false);
  expect(unavailable.screeningPassed).toBe(false);
});
