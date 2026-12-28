// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET_ADMIN_AUDIT_LOGS_RESPONSE_SCHEMA } from '@pressay/contracts';

import { adminApi, ApiError } from './api.js';
import { weeklyVolume } from './overview.js';
import { ADMIN_LOCALE_KEY, LocaleProvider, useI18n } from './i18n.js';
import { App, Audit, Login, Overview, Timing, TimingPage } from './main.js';

/**
 * Accessibility structure of HeroUI Select (React Aria): The description is HeroUI Label (`data-slot="label"`), and the trigger is the button of `aria-haspopup="listbox"`.
 * Accessable Name = Current Value + Description; Options only exist when the pop-up layer is open, and `data-key` is the value written back.
 */
function selectTrigger(label: string): HTMLElement {
  const scopes = document.querySelector<HTMLElement>('.lat-filters');
  const dropdown = (scopes ? within(scopes) : screen).queryByRole('button', {
    name: (name) => name.startsWith(`${label}:`),
  });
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

it('管理侧栏只展示完整字标，概览显示四项核心数字，切换耗时页可刷新指标', async () => {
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
  await screen.findByText('Total users');

  expect(await screen.findAllByRole('article')).toHaveLength(4);
  expect(screen.getByRole('img', { name: 'Pressay' }).classList.contains('admin-wordmark')).toBe(
    true,
  );
  expect(screen.queryByText('Pressay')).toBeNull();
  expect(screen.getByText('admin@example.com').closest('.admin-identity')).not.toBeNull();
  expect(screen.getAllByText('admin@example.com')).toHaveLength(1);
  expect(screen.queryByText(/Time from stop/)).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Timing' }));

  expect(screen.getByRole('heading', { name: 'Timing' })).toBeTruthy();
  await screen.findByText('Dictation delivery samples');
  const cards = Array.from(document.querySelectorAll('.lat-outcome'));
  expect(cards.map((card) => card.querySelector('[data-metric-value]')?.textContent)).toEqual([
    '4',
    '2',
    '3',
    '5',
  ]);
  const bars = screen.getAllByRole('img', { name: /Time from stop/ });
  expect(bars).toHaveLength(8);
  expect(bars.map((bar) => bar.getAttribute('aria-label'))).toEqual(
    ['P50', 'P95', 'P99', 'Max'].flatMap((key, i) => [
      'Time from stop to terminal in ms (' + key + ') · ' + ['1,000', '2,300', '2,390', '2,400'][i],
      'Time from stop shortcut press to client sending stop in ms (' + key + ') · —',
    ]),
  );
  expect(
    Array.from(document.querySelectorAll('.lat-measures dt'), (node) => node.textContent),
  ).toEqual([
    'File ASR fallback',
    'Opus encoding failures',
    'LLM call failures',
    'LLM timeouts',
    'LLM retries',
    'Insertion > 100 ms',
    'Network > 400 ms',
  ]);
  expect(screen.getByRole('button', { name: 'Definitions' })).toBeTruthy();
  overview.mockResolvedValue({
    ...timingOverview,
    stopKeyToDeliveryMs: { ...timingOverview.stopKeyToDeliveryMs, sampleCount: 12345 },
  });
  await user.click(screen.getByRole('button', { name: 'Refresh' }));

  expect(await screen.findByText('12,345')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Overview' }));

  expect(screen.getAllByRole('article')).toHaveLength(4);
  expect(screen.queryByText(/sample count/)).toBeNull();
});

it.each([
  ['en-US', 'Opus encoding failures', 'Dictation failure samples'],
  ['zh-CN', 'Opus 编码失败', '口述失败样本数'],
])(
  'pressay-rf-2026-10-30-3：%s 的 Opus 指标按事件去重，失败总数包含全部失败',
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
    const opusCard = (await screen.findByText(title!)).parentElement!;

    expect(within(opusCard).getByText('15')).toBeTruthy();
    expect(screen.getAllByRole('term')[1]!.parentElement).toBe(opusCard);
    expect(within(screen.getByText(failureTitle!).closest('button')!).getByText('17')).toBeTruthy();
    expect(document.querySelectorAll('[data-metric-value]')).toHaveLength(19);
    overview.mockResolvedValue({ ...timingOverview, deliverySamples: [] });
    rerender(
      <LocaleProvider>
        <TimingPage token="test-token" refreshKey={1} />
      </LocaleProvider>,
    );
    await waitFor(() =>
      expect(within(screen.getByText(title!).parentElement!).getByText('0')).toBeTruthy(),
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

it.each([0, 1, 1234])('LLM 超时显示 %i', (count) => {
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
  const card = screen.getByText('LLM timeouts').parentElement!;

  expect(within(card).getByText(new Intl.NumberFormat('en-US').format(count))).toBeTruthy();
  expect(screen.getAllByRole('term')[3]!.parentElement).toBe(card);
});

it.each([
  ['en-US', 'LLM timeouts'],
  ['zh-CN', 'LLM 超时'],
])('LLM 超时样本以 %s 显示准确标题', (locale, title) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale!);
  render(
    <LocaleProvider>
      <Timing token="test-token" data={{ ...timingOverview, llmTimeoutDeliverySampleCount: 1 }} />
    </LocaleProvider>,
  );

  expect(within(screen.getByText(title!).parentElement!).getByText('1')).toBeTruthy();
});

it.each(['en-US', 'zh-CN'])('耗时页 %s 的双分位图和诊断指标按固定顺序展示整数', (locale) => {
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
  const bars = within(
    screen.getByRole('group', { name: locale === 'zh-CN' ? '耗时分布' : 'Latency percentiles' }),
  ).getAllByRole('img');
  expect(bars).toHaveLength(8);
  expect(document.querySelectorAll('[data-metric-value]')).toHaveLength(19);
  for (const [index, key] of ['P50', 'P95', 'P99', 'Max'].entries()) {
    const terminal =
      locale === 'en-US'
        ? `Time from stop to terminal in ms (${key})`
        : `按下结束快捷键到终态(${key})`;
    const stop =
      locale === 'en-US'
        ? `Time from stop shortcut press to client sending stop in ms (${key})`
        : `按下结束快捷键到客户端发出 stop(${key})`;
    const endValue = ['1,000', '2,300', '2,390', '2,400'][index]!;
    const stopValue = ['250', '450', '490', '500'][index]!;
    expect(bars[index * 2]!.getAttribute('aria-label')).toBe(terminal + ' · ' + endValue);
    expect(bars[index * 2 + 1]!.getAttribute('aria-label')).toBe(stop + ' · ' + stopValue);
    expect(bars[index * 2]!.textContent).toBe(endValue);
    expect(bars[index * 2 + 1]!.textContent).toBe(stopValue);
  }
  expect(screen.queryByText(/ASR.*600|asr_finished_ms > 600/)).toBeNull();
  expect(screen.getAllByRole('term').map((item) => item.textContent)).toEqual(
    locale === 'en-US'
      ? [
          'File ASR fallback',
          'Opus encoding failures',
          'LLM call failures',
          'LLM timeouts',
          'LLM retries',
          'Insertion > 100 ms',
          'Network > 400 ms',
        ]
      : [
          '文件 ASR 恢复启用',
          'Opus 编码失败',
          'LLM 调用失败',
          'LLM 超时',
          'LLM 重试',
          '上屏耗时 > 100 ms',
          '网络传输 > 400 ms',
        ],
  );
  expect(screen.getAllByRole('definition').map((item) => item.textContent)).toEqual([
    '1,234',
    '0',
    '0',
    '0',
    '0',
    '2,345',
    '5,678',
  ]);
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
      screen.getByRole('img', { name: `Time from stop to terminal in ms (${suffix}) · —` })
        .textContent,
    ).toBe('—');
  }

  expect(
    within(screen.getByText('Dictation delivery samples').closest('button')!).getByText('0'),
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
      screen.getByRole('img', { name: 'Dictation zero-edit rate (UTC week) ' + zeroEdit }),
    ).toBeTruthy();
    expect(document.querySelector('.hub .major')?.textContent).toBe(zeroEdit);
    expect(document.querySelector('.legend .sub')?.textContent).toBe(failure);
    expect(document.querySelector('.quality-circle')?.innerHTML).not.toMatch(/NaN|Infinity/u);
  },
);

it.each([['zh-CN', '口述零编辑率（UTC本周）', '观察失败']])(
  '口述指标支持 %s',
  (locale, zeroEdit, failure) => {
    sessionStorage.setItem(ADMIN_LOCALE_KEY, locale!);
    render(
      <LocaleProvider>
        <Overview data={timingOverview} users={[]} />
      </LocaleProvider>,
    );

    expect(screen.getByRole('img', { name: zeroEdit + ' —' })).toBeTruthy();
    expect(screen.getByText(failure!)).toBeTruthy();
  },
);

it.each(['en-US', 'zh-CN'])('四类口述计数、占比与统计口径以 %s 展示', async (locale) => {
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
  const cards = Array.from(document.querySelectorAll('.lat-outcome'));
  expect(cards.map((card) => card.querySelector('.sr-only')?.textContent)).toEqual(
    locale === 'zh-CN'
      ? ['口述交付样本数', '口述失败样本数', '口述主动取消样本数', '口述音频无声样本数']
      : [
          'Dictation delivery samples',
          'Dictation failure samples',
          'Dictation cancellation samples',
          'Dictation silent-audio samples',
        ],
  );
  expect(cards.map((card) => card.querySelector('[data-metric-value]')?.textContent)).toEqual([
    '4',
    '2',
    '1,234',
    '0',
  ]);
  expect(cards.map((card) => card.querySelector('.lat-stat span')?.textContent)).toEqual([
    '0.3%',
    '0.2%',
    '99.5%',
    '0.0%',
  ]);
  expect(screen.getByText('1,240')).toBeTruthy();
  expect(cards[3]!.hasAttribute('disabled')).toBe(true);
  const title = locale === 'zh-CN' ? '统计口径' : 'Definitions';
  await userEvent.setup().click(screen.getByRole('button', { name: title }));
  expect(screen.getByRole('dialog', { name: title }).textContent).toContain(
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
  for (const title of ['Dictation cancellation samples', 'Dictation silent-audio samples']) {
    expect(
      screen.getByText(title).closest('button')!.querySelector('[data-metric-value]')?.textContent,
    ).toBe('—');
  }
  expect(
    screen.getByRole('img', { name: 'Time from stop to terminal in ms (P99) · —' }).textContent,
  ).toBe('—');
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
  for (const title of ['Dictation cancellation samples', 'Dictation silent-audio samples']) {
    expect(
      screen.getByText(title).closest('button')!.querySelector('[data-metric-value]')?.textContent,
    ).toBe('0');
  }
  expect(
    screen.getByRole('img', { name: 'Time from stop to terminal in ms (P99) · 0' }).textContent,
  ).toBe('0');
});

it.each([
  [
    'en-US',
    ['Total users', 'Active users', 'Direct insertions', 'Words processed'],
    ['Beta Pro claims (cumulative)', 'Monthly Pro users (all time)', 'Annual Pro users (all time)'],
    'Out of quota: 7',
  ],
  [
    'zh-CN',
    ['累计用户', '活跃用户', '直写成功', '本周处理字数'],
    ['公测 Pro 领取（累计）', '月付Pro用户（累计）', '年付Pro用户（累计）'],
    '7 个账户已耗尽',
  ],
] as const)(
  '概览 %s 保留四项核心指标、三项 Pro 统计、额度与两项质量指标',
  (locale, labels, pro, quota) => {
    sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
    const { container } = render(
      <LocaleProvider>
        <Overview data={{ ...timingOverview, quotaExhaustedUsers: 7 }} users={[]} />
      </LocaleProvider>,
    );
    const text = (selector: string) =>
      Array.from(container.querySelectorAll(selector), (item) => item.textContent);
    expect(text('.kpi .between > span:first-child')).toEqual(labels);
    expect(text('.kpi .major')).toEqual(['12', '8', '18', '2,000']);
    expect(text('.pro-row .between span')).toEqual(pro);
    expect(text('.pro-row b')).toEqual(['3', '—', '—']);
    expect(container.querySelector('.attention .caption')?.textContent).toContain(quota);
    expect(text('.hub .major, .legend .sub')).toEqual(['—', '—']);
  },
);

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
      within(screen.getByText('Dictation delivery samples').closest('button')!).getByText('8'),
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
      'Today · UTC',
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

it('总览只在预警区进入视口后读取用户，慢列表和侧栏不阻塞指标与导航', async () => {
  signedInApp();
  const user = userEvent.setup();
  const slow = deferred<{ users: [] }>();
  vi.mocked(adminApi.users).mockReturnValue(slow.promise);
  vi.mocked(adminApi.feedbackList).mockImplementation(() => new Promise(() => {}));
  let enter: () => void;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        if (target.classList.contains('watchlist'))
          enter = () =>
            this.callback(
              [{ isIntersecting: true, target } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  try {
    render(
      <LocaleProvider>
        <App />
      </LocaleProvider>,
    );
    await screen.findByText('Total users');
    await waitFor(() => expect(enter).toBeTypeOf('function'));
    expect(adminApi.users).not.toHaveBeenCalled();
    expect(adminApi.speechProviders).not.toHaveBeenCalled();
    expect(screen.queryByText('No users are close to their quota.')).toBeNull();
    act(() => enter());
    await waitFor(() => expect(adminApi.users).toHaveBeenCalledTimes(1));
    expect(screen.getAllByRole('article')).toHaveLength(4);
    await user.click(screen.getByRole('button', { name: 'Timing' }));
    expect(await screen.findByText('Dictation delivery samples')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Operation history' }));
    await waitFor(() => expect(adminApi.auditLogs).toHaveBeenCalledTimes(1));
    expect(vi.mocked(adminApi.users).mock.calls[0]?.[1]?.aborted).toBe(true);
    await act(async () => slow.resolve({ users: [] }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Operation history');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('总览读取失败后仍能单独打开用户页，刷新只重取用户', async () => {
  signedInApp();
  vi.mocked(adminApi.overview).mockRejectedValue(new Error('offline'));
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  expect((await screen.findByRole('alert')).textContent).toContain('Could not load data');
  await user.click(screen.getByRole('button', { name: 'Users' }));
  expect(await screen.findByRole('searchbox')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(adminApi.users).toHaveBeenCalledTimes(2));
  expect(adminApi.overview).toHaveBeenCalledTimes(1);
  expect(adminApi.me).toHaveBeenCalledTimes(1);
  expect(adminApi.speechProviders).not.toHaveBeenCalled();
});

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
  // Skeleton block inert: Not visible or focusable for screen readers; four key metrics and two panels are each occupied, with old data not displayed.
  const skeleton = container.querySelector('[inert]')!;

  expect(skeleton.getAttribute('aria-hidden')).toBe('true');
  expect(skeleton.querySelectorAll('.metrics > .rounded-2xl')).toHaveLength(4);
  expect(skeleton.querySelectorAll('.skeleton').length).toBeGreaterThan(16);
  expect(screen.queryAllByRole('article')).toHaveLength(0);
  // Keep the account trigger's layout stable while the administrator email loads.
  expect(container.querySelector('.admin-identity .skeleton')).not.toBeNull();
  me.resolve({ user: { email: 'admin@example.com' }, preferences: { locale: 'en-US' } });

  expect(await screen.findAllByRole('article')).toHaveLength(4);
  expect(container.querySelector('.skeleton')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
});

it('窄屏抽屉复用账户菜单，Esc 先关闭菜单，点选导航项或再按 Esc 关闭抽屉', async () => {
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
  const account = within(drawer).getByRole('button', { name: /^Account menu/ });
  expect(within(account).getByText('admin@example.com')).toBeTruthy();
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
  await waitFor(() => expect(drawer.contains(document.activeElement)).toBe(true));
  await user.click(account);
  const menu = await screen.findByRole('menu', { name: /^Account menu/ });
  expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(3);
  expect(within(menu).getByRole('menuitem', { name: 'Sign out' })).toBeTruthy();
  await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
  // React Aria checks the drawer's blur on the next animation frame. Let that
  // check see the open menu before Escape unmounts its nested focus scope.
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(document.activeElement).toBe(account));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.getByRole('dialog', { name: 'Navigation' })).toBe(drawer);
  expect(screen.queryByText(/GLOBAL REALM|CN REALM/u)).toBeNull();
  await user.click(within(drawer).getByRole('button', { name: 'Timing' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Timing');
  await user.click(screen.getByRole('button', { name: 'Open navigation' }));
  await screen.findByRole('dialog', { name: 'Navigation' });
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('耗时工具行：tab 在左、六个 sm 工具下拉在右；取数期间 tab 常驻，面板出骨架与短状态', async () => {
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
  expect(container.querySelectorAll('[inert] .lat-skeleton')).toHaveLength(2);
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

  expect(
    within(await screen.findByRole('group', { name: 'Latency percentiles' })).getAllByRole('img'),
  ).toHaveLength(8);
  expect(document.querySelectorAll('[data-metric-value]')).toHaveLength(19);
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

  expect(
    within(await screen.findByRole('group', { name: 'Latency percentiles' })).getAllByRole('img'),
  ).toHaveLength(8);
  expect(document.querySelectorAll('[data-metric-value]')).toHaveLength(19);
  expect(selectedText('Client version')).toBe('1.10.0');
});

it('详情六个筛选复用 sm tertiary 菜单与前置对号，版本只列实际版本，筛选仍按原值提交', async () => {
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
  await choose(user, 'UTC date range', 'Today · UTC');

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

it('侧栏仅显示账户按钮，键盘展开后按 Esc 收起并恢复焦点', async () => {
  signedInApp();
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  const sidebar = within(screen.getByRole('complementary'));
  const account = sidebar.getByRole('button', { name: /^Account menu/ });
  expect(await within(account).findByText('admin@example.com')).toBeTruthy();
  expect(['menu', 'true']).toContain(account.getAttribute('aria-haspopup'));
  expect(sidebar.queryByRole('button', { name: 'Sign out' })).toBeNull();
  expect(sidebar.queryByRole('button', { name: 'Interface language' })).toBeNull();
  expect(screen.queryByRole('menu')).toBeNull();

  act(() => account.focus());
  await user.keyboard('{Enter}');
  const menu = await screen.findByRole('menu', { name: /^Account menu/ });
  expect(account.getAttribute('aria-expanded')).toBe('true');
  const summary = within(document.querySelector<HTMLElement>('.account-summary')!);
  expect(summary.getByText('admin@example.com')).toBeTruthy();
  expect(summary.getByText('Admin')).toBeTruthy();
  expect(within(menu).getByRole('menuitem', { name: 'Sign out' })).toBeTruthy();
  await user.keyboard('{ArrowDown}{Escape}');
  await waitFor(() => expect(document.activeElement).toBe(account));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(account.getAttribute('aria-expanded')).toBe('false');
});

it('账户菜单标记当前语言，选择简体中文和恢复跟随系统都会同步账户', async () => {
  signedInApp();
  const sync = vi.spyOn(adminApi, 'setLocale').mockResolvedValue({});
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findByText('admin@example.com');
  await user.click(screen.getByRole('button', { name: /^Account menu/ }));
  const menu = within(await screen.findByRole('menu'));
  expect(optionKeys(menu.getAllByRole('menuitemradio'))).toEqual(['system', 'en-US', 'zh-CN']);
  expect(menu.getByRole('menuitemradio', { name: 'English', checked: true })).toBeTruthy();
  expect(sync).not.toHaveBeenCalled();
  await user.click(menu.getByRole('menuitemradio', { name: '简体中文' }));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(sessionStorage.getItem(ADMIN_LOCALE_KEY)).toBe('zh-CN');
  expect(sync).toHaveBeenCalledWith('browser.token-1', 'zh-CN');

  await user.click(screen.getByRole('button', { name: /^账户菜单/ }));
  const chinese = within(await screen.findByRole('menu'));
  expect(chinese.getByRole('menuitemradio', { name: '简体中文', checked: true })).toBeTruthy();
  expect(chinese.getByRole('menuitem', { name: '退出' })).toBeTruthy();
  await user.click(chinese.getByRole('menuitemradio', { name: /^跟随系统/ }));
  expect(sessionStorage.getItem(ADMIN_LOCALE_KEY)).toBeNull();
  expect(sync).toHaveBeenCalledTimes(2);
  expect(sync).toHaveBeenLastCalledWith('browser.token-1', null);
});

it('从账户菜单退出只撤销当前会话一次，并回到登录页', async () => {
  signedInApp();
  const signOut = vi.spyOn(adminApi, 'signOut').mockResolvedValue(null);
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findByText('admin@example.com');
  await user.click(screen.getByRole('button', { name: /^Account menu/ }));
  expect(signOut).not.toHaveBeenCalled();
  await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));

  expect(await screen.findByRole('button', { name: 'Send code' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Interface language' })).toBeTruthy();
  expect(signOut).toHaveBeenCalledTimes(1);
  expect(signOut).toHaveBeenCalledWith('browser.token-1');
  expect(localStorage.getItem('pressay.admin.binding')).toBeNull();
});

it('耗时概览与详情复用同一组六个菜单按钮，切换 tab 保留筛选和前置选中标记', async () => {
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
  const filters = () =>
    within(row)
      .getAllByRole('button')
      .filter((button) => button.hasAttribute('aria-haspopup'));
  const triggers = filters();
  for (const tab of [chinese ? '概览' : 'Overview', chinese ? '详情' : 'Details']) {
    await user.click(screen.getByRole('tab', { name: tab }));
    expect(filters()).toEqual(triggers);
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

  expect(filters()).toEqual(triggers);
  expect(selectedText(versionLabel)).toBe('1.11.0');
  expect(optionKeys(await openOptions(user, versionLabel))).toEqual(['1.11.0', '1.10.0', '1.9.0']);
});

it.each([
  ['en-US', 'cancelled', 'Cancelled'],
  ['en-US', 'empty', 'Silent audio'],
  ['zh-CN', 'cancelled', '主动取消'],
  ['zh-CN', 'empty', '音频无声'],
] as const)('%s 结果菜单支持四类口述并跨 tab、刷新保留 %s 筛选', async (locale, value, title) => {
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
  await choose(user, label, title);
  await waitFor(() => expect(overview.mock.calls.at(-1)?.[1]?.timingOutcome).toBe(value));
  await user.click(screen.getByRole('tab', { name: chinese ? '详情' : 'Details' }));
  expect(selectedText(label)).toBe(title);
  await screen.findByText(chinese ? '本周期暂无任务样本。' : 'No task samples in this period.');
  await user.click(screen.getByRole('tab', { name: chinese ? '概览' : 'Overview' }));
  expect(selectedText(label)).toBe(title);
  rerender(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={1} />
    </LocaleProvider>,
  );
  await waitFor(() => expect(overview.mock.calls.at(-1)?.[1]?.timingOutcome).toBe(value));

  expect(selectedText(label)).toBe(title);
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
      const expected = value === 0 ? '0' : '—';
      const name = `Time from stop shortcut press to client sending stop in ms (${key}) · ${expected}`;
      expect(screen.getByRole('img', { name }).textContent).toBe(expected);
    }
  },
);

it.each(['en-US', 'zh-CN'])('%s 终态分位图使用全部样本耗时，不借用交付样本聚合', async (locale) => {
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
  expect(
    within(
      screen.getByRole('group', { name: locale === 'zh-CN' ? '耗时分布' : 'Latency percentiles' }),
    )
      .getAllByRole('img')
      .filter((_, i) => i % 2 === 0)
      .map((bar) => bar.textContent),
  ).toEqual(['2,000', '5,000', '6,000', '7,000']);
  expect(document.querySelector('.lat-outcome [data-metric-value]')?.textContent).toBe('4');
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: locale === 'zh-CN' ? '统计口径' : 'Definitions' }));
  expect(screen.getByRole('dialog').textContent).toContain(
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
  const card = (name: string) => screen.getByText(name).closest<HTMLElement>('.pro-row')!;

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

it('Billing审计记录使用账务标签，不误标为语音服务或提供写入口', async () => {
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
  await userEvent.click(screen.getByRole('button', { name: /View operation/ }));
  const panel = await screen.findByRole('dialog', { name: 'Operation details' });
  expect(within(panel).getByText('refund_decision')).toBeTruthy();
  expect(within(panel).getByText('1,500')).toBeTruthy();
  expect(within(panel).getAllByRole('button')).toEqual([
    within(panel).getByRole('button', { name: 'Close' }),
  ]);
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
  const modelCard = screen.getByText('LLM retries').parentElement!;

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
    expect(screen.queryByText('admin@example.com')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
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
  expect(within(table).getAllByText('Unlimited')).toHaveLength(2);
  expect(
    within(table)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label')),
  ).toEqual(['View free@example.com', 'View pro@example.com']);
  await user.click(within(table).getByRole('button', { name: 'View free@example.com' }));
  const sheet = within(await screen.findByRole('dialog', { name: 'Account details' }));
  expect(sheet.getByText('Remaining · 49,877 words')).toBeTruthy();
  expect(sheet.queryByRole('textbox')).toBeNull();
  expect(sheet.queryByRole('button', { name: /adjust|revoke/i })).toBeNull();
  await user.keyboard('{Escape}');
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
  expect(screen.getAllByText('ops@example.com')).toHaveLength(2);
});

it('切换到语音服务时呈现供应商明细和选择分布，最后一个 Auto 候选不得停用', async () => {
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
  expect(await screen.findByRole('heading', { name: 'Provider preferences' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Soniox' })).toBeTruthy();
  expect(screen.getByText('Policy revision 1')).toBeTruthy();
  expect(screen.getByText('stt-rt-v4')).toBeTruthy();
  expect(screen.getByText('US')).toBeTruthy();
  expect(screen.getByText('Any client')).toBeTruthy();
  expect(screen.getByText('Auto candidate')).toBeTruthy();
  expect(screen.getByText('5 min')).toBeTruthy();
  expect(screen.getByText('Enabled')).toBeTruthy();
  expect(screen.getAllByText('none')).toHaveLength(2);
  expect(screen.getByRole('link', { name: 'Privacy policy' }).getAttribute('href')).toBe(
    'https://soniox.com/privacy',
  );

  await user.click(screen.getByRole('button', { name: 'Disable Soniox' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByRole('alert').textContent).toContain('Keep at least one Auto candidate');
  expect(dialog.queryByRole('button', { name: 'Disable' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Overview' }));

  expect(await screen.findByRole('heading', { name: 'Dictation volume' })).toBeTruthy();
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
  expect(drawer.getAttribute('data-placement')).toBe('right');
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

  expect(await screen.findAllByRole('article')).toHaveLength(4);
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
    const entries = screen.getAllByRole('row').slice(1);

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

it('概览趋势按 UTC 周切分四小时时段，排除周外和缺少时间的样本，保留历史未知结果', () => {
  const periodEndsAt = '2026-10-05T00:00:00.000Z';
  const data = {
    ...timingOverview,
    periodEndsAt,
    deliverySamples: [
      { startedAt: '2026-09-27T23:59:59Z', outcome: 'failed' as const },
      { startedAt: null, outcome: 'delivered' as const },
      { startedAt: '2026-09-28T00:00:00Z', outcome: 'delivered' as const },
      { startedAt: '2026-09-28T03:59:59Z' },
      { startedAt: '2026-09-28T04:00:00Z', outcome: 'cancelled' as const },
      { startedAt: '2026-10-04T23:59:59Z', outcome: 'empty' as const },
      { startedAt: periodEndsAt, outcome: 'failed' as const },
    ].map((row, i) => ({ ...row, clientEventId: String(i), stopKeyToDeliveryMs: null })),
  };
  const first = weeklyVolume(data, Date.parse('2026-09-28T03:59:59Z'));
  expect(first.groups.all).toEqual([2]);
  const { groups } = weeklyVolume(data, Date.parse(periodEndsAt));
  expect(groups.all).toHaveLength(42);
  expect(groups.all.slice(0, 2)).toEqual([2, 1]);
  expect(groups.all.reduce((a, b) => a + b, 0)).toEqual(4);
  expect(groups.delivered[0]).toBe(1);
  expect(groups.cancelled[1]).toBe(1);
  expect(groups.empty.at(-1)).toBe(1);
  expect(groups.failed.every((value) => value === 0)).toBe(true);
});

it('趋势图可用键盘逐点查阅，跳到耗时诊断保留结果条件', async () => {
  signedInApp();
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  const plot = await screen.findByRole('img', { name: /Weekly volume/ });
  act(() => plot.focus());
  await user.keyboard('{ArrowLeft}');
  expect(screen.getByRole('status').textContent).toContain('UTC');
  await user.click(screen.getByRole('button', { name: /Result · All results/ }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Failed' }));
  await user.click(screen.getByRole('button', { name: 'View latency' }));
  await waitFor(() =>
    expect(vi.mocked(adminApi.overview).mock.calls.at(-1)?.[1]).toMatchObject({
      timingOutcome: 'failed',
      timingDays: 1,
    }),
  );
});

it('有限额度满 80% 纳入预警，查看全部、翻页、邮箱搜索、切换套餐联动', async () => {
  signedInApp();
  const user = userEvent.setup();
  const users = Array.from({ length: 13 }, (_, i) => ({
    id: String(i),
    email: 'test' + i + '@example.com',
    createdAt: '2026-10-01T00:00:00Z',
    lastActiveAt: null,
    wordsUsedThisPeriod: i === 11 ? 799 : i === 12 ? 5200 : 800 + i,
    runsThisPeriod: 2,
    totalWords: 9000,
    totalRuns: 22,
    wordsLimitPerPeriod: i === 12 ? null : 1000,
    wordsRemainingThisPeriod: i === 12 ? null : i === 11 ? 201 : 200 - i,
    entitlementSource: i === 12 ? ('pro' as const) : ('free' as const),
  }));
  vi.mocked(adminApi.users).mockResolvedValue({ users });
  const { container } = render(
    <LocaleProvider>
      <App />
    </LocaleProvider>,
  );
  await screen.findByRole('heading', { name: 'Quota watch' });
  await waitFor(() => expect(container.querySelectorAll('.watchrow')).toHaveLength(4));
  expect(container.querySelector('.watchrow')?.textContent).toContain('test10@');
  await user.click(screen.getByRole('button', { name: 'View all' }));
  expect(screen.getByRole('button', { name: /Quota ≥ 80%/ })).toBeTruthy();
  expect(screen.getByText('test0@example.com')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByText('test10@example.com')).toBeTruthy();
  expect(screen.queryByText('test11@example.com')).toBeNull();
  expect(screen.queryByText('test12@example.com')).toBeNull();
  await user.type(screen.getByRole('searchbox'), 'TEST12');
  expect(screen.getByText('No matching records')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /Quota ≥ 80%/ }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Pro' }));
  expect(screen.getByText('test12@example.com')).toBeTruthy();
});

it('验证码可按返回的等待时间重发并使用新挑战登录', async () => {
  const user = userEvent.setup();
  const request = vi
    .spyOn(adminApi, 'requestCode')
    .mockResolvedValueOnce({ challengeToken: 'old', resendAfterSeconds: 0 })
    .mockResolvedValueOnce({ challengeToken: 'new', resendAfterSeconds: 60 });
  const verify = vi
    .spyOn(adminApi, 'verifyCode')
    .mockRejectedValue(new ApiError('error.otp_invalid', 400, 'fix_input'));
  render(
    <LocaleProvider>
      <Login onSignedIn={vi.fn()} />
    </LocaleProvider>,
  );
  await user.type(screen.getByLabelText('Admin email'), 'test@df.test');
  await user.click(screen.getByRole('button', { name: 'Send code' }));
  await user.click(await screen.findByRole('button', { name: 'Resend code' }));
  expect(request).toHaveBeenCalledTimes(2);
  expect((await screen.findByRole('button', { name: /Resend in/ })).hasAttribute('disabled')).toBe(
    true,
  );
  await user.type(screen.getByLabelText('6-digit verification code'), '123456');
  await user.click(screen.getByRole('button', { name: 'Sign in to Admin' }));
  expect(verify).toHaveBeenCalledWith('new', '123456');
});
