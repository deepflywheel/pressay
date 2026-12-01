import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Submission of one questionnaire.
 *
 * The page only displays the questions and options. The language of the platform and interface will be added by the main process. Answers that do not comply with the contract will not be published online.
 * Submission failure records the diagnosis only, without retrying or throwing it to the caller.
 */

const mocks = vi.hoisted(() => ({
  answerOnboardingSurvey: vi.fn(async (_token: string, _body: unknown) => ({
    ok: true as const,
    data: null,
  })),
  getFeatureFlags: vi.fn(),
  accessTokenSnapshot: vi.fn(),
  invalidateSession: vi.fn(),
  accessToken: vi.fn(async (): Promise<string | null> => 'token-1'),
  locale: vi.fn(() => 'zh-CN'),
  event: vi.fn(),
}));

vi.mock('../../src/main/api/api-client.js', () => ({
  apiClient: {
    answerOnboardingSurvey: mocks.answerOnboardingSurvey,
    getFeatureFlags: mocks.getFeatureFlags,
  },
}));
vi.mock('../../src/main/account/auth-store.js', () => ({
  authStore: {
    accessToken: mocks.accessToken,
    accessTokenSnapshot: mocks.accessTokenSnapshot,
    invalidateSession: mocks.invalidateSession,
  },
}));
vi.mock('../../src/main/settings/settings-view.js', () => ({
  resolveInterfaceLocale: mocks.locale,
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { event: mocks.event, log: vi.fn() },
}));

const { readOnboardingSurveyEnabled, submitOnboardingSurveyAnswer } =
  await import('../../src/main/onboarding/onboarding-survey.js');

const platform = process.platform === 'win32' ? 'windows' : 'macos';

describe('问卷一题的提交', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accessToken.mockResolvedValue('token-1');
    mocks.locale.mockReturnValue('zh-CN');
  });

  it('补上平台与界面语言后按契约提交', async () => {
    await submitOnboardingSurveyAnswer({ question: 'source', answer: 'xiaohongshu' });

    expect(mocks.answerOnboardingSurvey).toHaveBeenCalledWith('token-1', {
      question: 'source',
      answer: 'xiaohongshu',
      platform,
      locale: 'zh-CN',
    });
  });

  it('「其他」的自填说明去首尾空白后随答案提交；别的选项带来的说明不出网', async () => {
    await submitOnboardingSurveyAnswer({
      question: 'role',
      answer: 'other',
      otherText: '  产品运营  ',
    });
    await submitOnboardingSurveyAnswer({ question: 'role', answer: 'writer', otherText: '作家' });

    expect(mocks.answerOnboardingSurvey.mock.calls.map((call) => call[1])).toEqual([
      { question: 'role', answer: 'other', otherText: '产品运营', platform, locale: 'zh-CN' },
      { question: 'role', answer: 'writer', platform, locale: 'zh-CN' },
    ]);
  });

  it('题目与选项不配或不是对象都不出网；页面自报的平台不算数', async () => {
    for (const reply of [
      { question: 'role', answer: 'technology' },
      { question: 'source', answer: 'x', platform: 'ios' },
      'source',
      null,
    ]) {
      await submitOnboardingSurveyAnswer(reply);
    }
    // Only the self-reporting platform is legal: The main process only takes the question and options, and the platform fills in according to its own facts.
    expect(mocks.answerOnboardingSurvey).toHaveBeenCalledTimes(1);
    expect(mocks.answerOnboardingSurvey.mock.calls[0]?.[1]).toMatchObject({
      answer: 'x',
      platform,
    });
  });

  it('未登录不提交；提交失败只记一条诊断', async () => {
    mocks.accessToken.mockResolvedValueOnce(null);
    await submitOnboardingSurveyAnswer({ question: 'role', answer: 'writer' });

    expect(mocks.answerOnboardingSurvey).not.toHaveBeenCalled();

    mocks.answerOnboardingSurvey.mockResolvedValueOnce({ ok: false } as never);

    await expect(
      submitOnboardingSurveyAnswer({ question: 'industry', answer: 'media' }),
    ).resolves.toBeUndefined();
    expect(mocks.event).toHaveBeenCalledWith(
      'warn',
      expect.objectContaining({
        eventName: 'desktop.onboarding.survey_answer.failed',
        attrs: { 'survey.question': 'industry' },
      }),
    );
  });
});

describe('问卷开关', () => {
  const session = { userId: 'user-1', token: 'token-1' };

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accessTokenSnapshot.mockResolvedValue(session);
  });

  it('只有明确为 true 的响应启用问卷，关闭、缺字段、超时均回退为 false', async () => {
    for (const flags of [
      { desktopOnboardingSurvey: true },
      { desktopOnboardingSurvey: false },
      {},
    ]) {
      mocks.getFeatureFlags.mockResolvedValueOnce({ ok: true, data: { flags } });
      await expect(readOnboardingSurveyEnabled()).resolves.toBe(
        flags.desktopOnboardingSurvey === true,
      );
    }
    mocks.getFeatureFlags.mockResolvedValueOnce({ ok: false, action: 'network' });

    await expect(readOnboardingSurveyEnabled()).resolves.toBe(false);
    expect(mocks.invalidateSession).not.toHaveBeenCalled();
  });

  it('401 只失效请求对应的会话，同账号重登后收到的旧回执作废', async () => {
    mocks.getFeatureFlags.mockResolvedValue({ ok: false, action: 'reauth' });
    mocks.accessTokenSnapshot
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ...session, token: 'token-2' });

    await expect(readOnboardingSurveyEnabled()).resolves.toBe(false);
    expect(mocks.invalidateSession).not.toHaveBeenCalled();
    await expect(readOnboardingSurveyEnabled()).resolves.toBe(false);
    expect(mocks.invalidateSession).toHaveBeenCalledTimes(1);
  });
});
