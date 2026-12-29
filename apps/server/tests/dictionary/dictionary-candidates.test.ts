import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import { LlmError } from '@deepflywheel/llm';
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { completeRefinePrompt } from '../../src/integrations/llm/refine-provider.js';

const { completeMock, requireSessionMock } = vi.hoisted(() => ({
  completeMock: vi.fn<typeof completeRefinePrompt>(),
  requireSessionMock: vi.fn(),
}));

vi.mock('../../src/integrations/llm/refine-provider.js', () => ({
  getFullRefineRuntimes: () => [{ identity: { provider: 'test', model: 'test-model' } }],
  completeRefinePrompt: completeMock,
}));
vi.mock('../../src/platform/http/authenticate.js', () => ({
  requireSession: requireSessionMock,
}));

const { enforceLexemeInvariants, extractLexemes } =
  await import('../../src/modules/dictionary/lexeme-engine.js');
const { registerDictionaryRoutes } = await import('../../src/modules/dictionary/route.js');

/**
 * The model is responsible for judgment, while the code is responsible for ensuring quality.
 *
 * These assertions hold for the layer after the model is returned: they do not depend on any wording of Prompt, so if the model changes,
 * The prompt has been changed, and the provider has changed, but the behavior at this level remains unchanged. The rephrasing of the output constraints in the prompt is only to ensure the output is correct.
 * The real effect comes here.
 */

const INSERTED = '今天中国人民共和过成立了，我们讨论了普瑞塞的定位。';
const AFTER = '开会记录：今天中国人民共和国成立了，我们讨论了普瑞赛的定位。';

describe('词条不变式', () => {
  it('[dictionary.word-present-in-after] 编造出来的词被丢弃——它不在结束正文里', () => {
    expect(
      enforceLexemeInvariants(
        [
          { word: '共和国', heardAs: '共和过' },
          { word: '中华人民共和国', heardAs: '共和过' },
        ],
        INSERTED,
        AFTER,
      ),
    ).toEqual([{ word: '共和国', heardAs: '共和过' }]);
  });

  it('[dictionary.heard-as-present-in-inserted] 误听形不在写入文字里同样丢弃', () => {
    expect(
      enforceLexemeInvariants([{ word: '共和国', heardAs: '共和帼' }], INSERTED, AFTER),
    ).toEqual([]);
    // Misheard shapes can only come from the text written: The context that the user previously entered in the input box is not the recognized result.
    expect(
      enforceLexemeInvariants([{ word: '共和国', heardAs: '开会记录' }], INSERTED, AFTER),
    ).toEqual([]);
  });

  it('[dictionary.word-shape-enforced] 词形校验与手动添加同一口径，长度按自动词条上限', () => {
    const inserted = 'the shortname is bad';
    const after = 'the short name is bad, see https://example.com/x and word';

    expect(
      enforceLexemeInvariants(
        [
          { word: 'https://example.com/x', heardAs: 'shortname' },
          { word: 'x', heardAs: 'shortname' },
          { word: 'is bad,', heardAs: 'shortname' },
          { word: 'short name', heardAs: 'shortname' },
        ],
        inserted,
        after,
      ),
    ).toEqual([{ word: 'short name', heardAs: 'shortname' }]);
    const long = 'a'.repeat(33);

    expect(
      enforceLexemeInvariants([{ word: long, heardAs: 'shortname' }], inserted, `x ${long} y`),
    ).toEqual([]);
  });

  it('[dictionary.rejects-degenerate-candidates] 两侧相同、空串、超长与非字符串都不成立', () => {
    expect(
      enforceLexemeInvariants(
        [
          { word: '共和国', heardAs: '共和国' },
          { word: '', heardAs: '共和过' },
          { word: '共和国', heardAs: '' },
          { word: '共和国', heardAs: 'x'.repeat(81) },
          { word: 123, heardAs: '共和过' },
          null,
          '共和国',
        ],
        INSERTED,
        AFTER,
      ),
    ).toEqual([]);
  });

  it('[dictionary.dedupe-normalized] 归一化后重复的词只留一条', () => {
    expect(
      enforceLexemeInvariants(
        [
          { word: '普瑞赛', heardAs: '普瑞塞' },
          { word: '普瑞赛', heardAs: '普瑞塞' },
        ],
        INSERTED,
        AFTER,
      ),
    ).toHaveLength(1);
  });

  it('[dictionary.sorted-by-after-occurrences] 按在结束正文里的出现次数排序——重复是证据', () => {
    const inserted = '甲词出现一次。乙词出现。乙词出现。';
    const after = '甲词登场一次。乙词登场。乙词登场。';

    expect(
      enforceLexemeInvariants(
        [
          { word: '甲词登场', heardAs: '甲词出现' },
          { word: '乙词登场', heardAs: '乙词出现' },
        ],
        inserted,
        after,
      ).map((term) => term.word),
    ).toEqual(['乙词登场', '甲词登场']);
  });

  it('[dictionary.truncated-to-three] 超过三条按上限截断', () => {
    const words = Array.from({ length: 6 }, (_, index) => `词条${String(index)}`);
    const after = words.join('，');
    const inserted = words.map((word) => `${word}X`).join('，');

    expect(
      enforceLexemeInvariants(
        words.map((word) => ({ word, heardAs: `${word}X` })),
        inserted,
        after,
      ),
    ).toHaveLength(3);
  });

  it.each(["he'kang", 'zhong’guo', 'xi＇an', 'niʼhao'])(
    '[dictionary.preedit-short-circuits] skips a new provisional spelling %s before inference',
    async (token) => {
      completeMock.mockReset();
      await expect(
        extractLexemes({
          insertedText: INSERTED,
          before: { fullFieldContent: INSERTED },
          after: { fullFieldContent: AFTER + token },
        }),
      ).resolves.toEqual([]);
      expect(completeMock).not.toHaveBeenCalled();
    },
  );

  it('[dictionary.unchanged-field-short-circuits] 结束正文仍原样包含写入文字即没改，不调用模型', async () => {
    completeMock.mockReset();

    await expect(
      extractLexemes({
        insertedText: INSERTED,
        before: { fullFieldContent: INSERTED },
        after: { fullFieldContent: `开会记录：${INSERTED}` },
      }),
    ).resolves.toEqual([]);
    expect(completeMock).not.toHaveBeenCalled();
  });
});

describe('POST /v1/dictionary/candidates', () => {
  const payload = {
    requestId: 'lexeme-request-1',
    insertedText: INSERTED,
    before: { fullFieldContent: `开会记录：${INSERTED}` },
    after: { fullFieldContent: AFTER },
    application: { name: 'Notes', identifier: 'com.apple.Notes' },
  };

  function buildApp(): ReturnType<typeof Fastify> {
    const app = Fastify({ logger: false });
    registerDictionaryRoutes(app);
    return app;
  }

  beforeEach(() => {
    completeMock.mockReset();
    requireSessionMock.mockReset().mockImplementation(async (request: { authUser?: unknown }) => {
      request.authUser = {
        id: 'user-lexeme',
        email: 'test@example.com',
        plan: 'free',
        preferences: { ...DEFAULT_MY_PREFERENCES, locale: 'zh-CN' },
        createdAt: '2026-07-22T00:00:00.000Z',
      };
    });
  });

  it('模型判定结果经不变式收敛后返回', async () => {
    completeMock.mockResolvedValue(
      '[{"word":"共和国","heardAs":"共和过","kind":"common"},{"word":"普瑞赛","heardAs":"普瑞塞","kind":"name"},{"word":"开会记录","heardAs":"开会纪录","kind":"term"}]',
    );
    const app = buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/dictionary/candidates',
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      candidates: [{ word: '普瑞赛', heardAs: '普瑞塞' }],
    });
    // Application should be used only within requests: The user segment of Prompt should be included in the request, and no copies should be retained otherwise.
    const user = completeMock.mock.calls[0]?.[0].messages.find(
      (message) => message.role === 'user',
    );

    expect(user?.content).toContain('Notes');
    await app.close();
  });

  it.each([
    ['明天约小王', '明天约小李', '明天', '小王'],
    ['星蓝和月白', '星澜和月柏', '月柏', '星蓝'],
    ['请用 pressay', '请用 Pressay', 'Pressay', 'pressay'],
    ['请用 Ｐressay', '请用 Pressay', 'Pressay', 'Ｐressay'],
    ['用 App-Store', '用 AppStore', 'AppStore', 'App-Store'],
    ['用 App  Store', '用 App Store', 'App Store', 'App  Store'],
    ['请用星蓝', '请用星澜', '开会记录', '星蓝'],
    ['请用星蓝', '请用星澜', '星澜', '请用星蓝'],
  ])(
    '[dictionary.aligned-correction] rejects mismatched pairs %s -> %s (%s)',
    async (insertedText, after, word, heardAs) => {
      completeMock.mockResolvedValue(JSON.stringify([{ word, heardAs, kind: 'name' }]));
      expect(
        await extractLexemes({
          insertedText,
          before: { fullFieldContent: '开会记录：' + insertedText },
          after: { fullFieldContent: '开会记录：' + after },
        }),
      ).toEqual([]);
    },
  );

  it('skips a missing or ambiguous insertion before inference', async () => {
    for (const field of ['other', '星蓝 星蓝']) {
      expect(
        await extractLexemes({
          insertedText: '星蓝',
          before: { fullFieldContent: field },
          after: { fullFieldContent: '星澜' },
        }),
      ).toEqual([]);
    }
    expect(completeMock).not.toHaveBeenCalled();
  });

  it('[dictionary.no-candidates-is-empty-array] 抽不出词返回空数组而不是错误', async () => {
    completeMock.mockResolvedValue('这次没有可收的词。');
    const app = buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/dictionary/candidates',
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ candidates: [] });
    await app.close();
  });

  it('键盘扩展读不到应用身份时不带 application 照常判定', async () => {
    completeMock.mockResolvedValue('[]');
    const app = buildApp();
    const { application: _omitted, ...withoutApplication } = payload;
    const response = await app.inject({
      method: 'POST',
      url: '/v1/dictionary/candidates',
      payload: withoutApplication,
    });

    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it('请求不再接受已移除的光标前后文字段', async () => {
    const app = buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/dictionary/candidates',
      payload: {
        ...payload,
        before: {
          ...payload.before,
          textBeforeCursor: '开会记录：',
          textAfterCursor: '',
        },
      },
    });

    expect(response.statusCode).toBe(400);
    expect(completeMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('[dictionary.rate-limited-per-account] 逐账户 30 次/分钟，第 31 次拒绝且不调用模型', async () => {
    completeMock.mockResolvedValue('这次没有可收的词。');
    const app = buildApp();

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const allowed = await app.inject({
        method: 'POST',
        url: '/v1/dictionary/candidates',
        payload: { ...payload, requestId: `lexeme-burst-${attempt}` },
      });
      expect(allowed.statusCode, `第 ${attempt + 1} 次`).toBe(200);
    }
    const callsBefore = completeMock.mock.calls.length;

    const limited = await app.inject({
      method: 'POST',
      url: '/v1/dictionary/candidates',
      payload: { ...payload, requestId: 'lexeme-burst-final' },
    });

    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'rate_limited' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // This endpoint does not enter the quota pool; rate limiting is the only safeguard: rejected requests must not still trigger an upstream call.
    expect(completeMock.mock.calls.length, '被限流的请求仍然调用了模型').toBe(callsBefore);

    // The budget is bucketed by account, and filling one account does not affect other accounts.
    requireSessionMock.mockImplementation(async (request: { authUser?: unknown }) => {
      request.authUser = {
        id: 'another-lexeme-user',
        email: 'other@example.com',
        plan: 'free',
        preferences: { ...DEFAULT_MY_PREFERENCES, locale: 'zh-CN' },
        createdAt: '2026-07-22T00:00:00.000Z',
      };
    });
    const other = await app.inject({
      method: 'POST',
      url: '/v1/dictionary/candidates',
      payload: { ...payload, requestId: 'lexeme-other' },
    });

    expect(other.statusCode).toBe(200);
    await app.close();
  });

  it('模型 LlmError 映射为 503 upstream_unavailable，不冒充内部错误', async () => {
    completeMock.mockRejectedValue(new LlmError('unavailable', '上游 503', true));
    const app = buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/dictionary/candidates',
      payload,
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: 'upstream_unavailable' });
    await app.close();
  });
});
