// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AdminTimingDetail } from '@pressay/contracts';
import { ADMIN_LOCALE_KEY, LocaleProvider } from './i18n.js';
import { TIMING_COLUMNS } from './timing-columns.js';
import { TimingDetails, TimingSamplesTable } from './timing-details.js';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});
const detail: AdminTimingDetail = {
  clientEventId: '00000000-0000-4000-8000-000000000002',
  serverRunId: '00000000-0000-4000-8000-000000000003',
  email: 'timing@pressay.ai',
  userId: '00000000-0000-4000-8000-000000000004',
  mode: 'dictation',
  platform: 'windows',
  stopKeyToAsrFinishedMs: 250,
  asrFinishedToStopSentMs: 50,
  stopKeyToDeliveryMs: 1500,
  stopKeyToStopSentMs: 300,
  finalReceivedToDeliveryMs: 100,
  stopSentToFinalReceivedMs: 1100,
  stopReceivedToFinalSendMs: 800,
  tailMs: 750,
  settlementMs: 50,
  tailFullInputChars: 1200,
  tailFullOutputChars: 0,
  calls: [
    {
      phase: 'active_revision',
      revision: 2,
      tier: 'full',
      attempt: 1,
      model: 'test-model',
      startMs: -20,
      endMs: 750,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadInputTokens: null,
      cacheWriteInputTokens: 3803,
      outcome: 'completed',
      rejection: 'unsafe_patch',
      escalation: 'model_requested',
    },
  ],
};

const table = (data: AdminTimingDetail) => (
  <TimingSamplesTable
    columns={TIMING_COLUMNS}
    rows={[
      {
        sample: {
          startedAt: '2026-10-22T02:03:04.567Z',
          clientEventId: data.clientEventId,
          stopKeyToDeliveryMs: data.stopKeyToDeliveryMs,
          outcome: data.outcome,
        },
        position: 1,
        detail: data,
        error: null,
      },
    ]}
    onInspect={vi.fn()}
    onRetry={vi.fn()}
  />
);
const values = () => {
  const grid = screen.getByRole('grid', { name: /Task samples|任务样本/u });
  const row = within(grid).getAllByRole('row')[1]!;
  const cells = within(row).getAllByRole('gridcell');
  return [2, 3, 7, 8, 4, 9, 10, 11].map((index) => cells[index]?.textContent);
};

it.each(['en-US', 'zh-CN'])(
  '样本表 %s 全列保留所有指标和口径，ID 与 calls 只在详情展示',
  (locale) => {
    sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
    render(
      <LocaleProvider>
        {table(detail)}
        <TimingDetails data={detail} />
      </LocaleProvider>,
    );
    const grid = screen.getByRole('grid', {
      name: locale === 'zh-CN' ? '任务样本' : 'Task samples',
    });

    expect(
      within(grid)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual([
      ...(locale === 'zh-CN'
        ? [
            '开始时间 · UTC',
            '平台',
            '结果',
            '到终态',
            '到 stop',
            '网络传输',
            '文件 ASR',
            '语音时长',
            'stop 到结果',
            '最终上屏',
            '服务端处理',
            'LLM 竞速',
            '数据库结算',
            '操作',
          ]
        : [
            'Start · UTC',
            'Platform',
            'Result',
            'To outcome',
            'To stop',
            'Network',
            'File ASR',
            'Audio duration',
            'Stop to result',
            'Insertion',
            'Server',
            'LLM race',
            'Settlement',
            'Actions',
          ]),
    ]);
    expect(within(grid).getByRole('rowheader').textContent).toBe('2026-10-22 02:03:04');
    expect(values()).toEqual(['1,500', '300', '1,100', '100', '300', '800', '750', '50']);
    expect(within(grid).queryByText(detail.clientEventId, { exact: false })).toBeNull();
    expect(within(grid).queryByText(detail.userId, { exact: false })).toBeNull();
    expect(within(grid).queryByText('test-model')).toBeNull();
    expect(
      within(grid).queryByText(locale === 'zh-CN' ? '尾轮输入字符' : 'Final input characters'),
    ).toBeNull();
    expect(
      screen.getByText(locale === 'zh-CN' ? '尾轮输入字符' : 'Final input characters')
        .nextElementSibling?.textContent,
    ).toBe('1,200');
    expect(
      screen.getByText(locale === 'zh-CN' ? '尾轮输出字符' : 'Final output characters')
        .nextElementSibling?.textContent,
    ).toBe('0');
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByText('asr_finished_to_stop_sent_ms')).toBeNull();
    expect(screen.queryByText('stop_key_to_stop_sent_ms')).toBeNull();
    const identifiers = screen.getByText('Client event ID').closest('dl')!;

    expect(Array.from(identifiers.children).map((line) => line.textContent)).toEqual([
      `Email${detail.email}`,
      locale === 'zh-CN' ? '客户端操作系统Windows' : 'Client OSWindows',
      `User ID${detail.userId}`,
      `Client event ID${detail.clientEventId}`,
    ]);
    expect(screen.queryByText(/server_run_id:|user_id:/u)).toBeNull();
    const calls = screen.getByLabelText(locale === 'zh-CN' ? '模型调用详情' : 'Model call details');

    expect(
      within(calls)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(locale === 'zh-CN' ? ['指标', '调用 1'] : ['Metric', 'Call 1']);
    expect(within(calls).getAllByRole('rowheader')).toHaveLength(14);
    expect(
      within(calls)
        .getAllByRole('gridcell')
        .map((cell) => cell.textContent),
    ).toEqual([
      'active_revision',
      '2',
      'full',
      '1',
      'test-model',
      '-20',
      '750',
      '100',
      '—',
      '3,803',
      '20',
      'completed',
      'unsafe_patch',
      'model_requested',
    ]);
  },
);

it('无样本、关联缺失与真实空调用分别展示，缺失指标和派生值不填零', () => {
  const { rerender } = render(
    <LocaleProvider>
      <TimingDetails data={null} />
    </LocaleProvider>,
  );

  expect(screen.getByText('No task samples in this period.')).toBeTruthy();
  const missing = {
    ...detail,
    stopSentToFinalReceivedMs: null,
    stopKeyToStopSentMs: null,
    finalReceivedToDeliveryMs: null,
    stopReceivedToFinalSendMs: null,
    tailMs: null,
    settlementMs: null,
    tailFullInputChars: null,
    tailFullOutputChars: null,
    platform: null,
    calls: null,
  };
  rerender(
    <LocaleProvider>
      {table(missing)}
      <TimingDetails data={missing} />
    </LocaleProvider>,
  );

  expect(values()).toEqual(['1,500', ...Array<string>(7).fill('—')]);
  expect(screen.getByText('No matching server timing record.')).toBeTruthy();
  expect(screen.getByText('Client OS').nextElementSibling?.textContent).toBe('—');
  rerender(
    <LocaleProvider>
      <TimingDetails data={{ ...detail, calls: [] }} />
    </LocaleProvider>,
  );

  expect(screen.getByText('No model calls recorded.')).toBeTruthy();
});

it('网络差值保留负值，避免掩盖跨端计时异常', () => {
  render(
    <LocaleProvider>
      {table({ ...detail, stopKeyToDeliveryMs: 900, stopReceivedToFinalSendMs: 1200 })}
    </LocaleProvider>,
  );

  expect(values().slice(0, 5)).toEqual(['900', '300', '1,100', '100', '-100']);
});

it('真实零耗时保留零，不从旧总耗时或 ASR 分段反推 Stop 发送前耗时', () => {
  render(
    <LocaleProvider>
      {table({ ...detail, stopKeyToStopSentMs: 0, finalReceivedToDeliveryMs: 0 })}
    </LocaleProvider>,
  );

  expect(values().slice(0, 4)).toEqual(['1,500', '0', '1,100', '0']);
});

it.each([
  ['macos', 'macOS'],
  ['windows', 'Windows'],
  ['ios', 'iOS'],
  ['android', 'Android'],
  ['harmony', 'HarmonyOS'],
  ['web', 'Web'],
] as const)('显示样本平台 %s，不使用管理员浏览器平台', (platform, label) => {
  render(
    <LocaleProvider>
      {table({ ...detail, platform })}
      <TimingDetails data={{ ...detail, platform }} />
    </LocaleProvider>,
  );

  expect(screen.getByText('Client OS').nextElementSibling?.textContent).toBe(label);
  expect(screen.getByRole('columnheader', { name: 'Platform' })).toBeTruthy();
  expect(screen.getAllByRole('gridcell')[0]?.textContent).toBe(label);
  expect(screen.queryByText('dictation')).toBeNull();
});

it.each([2, 3, 4, 5, 6])('%s 次竞速调用按列对照，每行一个指标且保留重试、取消与诊断', (count) => {
  const call = detail.calls![0]!;
  const calls: NonNullable<AdminTimingDetail['calls']> = [
    {
      ...call,
      model: 'model-a',
      attempt: 1,
      diagnostics: { durationMs: 600, providerLatencyMs: 500 },
    },
    {
      ...call,
      model: 'model-b',
      attempt: 1,
      outcome: 'cancelled',
      diagnostics: { durationMs: 0, sdkAttempts: 2, sdkRetryDelayMs: 50, requestId: 'request-2' },
    },
    { ...call, model: 'model-a', attempt: 2, rejection: undefined },
    { ...call, model: 'model-b', attempt: 2, rejection: undefined },
    { ...call, model: 'qwen3.8-flash', attempt: 1, rejection: undefined },
    { ...call, model: 'qwen3.8-flash', attempt: 2, rejection: undefined },
  ];
  render(
    <LocaleProvider>
      <TimingDetails data={{ ...detail, calls: calls.slice(0, count) }} />
    </LocaleProvider>,
  );
  const grid = screen.getByRole('grid', { name: 'Model call details' });

  expect(
    within(grid)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent),
  ).toEqual(['Metric', ...Array.from({ length: count }, (_, index) => `Call ${index + 1}`)]);
  const rows = within(grid).getAllByRole('row').slice(1);

  expect(rows).toHaveLength(19);
  for (const row of rows) {
    expect(within(row).getAllByRole('rowheader')).toHaveLength(1);
    expect(within(row).getAllByRole('gridcell')).toHaveLength(count);
  }
  const cells = (metric: string) =>
    within(within(grid).getByRole('rowheader', { name: metric }).closest('[role="row"]')!)
      .getAllByRole('gridcell')
      .map((cell) => cell.textContent);

  expect(cells('Model')).toEqual(
    ['model-a', 'model-b', 'model-a', 'model-b', 'qwen3.8-flash', 'qwen3.8-flash'].slice(0, count),
  );
  expect(cells('Attempt')).toEqual(['1', '1', '2', '2', '1', '2'].slice(0, count));
  expect(cells('Outcome')).toEqual(
    ['completed', 'cancelled', 'completed', 'completed', 'completed', 'completed'].slice(0, count),
  );
  expect(cells('Duration · ms')).toEqual(['600', '0', '—', '—', '—', '—'].slice(0, count));
  expect(cells('Request ID')).toEqual(['—', 'request-2', '—', '—', '—', '—'].slice(0, count));
  expect(cells('Rejection')).toEqual(
    ['unsafe_patch', 'unsafe_patch', '—', '—', '—', '—'].slice(0, count),
  );
});

it('无计时失败样本显示失败结果、缺失占位与失败原因', () => {
  const failed = {
    ...detail,
    outcome: 'failed' as const,
    reason: 'input_blocked',
    stopKeyToDeliveryMs: null,
  };
  render(
    <LocaleProvider>
      {table(failed)}
      <TimingDetails data={failed} />
    </LocaleProvider>,
  );

  expect(screen.getAllByText('Failed')).toHaveLength(2);
  expect(screen.getByText('input_blocked')).toBeTruthy();
  expect(values()[0]).toBe('—');
});

it.each([
  ['en-US', 'cancelled', 'Cancelled'],
  ['en-US', 'empty', 'Silent audio'],
  ['zh-CN', 'cancelled', '主动取消'],
  ['zh-CN', 'empty', '音频无声'],
] as const)('%s 的 %s 样本在抽屉显示真实结果且表格保留缺失计时', (locale, outcome, label) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  const sample = { ...detail, outcome, stopKeyToDeliveryMs: null, calls: null };
  render(
    <LocaleProvider>
      {table(sample)}
      <TimingDetails data={sample} />
    </LocaleProvider>,
  );

  expect(screen.getAllByText(label)).toHaveLength(2);
  expect(values()[0]).toBe('—');
  expect(screen.queryByText(locale === 'zh-CN' ? '失败原因' : 'Failure reason')).toBeNull();
});

it.each(['cancelled', 'empty', 'failed'] as const)(
  '%s 展示已完成的 Stop 发送前耗时，缺失值保持空',
  (outcome) => {
    const sample = { ...detail, outcome, stopKeyToStopSentMs: 240, calls: null };
    const { rerender } = render(<LocaleProvider>{table(sample)}</LocaleProvider>);

    expect(values()[1]).toBe('240');
    rerender(<LocaleProvider>{table({ ...sample, stopKeyToStopSentMs: null })}</LocaleProvider>);

    expect(values()[1]).toBe('—');
  },
);

it.each([
  ['zh-CN', true, '是'],
  ['zh-CN', false, '否'],
  ['en-US', true, 'Yes'],
  ['en-US', false, 'No'],
  ['zh-CN', null, '—'],
] as const)('%s fallback=%s 显示 %s，表格同时显示结果', (locale, fileAsrEnabled, label) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  render(<LocaleProvider>{table({ ...detail, fileAsrEnabled })}</LocaleProvider>);
  const grid = screen.getByRole('grid');

  expect(
    within(grid).queryByRole('columnheader', { name: locale === 'zh-CN' ? '结果' : 'Result' }),
  ).toBeTruthy();
  expect(
    within(grid).getAllByRole('row')[1]!.querySelectorAll('[role=gridcell]')[5]?.textContent,
  ).toBe(label);
});

it.each([12345, 0, null, undefined])('音频时长 %s 在语音时长列展示，缺失不填零', (duration) => {
  render(<LocaleProvider>{table({ ...detail, audioDurationMs: duration })}</LocaleProvider>);
  const rows = within(screen.getByRole('grid')).getAllByRole('row');

  expect(within(rows[0]!).getAllByRole('columnheader')[7]?.textContent).toBe('Audio duration');
  expect(within(rows[1]!).getAllByRole('gridcell')[6]?.textContent).toBe(
    duration == null ? '—' : duration.toLocaleString('en-US'),
  );
});

it('编码失败详情显示独立标签和稳定码，无服务端记录仍可识别', () => {
  render(
    <LocaleProvider>
      <TimingDetails
        data={{ ...detail, outcome: 'failed', reason: 'audio_encoding_failed', calls: null }}
      />
    </LocaleProvider>,
  );

  expect(screen.getByText('Opus encoding failed (audio_encoding_failed)')).toBeTruthy();
});

it.each(['en-US', 'zh-CN'])('三模式详情 %s 展示产品模式与指令意图，旧样本沿用 mode', (locale) => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
  const { rerender } = render(
    <LocaleProvider>
      <TimingDetails data={{ ...detail, productMode: 'translation' }} />
    </LocaleProvider>,
  );

  expect(screen.getByText(locale === 'zh-CN' ? '翻译' : 'Translation')).toBeTruthy();
  rerender(
    <LocaleProvider>
      <TimingDetails
        data={{
          ...detail,
          mode: 'command',
          productMode: 'command',
          deliveryIntent: 'insert',
          calls: null,
        }}
      />
    </LocaleProvider>,
  );

  expect(screen.getByText(locale === 'zh-CN' ? '新增正文' : 'Insert new text')).toBeTruthy();
  expect(
    screen.getByText(locale === 'zh-CN' ? /尚未采集完整写作分段/ : /Full writing-stage timings/),
  ).toBeTruthy();
  rerender(
    <LocaleProvider>
      <TimingDetails data={detail} />
    </LocaleProvider>,
  );

  expect(screen.getByText(locale === 'zh-CN' ? '口述' : 'Dictation')).toBeTruthy();
});

it.each(['en-US', 'zh-CN'])(
  'ASR 诊断与实时票据等待按顺序在详情显示，%s 的零值与未知不混淆',
  (locale) => {
    sessionStorage.setItem(ADMIN_LOCALE_KEY, locale);
    const { rerender } = render(
      <LocaleProvider>
        <TimingDetails
          data={{
            ...detail,
            outcome: 'failed',
            realtimeAsrResult: 'error',
            realtimeAsrFailureStep: 'grant',
            speechTrace: [
              {
                kind: 'realtime',
                provider: 'soniox',
                stage: 'tls',
                error: 'timeout',
                startMs: 2,
                durationMs: 2000,
                lookupMs: 0,
                connectMs: 75,
              },
            ],
            realtimeGrantWaitMs: 2812,
            realtimeGrantAttempts: 2,
            asrFinishWaitMs: 0,
            asrFinishResult: 'closed',
            fileAsrWaitMs: 20041,
            fileAsrFailureStep: 'request',
            fileAsrResult: 'timeout',
          }}
        />
      </LocaleProvider>,
    );
    const section = screen.getByRole('region', {
      name: locale === 'zh-CN' ? 'ASR 尝试诊断' : 'ASR attempt diagnostics',
    });

    expect(screen.getByText(/realtime · soniox · tls · timeout/u)).toBeTruthy();
    expect(screen.getByText(locale === 'zh-CN' ? 'DNS 解析完成' : 'DNS lookup')).toBeTruthy();
    expect(Array.from(section.querySelectorAll('dd'), (item) => item.textContent)).toEqual([
      '—',
      'error',
      'grant',
      locale === 'zh-CN' ? '2,812 ms · 共 2 次请求' : '2,812 ms · 2 request(s)',
      '0 ms',
      'closed',
      '20,041 ms',
      'request',
      'timeout',
    ]);
    rerender(
      <LocaleProvider>
        <TimingDetails
          data={{
            ...detail,
            realtimeAsrResult: 'succeeded',
            realtimeAsrFailureStep: null,
            realtimeGrantWaitMs: 640,
            realtimeGrantAttempts: null,
          }}
        />
      </LocaleProvider>,
    );

    // A known wait with an unknown request count shows the wait alone.
    expect(Array.from(section.querySelectorAll('dd'), (item) => item.textContent)).toEqual([
      '—',
      'succeeded',
      '—',
      '640 ms',
      '—',
      '—',
      '—',
      '—',
      '—',
    ]);
    rerender(
      <LocaleProvider>
        <TimingDetails data={detail} />
      </LocaleProvider>,
    );

    expect(Array.from(section.querySelectorAll('dd'), (item) => item.textContent)).toEqual([
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
    ]);
  },
);

it.each([null, undefined])('样本邮箱缺失 %s 时显示占位', (email) => {
  render(
    <LocaleProvider>
      <TimingDetails data={{ ...detail, email }} />
    </LocaleProvider>,
  );

  expect(screen.getByText('Email').nextElementSibling?.textContent).toBe('—');
});
