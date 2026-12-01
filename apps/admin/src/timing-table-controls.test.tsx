// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { AdminTimingDetail, GetAdminOverviewResponse } from '@pressay/contracts';
import { adminApi } from './api.js';
import { ADMIN_LOCALE_KEY, LocaleProvider } from './i18n.js';
import { TimingPage } from './main.js';

// Each test case involves repeatedly clicking on the HeroUI table in jsdom: running for 1 to 5 seconds each time. Under full parallel load, the total time can exceed 30 seconds.
vi.setConfig({ testTimeout: 120_000 });

const samples = Array.from({ length: 21 }, (_, index) => ({
  clientEventId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
  stopKeyToDeliveryMs: 2000 - index,
}));
const base: GetAdminOverviewResponse = {
  totalUsers: 1,
  activeUsersLast7Days: 1,
  runsThisPeriod: 21,
  wordsThisPeriod: 1000,
  quotaExhaustedUsers: 0,
  betaProGrantCount: 0,
  directDeliverySuccesses: 21,
  dictationObservation: { total: 21, unmodified: 21, modified: 0 },
  stopKeyToDeliveryMs: {
    sampleCount: 21,
    avgMs: 1990,
    minMs: 1980,
    maxMs: 2000,
    p80Ms: 1996,
    p90Ms: 1998,
    p95Ms: 1999,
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
  deliverySamples: samples,
  periodEndsAt: '2026-10-23T00:00:00.000Z',
};
const detail = (id: string): AdminTimingDetail => ({
  clientEventId: id,
  userId: '00000000-0000-4000-8000-000000000099',
  mode: 'dictation',
  platform: 'macos',
  serverRunId: null,
  stopKeyToDeliveryMs: samples.find((sample) => sample.clientEventId === id)!.stopKeyToDeliveryMs,
  stopKeyToAsrFinishedMs: 250,
  stopKeyToStopSentMs: 300,
  asrFinishedToStopSentMs: 50,
  stopSentToFinalReceivedMs: 1400,
  finalReceivedToDeliveryMs: 100,
  stopReceivedToFinalSendMs: 1100,
  tailMs: 1050,
  settlementMs: 50,
  tailFullInputChars: 1200,
  tailFullOutputChars: 380,
  calls: [],
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it.each(['en-US', 'zh-CN'])(
  '%s 列菜单多选且不关闭，固定主指标与操作；隐藏后正确对齐且不重新取数',
  async (locale) => {
    sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
    vi.spyOn(adminApi, 'overview').mockResolvedValue(base);
    const query = vi
      .spyOn(adminApi, 'timingSample')
      .mockImplementation(async (_token, id) => ({ sample: detail(id) }));
    const user = userEvent.setup();
    render(
      <LocaleProvider>
        <TimingPage token="token" refreshKey={0} />
      </LocaleProvider>,
    );
    await user.click(
      await screen.findByRole('tab', { name: locale === 'zh-CN' ? '详情' : 'Details' }),
    );
    const grid = screen.getByRole('grid', {
      name: locale === 'zh-CN' ? '任务样本' : 'Task samples',
    });
    await waitFor(() => expect(query).toHaveBeenCalledTimes(10));
    const before = query.mock.calls.length;
    await user.click(screen.getByRole('button', { name: locale === 'zh-CN' ? '列' : 'Columns' }));
    const menu = screen.getByRole('menu', { name: locale === 'zh-CN' ? '列' : 'Columns' });

    expect(within(menu).getAllByRole('menuitemcheckbox')).toHaveLength(12);
    const fixed = within(menu).getByRole('menuitemcheckbox', {
      name: locale === 'zh-CN' ? '按下开始快捷键时间' : 'Start shortcut pressed at',
    });

    expect(fixed.getAttribute('aria-disabled')).toBe('true');
    expect(
      within(menu)
        .getByRole('menuitemcheckbox', { name: locale === 'zh-CN' ? '操作' : 'Actions' })
        .getAttribute('aria-disabled'),
    ).toBe('true');
    const duration = within(menu).getByRole('menuitemcheckbox', {
      name: locale === 'zh-CN' ? '按下结束快捷键到终态' : 'Stop-to-terminal time (ms)',
    });

    expect(duration.getAttribute('aria-disabled')).not.toBe('true');
    await user.click(duration);
    await user.click(
      within(menu).getByRole('menuitemcheckbox', {
        name: locale === 'zh-CN' ? 'LLM 竞速胜出耗时' : 'tail_ms',
      }),
    );

    expect(
      within(menu).queryByRole('menuitemcheckbox', {
        name: locale === 'zh-CN' ? '客户端操作系统' : 'Client OS',
      }),
    ).toBeNull();
    expect(
      within(menu)
        .getByRole('menuitemcheckbox', {
          name: locale === 'zh-CN' ? 'LLM 竞速胜出耗时' : 'tail_ms',
        })
        .getAttribute('aria-checked'),
    ).toBe('false');

    await user.keyboard('{Escape}');

    expect(within(grid).getAllByRole('columnheader')).toHaveLength(10);
    const row = within(grid).getAllByRole('row')[1]!;

    expect(
      Array.from(row.querySelectorAll('[role=rowheader],[role=gridcell]'))
        .filter((_cell, index) => index !== 2)
        .slice(0, 7)
        .map((cell) => cell.textContent),
    ).toEqual(['—', '300', '1,400', '100', '300', '1,100', '50']);
    expect(query).toHaveBeenCalledTimes(before);
  },
);

it('排序单选提交全部范围的排序条件，回到第一页，隐藏列也可排序，刷新保留两项设置', async () => {
  const overview = vi.spyOn(adminApi, 'overview').mockImplementation(async (_token, query) => ({
    ...base,
    deliverySamples: query?.timingSort === 'tailMs' ? [...samples].reverse() : samples,
  }));
  vi.spyOn(adminApi, 'timingSample').mockImplementation(async (_token, id) => ({
    sample: detail(id),
  }));
  const user = userEvent.setup();
  const { rerender } = render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );
  await user.click(await screen.findByRole('tab', { name: 'Details' }));

  expect(overview.mock.calls[0]?.[1]?.timingSort).toBe('startedAt');
  await user.click(screen.getByRole('button', { name: 'Columns' }));
  await user.click(screen.getByRole('menuitemcheckbox', { name: 'tail_ms' }));
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Next' }));

  expect(screen.getByText('21 samples · Page 2 of 3')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Sort' }));

  expect(screen.getAllByRole('menuitemradio')).toHaveLength(11);
  expect(
    screen
      .getByRole('menuitemradio', { name: 'Start shortcut pressed at' })
      .getAttribute('aria-checked'),
  ).toBe('true');
  await user.click(screen.getByRole('menuitemradio', { name: 'tail_ms' }));
  await waitFor(() => expect(overview.mock.calls.at(-1)?.[1]?.timingSort).toBe('tailMs'));
  const grid = await screen.findByRole('grid', { name: 'Task samples' });

  expect(screen.getByText('21 samples · Page 1 of 3')).toBeTruthy();
  expect(within(grid).getAllByRole('row')).toHaveLength(11);

  await waitFor(() =>
    expect(
      within(grid).getAllByRole('row')[1]?.querySelectorAll('[role=gridcell]')[0]?.textContent,
    ).toBe('1,980'),
  );

  expect(within(grid).queryByRole('columnheader', { name: 'tail_ms' })).toBeNull();
  rerender(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={1} />
    </LocaleProvider>,
  );
  await screen.findByRole('grid', { name: 'Task samples' });

  expect(overview.mock.calls.at(-1)?.[1]?.timingSort).toBe('tailMs');
  expect(screen.queryByRole('columnheader', { name: 'tail_ms' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Sort' }));

  expect(screen.getByRole('menuitemradio', { name: 'tail_ms' }).getAttribute('aria-checked')).toBe(
    'true',
  );
});

it('en-US 当前排序列表头显示箭头，切换方向作用于全量样本，新列默认降序', async () => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'en-US');
  const overview = vi.spyOn(adminApi, 'overview').mockImplementation(async (_token, query) => ({
    ...base,
    deliverySamples: query?.timingSortDirection === 'asc' ? [...samples].reverse() : [...samples],
  }));
  vi.spyOn(adminApi, 'timingSample').mockImplementation(async (_token, id) => ({
    sample: detail(id),
  }));
  const user = userEvent.setup();
  const { rerender } = render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );
  const gridName = 'Task samples';
  const start = 'Start shortcut pressed at';
  const duration = 'Stop-to-terminal time (ms)';
  const header = (name: string) => screen.getByRole('columnheader', { name });
  await user.click(await screen.findByRole('tab', { name: 'Details' }));

  expect(header(start).getAttribute('aria-sort')).toBe('descending');
  expect(header(start).querySelector('[data-slot="table-sortable-column-indicator"]')).toBeTruthy();
  expect(
    header(duration).querySelector('[data-slot="table-sortable-column-indicator"]'),
  ).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.click(header(start));
  await screen.findByRole('grid', { name: gridName });

  expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({
    timingSort: 'startedAt',
    timingSortDirection: 'asc',
  });
  expect(header(start).getAttribute('aria-sort')).toBe('ascending');
  expect(screen.getByText('21 samples · Page 1 of 3')).toBeTruthy();
  await waitFor(() =>
    expect(
      within(screen.getByRole('grid', { name: gridName }))
        .getAllByRole('row')[1]
        ?.querySelectorAll('[role=gridcell]')[0]?.textContent,
    ).toBe('1,980'),
  );
  await user.click(header(start).querySelector('[data-slot="table-sortable-column-indicator"]')!);
  await screen.findByRole('grid', { name: gridName });

  expect(header(start).getAttribute('aria-sort')).toBe('descending');
  expect(overview.mock.calls.at(-1)?.[1]?.timingSortDirection).toBe('desc');
  await user.click(header(duration));
  await screen.findByRole('grid', { name: gridName });

  expect(header(duration).getAttribute('aria-sort')).toBe('descending');
  expect(header(start).querySelector('[data-slot="table-sortable-column-indicator"]')).toBeNull();
  await user.click(header(duration));
  await screen.findByRole('grid', { name: gridName });

  expect(header(duration).getAttribute('aria-sort')).toBe('ascending');
  rerender(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={1} />
    </LocaleProvider>,
  );
  await screen.findByRole('grid', { name: gridName });

  expect(header(duration).getAttribute('aria-sort')).toBe('ascending');
  await user.click(screen.getByRole('button', { name: 'Sort' }));
  await user.click(screen.getByRole('menuitemradio', { name: start }));
  await screen.findByRole('grid', { name: gridName });

  expect(header(start).getAttribute('aria-sort')).toBe('descending');
  expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({
    timingSort: 'startedAt',
    timingSortDirection: 'desc',
  });
});

it('zh-CN 排序表头、选中状态和菜单选项可访问', async () => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'zh-CN');
  vi.spyOn(adminApi, 'overview').mockResolvedValue(base);
  vi.spyOn(adminApi, 'timingSample').mockImplementation(async (_token, id) => ({
    sample: detail(id),
  }));
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );

  await user.click(await screen.findByRole('tab', { name: '详情' }));
  const grid = await screen.findByRole('grid', { name: '任务样本' });
  const start = '按下开始快捷键时间';
  const duration = '按下结束快捷键到终态';
  const sortedHeader = within(grid).getByRole('columnheader', { name: start });

  expect(sortedHeader.getAttribute('aria-sort')).toBe('descending');
  expect(sortedHeader.querySelector('[data-slot="table-sortable-column-indicator"]')).toBeTruthy();
  expect(
    within(grid)
      .getByRole('columnheader', { name: duration })
      .querySelector('[data-slot="table-sortable-column-indicator"]'),
  ).toBeNull();

  await user.click(screen.getByRole('button', { name: '排序' }));

  expect(screen.getByRole('menuitemradio', { name: start }).getAttribute('aria-checked')).toBe(
    'true',
  );
  expect(screen.getByRole('menuitemradio', { name: duration }).getAttribute('aria-checked')).toBe(
    'false',
  );
});

it.each(['en-US', 'zh-CN'])('%s fallback 列可隐藏，隐藏后仍可排序并切换方向', async (locale) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue(base);
  vi.spyOn(adminApi, 'timingSample').mockImplementation(async (_token, id) => ({
    sample: { ...detail(id), fileAsrEnabled: true },
  }));
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );
  const chinese = locale === 'zh-CN';
  const label = chinese ? '文本ASR是否启用' : 'File ASR fallback enabled';
  await user.click(await screen.findByRole('tab', { name: chinese ? '详情' : 'Details' }));

  expect(await screen.findByRole('columnheader', { name: label })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: chinese ? '列' : 'Columns' }));
  await user.click(screen.getByRole('menuitemcheckbox', { name: label }));
  await user.keyboard('{Escape}');

  expect(screen.queryByRole('columnheader', { name: label })).toBeNull();
  await user.click(screen.getByRole('button', { name: chinese ? '排序' : 'Sort' }));
  await user.click(screen.getByRole('menuitemradio', { name: label }));
  await waitFor(() =>
    expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({
      timingSort: 'fileAsrEnabled',
      timingSortDirection: 'desc',
    }),
  );
  await user.click(screen.getByRole('button', { name: chinese ? '列' : 'Columns' }));
  await user.click(screen.getByRole('menuitemcheckbox', { name: label }));
  await user.keyboard('{Escape}');
  const header = await screen.findByRole('columnheader', { name: label });
  await user.click(header);
  await waitFor(() =>
    expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({
      timingSort: 'fileAsrEnabled',
      timingSortDirection: 'asc',
    }),
  );
});

it('[pressay-rf-2026-10-23-5] 发送前总等待列按新字段全量排序，fallback 显示完整等待', async () => {
  const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue(base);
  vi.spyOn(adminApi, 'timingSample').mockImplementation(async (_token, id) => ({
    sample: {
      ...detail(id),
      fileAsrEnabled: true,
      stopKeyToAsrFinishedMs: 250,
      stopKeyToStopSentMs: 12345,
    },
  }));
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <TimingPage token="token" refreshKey={0} />
    </LocaleProvider>,
  );
  await user.click(await screen.findByRole('tab', { name: 'Details' }));
  await screen.findAllByText('12,345');
  await user.click(
    screen.getByRole('columnheader', { name: 'Stop shortcut press to client sending stop' }),
  );
  await waitFor(() =>
    expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({
      timingSort: 'stopKeyToStopSentMs',
      timingSortDirection: 'desc',
    }),
  );

  expect(screen.queryByRole('columnheader', { name: 'Real-time ASR tail latency' })).toBeNull();
});

it.each(['en-US', 'zh-CN'])(
  '%s 语音时长可隐藏且隐藏时仍支持全量排序，表头可切换方向',
  async (locale) => {
    sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
    const overview = vi.spyOn(adminApi, 'overview').mockResolvedValue(base);
    vi.spyOn(adminApi, 'timingSample').mockImplementation(async (_token, id) => ({
      sample: { ...detail(id), audioDurationMs: 12345 },
    }));
    const user = userEvent.setup();
    render(
      <LocaleProvider>
        <TimingPage token="token" refreshKey={0} />
      </LocaleProvider>,
    );
    const chinese = locale === 'zh-CN';
    const label = chinese ? '语音时长' : 'Audio duration';
    await user.click(await screen.findByRole('tab', { name: chinese ? '详情' : 'Details' }));
    await screen.findAllByText('12,345');
    await user.click(screen.getByRole('button', { name: chinese ? '列' : 'Columns' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: label }));
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('columnheader', { name: label })).toBeNull();
    await user.click(screen.getByRole('button', { name: chinese ? '排序' : 'Sort' }));
    await user.click(screen.getByRole('menuitemradio', { name: label }));
    await waitFor(() =>
      expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({
        timingSort: 'audioDurationMs',
        timingSortDirection: 'desc',
      }),
    );
    await screen.findByRole('grid');
    await user.click(screen.getByRole('button', { name: chinese ? '列' : 'Columns' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: label }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('columnheader', { name: label }));
    await waitFor(() =>
      expect(overview.mock.calls.at(-1)?.[1]).toMatchObject({
        timingSort: 'audioDurationMs',
        timingSortDirection: 'asc',
      }),
    );
  },
);
