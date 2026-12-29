// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type {
  AdminFeedback,
  AdminFeedbackSummary,
  ListAdminFeedbackResponse,
} from '@pressay/contracts';

import { adminApi, ApiError } from './api.js';
import { ProviderHealth } from './run-diagnostics.js';
import { FeedbackPage } from './feedback.js';
import { ADMIN_LOCALE_KEY, LocaleProvider } from './i18n.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const summary = (
  n: number,
  overrides: Partial<AdminFeedbackSummary> = {},
): AdminFeedbackSummary => ({
  id: id(n),
  createdAt: `2026-11-${String(10 + n).padStart(2, '0')}T08:00:00.000Z`,
  email: `user${n}@example.com`,
  platform: 'macos',
  clientVersion: '1.4.0',
  mode: 'dictation',
  entryStatus: 'inserted',
  message: `Feedback message ${n}`,
  audioState: 'none',
  status: 'open',
  ...overrides,
});

const detail = (
  base: AdminFeedbackSummary,
  overrides: Partial<AdminFeedback> = {},
): AdminFeedback => ({
  ...base,
  entry: {
    id: 'entry-1',
    recordingId: null,
    mode: 'dictation',
    inputMode: 'dictation',
    status: 'inserted',
    delivery: null,
    text: 'Formatted result text',
    transcript: 'raw spoken transcript',
    original: null,
    instruction: null,
    appName: 'Notes',
    context: null,
    detectedLanguage: 'en',
    durationMs: 4200,
    wordCount: 12,
    createdAt: '2026-11-10T07:59:00.000Z',
    asrComplete: true,
    recording: null,
  },
  environment: {
    platform: 'macos',
    clientVersion: '1.4.0',
    osVersion: '27.2',
    deviceModel: null,
    locale: 'en-US',
    microphoneName: 'Studio Mic',
    microphonePermission: 'granted',
    accessibilityPermission: true,
    keyboardEnabled: null,
    keyboardFullAccess: null,
  },
  audioBytes: null,
  expiresAt: '2027-02-08T08:00:00.000Z',
  resolvedAt: null,
  resolvedByEmail: null,
  ...overrides,
});

const page = (
  items: AdminFeedbackSummary[],
  overrides: Partial<ListAdminFeedbackResponse> = {},
): ListAdminFeedbackResponse => ({
  items,
  openCount: items.filter((item) => item.status === 'open').length,
  nextBefore: null,
  ...overrides,
});

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** The sidebar count is held by the Dashboard; here it is rendered using the identical host, asserting the user-visible count after the write operation. */
function Host({ onSessionExpired }: { onSessionExpired?: () => void }): React.JSX.Element {
  const [count, setCount] = useState<number | null>(null);
  return (
    <LocaleProvider>
      <span data-testid="open-count">{String(count)}</span>
      <FeedbackPage
        onOpenCount={setCount}
        onSessionExpired={onSessionExpired}
        openCount={count}
        refreshKey={0}
        token="token-1"
      />
    </LocaleProvider>
  );
}

const openCount = () => screen.getByTestId('open-count').textContent;
/** Data row; The table is hidden from screen readers by the modal layer when the drawer or confirmation box is open, so it can also be referred to as "hidden". */
const rows = () =>
  within(screen.getByRole('grid', { name: 'User feedback', hidden: true }))
    .getAllByRole('row', { hidden: true })
    .slice(1);

async function chooseFilter(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  option: string,
): Promise<void> {
  await user.click(screen.getByRole('button', { name: (name) => name.startsWith(`${label}:`) }));
  await user.click(await screen.findByRole('menuitemradio', { name: option }));
}

async function openDetail(
  user: ReturnType<typeof userEvent.setup>,
  position = 1,
): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: `View feedback ${position}` }));
  return screen.findByRole('dialog', { name: 'Feedback details' });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

it('列表默认只取未处理，加载出骨架与短状态，取回后按列展示并回报未处理条数', async () => {
  const first = deferred<ListAdminFeedbackResponse>();
  const list = vi.spyOn(adminApi, 'feedbackList').mockReturnValue(first.promise);
  const { container } = render(<Host />);

  expect(screen.getByRole('status').textContent).toBe('Loading feedback…');
  expect(container.querySelector('[inert] .skeleton')).not.toBeNull();
  expect(list).toHaveBeenCalledTimes(1);
  expect(list.mock.calls[0]?.slice(0, 2)).toEqual(['token-1', { status: 'open' }]);
  expect(screen.getByRole('tab', { name: 'Open', selected: true })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Platform: All platforms' })).toBeTruthy();

  await act(async () =>
    first.resolve(
      page(
        [
          summary(2, {
            platform: 'ios',
            clientVersion: '1.3.1',
            mode: 'command',
            entryStatus: 'failed',
            audioState: 'attached',
          }),
          summary(1, { mode: null, entryStatus: null, audioState: 'pending', status: 'resolved' }),
        ],
        { openCount: 7 },
      ),
    ),
  );

  expect(screen.queryByRole('status')).toBeNull();
  const grid = screen.getByRole('grid', { name: 'User feedback' });

  expect(
    within(grid)
      .getAllByRole('columnheader')
      .map((header) => header.textContent),
  ).toEqual([
    'Feedback / Account',
    'Submitted · UTC',
    'Client',
    'Mode / Result',
    'Recording',
    'Status',
    '',
  ]);
  const cells = (row: HTMLElement) => [
    ...row.querySelectorAll('[role="rowheader"], [role="gridcell"]'),
  ];
  const [firstRow, secondRow] = rows().map(cells);
  expect(firstRow[0].textContent).toContain('Feedback message 2user2@example.com');
  expect(firstRow[1].textContent).toBe('08:002026-11-12');
  expect(firstRow[2].textContent).toBe('iOS1.3.1');
  expect(firstRow[3].textContent).toBe('CommandFailed');
  expect(firstRow[4].textContent).toBe('Attached');
  expect(firstRow[5].textContent).toContain('Open');
  expect(secondRow[0].textContent).toContain('Feedback message 1user1@example.com');
  expect(secondRow[2].textContent).toBe('macOS1.4.0');
  expect(secondRow[3].textContent).toBe('——');
  expect(secondRow[4].textContent).toBe('Pending');
  expect(secondRow[5].textContent).toContain('Resolved');
  // Feedback text is presented as a single-line summary in the list.
  expect(within(rows()[0]!).getByText('Feedback message 2').className).toContain('truncate');
  expect(openCount()).toBe('7');
  expect(screen.getByRole('tab', { name: '7 open', selected: true })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
});

it('筛选处理状态与平台按接口取值重新查询并隐藏旧结果，迟到的旧响应不回填', async () => {
  const user = userEvent.setup();
  const slow = deferred<ListAdminFeedbackResponse>();
  const list = vi
    .spyOn(adminApi, 'feedbackList')
    .mockResolvedValueOnce(page([summary(1)]))
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce(
      page([summary(3, { platform: 'windows', status: 'resolved' })], { openCount: 4 }),
    );
  render(<Host />);
  await screen.findByText('user1@example.com');

  await user.click(screen.getByRole('tab', { name: 'Resolved' }));

  expect(list.mock.calls[1]?.[1]).toEqual({ status: 'resolved' });
  expect(screen.queryByText('user1@example.com')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Loading feedback…');

  await chooseFilter(user, 'Platform', 'Windows');

  expect(list.mock.calls[2]?.[1]).toEqual({ status: 'resolved', platform: 'windows' });
  expect(list.mock.calls[1]?.[2]?.aborted).toBe(true);
  await screen.findByText('user3@example.com');
  await act(async () => slow.resolve(page([summary(9)], { openCount: 99 })));

  expect(screen.queryByText('user9@example.com')).toBeNull();
  expect(openCount()).toBe('4');
  expect(screen.getByRole('tab', { name: 'Resolved', selected: true })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Platform: Windows' })).toBeTruthy();
});

it('没有反馈时显示空状态；读取失败显示错误与重试，重试成功后恢复列表', async () => {
  const user = userEvent.setup();
  const list = vi
    .spyOn(adminApi, 'feedbackList')
    .mockRejectedValueOnce(new ApiError('error.retry_later', 503, 'retry_later'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page([]));
  render(<Host />);
  const alert = await screen.findByRole('alert');

  expect(alert.textContent).toContain(
    'The service is temporarily unavailable or rate-limited. Try again later.',
  );
  expect(screen.queryByRole('grid')).toBeNull();

  await user.click(within(alert).getByRole('button', { name: 'Retry' }));

  expect((await screen.findByRole('alert')).textContent).toContain('Could not load feedback.');

  await user.click(screen.getByRole('button', { name: 'Retry' }));

  expect(await screen.findByText('No feedback matches these filters.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(list).toHaveBeenCalledTimes(3);
});

it('会话失效时回到登录，不把它当成普通读取失败', async () => {
  const onSessionExpired = vi.fn();
  vi.spyOn(adminApi, 'feedbackList').mockRejectedValue(
    new ApiError('error.sign_in', 401, 'reauth'),
  );
  render(<Host onSessionExpired={onSessionExpired} />);
  await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1));

  expect(screen.queryByRole('alert')).toBeNull();
});

it('加载更多用 nextBefore 翻到更早一页并追加；失败就地报错可重试，翻完后入口消失', async () => {
  const user = userEvent.setup();
  const cursor = '2026-11-11T08:00:00.000Z';
  const list = vi
    .spyOn(adminApi, 'feedbackList')
    .mockResolvedValueOnce(page([summary(2), summary(1)], { nextBefore: cursor, openCount: 3 }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page([summary(1), summary(0)], { openCount: 5 }));
  render(<Host />);
  const more = await screen.findByRole('button', { name: 'Load more' });
  await user.click(more);

  expect(list.mock.calls[1]?.[1]).toEqual({ status: 'open', before: cursor });
  expect((await screen.findByRole('alert')).textContent).toContain('Could not load more feedback.');
  expect(rows()).toHaveLength(2);

  await user.click(screen.getByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(rows()).toHaveLength(3));
  // The id does not repeat with loaded lines.
  expect(rows().map((row) => within(row).getByText(/@example\.com/u).textContent)).toEqual([
    'user2@example.com',
    'user1@example.com',
    'user0@example.com',
  ]);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  expect(openCount()).toBe('5');
});

it('点击行打开抽屉：先用列表数据占位，详情取回后并排对照整理结果与口述原文，缺失值显示破折号', async () => {
  const user = userEvent.setup();
  const row = summary(1, { message: 'Line one\nLine two <img src=x onerror=alert(1)>' });
  const pending = deferred<AdminFeedback>();
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  const get = vi.spyOn(adminApi, 'feedback').mockReturnValue(pending.promise);
  render(<Host />);
  await user.click(await screen.findByText('user1@example.com'));
  const dialog = await screen.findByRole('dialog', { name: 'Feedback details' });

  expect(get.mock.calls[0]?.slice(0, 2)).toEqual(['token-1', id(1)]);

  // placeholder stage: The entire feedback text is now readable (plain text, with line breaks preserved, not translated by the browser). The rest of the sections have a framework established.
  const message = within(dialog).getByRole('group', { name: 'Feedback text' });

  expect(message.textContent).toBe('Line one\nLine two <img src=x onerror=alert(1)>');
  expect(message.querySelector('img')).toBeNull();
  expect(message.className).toContain('pfb-text');
  expect(message.getAttribute('translate')).toBe('no');
  expect(within(dialog).getByRole('status').textContent).toBe('Loading feedback details…');
  expect(within(dialog).queryByRole('group', { name: 'Formatted result' })).toBeNull();

  await act(async () =>
    pending.resolve(
      detail(row, {
        entry: { ...detail(row).entry, transcript: null },
      }),
    ),
  );

  expect(within(dialog).queryByRole('status')).toBeNull();
  const result = within(dialog).getByRole('group', { name: 'Formatted result' });
  const transcript = within(dialog).getByRole('group', { name: 'Spoken transcript' });

  expect(result.textContent).toBe('Formatted result text');
  expect(transcript.textContent).toBe('Not recorded');
  expect(result.parentElement?.parentElement).toBe(transcript.parentElement?.parentElement);
  expect(result.parentElement?.parentElement?.className).toContain('pfb-compare');
  // Non-command records do not originate from the original selection or command.
  expect(within(dialog).queryByRole('group', { name: 'Original selection' })).toBeNull();

  const field = (label: string) =>
    within(dialog).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;

  await user.click(within(dialog).getByRole('button', { name: 'Environment' }));
  await user.click(within(dialog).getByRole('button', { name: 'Handling' }));
  expect(field('Record ID')).toBe('entry-1');
  expect(field('Recording ID')).toBe('—');
  expect(field('App')).toBe('Notes');
  expect(field('Duration')).toBe('4,200 ms');
  expect(field('ASR complete')).toBe('Yes');
  expect(field('Recording state')).toBe('—');
  expect(field('Device model')).toBe('—');
  expect(field('Microphone')).toBe('Studio Mic');
  expect(field('Microphone permission')).toBe('granted');
  expect(field('Accessibility permission')).toBe('Yes');
  expect(field('Keyboard added')).toBe('—');
  expect(field('Feedback ID')).toBe(id(1));
  expect(field('Expires at')).not.toBe('—');
  expect(field('Resolved at')).toBe('—');
  expect(field('Resolved by')).toBe('—');
  expect(within(dialog).getByText('No recording attached')).toBeTruthy();

  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('口述上下文单列一区：逐项显示取得的字段，按用户内容呈现，网页地址只是文本', async () => {
  const user = userEvent.setup();
  const row = summary(1);
  const context = {
    appId: 'com.google.Chrome',
    appName: 'Google Chrome',
    windowTitle: '发布计划 - Google Chrome',
    pageTitle: '发布计划 <b>v2</b>',
    pageUrl: 'https://docs.example.com/plan?week=47',
    input: { before: '第一行\n今天下午', selected: '布署', after: '新版本。' },
    relatedBefore: '上一段',
    relatedAfter: '下一段',
    visibleText: `屏幕上的文字\n<img src=x onerror=alert(1)>\n${'长'.repeat(5000)}`,
  };
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(
    detail(row, { entry: { ...detail(row).entry, context } }),
  );
  render(<Host />);
  const dialog = await openDetail(user);
  await user.click(await within(dialog).findByRole('button', { name: 'Dictation context' }));
  const section = await within(dialog).findByRole('region', { name: 'Dictation context' });

  expect(within(section).queryByText('Not recorded')).toBeNull();

  // Short item: Plain text defined in the list, not translated by the browser.
  const field = (label: string) =>
    within(section).getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement;

  expect([...section.querySelectorAll('dt')].map((term) => term.textContent)).toEqual([
    'App identifier',
    'App name',
    'Window title',
    'Page title',
    'Page URL',
  ]);
  expect(field('App identifier').textContent).toBe('com.google.Chrome');
  expect(field('App name').textContent).toBe('Google Chrome');
  expect(field('Window title').textContent).toBe('发布计划 - Google Chrome');
  expect(field('Page title').textContent).toBe('发布计划 <b>v2</b>');
  expect(field('Page title').querySelector('b')).toBeNull();
  expect(field('Page URL').textContent).toBe('https://docs.example.com/plan?week=47');
  for (const label of ['App identifier', 'App name', 'Window title', 'Page title', 'Page URL']) {
    expect(field(label).getAttribute('translate')).toBe('no');
  }
  // Web address is not a link: There are no anchors in the entire area.
  expect(section.querySelector('a')).toBeNull();
  expect(within(section).queryByRole('link')).toBeNull();

  // The scrollable block is the same as the feedback text. Line breaks are retained, and neither HTML nor parsing is performed.
  const blocks = within(section).getAllByRole('group');

  expect(blocks.map((block) => block.getAttribute('aria-label'))).toEqual([
    'Text before cursor',
    'Selection',
    'Text after cursor',
    'Adjacent text before',
    'Adjacent text after',
    'Visible text',
  ]);
  expect(blocks.map((block) => block.textContent).slice(0, 5)).toEqual([
    '第一行\n今天下午',
    '布署',
    '新版本。',
    '上一段',
    '下一段',
  ]);
  expect(blocks[5]!.textContent).toBe(context.visibleText);
  for (const block of blocks) {
    expect(block.className).toContain('pfb-text');
    expect(block.getAttribute('translate')).toBe('no');
    expect(block.getAttribute('tabindex')).toBe('0');
    expect(block.querySelector('img, a')).toBeNull();
  }
});

it('口述上下文只显示有值的项：键盘只取得应用标识与光标前后文字时，其余项不占位', async () => {
  const user = userEvent.setup();
  const row = summary(1, { platform: 'android' });
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(
    detail(row, {
      entry: {
        ...detail(row).entry,
        context: {
          appId: 'com.tencent.mm',
          input: { before: '光标前', selected: '', after: '光标后' },
        },
      },
    }),
  );
  render(<Host />);
  const dialog = await openDetail(user);
  await user.click(await within(dialog).findByRole('button', { name: 'Dictation context' }));
  const section = await within(dialog).findByRole('region', {
    name: 'Dictation context',
  });

  expect([...section.querySelectorAll('dt')].map((term) => term.textContent)).toEqual([
    'App identifier',
  ]);
  expect(
    within(section)
      .getAllByRole('group')
      .map((block) => [block.getAttribute('aria-label'), block.textContent]),
  ).toEqual([
    ['Text before cursor', '光标前'],
    ['Text after cursor', '光标后'],
  ]);
  expect(within(section).queryByText('Not recorded')).toBeNull();
});

it.each([
  ['context 为 null', null],
  ['一项都没取得', { input: {} }],
])('记录没有口述上下文时该区显示「未记录」：%s', async (_name, context) => {
  const user = userEvent.setup();
  const row = summary(1);
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(
    detail(row, { entry: { ...detail(row).entry, context } }),
  );
  render(<Host />);
  const dialog = await openDetail(user);
  await user.click(await within(dialog).findByRole('button', { name: 'Dictation context' }));
  const section = await within(dialog).findByRole('region', {
    name: 'Dictation context',
  });

  expect(within(section).getByText('Not recorded')).toBeTruthy();
  expect(section.querySelector('dl')).toBeNull();
  expect(within(section).queryByRole('group')).toBeNull();
});

it('口述上下文的区名与项名随界面语言切换，内容本身不变', async () => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'zh-CN');
  const user = userEvent.setup();
  const row = summary(1);
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(
    detail(row, {
      entry: {
        ...detail(row).entry,
        context: {
          appId: 'a',
          appName: 'b',
          windowTitle: 'c',
          pageTitle: 'd',
          pageUrl: 'e',
          input: { before: 'f', selected: 'g', after: 'h' },
          relatedBefore: 'i',
          relatedAfter: 'j',
          visibleText: 'k',
        },
      },
    }),
  );
  render(<Host />);
  await user.click(await screen.findByText('user1@example.com'));
  await user.click(await screen.findByRole('button', { name: '口述上下文' }));
  const section = await screen.findByRole('region', { name: '口述上下文' });

  expect(
    [...section.querySelectorAll('dt')].map((term) => [
      term.textContent,
      term.nextElementSibling?.textContent,
    ]),
  ).toEqual([
    ['应用标识', 'a'],
    ['应用名称', 'b'],
    ['窗口标题', 'c'],
    ['网页标题', 'd'],
    ['网页地址', 'e'],
  ]);
  expect(
    within(section)
      .getAllByRole('group')
      .map((block) => [block.getAttribute('aria-label'), block.textContent]),
  ).toEqual([
    ['光标前文字', 'f'],
    ['选区', 'g'],
    ['光标后文字', 'h'],
    ['相邻前文', 'i'],
    ['相邻后文', 'j'],
    ['可见文字', 'k'],
  ]);
});

it('指令记录另显示原选区与指令；详情读取失败时保留占位并可重试', async () => {
  const user = userEvent.setup();
  const row = summary(1, { mode: 'command' });
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  const get = vi
    .spyOn(adminApi, 'feedback')
    .mockRejectedValueOnce(new ApiError('error.not_found', 404, 'give_up'))
    .mockResolvedValueOnce(
      detail(row, {
        entry: {
          ...detail(row).entry,
          mode: 'command',
          inputMode: 'command',
          delivery: 'replace',
          original: 'the selected text',
          instruction: 'make it shorter',
          recording: { state: 'sealed', noSpeech: false, cancelled: null },
        },
        resolvedAt: null,
      }),
    );
  render(<Host />);
  const dialog = await openDetail(user);
  const alert = await within(dialog).findByRole('alert');

  expect(alert.textContent).toContain('The target no longer exists. Refresh the list.');
  expect(within(dialog).getByRole('group', { name: 'Feedback text' }).textContent).toBe(
    'Feedback message 1',
  );

  await user.click(within(alert).getByRole('button', { name: 'Retry' }));

  expect(
    (await within(dialog).findByRole('group', { name: 'Original selection' })).textContent,
  ).toBe('the selected text');
  expect(within(dialog).getByRole('group', { name: 'Instruction' }).textContent).toBe(
    'make it shorter',
  );
  expect(within(dialog).queryByRole('alert')).toBeNull();
  const field = (label: string) =>
    within(dialog).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;

  expect(field('Delivery intent')).toBe('Replace selection');
  expect(field('Recording state')).toBe('sealed');
  expect(field('No speech')).toBe('No');
  expect(field('Cancelled')).toBe('—');
  expect(get).toHaveBeenCalledTimes(2);
});

it('录音只在点击播放时才请求地址，拿到后用不带下载入口的原生播放器，地址不落任何存储', async () => {
  const user = userEvent.setup();
  const row = summary(1, { audioState: 'attached' });
  const url = 'https://recordings.example.com/feedback/1.ogg?X-Amz-Signature=secret';
  const issued = deferred<{ url: string; expiresAt: string }>();
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(detail(row, { audioBytes: 20_480 }));
  const audioUrl = vi.spyOn(adminApi, 'feedbackAudioUrl').mockReturnValue(issued.promise);
  const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  render(<Host />);
  const dialog = await openDetail(user);
  await within(dialog).findByRole('group', { name: 'Formatted result' });

  expect(
    within(dialog).getByText('Recording size', { selector: 'dt' }).nextElementSibling?.textContent,
  ).toBe('20 KB');
  // Open details without prefetching: An audit will be generated for each issuance.
  expect(audioUrl).not.toHaveBeenCalled();
  expect(dialog.querySelector('audio')).toBeNull();

  const play = within(dialog).getByRole('button', { name: 'Play recording' });
  await user.click(play);

  expect(audioUrl).toHaveBeenCalledWith('token-1', id(1));
  expect(play.hasAttribute('data-pending')).toBe(true);

  await user.click(play);

  expect(audioUrl).toHaveBeenCalledTimes(1);
  await act(async () => issued.resolve({ url, expiresAt: '2026-11-16T08:05:00.000Z' }));

  const player = dialog.querySelector('audio')!;

  expect(player.getAttribute('src')).toBe(url);
  expect(player.hasAttribute('controls')).toBe(true);
  expect(player.getAttribute('controlslist')).toBe('nodownload');
  expect(player.getAttribute('aria-label')).toBe('Feedback recording');
  expect(dialog.querySelector('a[href], a[download]')).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Play recording' })).toBeNull();
  const stored = [sessionStorage, localStorage].flatMap((storage) =>
    Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!)),
  );

  expect(stored.join('\n')).not.toContain('recordings.example.com');
  expect(JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls))).not.toContain(
    'recordings.example.com',
  );
  expect(window.location.href).not.toContain('recordings.example.com');
});

it.each([
  [
    '没有已确认录音（409）',
    new ApiError('error.conflict', 409, 'reread_then_retry'),
    'This feedback has no confirmed recording.',
  ],
  [
    '录音存储未配置（503）',
    new ApiError('error.retry_later', 503, 'retry_later'),
    'Recording storage is unavailable. Try again later.',
  ],
  ['网络失败', new Error('offline'), 'Could not get the recording. Try again.'],
])('录音地址签发失败时就地说明并保留播放入口：%s', async (_name, failure, message) => {
  const user = userEvent.setup();
  const row = summary(1, { audioState: 'attached' });
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(detail(row, { audioBytes: 1024 }));
  const audioUrl = vi
    .spyOn(adminApi, 'feedbackAudioUrl')
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({
      url: 'https://recordings.example.com/a.ogg',
      expiresAt: '2026-11-16T08:05:00.000Z',
    });
  render(<Host />);
  const dialog = await openDetail(user);
  await user.click(within(dialog).getByRole('button', { name: 'Play recording' }));

  expect((await within(dialog).findByRole('alert')).textContent).toContain(message);
  expect(dialog.querySelector('audio')).toBeNull();
  // The entrance remains after a failure, but the player is displayed and the error is removed upon successful retry.
  await user.click(within(dialog).getByRole('button', { name: 'Play recording' }));
  await waitFor(() => expect(dialog.querySelector('audio')).not.toBeNull());

  expect(within(dialog).queryByRole('alert')).toBeNull();
  expect(audioUrl).toHaveBeenCalledTimes(2);
});

it('播放地址过期或无法播放时回到播放入口并说明', async () => {
  const user = userEvent.setup();
  const row = summary(1, { audioState: 'attached' });
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(detail(row, { audioBytes: 1024 }));
  vi.spyOn(adminApi, 'feedbackAudioUrl').mockResolvedValue({
    url: 'https://recordings.example.com/a.ogg',
    expiresAt: '2026-11-16T08:05:00.000Z',
  });
  render(<Host />);
  const dialog = await openDetail(user);
  await user.click(within(dialog).getByRole('button', { name: 'Play recording' }));
  await waitFor(() => expect(dialog.querySelector('audio')).not.toBeNull());
  await act(async () => {
    dialog.querySelector('audio')!.dispatchEvent(new Event('error'));
  });

  expect(within(dialog).getByRole('alert').textContent).toContain(
    'The recording could not be played or the link expired. Play it again.',
  );
  expect(dialog.querySelector('audio')).toBeNull();
  expect(within(dialog).getByRole('button', { name: 'Play recording' })).toBeTruthy();
});

it('录音未上传完成时只说明状态，不出播放入口', async () => {
  const user = userEvent.setup();
  const row = summary(1, { audioState: 'pending' });
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(detail(row));
  const audioUrl = vi.spyOn(adminApi, 'feedbackAudioUrl');
  render(<Host />);
  const dialog = await openDetail(user);

  expect(
    within(within(dialog).getByRole('region', { name: 'Recording' })).getByText(
      'Recording upload not finished',
    ),
  ).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: 'Play recording' })).toBeNull();
  expect(audioUrl).not.toHaveBeenCalled();
});

it('标记已处理无需原因：提交中 pending 且不重复提交，成功后更新行状态、处理人与侧栏计数，并可重新打开', async () => {
  const user = userEvent.setup();
  const row = summary(1);
  const saving = deferred<null>();
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row, summary(0)], { openCount: 2 }));
  vi.spyOn(adminApi, 'feedback')
    .mockResolvedValueOnce(detail(row))
    .mockResolvedValueOnce(
      detail(
        { ...row, status: 'resolved' },
        { resolvedAt: '2026-11-16T09:00:00.000Z', resolvedByEmail: 'admin@example.com' },
      ),
    )
    .mockResolvedValueOnce(detail(row));
  const setStatus = vi
    .spyOn(adminApi, 'setFeedbackStatus')
    .mockReturnValueOnce(saving.promise)
    .mockResolvedValueOnce(null);
  render(<Host />);
  const dialog = await openDetail(user);
  await within(dialog).findByRole('group', { name: 'Formatted result' });

  expect(openCount()).toBe('2');

  const resolve = within(dialog).getByRole('button', { name: 'Mark resolved' });
  await user.click(resolve);

  expect(setStatus).toHaveBeenCalledWith('token-1', id(1), 'resolved');
  expect(resolve.hasAttribute('data-pending')).toBe(true);

  await user.click(resolve);

  expect(setStatus).toHaveBeenCalledTimes(1);
  // Do not make changes before server confirmation.
  expect(within(rows()[0]!).getByText('Open')).toBeTruthy();
  await act(async () => saving.resolve(null));

  await waitFor(() => expect(within(rows()[0]!).getByText('Resolved')).toBeTruthy());

  expect(within(rows()[1]!).getByText('Open')).toBeTruthy();
  expect(openCount()).toBe('1');
  const field = (label: string) =>
    within(dialog).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;
  await user.click(within(dialog).getByRole('button', { name: 'Handling' }));
  await waitFor(() => expect(field('Resolved by')).toBe('admin@example.com'));

  expect(field('Resolved at')).not.toBe('—');

  await user.click(within(dialog).getByRole('button', { name: 'Reopen' }));
  await waitFor(() => expect(setStatus).toHaveBeenLastCalledWith('token-1', id(1), 'open'));
  await waitFor(() => expect(within(rows()[0]!).getByText('Open')).toBeTruthy());

  expect(openCount()).toBe('2');

  await waitFor(() => expect(field('Resolved by')).toBe('—'));

  expect(within(dialog).getByRole('button', { name: 'Mark resolved' })).toBeTruthy();
});

it('标记已处理失败时显示可见错误、行与计数不变，可直接重试', async () => {
  const user = userEvent.setup();
  const row = summary(1);
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row], { openCount: 1 }));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(detail(row));
  const setStatus = vi
    .spyOn(adminApi, 'setFeedbackStatus')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(null);
  render(<Host />);
  const dialog = await openDetail(user);
  await user.click(within(dialog).getByRole('button', { name: 'Mark resolved' }));

  expect((await within(dialog).findByRole('alert')).textContent).toContain(
    'Could not update the status.',
  );
  expect(within(rows()[0]!).getByText('Open')).toBeTruthy();
  expect(openCount()).toBe('1');
  const retry = within(dialog).getByRole('button', { name: 'Mark resolved' });

  expect(retry.hasAttribute('data-pending')).toBe(false);
  await user.click(retry);
  await waitFor(() => expect(within(rows()[0]!).getByText('Resolved')).toBeTruthy());

  expect(within(dialog).queryByRole('alert')).toBeNull();
  expect(openCount()).toBe('0');
  expect(setStatus).toHaveBeenCalledTimes(2);
});

it('删除须经确认框并填 3–500 字原因：不足时禁用并提示，成功后移除该行、关闭抽屉并更新计数', async () => {
  const user = userEvent.setup();
  const row = summary(1, { audioState: 'attached' });
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row, summary(0)], { openCount: 2 }));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(detail(row, { audioBytes: 1024 }));
  const remove = vi.spyOn(adminApi, 'deleteFeedback').mockResolvedValue(null);
  render(<Host />);
  const drawer = await openDetail(user);
  const trigger = within(drawer).getByRole('button', { name: 'Delete' });

  expect(trigger.className).toContain('button--danger-soft');

  await user.click(trigger);

  expect(remove).not.toHaveBeenCalled();

  const dialog = await screen.findByRole('dialog', { name: 'Delete feedback' });

  expect(
    within(dialog).getByText(
      'Delete this feedback from user1@example.com together with its recording? This cannot be undone.',
    ),
  ).toBeTruthy();
  expect(dialog.querySelector('[class*="modal__icon"]')?.className).toContain('bg-danger-soft');
  const confirm = within(dialog).getByRole('button', { name: 'Confirm deletion' });

  expect(confirm.className).toContain('button--danger');
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  expect(
    within(dialog).getByText(
      'Enter at least 3 characters — the reason is written to the operation history.',
    ),
  ).toBeTruthy();
  const reason = within(dialog).getByLabelText('Reason');

  expect(reason.getAttribute('maxlength')).toBe('500');
  // Only blanks or texts less than 3 characters are not allowed to be submitted.
  await user.type(reason, '  ab  ');

  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  await user.clear(reason);
  await user.type(reason, '  User asked for deletion  ');

  expect((confirm as HTMLButtonElement).disabled).toBe(false);
  expect(
    within(dialog).queryByText(
      'Enter at least 3 characters — the reason is written to the operation history.',
    ),
  ).toBeNull();
  await user.click(confirm);

  await waitFor(() =>
    expect(remove).toHaveBeenCalledWith('token-1', id(1), 'User asked for deletion'),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  expect(rows()).toHaveLength(1);
  expect(screen.queryByText('user1@example.com')).toBeNull();
  expect(screen.getByText('user0@example.com')).toBeTruthy();
  expect(openCount()).toBe('1');
});

it('删除失败时错误留在确认框内、行与抽屉都还在，可直接重试；取消不删除', async () => {
  const user = userEvent.setup();
  const row = summary(1, { status: 'resolved' });
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row], { openCount: 3 }));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(detail(row));
  const remove = vi
    .spyOn(adminApi, 'deleteFeedback')
    .mockRejectedValueOnce(new ApiError('error.retry_later', 503, 'retry_later'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(null);
  render(<Host />);
  const drawer = await openDetail(user);

  await user.click(within(drawer).getByRole('button', { name: 'Delete' }));
  let dialog = await screen.findByRole('dialog', { name: 'Delete feedback' });
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete feedback' })).toBeNull());

  expect(remove).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog', { name: 'Feedback details' })).toBeTruthy();

  await user.click(within(drawer).getByRole('button', { name: 'Delete' }));
  dialog = await screen.findByRole('dialog', { name: 'Delete feedback' });
  await user.type(within(dialog).getByLabelText('Reason'), 'Duplicate report');
  const confirm = within(dialog).getByRole('button', { name: 'Confirm deletion' });
  await user.click(confirm);

  expect((await within(dialog).findByRole('alert')).textContent).toContain(
    'The service is temporarily unavailable or rate-limited. Try again later.',
  );
  expect(rows()).toHaveLength(1);
  expect(confirm.hasAttribute('data-pending')).toBe(false);
  await user.click(confirm);
  await waitFor(() =>
    expect(within(dialog).getByRole('alert').textContent).toContain(
      'Could not delete the feedback.',
    ),
  );
  // When the confirmation box is above, the drawer is hidden from screen readers, but remains in its original position.
  expect(screen.getByRole('dialog', { name: 'Feedback details', hidden: true })).toBeTruthy();

  await user.click(confirm);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  expect(remove).toHaveBeenCalledTimes(3);
  expect(await screen.findByText('No feedback matches these filters.')).toBeTruthy();
  // The deleted feedback has been processed, and the number of unprocessed feedbacks remains unchanged.
  expect(openCount()).toBe('3');
});

it('exports only diagnostic evidence and orders the race by stop offset', async () => {
  const user = userEvent.setup();
  const row = summary(1);
  vi.spyOn(adminApi, 'feedbackList').mockResolvedValue(page([row]));
  vi.spyOn(adminApi, 'feedback').mockResolvedValue(
    detail(row, {
      linkedDiagnostics: {
        schemaVersion: 1,
        runDiagnostics: {
          schemaVersion: 1,
          slowNoticeMs: 2000,
          attempts: [{ manual: false, atMs: 1000, durationMs: 3022, result: 'error' }],
        },
      },
    }),
  );
  render(<Host />);
  const dialog = await openDetail(user);
  await user.click(await within(dialog).findByText('Run diagnostics'));
  const panel = dialog.querySelector('details.run-report')!;
  const report = JSON.parse(panel.querySelector('pre')!.textContent!);
  expect(report.timeline.map((x: { atMs: number }) => x.atMs)).toEqual([0, 1000, 2000, 4022]);
  expect(panel.textContent).not.toContain(row.email);
  expect(panel.textContent).not.toContain(row.message);
  expect(within(dialog).getByText('Download JSON')).toBeTruthy();
});

it('distinguishes absent measurements from zero and displays provider sample sizes', async () => {
  localStorage.setItem(ADMIN_LOCALE_KEY, 'en-US');
  render(
    <LocaleProvider>
      <ProviderHealth
        data={{
          providerHealth: [
            {
              platform: 'android',
              version: '1.9',
              provider: 'soniox',
              fileProvider: 'elevenlabs',
              runs: 8,
              diagnosed: 5,
              finishSamples: 4,
              finishMs: [0, 1200, 1300],
              overSecond: 1,
              deliveryMs: null,
              deliverySamples: 0,
              realtimeAttempts: 5,
              realtimeFailures: 0,
              fileAttempts: 2,
              fileFailures: 1,
              races: 3,
              fileWins: 1,
              dualFailures: 0,
              partialDeliveries: 0,
              retries: 0,
              retrySuccesses: 0,
            },
          ],
        }}
      />
    </LocaleProvider>,
  );
  await userEvent.setup().click(screen.getByText('Speech provider health'));
  expect(screen.getByText('0 / 1200 / 1300 (4)')).toBeTruthy();
  expect(screen.getByText('25% (1/4)')).toBeTruthy();
  expect(screen.getAllByText('—')).toHaveLength(2);
});
