// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET_ADMIN_AUDIT_LOGS_RESPONSE_SCHEMA } from '@pressay/contracts';

import { adminApi, ApiError } from './api.js';
import { ADMIN_LOCALE_KEY, LocaleProvider, useI18n } from './i18n.js';
import { App, Audit, Login, Overview, Timing, TimingPage } from './main.js';

/**
 * Accessibility structure of HeroUI Select (React Aria): The description is HeroUI Label (`data-slot="label"`), and the trigger is the button of `aria-haspopup="listbox"`.
 * Accessable Name = Current Value + Description; Options only exist when the pop-up layer is open, and `data-key` is the value written back.
 */
function selectTrigger(label: string): HTMLElement {
  const dropdown = screen.queryByRole('button', { name: (name) => name.startsWith(`${label}:`) });
  if (dropdown) return dropdown;
  const trigger = screen
    .getByText(label, { selector: '[data-slot="label"]' })
    .closest('[data-slot="select"]')
    ?.querySelector<HTMLElement>('[data-slot="select-trigger"]');
  if (!trigger) throw new Error(`没有说明为 ${label} 的下拉`);
  return trigger;
}

function selectedText(label: string): string | null | undefined {
  return selectTrigger(label).querySelector('[data-slot="select-value"], .admin-filter-value')
    ?.textContent;
}

async function openOptions(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
): Promise<HTMLElement[]> {
  const trigger = selectTrigger(label);
  await user.click(trigger);
  return screen.findAllByRole(
    trigger.getAttribute('aria-haspopup') === 'listbox' ? 'option' : 'menuitemradio',
  );
}

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  option: string,
): Promise<void> {
  const trigger = selectTrigger(label);
  await user.click(trigger);
  await user.click(
    await screen.findByRole(
      trigger.getAttribute('aria-haspopup') === 'listbox' ? 'option' : 'menuitemradio',
      { name: option },
    ),
  );
}

const optionKeys = (options: HTMLElement[]) =>
  options.map((option) => option.getAttribute('data-key'));

/** HeroUI button submission states: React Aria pending (aria-disabled, data-pending) with a spinner that changes based on the interface language. */
function expectPending(button: HTMLElement): void {
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(button.hasAttribute('data-pending')).toBe(true);
  expect(within(button).getByRole('status', { name: 'Working…' }).className).toContain(
    'spinner--sm',
  );
}

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((done) => {
      resolve = done;
    }),
    resolve,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

describe('Admin DOM 行为', () => {
  it('未登录时管理入口显示一个可读的 Pressay 独立图标，不拼接文字', () => {
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(
      screen.getByRole('img', { name: 'Pressay' }).classList.contains('admin-login-mark'),
    ).toBe(true);
    expect(screen.queryByText('Pressay')).toBeNull();
  });

  it('账户繁体偏好只在 Admin 呈现为简体，不自动写回账户', () => {
    const sync = vi.fn();
    function AccountLocaleProbe() {
      const { locale, setAccountLocale, registerAccountSync } = useI18n();
      React.useEffect(() => {
        const dispose = registerAccountSync(sync);
        setAccountLocale('zh-TW');
        return dispose;
      }, [setAccountLocale, registerAccountSync]);
      return <span data-testid="account-locale">{locale}</span>;
    }
    render(
      <LocaleProvider>
        <AccountLocaleProbe />
      </LocaleProvider>,
    );

    expect(screen.getByTestId('account-locale').textContent).toBe('zh-CN');
    expect(sync).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(ADMIN_LOCALE_KEY)).toBeNull();
  });

  it.each(['saved', 'system'])('繁体来源 %s 回退简体且选择器只保留中英双语', async (source) => {
    if (source === 'saved') sessionStorage.setItem(ADMIN_LOCALE_KEY, 'zh-TW');
    else vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-Hant-HK');
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(screen.getByLabelText('管理员邮箱')).not.toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '界面语言' }));

    expect(
      screen.getAllByRole('menuitemradio').map((item) => item.getAttribute('data-key')),
    ).toEqual(['system', 'en-US', 'zh-CN']);
    expect(document.documentElement.lang).toBe('zh-CN');

    await user.click(screen.getByRole('menuitemradio', { name: 'English' }));

    expect(screen.getByLabelText('Admin email')).not.toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    const language = screen.getByRole('button', { name: 'Interface language' });

    expect(language.textContent).toBe('English');
    expect(language.querySelector('svg[aria-hidden="true"] path')).toBeTruthy();

    await user.click(language);

    expect(
      screen.getByRole('menuitemradio', { name: 'English' }).getAttribute('aria-checked'),
    ).toBe('true');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(language));
  });

  it('登录流程规范化邮箱，并在验证码输入错误后留在当前步骤且清空输入', async () => {
    const user = userEvent.setup();
    vi.spyOn(adminApi, 'requestCode').mockResolvedValue({
      challengeToken: 'challenge-1',
      resendAfterSeconds: 60,
    });
    vi.spyOn(adminApi, 'verifyCode').mockRejectedValue(
      new ApiError('error.otp_invalid', 400, 'fix_input'),
    );
    render(
      <LocaleProvider>
        <Login onSignedIn={vi.fn()} />
      </LocaleProvider>,
    );

    await user.type(screen.getByLabelText('Admin email'), '  DEV@DF.TEST  ');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await waitFor(() => expect(adminApi.requestCode).toHaveBeenCalledWith('dev@df.test', 'en-US'));
    const code = await screen.findByLabelText('6-digit verification code');

    expect(screen.getByRole('heading', { name: 'Enter verification code' })).toBeTruthy();
    expect(document.getElementById(code.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'We sent a code to dev@df.test',
    );
    // The verification code is HeroUI InputOTP (secondary within the card), and the login card does not have a header.
    expect(code.closest('.input-otp')?.className).toContain('input-otp--secondary');
    expect(screen.queryByText('PRESSAY OPERATIONS')).toBeNull();
    await user.type(code, '123456');
    await user.click(screen.getByRole('button', { name: 'Sign in to Admin' }));

    expect(
      await screen.findByText('The verification code is incorrect. Check it and try again.'),
    ).not.toBeNull();
    expect(code.getAttribute('aria-invalid')).toBe('true');
    expect((code as HTMLInputElement).value).toBe('');
  });

  it('请求与校验期间禁用提交，清洗粘贴验证码，成功前先校验 Admin 权限', async () => {
    const user = userEvent.setup();
    const request = deferred<{ challengeToken: string; resendAfterSeconds: number }>();
    const verify = deferred<Awaited<ReturnType<typeof adminApi.verifyCode>>>();
    const onSignedIn = vi.fn();
    vi.spyOn(adminApi, 'requestCode').mockReturnValue(request.promise);
    vi.spyOn(adminApi, 'verifyCode').mockReturnValue(verify.promise);
    vi.spyOn(adminApi, 'overview').mockResolvedValue({} as never);
    render(
      <LocaleProvider>
        <Login onSignedIn={onSignedIn} />
      </LocaleProvider>,
    );

    await user.type(screen.getByLabelText('Admin email'), 'DEV@DF.TEST');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    // Submit according to the official HeroUI loading example: buttons pending, with sm Spinner included, and the text retains the action name; no duplicate requests are made when pressing again or hitting Enter.
    expectPending(screen.getByRole('button', { name: /Send code/u }));
    await user.click(screen.getByRole('button', { name: /Send code/u }));
    await user.type(screen.getByLabelText('Admin email'), '{Enter}');

    expect(adminApi.requestCode).toHaveBeenCalledTimes(1);
    request.resolve({ challengeToken: 'challenge-1', resendAfterSeconds: 60 });

    const code = await screen.findByLabelText('6-digit verification code');
    await user.type(code, '12a34b567');

    expect((code as HTMLInputElement).value).toBe('123456');
    await user.click(screen.getByRole('button', { name: 'Sign in to Admin' }));
    expectPending(screen.getByRole('button', { name: /Sign in to Admin/u }));
    await user.click(screen.getByRole('button', { name: /Sign in to Admin/u }));

    expect(adminApi.verifyCode).toHaveBeenCalledTimes(1);
    verify.resolve({
      session: { accessToken: 'browser.token-1', expiresAt: '2099-01-01T00:00:00.000Z' },
      user: { id: 'user-1', email: 'dev@df.test' },
    } as never);

    await waitFor(() => expect(adminApi.overview).toHaveBeenCalledWith('browser.token-1'));

    expect(onSignedIn).toHaveBeenCalledWith({ token: 'browser.token-1' });
  });

  it('非 Admin 邮箱通过验证码后吊销已签发的服务端会话，不留孤儿会话', async () => {
    const user = userEvent.setup();
    const onSignedIn = vi.fn();
    vi.spyOn(adminApi, 'requestCode').mockResolvedValue({
      challengeToken: 'challenge-1',
      resendAfterSeconds: 60,
    });
    vi.spyOn(adminApi, 'verifyCode').mockResolvedValue({
      session: { accessToken: 'browser.token-1', expiresAt: '2099-01-01T00:00:00.000Z' },
      user: { id: 'user-1', email: 'outsider@example.com' },
    } as never);
    vi.spyOn(adminApi, 'overview').mockRejectedValue(
      new ApiError('error.forbidden', 403, 'give_up'),
    );
    const signOut = vi.spyOn(adminApi, 'signOut').mockResolvedValue(null);
    render(
      <LocaleProvider>
        <Login onSignedIn={onSignedIn} />
      </LocaleProvider>,
    );

    await user.type(screen.getByLabelText('Admin email'), 'outsider@example.com');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await user.type(await screen.findByLabelText('6-digit verification code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Sign in to Admin' }));

    await waitFor(() => expect(signOut).toHaveBeenCalledWith('browser.token-1'));

    expect(onSignedIn).not.toHaveBeenCalled();
    expect(localStorage.getItem('pressay.admin.binding')).toBeNull();
    expect(await screen.findByText('This session does not have Admin access.')).not.toBeNull();
  });

  it('探权失败但吊销也失败时仍走失败 UI，吊销是尽力而为不阻断', async () => {
    const user = userEvent.setup();
    const onSignedIn = vi.fn();
    vi.spyOn(adminApi, 'requestCode').mockResolvedValue({
      challengeToken: 'challenge-1',
      resendAfterSeconds: 60,
    });
    vi.spyOn(adminApi, 'verifyCode').mockResolvedValue({
      session: { accessToken: 'browser.token-1', expiresAt: '2099-01-01T00:00:00.000Z' },
      user: { id: 'user-1', email: 'outsider@example.com' },
    } as never);
    vi.spyOn(adminApi, 'overview').mockRejectedValue(
      new ApiError('error.forbidden', 403, 'give_up'),
    );
    vi.spyOn(adminApi, 'signOut').mockRejectedValue(
      new ApiError('error.retry_later', 503, 'retry_later'),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(
      <LocaleProvider>
        <Login onSignedIn={onSignedIn} />
      </LocaleProvider>,
    );

    await user.type(screen.getByLabelText('Admin email'), 'outsider@example.com');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await user.type(await screen.findByLabelText('6-digit verification code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Sign in to Admin' }));

    expect(await screen.findByText('This session does not have Admin access.')).not.toBeNull();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('概览显示口述零编辑率和观察失败率', () => {
    const base = {
      totalUsers: 0,
      activeUsersLast7Days: 0,
      runsThisPeriod: 0,
      wordsThisPeriod: 0,
      quotaExhaustedUsers: 0,
      betaProGrantCount: 0,
      directDeliverySuccesses: 12,
      dictationObservation: { total: 10, unmodified: 2, modified: 1 },
      stopKeyToDeliveryMs: {
        sampleCount: 0,
        avgMs: null,
        maxMs: null,
        minMs: null,
        p80Ms: null,
        p90Ms: null,
        p95Ms: null,
      },
      stopKeyToFailedMs: { sampleCount: 0, avgMs: null, maxMs: null, minMs: null },
      clientLocalOver600MsSampleCount: 0,
      networkTransferOver400MsSampleCount: 0,
      stopKeyToAsrFinishedOver600MsSampleCount: 0,
      finalReceivedToDeliveryOver100MsSampleCount: 0,
      llmRetryDeliverySampleCount: 0,
      llmFailedDeliverySampleCount: 0,
      llmTimeoutDeliverySampleCount: 0,
      llmFailedDeliveryMaxMs: null,
      deliveryWithoutLlmFailureMaxMs: null,
      deliverySamples: [],
      periodEndsAt: '2026-09-01T00:00:00.000Z',
    };
    render(
      <LocaleProvider>
        <Overview data={base} users={[]} />
      </LocaleProvider>,
    );

    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.queryByText(/Composer|编辑区|編輯區/u)).toBeNull();
    expect(screen.getByText('66.7%')).toBeTruthy();
    expect(screen.getByText('70.0%')).toBeTruthy();
  });

  it('恢复的 session 被服务端判定需重新认证时清理 token 并回到登录页', async () => {
    localStorage.setItem(
      'pressay.admin.binding',
      JSON.stringify({ token: 'browser.expired-token' }),
    );
    vi.spyOn(adminApi, 'me').mockRejectedValue(new ApiError('error.sign_in', 401, 'reauth'));
    vi.spyOn(adminApi, 'overview').mockResolvedValue({} as never);
    vi.spyOn(adminApi, 'users').mockResolvedValue({ users: [] });
    vi.spyOn(adminApi, 'auditLogs').mockResolvedValue({ logs: [] });
    vi.spyOn(adminApi, 'speechProviders').mockResolvedValue({} as never);

    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );

    expect(await screen.findByRole('button', { name: 'Send code' })).not.toBeNull();
    expect(localStorage.getItem('pressay.admin.binding')).toBeNull();
  });
});

const timingOverview = {
  dictationCancelledSampleCount: 3,
  dictationEmptySampleCount: 5,
  totalUsers: 12,
  activeUsersLast7Days: 8,
  runsThisPeriod: 20,
  wordsThisPeriod: 2000,
  quotaExhaustedUsers: 0,
  betaProGrantCount: 3,
  directDeliverySuccesses: 18,
  dictationObservation: { total: 0, unmodified: 0, modified: 0 },
  stopKeyToTerminalMs: { sampleCount: 6, p50Ms: 1000, p95Ms: 2300, p99Ms: 2390, maxMs: 2400 },
  stopKeyToDeliveryMs: {
    sampleCount: 4,
    p50Ms: 1000,
    avgMs: 1250.25,
    minMs: 0,
    maxMs: 2400,
    p80Ms: 2000,
    p90Ms: 2200,
    p95Ms: 2300,
    p99Ms: 2390,
  },
  stopKeyToFailedMs: { sampleCount: 2, avgMs: 3500.5, minMs: 3000, maxMs: 4001 },
  clientLocalOver600MsSampleCount: 0,
  networkTransferOver400MsSampleCount: 0,
  stopKeyToAsrFinishedOver600MsSampleCount: 0,
  finalReceivedToDeliveryOver100MsSampleCount: 0,
  llmRetryDeliverySampleCount: 0,
  llmFailedDeliverySampleCount: 0,
  llmTimeoutDeliverySampleCount: 0,
  llmFailedDeliveryMaxMs: null,
  deliveryWithoutLlmFailureMaxMs: null,
  deliverySamples: [],
  periodEndsAt: '2026-10-05T00:00:00.000Z',
};

it('管理侧栏只展示完整字标，概览显示十张运营卡片，切换耗时页可刷新指标', async () => {
  const user = userEvent.setup();
  localStorage.setItem('pressay.admin.binding', JSON.stringify({ token: 'browser.token-1' }));
  vi.spyOn(adminApi, 'me').mockResolvedValue({
    user: { email: 'admin@example.com' },
    preferences: { locale: 'en-US' },
  } as never);
  const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue(timingOverview);
  vi.spyOn(adminApi, 'users').mockResolvedValue({ users: [] });
  vi.spyOn(adminApi, 'auditLogs').mockResolvedValue({ logs: [] });
  vi.spyOn(adminApi, 'speechProviders').mockResolvedValue({} as never);
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findByText('Users (cumulative)');

  expect(await screen.findAllByRole('article')).toHaveLength(10);
  expect(screen.getByRole('img', { name: 'Pressay' }).classList.contains('admin-wordmark')).toBe(
    true,
  );
  expect(screen.queryByText('Pressay')).toBeNull();
  expect(screen.getByText('admin@example.com').closest('.admin-identity')).not.toBeNull();
  expect(screen.getAllByText('admin@example.com')).toHaveLength(1);
  expect(screen.queryByText(/Time from stop/)).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Timing' }));

  expect(screen.getByRole('heading', { name: 'Timing' })).toBeTruthy();
  await screen.findByText('Time from stop to terminal in ms (P95)');
  const cards = screen.getAllByRole('article');

  expect(cards).toHaveLength(19);
  expect(cards.map((card) => card.querySelector('small')?.textContent)).toEqual([
    'Dictation delivery samples',
    'Dictation failure samples',
    'Dictation cancellation samples',
    'Dictation silent-audio samples',
    'Time from stop to terminal in ms (P50)',
    'Time from stop to terminal in ms (P95)',
    'Time from stop to terminal in ms (P99)',
    'Time from stop to terminal in ms (Max)',
    ...['P50', 'P95', 'P99', 'Max'].map(
      (key) => `Time from stop shortcut press to client sending stop in ms (${key})`,
    ),
    'File ASR fallback samples',
    'LLM failure samples',
    'LLM timeout samples',
    'LLM retry samples',
    'final_received_to_delivery_ms > 100 samples',
    'Network transfer time > 400ms samples',
    'Dictations with Opus failure',
  ]);
  expect(within(cards[0]!).getByText('4')).toBeTruthy();
  expect(within(cards[4]!).getByText('1,000')).toBeTruthy();
  expect(within(cards[1]!).getByText('2')).toBeTruthy();
  expect(within(cards[2]!).getByText('3')).toBeTruthy();
  expect(
    screen.getByText(/failed task samples \+ cancelled task samples \+ silent-audio task samples/),
  ).toBeTruthy();
  overview.mockResolvedValue({
    ...timingOverview,
    stopKeyToDeliveryMs: { ...timingOverview.stopKeyToDeliveryMs, sampleCount: 12345 },
  });
  await user.click(screen.getByRole('button', { name: 'Refresh' }));

  expect(await screen.findByText('12,345')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Overview' }));

  expect(screen.getAllByRole('article')).toHaveLength(10);
  expect(screen.queryByText(/sample count/)).toBeNull();
});

it.each([
  ['en-US', 'Dictations with Opus failure', 'Dictation failure samples'],
  ['zh-CN', 'Opus 失败口述次数', '口述失败样本数'],
])(
  'pressay-rf-2026-10-30-3：%s 的末尾 Opus 卡片按事件去重，失败总数包含全部失败',
  async (locale, title, failureTitle) => {
    sessionStorage.setItem(ADMIN_LOCALE_KEY, locale!);
    const rows = Array.from({ length: 15 }, (_, index) => ({
      clientEventId: `event-${index}`,
      outcome: 'failed' as const,
      reason: 'audio_encoding_failed',
      stopKeyToDeliveryMs: null,
    }));
    const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue({
      ...timingOverview,
      stopKeyToFailedMs: { ...timingOverview.stopKeyToFailedMs, sampleCount: 17 },
      deliverySamples: [
        ...rows,
        rows[0]!,
        { clientEventId: 'unknown', outcome: 'failed', reason: null, stopKeyToDeliveryMs: null },
        {
          clientEventId: 'network',
          outcome: 'failed',
          reason: 'connection_failed',
          stopKeyToDeliveryMs: null,
        },
        {
          clientEventId: 'recovered',
          outcome: 'delivered',
          reason: 'audio_encoding_failed',
          stopKeyToDeliveryMs: null,
        },
      ],
    });
    const { rerender } = render(
      <LocaleProvider>
        <TimingPage token="test-token" refreshKey={0} />
      </LocaleProvider>,
    );
    const opusCard = (await screen.findByText(title!)).closest('article')!;

    expect(within(opusCard).getByText('15')).toBeTruthy();
    expect(screen.getAllByRole('article').at(-1)).toBe(opusCard);
    expect(
      within(screen.getByText(failureTitle!).closest('article')!).getByText('17'),
    ).toBeTruthy();
    expect(screen.getAllByRole('article')).toHaveLength(19);
    overview.mockResolvedValue({ ...timingOverview, deliverySamples: [] });
    rerender(
      <LocaleProvider>
        <TimingPage token="test-token" refreshKey={1} />
      </LocaleProvider>,
    );
    await waitFor(() =>
      expect(within(screen.getByText(title!).closest('article')!).getByText('0')).toBeTruthy(),
    );
  },
);

it('耗时两个 tab 分隔概览与详情，筛选和刷新保留当前 tab', async () => {
  const user = userEvent.setup();
  const first = {
    ...timingOverview,
    timingFilters: {
      versions: ['1.10.0'],
      version: '1.10.0',
      userIds: [],
      userId: 'all',
      since: '2026-10-10T00:00:00.000Z',
      until: '2026-10-11T00:00:00.000Z',
    },
  };
  const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue(first);
  const sample = vi.spyOn(adminApi, 'timingSample').mockImplementation(() => new Promise(() => {}));
  const { rerender } = render(
    <LocaleProvider>
      <TimingPage token="test-token" refreshKey={0} />
    </LocaleProvider>,
  );
  await screen.findByRole('tab', { name: 'Overview' });
  await screen.findByText('Dictation delivery samples');

  expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('heading', { name: 'Timing details' })).toBeNull();
  expect(sample).not.toHaveBeenCalled();

  await user.click(screen.getByRole('tab', { name: 'Details' }));

  expect(screen.queryByText('Dictation delivery samples')).toBeNull();
  expect(screen.getByText('No task samples in this period.')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Timing details' })).toBeNull();
  await choose(user, 'Operating system', 'macOS');
  await screen.findByText('No task samples in this period.');

  expect(screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected')).toBe('true');
  rerender(
    <LocaleProvider>
      <TimingPage token="test-token" refreshKey={1} />
    </LocaleProvider>,
  );
  await screen.findByText('No task samples in this period.');

  expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({ timingPlatform: 'macos' });
  const detailsTab = screen.getByRole('tab', { name: 'Details' });
  detailsTab.focus();
  await user.keyboard('{Home}');

  expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('heading', { name: 'Timing details' })).toBeNull();
});

it.each([0, 1, 1234])('LLM 超时样本数显示 %i', (count) => {
  render(
    <LocaleProvider>
      <Timing
        token="test-token"
        data={{
          ...timingOverview,
          llmTimeoutDeliverySampleCount: count,
        }}
      />
    </LocaleProvider>,
  );
  const card = screen.getByText('LLM timeout samples').closest('article')!;

  expect(within(card).getByText(new Intl.NumberFormat('en-US').format(count))).toBeTruthy();
  expect(screen.getAllByRole('article')[14]).toBe(card);
});

it.each([
  ['en-US', 'LLM timeout samples'],
  ['zh-CN', 'LLM 超时样本数'],
])('LLM 超时样本以 %s 显示准确标题', (locale, title) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale!);
  render(
    <LocaleProvider>
      <Timing token="test-token" data={{ ...timingOverview, llmTimeoutDeliverySampleCount: 1 }} />
    </LocaleProvider>,
  );

  expect(within(screen.getByText(title!).closest('article')!).getByText('1')).toBeTruthy();
});

it.each(['en-US', 'zh-CN'])('耗时页 %s 的新计数卡片展示整数与固定顺序', (locale) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  render(
    <LocaleProvider>
      <Timing
        token="test-token"
        data={{
          ...timingOverview,
          stopKeyToAsrFinishedOver600MsSampleCount: 1234,
          finalReceivedToDeliveryOver100MsSampleCount: 2345,
          networkTransferOver400MsSampleCount: 5678,
          stopKeyToAsrFinishedMs: { sampleCount: 10, p50Ms: 1, p95Ms: 2, p99Ms: 3, maxMs: 4 },
          stopKeyToStopSentMs: { sampleCount: 10, p50Ms: 250, p95Ms: 450, p99Ms: 490, maxMs: 500 },
          fileAsrEnabledSampleCount: 1234,
          llmRetryDeliverySampleCount: 0,
        }}
      />
    </LocaleProvider>,
  );
  const cards = screen.getAllByRole('article');

  expect(cards).toHaveLength(19);
  for (const [index, value] of [1000, 2300, 2390, 2400].entries()) {
    expect(
      within(cards[index + 4]!).getByText(
        new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value),
      ),
    ).toBeTruthy();
  }
  for (const [index, key] of ['P50', 'P95', 'P99', 'Max'].entries()) {
    expect(cards[index + 8]!.querySelector('small')!.textContent).toBe(
      locale === 'en-US'
        ? `Time from stop shortcut press to client sending stop in ms (${key})`
        : `按下结束快捷键到客户端发出 stop(${key})`,
    );
    expect(within(cards[index + 8]!).getByText(String([250, 450, 490, 500][index]))).toBeTruthy();
  }

  expect(screen.queryByText(/ASR.*600|asr_finished_ms > 600/)).toBeNull();
  expect(cards[12]!.querySelector('small')!.textContent).toBe(
    locale === 'en-US' ? 'File ASR fallback samples' : '文本ASR启用样本数',
  );
  expect(within(cards[12]!).getByText('1,234')).toBeTruthy();
  expect(cards[15]!.querySelector('small')!.textContent).toBe(
    locale === 'en-US' ? 'LLM retry samples' : 'LLM 重试样本数',
  );
  expect(within(cards[15]!).getByText('0')).toBeTruthy();
  expect(cards[16]!.querySelector('small')!.textContent).toBe(
    locale === 'en-US'
      ? 'final_received_to_delivery_ms > 100 samples'
      : '最终文本上屏 > 100 ms 样本数',
  );
  expect(within(cards[16]!).getByText('2,345')).toBeTruthy();
  expect(within(cards[17]!).getByText('5,678')).toBeTruthy();
  expect(cards[17]!.querySelector('small')!.textContent).toBe(
    locale === 'en-US' ? 'Network transfer time > 400ms samples' : '网络传输延时 > 400 ms 样本数',
  );
  expect(cards.slice(4, 8).map((card) => card.querySelector('small')!.textContent)).toEqual(
    locale === 'en-US'
      ? [
          'Time from stop to terminal in ms (P50)',
          'Time from stop to terminal in ms (P95)',
          'Time from stop to terminal in ms (P99)',
          'Time from stop to terminal in ms (Max)',
        ]
      : [
          '按下结束快捷键到终态(P50)',
          '按下结束快捷键到终态(P95)',
          '按下结束快捷键到终态(P99)',
          '按下结束快捷键到终态(Max)',
        ],
  );
  expect(screen.queryByText(/Client local time > 600ms|Failure rate|失败率/)).toBeNull();
  expect(screen.queryByText(/sample count/)).toBeNull();
  expect(screen.queryByText(/stop to failure in ms|结束录音后失败毫秒数/)).toBeNull();
});

it('全部样本无有效计时时耗时显示破折号、计数显示零', () => {
  render(
    <LocaleProvider>
      <Timing
        token="test-token"
        data={{
          ...timingOverview,
          stopKeyToTerminalMs: {
            sampleCount: 0,
            p50Ms: null,
            p95Ms: null,
            p99Ms: null,
            maxMs: null,
          },
          stopKeyToDeliveryMs: {
            sampleCount: 0,
            avgMs: null,
            minMs: null,
            maxMs: null,
            p80Ms: null,
            p90Ms: null,
            p95Ms: null,
          },
        }}
      />
    </LocaleProvider>,
  );
  for (const suffix of ['P50', 'P95', 'P99', 'Max']) {
    expect(
      within(
        screen.getByText(`Time from stop to terminal in ms (${suffix})`).closest('article')!,
      ).getByText('—'),
    ).toBeTruthy();
  }

  expect(
    within(screen.getByText('Dictation delivery samples').closest('article')!).getByText('0'),
  ).toBeTruthy();
});

it.each([
  [0, 0, 0, '—', '—'],
  [4, 0, 0, '—', '100.0%'],
  [4, 4, 0, '100.0%', '0.0%'],
  [4, 0, 4, '0.0%', '0.0%'],
  [5, 2, 1, '66.7%', '40.0%'],
  [3, 1, 1, '50.0%', '33.3%'],
])(
  '口述总数 %i、未修改 %i、修改 %i 的空值和边界百分比',
  (total, unmodified, modified, zeroEdit, failure) => {
    render(
      <LocaleProvider>
        <Overview
          data={{ ...timingOverview, dictationObservation: { total, unmodified, modified } }}
          users={[]}
        />
      </LocaleProvider>,
    );

    expect(
      within(screen.getByText('Dictation zero-edit rate (UTC week)').closest('article')!).getByText(
        zeroEdit,
      ),
    ).toBeTruthy();
    expect(
      within(
        screen.getByText('Dictation observation failure rate (UTC week)').closest('article')!,
      ).getByText(failure),
    ).toBeTruthy();
  },
);

it.each([['zh-CN', '口述零编辑率（UTC本周）', '口述观察失败率（UTC本周）']])(
  '口述指标支持 %s',
  (locale, zeroEdit, failure) => {
    sessionStorage.setItem(ADMIN_LOCALE_KEY, locale!);
    render(
      <LocaleProvider>
        <Overview data={timingOverview} users={[]} />
      </LocaleProvider>,
    );

    expect(screen.getByText(zeroEdit!)).toBeTruthy();
    expect(screen.getByText(failure!)).toBeTruthy();
  },
);

it.each(['en-US', 'zh-CN'])('四类口述计数与备注以 %s 展示且不再显示总数卡片', (locale) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  render(
    <LocaleProvider>
      <Timing
        token="test-token"
        data={{
          ...timingOverview,
          dictationCancelledSampleCount: 1234,
          dictationEmptySampleCount: 0,
        }}
      />
    </LocaleProvider>,
  );
  const cards = screen.getAllByRole('article');

  expect(cards.slice(0, 4).map((card) => card.querySelector('small')?.textContent)).toEqual(
    locale === 'zh-CN'
      ? ['口述交付样本数', '口述失败样本数', '口述主动取消样本数', '口述音频无声样本数']
      : [
          'Dictation delivery samples',
          'Dictation failure samples',
          'Dictation cancellation samples',
          'Dictation silent-audio samples',
        ],
  );
  expect(
    cards.slice(0, 4).map((card) => card.querySelector('[data-metric-value]')?.textContent),
  ).toEqual(['4', '2', '1,234', '0']);
  expect(
    screen.queryByText(locale === 'zh-CN' ? '口述总样本数' : 'Dictation total samples', {
      selector: 'small',
    }),
  ).toBeNull();
  expect(document.querySelector('.timing-definition li')?.textContent).toBe(
    locale === 'zh-CN'
      ? '任务总样本数 = 任务交付样本数 + 任务失败样本数 + 任务主动取消样本数 + 任务音频无声样本数。待补报事件收到后补入。'
      : 'Total task samples = delivered task samples + failed task samples + cancelled task samples + silent-audio task samples. Pending reports are included upon receipt.',
  );
});

it('旧服务端缺失新增指标时显示未知，真实零值保留', () => {
  const { rerender } = render(
    <LocaleProvider>
      <Timing
        token="test-token"
        data={{
          ...timingOverview,
          dictationCancelledSampleCount: undefined,
          dictationEmptySampleCount: undefined,
          stopKeyToTerminalMs: undefined,
        }}
      />
    </LocaleProvider>,
  );
  for (const title of [
    'Dictation cancellation samples',
    'Dictation silent-audio samples',
    'Time from stop to terminal in ms (P99)',
  ]) {
    expect(within(screen.getByText(title).closest('article')!).getByText('—')).toBeTruthy();
  }
  rerender(
    <LocaleProvider>
      <Timing
        token="test-token"
        data={{
          ...timingOverview,
          dictationCancelledSampleCount: 0,
          dictationEmptySampleCount: 0,
          stopKeyToTerminalMs: { sampleCount: 1, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 },
        }}
      />
    </LocaleProvider>,
  );
  for (const title of [
    'Dictation cancellation samples',
    'Dictation silent-audio samples',
    'Time from stop to terminal in ms (P99)',
  ]) {
    expect(within(screen.getByText(title).closest('article')!).getByText('0')).toBeTruthy();
  }
});

it.each([
  [
    'en-US',
    [
      'Users (cumulative)',
      'Beta Pro claims (cumulative)',
      'Monthly Pro users (all time)',
      'Annual Pro users (all time)',
      'Active users (rolling 7 days)',
      'Direct inserts (rolling 7 days)',
      'Words (UTC week)',
      'Quota exhausted (UTC week)',
      'Dictation zero-edit rate (UTC week)',
      'Dictation observation failure rate (UTC week)',
    ],
  ],
  [
    'zh-CN',
    [
      '用户（累计）',
      '公测 Pro 领取（累计）',
      '月付Pro用户（累计）',
      '年付Pro用户（累计）',
      '活跃用户（近7天滚动）',
      '直写成功（近7天滚动）',
      '字数（UTC本周）',
      '额度耗尽（UTC 本周）',
      '口述零编辑率（UTC本周）',
      '口述观察失败率（UTC本周）',
    ],
  ],
])('概览 %s 的十张卡片按统计范围标注且保持顺序', (locale, labels) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  const { container } = render(
    <LocaleProvider>
      <Overview data={timingOverview} users={[]} />
    </LocaleProvider>,
  );

  expect(
    Array.from(container.querySelectorAll('.metrics article small'), (label) => label.textContent),
  ).toEqual(labels);
});

it('耗时筛选默认最新版本与 UTC 今天，切换平台时旧响应不能回填', async () => {
  const user = userEvent.setup();
  const slow = deferred<typeof timingOverview>();
  const first = {
    ...timingOverview,
    timingFilters: {
      versions: ['1.10.0', '1.9.0'],
      version: '1.10.0',
      userIds: [],
      userId: 'all',
      since: '2026-10-10T00:00:00.000Z',
      until: '2026-10-11T00:00:00.000Z',
    },
  };
  const next = { ...first, stopKeyToDeliveryMs: { ...first.stopKeyToDeliveryMs, sampleCount: 8 } };
  const overview = vi
    .spyOn(adminApi, 'overview')
    .mockResolvedValueOnce(first)
    .mockImplementationOnce(() => slow.promise)
    .mockResolvedValueOnce(next);
  render(
    <LocaleProvider>
      <TimingPage token="test-token" refreshKey={0} />
    </LocaleProvider>,
  );
  await waitFor(() => expect(selectedText('Client version')).toBe('1.10.0'));

  expect(overview.mock.calls[0]?.[1]).toMatchObject({ timingDays: 1, timingPlatform: 'all' });

  await choose(user, 'Operating system', 'macOS');

  expect(screen.queryByText('Dictation delivery samples')).toBeNull();
  await choose(user, 'Operating system', 'Windows');
  await waitFor(() =>
    expect(
      within(screen.getByText('Dictation delivery samples').closest('article')!).getByText('8'),
    ).toBeTruthy(),
  );
  slow.resolve({
    ...first,
    stopKeyToDeliveryMs: { ...first.stopKeyToDeliveryMs, sampleCount: 99 },
  });
  await Promise.resolve();

  expect(screen.queryByText('99')).toBeNull();
  expect(overview.mock.calls[2]?.[1]).toMatchObject({ timingDays: 1, timingPlatform: 'windows' });
  expect(optionKeys(await openOptions(user, 'Client version'))).toEqual(['1.10.0', '1.9.0']);
  expect(screen.queryByRole('menuitemradio', { name: 'Version not recorded' })).toBeNull();

  await user.keyboard('{Escape}');

  expect(optionKeys(await openOptions(user, 'Result'))).toEqual([
    'all',
    'delivered',
    'failed',
    'cancelled',
    'empty',
  ]);
  await user.click(screen.getByRole('menuitemradio', { name: 'Failed' }));
  await waitFor(() =>
    expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({ timingOutcome: 'failed' }),
  );
});

it('UTC 日期范围依次提供 1、2、3、7 天、1 月和 1 年，版本仅提供已记录选项', async () => {
  const user = userEvent.setup();
  const first = {
    ...timingOverview,
    timingFilters: {
      versions: ['1.10.0'],
      version: '1.10.0',
      userIds: [],
      userId: 'all',
      since: '2026-10-10T00:00:00.000Z',
      until: '2026-10-11T00:00:00.000Z',
    },
  };
  const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue(first);
  render(
    <LocaleProvider>
      <TimingPage token="test-token" refreshKey={0} />
    </LocaleProvider>,
  );
  await waitFor(() => expect(selectedText('Client version')).toBe('1.10.0'));
  const filterRow = screen.getByRole('region', { name: 'Timing' });
  // The five filters all have dropdown menus with visible descriptions: the triggers are immediately followed by descriptions, and the accessible names contain the descriptions (readable by screen readers to identify which filter).
  const triggers = within(filterRow).getAllByRole('button');

  expect(triggers).toHaveLength(6);
  expect(
    triggers.every((trigger) =>
      ['true', 'menu'].includes(trigger.getAttribute('aria-haspopup') ?? ''),
    ),
  ).toBe(true);
  for (const label of [
    'Mode',
    'UTC date range',
    'Client version',
    'Operating system',
    'User',
    'Result',
  ]) {
    expect(within(filterRow).getByRole('button', { name: new RegExp(label) })).toBe(
      selectTrigger(label),
    );
  }

  expect(optionKeys(await openOptions(user, 'UTC date range'))).toEqual([
    '1',
    '2',
    '3',
    '7',
    '30',
    '365',
  ]);
  await user.click(screen.getByRole('menuitemradio', { name: 'Last 7 UTC days' }));
  await waitFor(() => expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({ timingDays: 7 }));
  await choose(user, 'UTC date range', 'Last 1 month');
  await waitFor(() => expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({ timingDays: 30 }));

  expect(selectedText('UTC date range')).toBe('Last 1 month');
  await choose(user, 'UTC date range', 'Last 1 year');
  await waitFor(() => expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({ timingDays: 365 }));

  expect(selectedText('UTC date range')).toBe('Last 1 year');
  expect(optionKeys(await openOptions(user, 'Client version'))).toEqual(['1.10.0']);
  expect(screen.queryByRole('menuitemradio', { name: 'Version not recorded' })).toBeNull();
});

it('用户筛选显示邮箱，默认所有，切换后概览与详情共用账户 ID', async () => {
  const accountId = '123e4567-e89b-42d3-a456-426614174000';
  const response = {
    ...timingOverview,
    timingFilters: {
      versions: ['1.10.0'],
      version: '1.10.0',
      userIds: [accountId, 'missing-account'],
      userId: 'all',
      since: '2026-10-10T00:00:00.000Z',
      until: '2026-10-11T00:00:00.000Z',
    },
  };
  const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue(response);
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <TimingPage
        token="test-token"
        refreshKey={0}
        users={[{ id: accountId, email: 'owner@example.com' }]}
      />
    </LocaleProvider>,
  );
  await screen.findByText('Dictation delivery samples');

  expect(selectedText('User')).toBe('All users');
  expect(optionKeys(await openOptions(user, 'User'))).toEqual(['all', accountId]);
  await user.click(screen.getByRole('menuitemradio', { name: 'owner@example.com' }));
  await waitFor(() =>
    expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({ timingUserId: accountId }),
  );
  await screen.findByText('Dictation delivery samples');
  await user.click(screen.getByRole('tab', { name: 'Details' }));

  expect(screen.getByText('No task samples in this period.')).toBeTruthy();
  expect(selectedText('User')).toBe('owner@example.com');
});

it.each([
  [
    'en-US',
    '10-14 – 10-15',
    'UTC date range',
    [
      'Last 1 UTC day',
      'Last 2 UTC days',
      'Last 3 UTC days',
      'Last 7 UTC days',
      'Last 1 month',
      'Last 1 year',
    ],
  ],
  [
    'zh-CN',
    '10-14 至 10-15',
    'UTC 日期范围',
    ['最近1天', '最近2天', '最近3天', '最近7天', '最近1月', '最近1年'],
  ],
])('%s 保留最近几天筛选，不展示具体日期范围', async (locale, expected, label, options) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  vi.spyOn(adminApi, 'overview').mockResolvedValue({
    ...timingOverview,
    timingFilters: {
      versions: ['1.10.0'],
      version: '1.10.0',
      userIds: [],
      userId: 'all',
      since: '2026-10-14T00:00:00.000Z',
      until: '2026-10-16T00:00:00.000Z',
    },
  });
  render(
    <LocaleProvider>
      <TimingPage token="test-token" refreshKey={0} />
    </LocaleProvider>,
  );
  await screen.findByText(locale === 'zh-CN' ? '口述交付样本数' : 'Dictation delivery samples');

  expect(screen.queryByText(expected)).toBeNull();
  expect(
    (await openOptions(userEvent.setup(), label!)).map((option) => option.textContent),
  ).toEqual(options);
  expect(screen.queryByText(/UTC 2026-10-14/)).toBeNull();
});

function signedInApp(overrides: { me?: Promise<never> | Promise<unknown> } = {}) {
  localStorage.setItem('pressay.admin.binding', JSON.stringify({ token: 'browser.token-1' }));
  vi.spyOn(adminApi, 'me').mockImplementation(
    () =>
      (overrides.me ??
        Promise.resolve({
          user: { email: 'admin@example.com' },
          preferences: { locale: 'en-US' },
        })) as never,
  );
  vi.spyOn(adminApi, 'overview').mockResolvedValue(timingOverview);
  vi.spyOn(adminApi, 'users').mockResolvedValue({ users: [] });
  vi.spyOn(adminApi, 'auditLogs').mockResolvedValue({ logs: [] });
  vi.spyOn(adminApi, 'speechProviders').mockResolvedValue({} as never);
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue({
    items: [],
    openCount: 0,
    nextBefore: null,
  });
}

it('整页加载取 HeroUI Skeleton 按指标卡形状占位，读屏只听到一句短状态，取回后骨架退场', async () => {
  const me = deferred<unknown>();
  signedInApp({ me: me.promise });
  const { container } = render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  const status = await screen.findByRole('status');

  expect(status.textContent).toBe('Loading production data…');
  // Skeleton block inert: Not visible or focusable for screen readers; eight indicator cards and a list of items to be focused are each occupied, with old data not displayed.
  const skeleton = container.querySelector('[inert]')!;

  expect(skeleton.getAttribute('aria-hidden')).toBe('true');
  expect(skeleton.querySelectorAll('.metrics > .rounded-2xl')).toHaveLength(10);
  expect(skeleton.querySelectorAll('.skeleton').length).toBeGreaterThan(16);
  expect(screen.queryAllByRole('article')).toHaveLength(0);
  // The administrator email in the sidebar header is also filled with Skeleton placeholders, without any blank spaces.
  expect(container.querySelector('.admin-identity .skeleton')).not.toBeNull();
  me.resolve({ user: { email: 'admin@example.com' }, preferences: { locale: 'en-US' } });

  expect(await screen.findAllByRole('article')).toHaveLength(10);
  expect(container.querySelector('.skeleton')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
});

it('窄屏导航按钮以 HeroUI Drawer 自左滑出同一份侧栏，点选导航项后收起，Esc 同样关闭', async () => {
  const user = userEvent.setup();
  signedInApp();
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findAllByRole('article');
  const toggle = screen.getByRole('button', { name: 'Open navigation' });

  expect(toggle.className).toContain('button--ghost');
  expect(toggle.className).toContain('button--icon-only');
  expect(toggle.querySelector('svg[aria-hidden="true"] path')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(toggle);
  const drawer = await screen.findByRole('dialog', { name: 'Navigation' });

  expect(drawer.className).toContain('drawer__dialog--left');
  // The drawer contains the same sidebar: current account, seven navigation items, interface language, and exit.
  expect(within(drawer).getByText('admin@example.com')).toBeTruthy();
  expect(
    within(within(drawer).getByRole('navigation', { name: 'Navigation' }))
      .getAllByRole('button')
      .map((button) => button.textContent),
  ).toEqual([
    'Overview',
    'Timing',
    'Users',
    'Speech providers',
    'Version policies',
    'Feedback',
    'Operation history',
    'Enterprise inquiries',
  ]);
  const logout = within(drawer).getByRole('button', { name: 'Sign out' });
  const localeButton = within(drawer).getByRole('button', { name: 'Interface language' });

  expect(logout.closest('.admin-sidebar-actions')).toBe(localeButton.parentElement);
  const picker = within(drawer).getByRole('button', { name: 'Interface language' });

  expect(picker.className).toContain('button--icon-only');
  expect(picker.className).toContain('button--tertiary');
  expect(screen.queryByText(/GLOBAL REALM|CN REALM/u)).toBeNull();
  await user.click(within(drawer).getByRole('button', { name: 'Timing' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Timing');
  await user.click(screen.getByRole('button', { name: 'Open navigation' }));
  await screen.findByRole('dialog', { name: 'Navigation' });
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('耗时工具行：tab 在左、四个 sm 工具下拉在右；取数期间 tab 常驻，面板出骨架与短状态', async () => {
  const user = userEvent.setup();
  const slow = deferred<typeof timingOverview>();
  const ready = {
    ...timingOverview,
    timingFilters: {
      versions: ['1.10.0'],
      version: '1.10.0',
      userIds: [],
      userId: 'all',
      since: '2026-10-10T00:00:00.000Z',
      until: '2026-10-11T00:00:00.000Z',
    },
  };
  vi.spyOn(adminApi, 'overview')
    .mockImplementationOnce(() => slow.promise)
    .mockResolvedValue(ready);
  const { container } = render(
    <LocaleProvider>
      <TimingPage token="test-token" refreshKey={0} />
    </LocaleProvider>,
  );
  const tablist = screen.getByRole('tablist', { name: 'Timing views' });
  const filters = screen.getByRole('region', { name: 'Timing' });
  // Same-line tool row (Pro Dashboard): The tab list comes first, followed by the filtering option.
  const toolbar = tablist.closest('.admin-toolbar')!;

  expect(filters.parentElement).toBe(toolbar);
  expect(toolbar.firstElementChild!.contains(tablist)).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('Loading timing data…');
  expect(container.querySelector('[inert] .metrics')!.children).toHaveLength(19);
  expect(screen.queryAllByRole('article')).toHaveLength(0);
  // The tool dropdown is HeroUI Select secondary, and the filter name is Hidden Tag; the visible value is self-evident.
  for (const label of [
    'Mode',
    'UTC date range',
    'Client version',
    'Operating system',
    'User',
    'Result',
  ]) {
    const trigger = selectTrigger(label);
    expect(trigger.className).toContain('button--tertiary');
    expect(trigger.className).toContain('button--sm');
  }

  expect(selectedText('Operating system')).toBe('All platforms');
  expect(selectedText('User')).toBe('All users');
  // The current version is unknown before the version list is retrieved: the version dropdown is disabled, the value is Skeleton, and the "Unrecorded Version" fallback value is not displayed first.
  expect(selectTrigger('Client version').hasAttribute('disabled')).toBe(true);
  expect(selectedText('Client version')).toBe('');
  expect(selectTrigger('Client version').querySelector('.skeleton')).not.toBeNull();
  slow.resolve(ready);

  expect(await screen.findAllByRole('article')).toHaveLength(19);
  expect(selectedText('Client version')).toBe('1.10.0');
  expect(selectTrigger('Client version').hasAttribute('disabled')).toBe(false);
  expect(screen.queryByRole('status')).toBeNull();
  // During data retrieval, switching to "Details" also results in the skeleton (12-column sample table), without issuing a sample request.
  const sample = vi.spyOn(adminApi, 'timingSample');
  vi.spyOn(adminApi, 'overview').mockImplementation(() => new Promise(() => {}));
  await choose(user, 'Operating system', 'macOS');
  await user.click(screen.getByRole('tab', { name: 'Details' }));

  expect(screen.getByRole('status').textContent).toBe('Loading timing data…');
  expect(screen.queryByRole('slider')).toBeNull();
  expect(sample).not.toHaveBeenCalled();
});

it('耗时首次取数失败：tab 与筛选仍在工具行，面板出 danger 提示条与同色重试，未知的版本显示破折号', async () => {
  const user = userEvent.setup();
  const ready = {
    ...timingOverview,
    timingFilters: {
      versions: ['1.10.0'],
      version: '1.10.0',
      userIds: [],
      userId: 'all',
      since: '2026-10-10T00:00:00.000Z',
      until: '2026-10-11T00:00:00.000Z',
    },
  };
  vi.spyOn(adminApi, 'overview')
    .mockRejectedValueOnce(new ApiError('error.retry_later', 503, 'retry_later'))
    .mockResolvedValue(ready);
  render(
    <LocaleProvider>
      <TimingPage token="test-token" refreshKey={0} />
    </LocaleProvider>,
  );
  const alert = await screen.findByRole('alert');

  expect(alert.textContent).toContain('Could not load timing data.');
  expect(alert.closest('[role="tabpanel"]')).not.toBeNull();
  expect(screen.getByRole('tablist', { name: 'Timing views' })).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
  expect(selectedText('Client version')).toBe('—');
  expect(selectTrigger('Client version').hasAttribute('disabled')).toBe(true);
  const retry = within(alert).getByRole('button', { name: 'Retry' });

  expect(retry.className).toContain('button--danger');

  await user.click(retry);

  expect(await screen.findAllByRole('article')).toHaveLength(19);
  expect(selectedText('Client version')).toBe('1.10.0');
});

it('详情四个筛选复用 sm tertiary 菜单与前置对号，版本只列实际版本，筛选仍按原值提交', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue({
    ...timingOverview,
    deliverySamples: [],
    timingFilters: {
      versions: ['1.10.0', '1.9.0'],
      version: '1.10.0',
      userIds: [id],
      userId: 'all',
      since: '2026-10-22T00:00:00Z',
      until: '2026-10-23T00:00:00Z',
    },
  });
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} users={[{ id, email: 'owner@example.com' }]} />
    </LocaleProvider>,
  );
  await screen.findByText('Dictation delivery samples');
  await user.click(screen.getByRole('tab', { name: 'Details' }));
  for (const label of [
    'Mode',
    'UTC date range',
    'Client version',
    'Operating system',
    'User',
    'Result',
  ]) {
    const trigger = selectTrigger(label);
    expect(trigger.className).toContain('button--tertiary');
    expect(trigger.className).toContain('button--sm');
    expect(['menu', 'true']).toContain(trigger.getAttribute('aria-haspopup'));
    const options = await openOptions(user, label);
    const selected = options.find((option) => option.getAttribute('aria-checked') === 'true')!;
    const indicator = selected.querySelector('[data-slot$="indicator"]')!;
    const text = selected.querySelector('[data-slot="label"]')!;
    expect(indicator.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    if (label === 'Client version') {
      expect(optionKeys(options)).toEqual(['1.10.0', '1.9.0']);
      expect(screen.queryByText('Version not recorded')).toBeNull();
    }
    await user.keyboard('{Escape}');
  }
  const before = overview.mock.calls.length;
  await choose(user, 'UTC date range', 'Last 1 UTC day');

  expect(overview).toHaveBeenCalledTimes(before);
  expect(screen.getByText('No task samples in this period.')).toBeTruthy();
  await choose(user, 'UTC date range', 'Last 2 UTC days');
  await choose(user, 'Client version', '1.9.0');
  await choose(user, 'Operating system', 'macOS');
  await choose(user, 'User', 'owner@example.com');
  await waitFor(() =>
    expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({
      timingDays: 2,
      timingVersion: '1.9.0',
      timingPlatform: 'macos',
      timingUserId: id,
    }),
  );
});

it('两个 tab 版本加载时禁用并显示骨架，无已记录版本时保留查询但不提供未记录版本选项', async () => {
  const response = deferred<typeof timingOverview>();
  const overview = vi.spyOn(adminApi, 'overview').mockReturnValue(response.promise);
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );

  expect(selectTrigger('Client version').hasAttribute('disabled')).toBe(true);
  expect(selectTrigger('Client version').querySelector('.skeleton')).toBeTruthy();
  await user.click(screen.getByRole('tab', { name: 'Details' }));
  const trigger = selectTrigger('Client version');

  expect(trigger.hasAttribute('disabled')).toBe(true);
  expect(trigger.querySelector('.skeleton')).toBeTruthy();
  response.resolve({ ...timingOverview, deliverySamples: [] });
  await screen.findByText('No task samples in this period.');

  expect(selectTrigger('Client version').hasAttribute('disabled')).toBe(true);
  expect(selectedText('Client version')).toBe('—');
  expect(screen.queryByText('Version not recorded')).toBeNull();
  expect(overview.mock.calls[0]?.[1]?.timingVersion).toBeUndefined();

  await user.click(screen.getByRole('tab', { name: 'Overview' }));

  expect(selectTrigger('Client version')).toBe(trigger);
  expect(trigger.hasAttribute('disabled')).toBe(true);
  expect(selectedText('Client version')).toBe('—');
});

it('侧栏底部退出与语言小地球共用一行，语言菜单仍可切换', async () => {
  signedInApp();
  vi.spyOn(adminApi, 'setLocale').mockResolvedValue({} as never);
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findByText('admin@example.com');
  const logout = screen.getByRole('button', { name: 'Sign out' });
  const locale = screen.getByRole('button', { name: 'Interface language' });
  const row = logout.closest('.admin-sidebar-actions');

  expect(row).not.toBeNull();
  expect(locale.parentElement).toBe(row);
  expect(row?.firstElementChild).toBe(logout);
  await user.click(locale);
  await user.click(screen.getByRole('menuitemradio', { name: '简体中文' }));

  expect(screen.getByRole('button', { name: '退出' })).toBeTruthy();
});

it('耗时概览与详情复用同一组四个菜单按钮，切换 tab 保留筛选和前置选中标记', async () => {
  vi.spyOn(adminApi, 'overview').mockResolvedValue({
    ...timingOverview,
    timingFilters: {
      versions: ['1.10.0'],
      version: '1.10.0',
      userIds: [],
      userId: 'all',
      since: '2026-10-22T00:00:00Z',
      until: '2026-10-23T00:00:00Z',
    },
  });
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );
  await screen.findByText('Dictation delivery samples');
  const labels = ['Mode', 'UTC date range', 'Client version', 'Operating system', 'User', 'Result'];
  const triggers = labels.map(selectTrigger);
  for (const trigger of triggers) {
    expect(trigger.className).toContain('button--tertiary');
    expect(trigger.className).toContain('button--sm');
  }
  await choose(user, 'UTC date range', 'Last 2 UTC days');
  await screen.findByText('Dictation delivery samples');
  await user.click(screen.getByRole('tab', { name: 'Details' }));

  expect(labels.map(selectTrigger)).toEqual(triggers);
  expect(selectedText('UTC date range')).toBe('Last 2 UTC days');
  const options = await openOptions(user, 'UTC date range');
  const selected = options.find((option) => option.getAttribute('aria-checked') === 'true')!;

  expect(selected.textContent).toBe('Last 2 UTC days');
  expect(
    selected
      .querySelector('[data-slot$="indicator"]')!
      .compareDocumentPosition(selected.querySelector('[data-slot="label"]')!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it.each(['en-US', 'zh-CN'])('%s 两个 tab 共用版本选项，新增版本同步可选', async (locale) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  const chinese = locale === 'zh-CN';
  const response = {
    ...timingOverview,
    deliverySamples: [],
    timingFilters: {
      versions: ['1.10.0', '1.9.0'],
      version: '1.10.0',
      userIds: [],
      userId: 'all',
      since: '2026-10-22T00:00:00Z',
      until: '2026-10-23T00:00:00Z',
    },
  };
  const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue(response);
  const user = userEvent.setup();
  const { rerender } = render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );
  const versionLabel = chinese ? '客户端版本' : 'Client version';
  await waitFor(() => expect(selectedText(versionLabel)).toBe('1.10.0'));
  const row = screen.getByRole('region', { name: chinese ? '耗时' : 'Timing' });
  const triggers = within(row).getAllByRole('button');
  for (const tab of [chinese ? '概览' : 'Overview', chinese ? '详情' : 'Details']) {
    await user.click(screen.getByRole('tab', { name: tab }));
    expect(within(row).getAllByRole('button')).toEqual(triggers);
    expect(optionKeys(await openOptions(user, versionLabel))).toEqual(['1.10.0', '1.9.0']);
    await user.keyboard('{Escape}');
  }
  overview.mockResolvedValue({
    ...response,
    timingFilters: { ...response.timingFilters, versions: ['1.11.0', '1.10.0', '1.9.0'] },
  });
  rerender(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={1} />
    </LocaleProvider>,
  );
  await screen.findByText(chinese ? '本周期暂无任务样本。' : 'No task samples in this period.');
  await choose(user, versionLabel, '1.11.0');
  await waitFor(() => expect(overview.mock.calls.at(-1)?.[1]?.timingVersion).toBe('1.11.0'));
  await user.click(screen.getByRole('tab', { name: chinese ? '概览' : 'Overview' }));

  expect(within(row).getAllByRole('button')).toEqual(triggers);
  expect(selectedText(versionLabel)).toBe('1.11.0');
  expect(optionKeys(await openOptions(user, versionLabel))).toEqual(['1.11.0', '1.10.0', '1.9.0']);
});

it.each(['en-US', 'zh-CN'])('%s 结果菜单支持四类口述并跨 tab、刷新保留筛选', async (locale) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue(timingOverview);
  const user = userEvent.setup();
  const chinese = locale === 'zh-CN';
  const { rerender } = render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );
  await screen.findByText(chinese ? '口述交付样本数' : 'Dictation delivery samples');
  const label = chinese ? '结果' : 'Result';
  const options = await openOptions(user, label);

  expect(optionKeys(options)).toEqual(['all', 'delivered', 'failed', 'cancelled', 'empty']);
  expect(options.map((option) => option.textContent)).toEqual(
    chinese
      ? ['所有结果', '交付', '失败', '主动取消', '音频无声']
      : ['All results', 'Delivered', 'Failed', 'Cancelled', 'Silent audio'],
  );
  await user.keyboard('{Escape}');
  for (const [value, title] of [
    ['cancelled', chinese ? '主动取消' : 'Cancelled'],
    ['empty', chinese ? '音频无声' : 'Silent audio'],
  ]) {
    await choose(user, label, title!);
    await waitFor(() => expect(overview.mock.calls.at(-1)?.[1]?.timingOutcome).toBe(value));
    await user.click(screen.getByRole('tab', { name: chinese ? '详情' : 'Details' }));
    expect(selectedText(label)).toBe(title);
    await screen.findByText(chinese ? '本周期暂无任务样本。' : 'No task samples in this period.');
    await user.click(screen.getByRole('tab', { name: chinese ? '概览' : 'Overview' }));
    expect(selectedText(label)).toBe(title);
  }
  rerender(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={1} />
    </LocaleProvider>,
  );
  await waitFor(() => expect(overview.mock.calls.at(-1)?.[1]?.timingOutcome).toBe('empty'));

  expect(selectedText(label)).toBe(chinese ? '音频无声' : 'Silent audio');
});

it.each([undefined, null, 0] as const)(
  'Stop 发送前分位数缺失、空样本与真实零值分别显示：%s',
  (value) => {
    render(
      <LocaleProvider>
        <Timing
          token="test-token"
          data={{
            ...timingOverview,
            stopKeyToAsrFinishedMs: {
              sampleCount: 1,
              p50Ms: 123,
              p95Ms: 123,
              p99Ms: 123,
              maxMs: 123,
            },
            stopKeyToStopSentMs:
              value === undefined
                ? undefined
                : {
                    sampleCount: value === null ? 0 : 1,
                    p50Ms: value,
                    p95Ms: value,
                    p99Ms: value,
                    maxMs: value,
                  },
          }}
        />
      </LocaleProvider>,
    );
    for (const key of ['P50', 'P95', 'P99', 'Max']) {
      const card = screen
        .getByText(`Time from stop shortcut press to client sending stop in ms (${key})`)
        .closest('article')!;
      expect(within(card).getByText(value === 0 ? '0' : '—')).toBeTruthy();
    }
  },
);

it.each(['en-US', 'zh-CN'])('%s 第5至8张使用全部样本耗时，不借用交付样本聚合', (locale) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  render(
    <LocaleProvider>
      <Timing
        token="test-token"
        data={{
          ...timingOverview,
          stopKeyToTerminalMs: {
            sampleCount: 10,
            p50Ms: 2000,
            p95Ms: 5000,
            p99Ms: 6000,
            maxMs: 7000,
          },
        }}
      />
    </LocaleProvider>,
  );
  const cards = screen.getAllByRole('article');
  for (const [index, value] of ['2,000', '5,000', '6,000', '7,000'].entries()) {
    expect(within(cards[index + 4]!).getByText(value)).toBeTruthy();
  }

  expect(within(cards[0]!).getByText('4')).toBeTruthy();
  expect(document.querySelector('.timing-definition')?.textContent).toContain(
    locale === 'zh-CN'
      ? '均统计当前筛选下的全部任务样本'
      : 'use all task outcomes in the current filters',
  );
});

it('[admin.billing-metrics-unknown-ui] 付费累计人数缺失显示破折号，真实零值与两类重叠正确呈现', () => {
  const { rerender } = render(
    <LocaleProvider>
      <Overview data={timingOverview} users={[]} />
    </LocaleProvider>,
  );
  const card = (name: string) => screen.getByText(name).closest('article')!;

  expect(within(card('Monthly Pro users (all time)')).getByText('—')).toBeTruthy();
  rerender(
    <LocaleProvider>
      <Overview
        data={{ ...timingOverview, monthlyProUsersTotal: 0, yearlyProUsersTotal: 1234 }}
        users={[]}
      />
    </LocaleProvider>,
  );

  expect(within(card('Monthly Pro users (all time)')).getByText('0')).toBeTruthy();
  expect(within(card('Annual Pro users (all time)')).getByText('1,234')).toBeTruthy();
  expect(screen.getByText(/A user can appear in both totals/u)).toBeTruthy();
});

it('Billing审计记录使用账务标签，不误标为语音服务或提供写入口', () => {
  render(
    <LocaleProvider>
      <Audit
        logs={[
          {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            actorEmail: 'admin@example.com',
            targetEmail: null,
            action: 'billing_operation',
            reason: 'Authorized refund decision',
            before: null,
            after: {
              environment: 'sandbox',
              businessKey: 'refund-1',
              operation: 'refund_decision',
              state: 'requested',
              amountMinor: 1500,
              effectiveAt: null,
              reference: 'case-1',
            },
            createdAt: '2026-11-02T00:00:00Z',
          },
        ]}
      />
    </LocaleProvider>,
  );

  expect(screen.getByText('Billing operation')).toBeTruthy();
  expect(screen.getByText('Billing')).toBeTruthy();
  expect(screen.queryByText('Speech service')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('切换三模式重置版本与用户，概览和详情复用筛选并拒绝迟到响应', async () => {
  const user = userEvent.setup();
  const pending = deferred<typeof timingOverview>();
  const spy = vi.spyOn(adminApi, 'overview').mockResolvedValue({
    ...timingOverview,
    timingFilters: {
      versions: ['1.3.0'],
      version: '1.3.0',
      userIds: [],
      userId: 'all',
      since: '2026-11-04T00:00:00Z',
      until: '2026-11-05T00:00:00Z',
    },
  });
  render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );
  await screen.findByText('Dictation delivery samples');

  expect(spy).toHaveBeenLastCalledWith(
    'token',
    expect.objectContaining({ timingMode: 'dictation' }),
    expect.any(AbortSignal),
  );
  spy.mockReturnValueOnce(pending.promise);
  await choose(user, 'Mode', 'Translation');

  expect(screen.queryByText('Dictation delivery samples')).toBeNull();
  const oldSignal = spy.mock.calls.at(-1)![2];
  await choose(user, 'Mode', 'Command');
  await screen.findByText('Command delivery samples');

  expect(oldSignal?.aborted).toBe(true);
  expect(spy).toHaveBeenLastCalledWith(
    'token',
    expect.objectContaining({ timingMode: 'command', timingUserId: 'all' }),
    expect.any(AbortSignal),
  );
  expect(spy.mock.calls.at(-1)![1]).not.toHaveProperty('timingVersion');
  pending.resolve({
    ...timingOverview,
    stopKeyToDeliveryMs: { ...timingOverview.stopKeyToDeliveryMs, sampleCount: 999 },
  });
  await waitFor(() => expect(screen.queryByText('999')).toBeNull());
  const modelCard = screen.getByText('LLM retry samples').closest('article')!;

  expect(within(modelCard).getByText('—')).toBeTruthy();

  await user.click(screen.getByRole('tab', { name: 'Details' }));

  expect(selectedText('Mode')).toBe('Command');
});

it('旧客户会话被后台拒绝时保留凭据，用户主动选择 Admin 登录后才退出', async () => {
  signedInApp();
  vi.mocked(adminApi.overview).mockRejectedValue(new ApiError('error.forbidden', 403, 'give_up'));
  const signOut = vi.spyOn(adminApi, 'signOut').mockResolvedValue(null);
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );

  expect(await screen.findByRole('button', { name: 'Sign in through Admin' })).toBeTruthy();
  expect(localStorage.getItem('pressay.admin.binding')).toContain('browser.token-1');
  expect(signOut).not.toHaveBeenCalled();
  expect(screen.queryAllByRole('article')).toHaveLength(0);

  await userEvent.click(screen.getByRole('button', { name: 'Sign in through Admin' }));

  expect(await screen.findByRole('button', { name: 'Send code' })).toBeTruthy();
  expect(signOut).toHaveBeenCalledWith('browser.token-1');
  expect(localStorage.getItem('pressay.admin.binding')).toBeNull();
});
it('页面内任意 Admin 请求的权限拒绝均隐藏旧管理数据，不自动登出', async () => {
  signedInApp();
  const signOut = vi.spyOn(adminApi, 'signOut').mockResolvedValue(null);
  const { container } = render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findAllByRole('article');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ code: 'forbidden' }), { status: 403 }));
  try {
    await act(async () => {
      await expect(adminApi.enterpriseInquiries('browser.token-1', {})).rejects.toMatchObject({
        action: 'give_up',
      });
    });

    expect(
      await screen.findByRole('button', { name: 'Sign in through Admin' }, { timeout: 5_000 }),
    ).toBeTruthy();
    expect(container.querySelectorAll('article')).toHaveLength(0);
    expect(signOut).not.toHaveBeenCalled();
    expect(localStorage.getItem('pressay.admin.binding')).toContain('browser.token-1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

it('用户页只读展示 Free / Pro 套餐和额度，不再提供调整或撤销操作', async () => {
  const user = userEvent.setup();
  signedInApp();
  const base = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    createdAt: '2026-10-01T00:00:00Z',
    lastActiveAt: null,
    runsThisPeriod: 0,
    wordsUsedThisPeriod: 123,
    totalRuns: 0,
    totalWords: 123,
  };
  vi.mocked(adminApi.users).mockResolvedValue({
    users: [
      {
        ...base,
        email: 'free@example.com',
        entitlementSource: 'free',
        wordsLimitPerPeriod: 50000,
        wordsRemainingThisPeriod: 49877,
      },
      {
        ...base,
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        email: 'pro@example.com',
        entitlementSource: 'pro',
        wordsLimitPerPeriod: null,
        wordsRemainingThisPeriod: null,
      },
    ],
  });
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findAllByRole('article');
  await user.click(screen.getByRole('button', { name: 'Users' }));
  const table = await screen.findByRole('grid', { name: 'Users' });

  expect(within(table).getByText('Free')).toBeTruthy();
  expect(within(table).getByText('Pro')).toBeTruthy();
  expect(within(table).getByText('50,000')).toBeTruthy();
  expect(within(table).getByText('Unlimited')).toBeTruthy();
  expect(within(table).queryByRole('button')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('退役额度调整与撤销的历史操作记录仍显示目标、原因和操作者', () => {
  render(
    <LocaleProvider>
      <Audit
        logs={[
          {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            actorEmail: 'ops@example.com',
            targetEmail: 'free@example.com',
            action: 'quota_override_set',
            before: null,
            after: {
              wordsLimitPerPeriod: 80000,
              expiresAt: null,
              reason: '历史支持',
              updatedAt: '2026-10-01T00:00:00Z',
            },
            reason: '历史支持',
            createdAt: '2026-10-01T00:00:00Z',
          },
          {
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            actorEmail: 'ops@example.com',
            targetEmail: 'free@example.com',
            action: 'quota_override_revoked',
            before: {
              wordsLimitPerPeriod: 80000,
              expiresAt: null,
              reason: '历史支持',
              updatedAt: '2026-10-01T00:00:00Z',
            },
            after: null,
            reason: '历史撤销',
            createdAt: '2026-10-02T00:00:00Z',
          },
        ]}
      />
    </LocaleProvider>,
  );

  expect(screen.getByText('Quota adjusted')).toBeTruthy();
  expect(screen.getByText('Override revoked')).toBeTruthy();
  expect(screen.getByText('历史支持')).toBeTruthy();
  expect(screen.getByText('历史撤销')).toBeTruthy();
  expect(screen.getAllByText('free@example.com')).toHaveLength(2);
  expect(screen.getAllByText(/ops@example.com/u)).toHaveLength(2);
});

it('从概览切换到语音服务时完整呈现供应商与七列表格，操作可打开确认对话框', async () => {
  const user = userEvent.setup();
  signedInApp();
  vi.mocked(adminApi.speechProviders).mockResolvedValue({
    revision: 1,
    providers: [
      {
        id: 'soniox',
        displayName: 'Soniox',
        model: 'stt-rt-v4',
        processingRegion: 'US',
        dataRegion: 'us',
        audioRetention: 'none',
        trainingUse: 'none',
        privacyPolicyUrl: 'https://soniox.com/privacy',
        requiredCapabilities: [],
        autoEligible: true,
        enabled: true,
        selectedAccounts: 0,
        maxCredentialTtlSeconds: 300,
      },
    ],
  });
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findAllByRole('article');
  await user.click(screen.getByRole('button', { name: 'Speech providers' }));
  const grid = await screen.findByRole('grid', { name: 'Speech providers' });

  expect(within(grid).getByText('Soniox')).toBeTruthy();
  const rows = within(grid).getAllByRole('row');

  expect(within(rows[0]!).getAllByRole('columnheader')).toHaveLength(7);
  expect(within(rows[1]!).getAllByRole('gridcell')).toHaveLength(6);

  await user.click(within(grid).getByRole('button', { name: 'Disable' }));

  expect(await screen.findByRole('dialog')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Overview' }));

  expect(await screen.findByText('Users (cumulative)')).toBeTruthy();
});

const feedbackRow = {
  id: '00000000-0000-4000-8000-000000000201',
  createdAt: '2026-11-16T08:00:00.000Z',
  email: 'reporter@example.com',
  platform: 'macos',
  clientVersion: '1.4.0',
  mode: 'dictation',
  entryStatus: 'inserted',
  message: 'It dropped a word',
  audioState: 'none',
  status: 'open',
} as const;

it('侧栏「反馈」在审计之前并显示未处理条数；进入反馈页后标记已处理同步侧栏计数，刷新只重取反馈', async () => {
  const user = userEvent.setup();
  signedInApp();
  const list = vi
    .spyOn(adminApi, 'feedbackList')
    .mockResolvedValue({ items: [feedbackRow], openCount: 3, nextBefore: null });
  vi.spyOn(adminApi, 'feedback').mockResolvedValue({
    ...feedbackRow,
    entry: {
      id: 'entry-1',
      recordingId: null,
      mode: 'dictation',
      inputMode: null,
      status: 'inserted',
      delivery: null,
      text: 'result',
      transcript: null,
      original: null,
      instruction: null,
      appName: null,
      context: null,
      detectedLanguage: null,
      durationMs: 1200,
      wordCount: 3,
      createdAt: '2026-11-16T07:59:00.000Z',
      asrComplete: null,
      recording: null,
    },
    environment: {
      platform: 'macos',
      clientVersion: '1.4.0',
      osVersion: '27.2',
      deviceModel: null,
      locale: 'en-US',
      microphoneName: null,
      microphonePermission: null,
      accessibilityPermission: null,
      keyboardEnabled: null,
      keyboardFullAccess: null,
    },
    audioBytes: null,
    expiresAt: '2027-02-14T08:00:00.000Z',
    resolvedAt: null,
    resolvedByEmail: null,
  });
  const setStatus = vi.spyOn(adminApi, 'setFeedbackStatus').mockResolvedValue(null);
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findAllByRole('article');
  const sidebar = screen.getByRole('complementary');
  const buttons = within(
    within(sidebar).getByRole('navigation', { name: 'Navigation' }),
  ).getAllByRole('button');

  expect(buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual([
    'Overview',
    'Timing',
    'Users',
    'Speech providers',
    'Version policies',
    'Feedback, 3 open',
    'Operation history',
    'Enterprise inquiries',
  ]);
  // Full-page loading is for counting and listing purposes only, without filtering. (The full-page loading will be rerun after account language input, in sync with the reading of other panels.)
  const loads = list.mock.calls.length;

  expect(loads).toBeGreaterThan(0);
  expect(list.mock.calls.every((call) => call.length === 1 && call[0] === 'browser.token-1')).toBe(
    true,
  );
  const nav = within(sidebar).getByRole('button', { name: 'Feedback, 3 open' });
  // The counter is located at the end of the menu item, with a sm soft neutral logo, not highlighted in blue (admin「Layout»).
  const chip = nav.querySelector('.chip')!;

  expect(chip.textContent).toBe('3');
  expect(chip.className).toContain('chip--sm');
  expect(chip.className).toContain('chip--soft');
  expect(chip.className).not.toContain('chip--accent');

  await user.click(nav);

  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Feedback');
  expect(nav.getAttribute('aria-current')).toBe('page');
  expect(await screen.findByText('reporter@example.com')).toBeTruthy();
  expect(list).toHaveBeenCalledTimes(loads + 1);
  expect(list.mock.calls.at(-1)?.slice(0, 2)).toEqual(['browser.token-1', { status: 'open' }]);

  await user.click(screen.getByRole('button', { name: 'View feedback 1' }));
  const drawer = await screen.findByRole('dialog', { name: 'Feedback details' });
  expect(drawer.getAttribute('data-placement')).toBe('left');
  await user.click(within(drawer).getByRole('button', { name: 'Mark resolved' }));
  await waitFor(() =>
    expect(setStatus).toHaveBeenCalledWith('browser.token-1', feedbackRow.id, 'resolved'),
  );
  await waitFor(() =>
    expect(
      within(sidebar).getByRole('button', { name: 'Feedback, 2 open', hidden: true }),
    ).toBeTruthy(),
  );
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  // Top bar refresh only retrieves feedback on the feedback page: no full-page reloading of the skeleton, and no rereading of the overview.
  list.mockResolvedValue({ items: [], openCount: 0, nextBefore: null });
  const overviewCalls = vi.mocked(adminApi.overview).mock.calls.length;
  await user.click(screen.getByRole('button', { name: 'Refresh' }));

  expect(await screen.findByText('No feedback matches these filters.')).toBeTruthy();
  expect(list).toHaveBeenCalledTimes(loads + 2);
  expect(vi.mocked(adminApi.overview).mock.calls.length).toBe(overviewCalls);
  // Do not display numbers when set to 0, accessible names return to "Feedback".
  const plain = within(sidebar).getByRole('button', { name: 'Feedback' });

  expect(plain.querySelector('.chip')).toBeNull();
  expect(plain.textContent).toBe('Feedback');
});

it('侧栏计数读取失败不拖垮其他面板，也不显示数字', async () => {
  signedInApp();
  vi.spyOn(adminApi, 'feedbackList').mockRejectedValue(
    new ApiError('error.retry_later', 503, 'retry_later'),
  );
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );

  expect(await screen.findAllByRole('article')).toHaveLength(10);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(
    within(screen.getByRole('complementary'))
      .getByRole('button', { name: 'Feedback' })
      .querySelector('.chip'),
  ).toBeNull();
});

it.each([
  [
    'en-US',
    'Feedback recording played',
    'Feedback deleted',
    'User feedback',
    'Recording: Attached',
    'Recording: No recording attached',
  ],
  ['zh-CN', '播放反馈录音', '删除反馈', '用户反馈', '录音：已附录音', '录音：未附录音'],
])(
  '%s 审计页为反馈的录音访问与删除显示动作名称和快照，不落到语音服务兜底',
  (locale, played, removed, target, attached, none) => {
    sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
    const feedbackId = '00000000-0000-4000-8000-000000000301';
    // Rendered after schema parsing: Confirmed that the before union type retains fields from the feedback snapshot.
    const { logs } = GET_ADMIN_AUDIT_LOGS_RESPONSE_SCHEMA.parse({
      logs: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
          actorEmail: 'admin@example.com',
          targetEmail: 'reporter@example.com',
          action: 'feedback_audio_accessed',
          reason: 'audio access',
          before: { feedbackId, audioState: 'attached' },
          after: null,
          createdAt: '2026-11-16T08:00:00Z',
        },
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
          actorEmail: 'admin@example.com',
          targetEmail: null,
          action: 'feedback_deleted',
          reason: 'User asked for deletion',
          before: { feedbackId, audioState: 'none' },
          after: null,
          createdAt: '2026-11-16T09:00:00Z',
        },
      ],
    });
    render(
      <LocaleProvider>
        <Audit logs={logs} />
      </LocaleProvider>,
    );
    const entries = screen.getAllByRole('article');

    expect(within(entries[0]!).getByText(played)).toBeTruthy();
    expect(within(entries[0]!).getByText('reporter@example.com')).toBeTruthy();
    // The reason for playing the recording is fixed by the server, and does not change with the interface language. It is not displayed on the audit page. The reason for deletion is filled in by the operator, and it is displayed as usual.
    expect(within(entries[0]!).queryByText('audio access')).toBeNull();
    expect(
      within(entries[0]!).getByText(new RegExp(`${feedbackId}.*${attached}`, 'u')),
    ).toBeTruthy();
    expect(within(entries[1]!).getByText(removed)).toBeTruthy();
    expect(within(entries[1]!).getByText(target)).toBeTruthy();
    expect(within(entries[1]!).getByText('User asked for deletion')).toBeTruthy();
    expect(within(entries[1]!).getByText(new RegExp(`${feedbackId}.*${none}`, 'u'))).toBeTruthy();
    expect(screen.queryByText(/Speech service|语音服务/u)).toBeNull();
  },
);

it('其他标签页更换账号后旧请求迟到的 401 不清除新会话，跨页退出清除仪表板', async () => {
  const old = deferred<unknown>();
  signedInApp({
    me: old.promise.then(() => {
      throw new ApiError('error.sign_in', 401, 'reauth');
    }),
  });
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await waitFor(() => expect(adminApi.me).toHaveBeenCalledWith('browser.token-1'));
  const key = 'pressay.admin.binding';
  vi.mocked(adminApi.me).mockResolvedValue({
    user: { email: 'new@example.com' },
    preferences: { locale: 'en-US' },
  } as never);
  act(() => {
    localStorage.setItem(key, JSON.stringify({ token: 'browser.new' }));
    window.dispatchEvent(new StorageEvent('storage', { key }));
  });
  await waitFor(() => expect(adminApi.me).toHaveBeenCalledWith('browser.new'));
  await act(async () => {
    old.resolve(null);
  });
  expect(localStorage.getItem(key)).toContain('browser.new');
  act(() => {
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent('storage', { key }));
  });
  expect(await screen.findByRole('button', { name: 'Send code' })).toBeTruthy();
  expect(screen.queryAllByRole('article')).toHaveLength(0);
});
