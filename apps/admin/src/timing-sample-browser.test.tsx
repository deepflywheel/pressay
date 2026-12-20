// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { AdminTimingDetail } from '@pressay/contracts';
import { adminApi, ApiError } from './api.js';
import { ADMIN_LOCALE_KEY, LocaleProvider } from './i18n.js';
import { TimingSampleBrowser } from './timing-sample-browser.js';

const ids = Array.from(
  { length: 21 },
  (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
);
const detail = (id: string): AdminTimingDetail => ({
  clientEventId: id,
  userId: ids[0]!,
  serverRunId: null,
  mode: 'dictation',
  platform: 'macos',
  stopKeyToAsrFinishedMs: null,
  asrFinishedToStopSentMs: null,
  stopKeyToStopSentMs: null,
  finalReceivedToDeliveryMs: null,
  stopKeyToDeliveryMs: 1000,
  stopSentToFinalReceivedMs: null,
  stopReceivedToFinalSendMs: null,
  tailMs: null,
  settlementMs: null,
  tailFullInputChars: null,
  tailFullOutputChars: null,
  calls: null,
});
const samples = (eventIds: string[]) =>
  eventIds.map((clientEventId) => ({
    clientEventId,
    stopKeyToDeliveryMs: (ids.indexOf(clientEventId) + 1) * 1000,
  }));
const view = (data = samples(ids.slice(0, 2)), token = 'token', onSessionExpired?: () => void) => (
  <LocaleProvider>
    <TimingSampleBrowser samples={data} token={token} onSessionExpired={onSessionExpired} />
  </LocaleProvider>
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('样本表替代滑动条，乱序响应不改变行顺序，点击查看在抽屉展示 IDs 和 calls，Esc 恢复焦点', async () => {
  let finishFirst!: (value: { sample: AdminTimingDetail }) => void;
  vi.spyOn(adminApi, 'timingSample')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    )
    .mockResolvedValueOnce({
      sample: { ...detail(ids[1]!), stopKeyToDeliveryMs: 2000, calls: [] },
    });
  const user = userEvent.setup();
  render(view());

  expect(screen.queryByRole('slider')).toBeNull();
  const grid = screen.getByRole('grid', { name: 'Task samples' });

  expect(within(grid).getAllByRole('columnheader')).toHaveLength(8);
  expect(screen.getByText('Loading sample timing…').getAttribute('role')).toBe('status');
  expect(document.querySelector('.skeleton')).toBeTruthy();
  const inspect = screen.getByRole('button', { name: 'View sample 2' });
  await waitFor(() => expect(inspect.hasAttribute('disabled')).toBe(false));
  const rows = within(grid).getAllByRole('row').slice(1);

  expect(rows.map((row) => within(row).getAllByRole('gridcell')[2]?.textContent)).toEqual([
    '1,000',
    '2,000',
  ]);
  expect(screen.queryByText(/Client event ID|User ID/u)).toBeNull();
  expect(screen.queryByText('No model calls recorded.')).toBeNull();
  await user.click(inspect);
  const dialog = screen.getByRole('dialog', { name: 'Sample details' });
  expect(dialog.getAttribute('data-placement')).toBe('right');

  expect(within(dialog).getByText(ids[1]!)).toBeTruthy();
  expect(within(dialog).getByText(ids[0]!)).toBeTruthy();
  expect(within(dialog).getByText('No model calls recorded.')).toBeTruthy();
  expect(within(dialog).queryByRole('article')).toBeNull();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(inspect.closest('[role="gridcell"]')));
  await act(async () => finishFirst({ sample: detail(ids[0]!) }));

  expect(screen.queryByText('Loading sample timing…')).toBeNull();
});

it('每页 10 条且最多四个并发请求，未展示页面不预取，翻页取消旧请求', async () => {
  const pending: Array<(value: { sample: AdminTimingDetail }) => void> = [];
  const query = vi.spyOn(adminApi, 'timingSample').mockImplementation(
    () =>
      new Promise((resolve) => {
        pending.push(resolve);
      }),
  );
  const user = userEvent.setup();
  render(view(samples(ids)));

  expect(query).toHaveBeenCalledTimes(4);
  expect(screen.getByText('1–10 / 21 records')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Previous' }).hasAttribute('disabled')).toBe(true);

  await act(async () => pending[0]!({ sample: detail(ids[0]!) }));

  expect(query).toHaveBeenCalledTimes(5);

  await user.click(screen.getByRole('button', { name: 'Next' }));

  expect(query.mock.calls.slice(0, 5).every((call) => call[2]?.aborted)).toBe(true);
  expect(query).toHaveBeenCalledTimes(9);
  expect(query.mock.calls[5]?.[1]).toBe(ids[10]);
  expect(screen.getByText('11–20 / 21 records')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Next' }).hasAttribute('disabled')).toBe(false);
  expect(screen.getAllByRole('row')).toHaveLength(11);

  await user.click(screen.getByRole('button', { name: 'Next' }));

  expect(query).toHaveBeenCalledTimes(10);
  expect(query.mock.calls[9]?.[1]).toBe(ids[20]);
  expect(screen.getByText('21–21 / 21 records')).toBeTruthy();
  expect(screen.getAllByRole('row')).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Next' }).hasAttribute('disabled')).toBe(true);
  expect(screen.queryByRole('button', { name: 'View sample 1' })).toBeNull();

  await act(async () => pending[1]!({ sample: detail(ids[1]!) }));

  expect(query).toHaveBeenCalledTimes(10);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('刷新或重新登录时隐藏旧结果并关闭抽屉，迟到响应不回填，卸载取消请求', async () => {
  let finishOld!: (value: { sample: AdminTimingDetail }) => void;
  const query = vi
    .spyOn(adminApi, 'timingSample')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    )
    .mockResolvedValue({ sample: { ...detail(ids[1]!), platform: 'windows' } });
  const { rerender, unmount } = render(view(samples([ids[0]!])));
  const oldSignal = query.mock.calls[0]![2]!;
  rerender(view(samples([ids[1]!]), 'new-token'));

  expect(oldSignal.aborted).toBe(true);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'View sample 1' }).hasAttribute('disabled')).toBe(
      false,
    ),
  );
  await act(async () => finishOld({ sample: detail(ids[0]!) }));

  expect(screen.queryByRole('dialog')).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'View sample 1' }));

  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(within(screen.getByRole('dialog')).getByText('Windows')).toBeTruthy();
  expect(screen.queryByText('macOS')).toBeNull();
  rerender(view(samples([ids[1]!]), 'new-token'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  unmount();

  expect(query.mock.calls.at(-1)?.[2]?.aborted).toBe(true);
});

it('单行失败保留成功行并可重试，返回错误 event ID 也拒绝展示', async () => {
  const query = vi.spyOn(adminApi, 'timingSample').mockImplementation(async (_token, id) => {
    if (id === ids[0]) throw new Error('network');
    return { sample: detail(id) };
  });
  const user = userEvent.setup();
  render(view());

  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'View sample 2' }).hasAttribute('disabled')).toBe(
    false,
  );
  query.mockImplementation(async (_token, id) => ({
    sample: detail(id === ids[0] ? ids[1]! : id),
  }));
  await user.click(screen.getByRole('button', { name: 'Retry' }));

  expect(await screen.findByRole('alert')).toBeTruthy();
  query.mockImplementation(async (_token, id) => ({ sample: detail(id) }));
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(query.mock.calls.map(([, id]) => id)).toEqual([ids[0], ids[1], ids[0], ids[0]]);

  expect(screen.getByRole('button', { name: 'View sample 1' }).hasAttribute('disabled')).toBe(
    false,
  );
});

it('会话过期只触发一次重新登录并取消当前页请求', async () => {
  const expired = vi.fn();
  const query = vi
    .spyOn(adminApi, 'timingSample')
    .mockRejectedValue(new ApiError('error.sign_in', 401, 'reauth'));
  render(view(samples(ids), 'token', expired));
  await waitFor(() => expect(expired).toHaveBeenCalledTimes(1));

  expect(query).toHaveBeenCalledTimes(4);
  expect(query.mock.calls.every((call) => call[2]?.aborted)).toBe(true);
});

it('零样本不查询，单页不显示翻页工具，关闭按钮收起详情', async () => {
  const query = vi
    .spyOn(adminApi, 'timingSample')
    .mockImplementation(async (_token, id) => ({ sample: detail(id) }));
  const { rerender } = render(view([]));

  expect(screen.getByText('No task samples in this period.')).toBeTruthy();
  expect(query).not.toHaveBeenCalled();
  rerender(view(samples([ids[0]!])));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'View sample 1' }).hasAttribute('disabled')).toBe(
      false,
    ),
  );

  expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'View sample 1' }));
  await user.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it.each([
  ['en-US', 'Notes:', 'All durations are in ms.'],
  ['zh-CN', '备注：', '所有耗时均以 ms 为单位。'],
])('%s 备注位于分页之后，以编号条目说明单位，空样本仍可见', async (locale, heading, note) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  vi.spyOn(adminApi, 'timingSample').mockImplementation(async (_token, id) => ({
    sample: detail(id),
  }));
  const { rerender } = render(view(samples([ids[0]!])));
  const notes = screen.getByText(heading).closest('footer')!;

  expect(within(notes).getAllByRole('listitem')[0]?.textContent).toBe(note);
  expect(within(notes).getAllByRole('listitem')).toHaveLength(2);
  expect(notes.previousElementSibling?.className).toBe('timing-pagination');
  rerender(view([]));

  expect(screen.getByText(note)).toBeTruthy();
});
