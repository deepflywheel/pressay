import type * as RefineProviderModule from '../../src/integrations/llm/refine-provider.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { WebSocket } from 'ws';
import type { LlmRuntime } from '@deepflywheel/llm';
import type { SpeechRunConfig } from '@pressay/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { createFakeLlmRuntime } from '../helpers/llm-runtime-fake.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';
import { getPool } from '../../src/platform/db/database.js';
import { userRepository, type UserAccount } from '../../src/data-access/user.repository.js';
import { SpeechFlowSession } from '../../src/modules/speech-runs/speech-flow-session.js';
import type { DraftRevisionMachine } from '../../src/modules/speech-runs/draft-revision-machine.js';
import { registerDictionaryRoutes } from '../../src/modules/dictionary/route.js';

const runtimes = vi.hoisted(() => ({
  bounded: null as LlmRuntime | null,
  full: null as LlmRuntime | null,
  race: null as LlmRuntime | null,
  third: null as LlmRuntime | null,
}));
vi.mock('../../src/integrations/llm/refine-provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof RefineProviderModule>()),
  getBoundedRuntime: () => runtimes.bounded,
  getRefineRuntime: () => runtimes.full,
  getFullRaceRuntime: () => runtimes.race,
  getFullBailianRuntime: () => runtimes.third,
  // Mirrors the unnumbered composition: primary, optional second full branch, optional Bailian branch.
  getFullRefineRuntimes: () =>
    [runtimes.full, runtimes.race, runtimes.third].filter(
      (runtime): runtime is LlmRuntime => runtime !== null,
    ),
}));
vi.mock('../../src/platform/http/authenticate.js', () => ({
  requireSession: async (request: { authUser?: UserAccount }) => {
    request.authUser = member;
  },
}));
let member: UserAccount;
useIsolatedDatabase(async () => {
  member = await userRepository.findOrCreateByEmail('model-cost@example.test');
  for (const [model, price] of [
    ['bounded-cost', 1_000_000],
    ['full-cost', 10_000_000],
  ] as const) {
    await getPool().query(
      `INSERT INTO model_prices (id, capability, model, unit,
      input_usd_micros_per_million, cache_read_input_usd_micros_per_million,
      cache_write_input_usd_micros_per_million, output_usd_micros_per_million,
      source_url, effective_at, created_at) VALUES ($1, 'llm', $2, 'token', $3, $3, $3, $3,
      'https://example.test', '2020-01-01', now())`,
      [randomUUID(), model, price],
    );
  }
});
const sessions: SpeechFlowSession[] = [];
afterEach(() => {
  runtimes.race = null;
  runtimes.third = null;
  for (const session of sessions.splice(0)) access(session).dispose();
});
const config: SpeechRunConfig = {
  mode: 'dictation',
  outputLanguage: 'auto',
  spokenLanguages: [],
  vocabulary: [],
};
function access(session: SpeechFlowSession) {
  return session as unknown as {
    config: SpeechRunConfig;
    draftMachine: DraftRevisionMachine;
    committedTranscript: string;
    asrStarted: boolean;
    asrStartedAt: number;
    createDraftMachine(config: SpeechRunConfig): DraftRevisionMachine;
    finishDraft(): Promise<void>;
    handleCancel(): Promise<void>;
    dispose(): void;
  };
}
function makeSession() {
  const socket = Object.assign(new EventEmitter(), {
    OPEN: 1,
    readyState: 1,
    messages: [] as string[],
    close: vi.fn(),
    send(message: string, callback?: () => void) {
      this.messages.push(message);
      callback?.();
    },
  });
  const session = new SpeechFlowSession(
    socket as unknown as WebSocket,
    randomUUID(),
    member,
    'soniox',
  );
  sessions.push(session);
  const state = access(session);
  state.config = { ...config };
  state.asrStarted = true;
  state.asrStartedAt = Date.now() - 100;
  state.committedTranscript = '今天开会。';
  state.draftMachine = state.createDraftMachine(config);
  return { session, state, socket };
}
async function costs() {
  return (
    await getPool().query(`SELECT model, input_tokens, cache_read_input_tokens,
    cache_write_input_tokens, output_tokens, usd_micros FROM cost_records
    WHERE capability = 'llm' ORDER BY model`)
  ).rows;
}
const boundedRow = {
  model: 'bounded-cost',
  input_tokens: 10,
  cache_read_input_tokens: 2,
  cache_write_input_tokens: 3,
  output_tokens: 5,
  usd_micros: '20',
};
const usage = {
  inputTokens: 10,
  cacheReadInputTokens: 2,
  cacheWriteInputTokens: 3,
  outputTokens: 5,
};

it.each(['bounded', 'fallback'] as const)(
  '%s 成功按实际模型记一行，不重复累计快照',
  async (tier) => {
    const runtime = createFakeLlmRuntime({
      model: 'bounded-cost',
      respond: () => ({
        text: '["insert_after","<EOF>","今天开会。"]',
        usage,
      }),
    });
    runtimes.bounded = tier === 'bounded' ? runtime : null;
    runtimes.full = runtime;
    const { state } = makeSession();
    state.draftMachine.append('今天开会。');
    await vi.waitFor(() => expect(state.draftMachine.current().revision).toBe(1));
    await state.finishDraft();

    expect(await costs()).toEqual([boundedRow]);
    expect(runtime.requests).toHaveLength(1);
  },
);

it('缺失 ASR 首帧信号的断连仍结算已发生的 LLM 调用', async () => {
  runtimes.bounded = createFakeLlmRuntime({
    model: 'bounded-cost',
    respond: () => ({
      text: '["insert_after","<EOF>","今天开会。"]',
      usage,
    }),
  });
  runtimes.full = runtimes.bounded;
  const { state, socket } = makeSession();
  state.asrStarted = false;
  state.draftMachine.append('今天开会。');
  await vi.waitFor(() => expect(state.draftMachine.current().revision).toBe(1));
  socket.emit('close');
  await vi.waitFor(async () => expect(await costs()).toEqual([boundedRow]));

  expect(
    (await getPool().query("SELECT * FROM cost_records WHERE capability = 'asr'")).rows,
  ).toHaveLength(0);
});

it('[cost-record.actual-model-usage] bounded 升级及 full 修复按真实模型累计并使用各自牌价', async () => {
  runtimes.bounded = createFakeLlmRuntime({
    model: 'bounded-cost',
    respond: () => ({ text: '["need_full_context","需要完整上下文",""]', usage }),
  });
  let calls = 0;
  runtimes.full = createFakeLlmRuntime({
    model: 'full-cost',
    respond: () => ({
      text: ++calls === 1 ? 'invalid patch' : '["insert_after","<EOF>","今天开会。"]',
      usage,
    }),
  });
  const { state } = makeSession();
  state.draftMachine.append('今天开会。');
  await vi.waitFor(() => expect(state.draftMachine.current().revision).toBe(1));
  await state.finishDraft();

  expect(await costs()).toEqual([
    boundedRow,
    {
      model: 'full-cost',
      input_tokens: 20,
      cache_read_input_tokens: 4,
      cache_write_input_tokens: 6,
      output_tokens: 10,
      usd_micros: '400',
    },
  ]);
});

it.each(['stop', 'cancel'] as const)(
  '[cost-record.late-call-settlement] %s 不等待旧轮，迟到 bounded 用量只记一次',
  async (action) => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    runtimes.bounded = createFakeLlmRuntime({
      model: 'bounded-cost',
      respond: async () => {
        await pending;
        return { text: '["insert_after","<EOF>","今天开会。"]', usage };
      },
    });
    runtimes.full = createFakeLlmRuntime({
      model: 'full-cost',
      respond: () => ({ text: '["insert_after","<EOF>","今天开会。"]', usage }),
    });
    const { state, session, socket } = makeSession();
    state.draftMachine.append('今天开会。');
    await vi.waitFor(() =>
      expect((runtimes.bounded as ReturnType<typeof createFakeLlmRuntime>).requests).toHaveLength(
        1,
      ),
    );
    if (action === 'stop') await state.finishDraft();
    else await state.handleCancel();

    expect(
      action === 'stop'
        ? socket.messages.some((message) => JSON.parse(message).type === 'refined')
        : socket.close.mock.calls.length > 0,
    ).toBe(true);
    expect(await costs()).toEqual([]);
    release();
    await session.drainForShutdown();

    expect(await costs()).toContainEqual(boundedRow);
    expect(await costs()).toHaveLength(action === 'stop' ? 2 : 1);
    expect((await getPool().query('SELECT * FROM usage_records')).rows).toHaveLength(
      action === 'stop' ? 1 : 0,
    );
  },
);

it('stop 整理期间断连不提前结束关停等待，调用结束后仍落成本与用量', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const full = createFakeLlmRuntime({
    model: 'full-cost',
    respond: async () => {
      await pending;
      return { text: '["insert_after","<EOF>","今天开会。"]', usage };
    },
  });
  runtimes.full = full;
  runtimes.bounded = null;
  const { session, state, socket } = makeSession();
  state.draftMachine.append('今天开会。');
  const finishing = state.finishDraft();
  await vi.waitFor(() => expect(full.requests).toHaveLength(1));
  socket.readyState = 3;
  socket.emit('close');
  const drained = vi.fn();
  const draining = session.drainForShutdown().then(drained);
  await Promise.resolve();

  expect(drained).not.toHaveBeenCalled();
  release();
  await finishing;
  await draining;

  expect(await costs()).toEqual([{ ...boundedRow, model: 'full-cost', usd_micros: '200' }]);
  expect((await getPool().query('SELECT * FROM usage_records')).rows).toHaveLength(1);
});

it('整理调用失败后取消仍保留记录，不伪造 full 调用', async () => {
  runtimes.bounded = createFakeLlmRuntime({
    model: 'bounded-cost',
    respond: () => {
      throw new Error('upstream');
    },
  });
  runtimes.full = createFakeLlmRuntime({
    model: 'full-cost',
    respond: () => {
      throw new Error('upstream');
    },
  });
  const { state } = makeSession();
  state.draftMachine.append('今天开会。');
  await vi.waitFor(() =>
    expect((runtimes.bounded as ReturnType<typeof createFakeLlmRuntime>).requests).toHaveLength(1),
  );
  await state.handleCancel();

  expect(await costs()).toEqual([
    {
      model: 'bounded-cost',
      input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_write_input_tokens: 0,
      output_tokens: 0,
      usd_micros: '0',
    },
  ]);
});

it('两档共用模型时汇总成一行，失败修复的用量仍计入原文恢复', async () => {
  runtimes.bounded = createFakeLlmRuntime({
    model: 'bounded-cost',
    respond: () => ({
      text: '["need_full_context","需要全文",""]',
      usage,
    }),
  });
  const full = createFakeLlmRuntime({
    model: 'bounded-cost',
    respond: () => ({ text: 'invalid patch', usage }),
  });
  runtimes.full = full;
  const { state, socket } = makeSession();
  state.draftMachine.append('今天开会。');
  await vi.waitFor(() => expect(full.requests).toHaveLength(2));
  await state.finishDraft();
  // Bounded 1 time, upgraded full 2 times, stopped full 2 times; raw recovery no longer generates an additional line.
  expect(full.requests).toHaveLength(4);
  expect(await costs()).toEqual([
    {
      model: 'bounded-cost',
      input_tokens: 50,
      cache_read_input_tokens: 10,
      cache_write_input_tokens: 15,
      output_tokens: 25,
      usd_micros: '100',
    },
  ]);
  expect(socket.messages.map((message) => JSON.parse(message))).toContainEqual(
    expect.objectContaining({
      type: 'refined',
      quality: 'raw_recovery',
      refinedText: '今天开会。',
    }),
  );
});

it.each(['success', 'empty', 'failure', 'unchanged'] as const)(
  '[cost-record.dictionary-call-settlement] 字典 %s 从真实调用边界落库',
  async (outcome) => {
    // Dictionary learning starts from the first configured model, not the bounded-round override.
    runtimes.full = createFakeLlmRuntime({
      model: 'full-cost',
      respond: () => {
        if (outcome === 'failure') throw new Error('upstream');
        return {
          text: outcome === 'empty' ? '[]' : '[{"kind":"name","word":"普瑞赛","heardAs":"普瑞塞"}]',
          usage,
        };
      },
    });
    const app = Fastify();
    registerDictionaryRoutes(app);
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/dictionary/candidates',
        payload: {
          requestId: randomUUID(),
          insertedText: '普瑞塞',
          before: { fullFieldContent: '普瑞塞' },
          after: { fullFieldContent: outcome === 'unchanged' ? '普瑞塞' : '普瑞赛' },
        },
      });

      expect(response.statusCode).toBe(outcome === 'failure' ? 500 : 200);
      if (outcome === 'unchanged') expect(await costs()).toEqual([]);
      else if (outcome === 'failure')
        expect(await costs()).toEqual([
          {
            model: 'full-cost',
            input_tokens: 0,
            cache_read_input_tokens: 0,
            cache_write_input_tokens: 0,
            output_tokens: 0,
            usd_micros: '0',
          },
        ]);
      else
        expect(await costs()).toEqual([{ ...boundedRow, model: 'full-cost', usd_micros: '200' }]);

      expect((await getPool().query('SELECT * FROM usage_records')).rows).toHaveLength(0);
    } finally {
      await app.close();
    }
  },
);

it.each(['missing', 'reported', 'zero'] as const)(
  '[cost-record.race-usage-estimation] 同模型败方 %s 用量只结算一次并标记估算',
  async (kind) => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    runtimes.bounded = createFakeLlmRuntime({
      model: 'bounded-cost',
      respond: () => ({
        text: '["need_full_context","需要全文",""]',
      }),
    });
    runtimes.full = createFakeLlmRuntime({
      model: 'full-cost',
      respond: () => ({
        text: '["insert_after","<EOF>","今天开会。"]',
        usage,
      }),
    });
    const loserUsage =
      kind === 'reported'
        ? { inputTokens: 7, outputTokens: 1 }
        : kind === 'zero'
          ? { inputTokens: 0, outputTokens: 0 }
          : {};
    runtimes.race = createFakeLlmRuntime({
      model: 'full-cost',
      respond: async () => {
        await pending;
        return { text: '["insert_after","<EOF>","今天开会。"]', usage: loserUsage };
      },
    });
    const { session, state, socket } = makeSession();
    state.draftMachine.append('今天开会。');
    await vi.waitFor(() => expect(state.draftMachine.current().revision).toBe(1));
    await state.finishDraft();

    expect(socket.messages.some((message) => JSON.parse(message).type === 'refined')).toBe(true);
    expect(await costs()).toEqual([]);
    release();
    await session.drainForShutdown();
    const row = (
      await getPool().query(`SELECT input_tokens, cache_read_input_tokens,
      cache_write_input_tokens, output_tokens, usd_micros, estimated_call_count
      FROM cost_records WHERE capability = 'llm' AND model = 'full-cost'`)
    ).rows;

    expect(row).toEqual([
      kind === 'missing'
        ? {
            input_tokens: 20,
            cache_read_input_tokens: 4,
            cache_write_input_tokens: 6,
            output_tokens: 10,
            usd_micros: '400',
            estimated_call_count: 1,
          }
        : kind === 'reported'
          ? {
              input_tokens: 17,
              cache_read_input_tokens: 2,
              cache_write_input_tokens: 3,
              output_tokens: 6,
              usd_micros: '280',
              estimated_call_count: 0,
            }
          : {
              input_tokens: 10,
              cache_read_input_tokens: 2,
              cache_write_input_tokens: 3,
              output_tokens: 5,
              usd_micros: '200',
              estimated_call_count: 0,
            },
    ]);
  },
);

it('[model-price.cache-write-input-fallback] GPT 胜者缓存写入按各败方模型的普通输入价估算成本', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  runtimes.bounded = createFakeLlmRuntime({
    model: 'bounded-cost',
    respond: () => ({
      text: '["need_full_context","需要全文",""]',
    }),
  });
  runtimes.full = createFakeLlmRuntime({
    model: 'us.openai.gpt-6-sol',
    respond: () => ({
      text: '["insert_after","<EOF>","今天开会。"]',
      usage: {
        inputTokens: 100,
        cacheReadInputTokens: 200,
        cacheWriteInputTokens: 1000,
        outputTokens: 50,
      },
    }),
  });
  runtimes.race = createFakeLlmRuntime({
    model: 'us.xai.grok-4.7',
    respond: async () => {
      await pending;
      return { text: '["insert_after","<EOF>","今天开会。"]' };
    },
  });
  runtimes.third = createFakeLlmRuntime({
    model: 'qwen3.8-flash',
    respond: async () => {
      await pending;
      return { text: '["insert_after","<EOF>","今天开会。"]' };
    },
  });
  const { session, state } = makeSession();
  state.draftMachine.append('今天开会。');
  await vi.waitFor(() => expect(state.draftMachine.current().revision).toBe(1));
  await state.finishDraft();
  release();
  await session.drainForShutdown();
  const rows = (
    await getPool().query(`SELECT input_tokens, cache_read_input_tokens,
    cache_write_input_tokens, output_tokens, usd_micros, estimated_call_count
    FROM cost_records WHERE capability = 'llm' AND model = 'us.xai.grok-4.7'`)
  ).rows;
  // 100 × 2.20 + 200 × 0.55 + 1000 × 2.20 + 50 × 6.60 = 2860 micro-USD。
  expect(rows).toEqual([
    {
      input_tokens: 100,
      cache_read_input_tokens: 200,
      cache_write_input_tokens: 1000,
      output_tokens: 50,
      usd_micros: '2860',
      estimated_call_count: 1,
    },
  ]);
  const bailian = (
    await getPool().query(`SELECT input_tokens, cache_read_input_tokens,
    cache_write_input_tokens, output_tokens, usd_micros, estimated_call_count
    FROM cost_records WHERE capability = 'llm' AND model = 'qwen3.8-flash'`)
  ).rows;
  // American price: 100 × 0.15 + 200 × 0.016 + 1000 × 0.15 + 50 × 0.47 = 191.7, rounded up to 192 micro-USD.
  expect(bailian).toEqual([
    {
      input_tokens: 100,
      cache_read_input_tokens: 200,
      cache_write_input_tokens: 1000,
      output_tokens: 50,
      usd_micros: '192',
      estimated_call_count: 1,
    },
  ]);
});
