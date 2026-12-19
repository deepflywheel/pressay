import { describe, expect, it } from 'vitest';

// @ts-expect-error The summary script is executed directly as JavaScript.
import * as deliverySummary from '../../scripts/summarize-delivery.mjs';

const { formatDeliveryReport, parseSince, summarizeDeliveries } = deliverySummary;

function line(
  name: string,
  operationId: string,
  time: string,
  attributes: Record<string, unknown>,
): string {
  return JSON.stringify({
    time,
    'event.name': name,
    'operation.id': operationId,
    attributes: { 'pressay.app': 'desktop', ...attributes },
  });
}

const inserted = [
  line('voice.run.action', 'run-ok', '2026-10-13T01:00:00.000Z', { 'voice.mode': 'dictation' }),
  line('voice.delivery.preflight', 'run-ok', '2026-10-13T01:00:02.000Z', {
    'voice.is_target_editable': true,
    'voice.delivery_block_reason': 'none',
  }),
  line('voice.delivery.injection', 'run-ok', '2026-10-13T01:00:02.100Z', {
    'voice.injection_outcome': 'injected',
    'voice.injection_read_wait_ms': 85,
    'voice.injection_reader_app': 'none',
    'voice.injection_render_failure_count': 1,
    'voice.injection_render_win32_status_code': 1418,
  }),
  line('voice.delivery.completed', 'run-ok', '2026-10-13T01:00:02.100Z', {
    'voice.delivery_outcome': 'inserted',
  }),
];
const readOnly = [
  line('voice.run.action', 'run-ro', '2026-10-13T01:01:00.000Z', { 'voice.mode': 'command' }),
  line('voice.delivery.preflight', 'run-ro', '2026-10-13T01:01:03.000Z', {
    'voice.is_target_editable': false,
    'voice.delivery_block_reason': 'none',
  }),
  line('voice.delivery.completed', 'run-ro', '2026-10-13T01:01:03.000Z', {
    'voice.delivery_outcome': 'clipboard',
    'voice.delivery_reason': 'target-unwritable',
  }),
];
const timedOut = [
  line('voice.run.action', 'run-to', '2026-10-13T01:02:00.000Z', { 'voice.mode': 'dictation' }),
  line('voice.delivery.injection', 'run-to', '2026-10-13T01:02:05.000Z', {
    'voice.injection_outcome': 'failed',
    'voice.injection_reason': 'paste_not_consumed',
    'voice.injection_read_wait_ms': 3045,
  }),
  line('voice.delivery.completed', 'run-to', '2026-10-13T01:02:05.000Z', {
    'voice.delivery_outcome': 'clipboard',
    'voice.delivery_reason': 'injection-failed',
  }),
];
const cancelled = [
  line('voice.run.action', 'run-esc', '2026-10-13T01:03:00.000Z', { 'voice.mode': 'dictation' }),
];

describe('写入兼容手测的诊断汇总', () => {
  it('按 operation.id 归并成一次次口述，给出系统自己的判定', () => {
    const { runs } = summarizeDeliveries([
      ...timedOut,
      ...inserted,
      'not json',
      line('voice.capture.ready', 'run-ok', '2026-10-13T01:00:01.000Z', {}),
      ...readOnly,
      ...cancelled,
    ]);

    expect(runs.map((run: { operationId: string }) => run.operationId)).toEqual([
      'run-ok',
      'run-ro',
      'run-to',
      'run-esc',
    ]);
    expect(runs.map((run: { verdict: string }) => run.verdict)).toEqual([
      '已读取（写入不可判定）',
      '提示（已复制）',
      '提示（已复制）',
      '未到交付',
    ]);
    expect(runs[0]).toMatchObject({
      mode: 'dictation',
      editable: true,
      readWaitMs: 85,
      reader: '未识别（空窗口）',
      renderFailures: 1,
      renderError: 1418,
    });
    expect(runs[1]).toMatchObject({
      mode: 'command',
      editable: false,
      deliveryReason: 'target-unwritable',
    });
    expect(runs[2]).toMatchObject({ reader: '无人读取', injectionReason: 'paste_not_consumed' });
  });

  it('已交出文字时统计新旧读取耗时，目标应用内的实际写入状态不可判定', () => {
    const read = inserted.map((value) =>
      value.replace('run-ok', 'run-read').replace('injected', 'paste_read'),
    );
    const { runs, summary } = summarizeDeliveries([...inserted, ...read]);
    expect(runs.map((run: { verdict: string }) => run.verdict)).toEqual([
      '已读取（写入不可判定）',
      '已读取（写入不可判定）',
    ]);
    expect(summary.readWaitMs.samples).toBe(2);
  });

  it('耗时只统计成功读取，超时的那次不进分位数', () => {
    const { summary } = summarizeDeliveries([...inserted, ...timedOut]);

    expect(summary.readWaitMs).toEqual({ samples: 1, p50: 85, p95: 85, max: 85 });
    expect(summary.readers).toEqual({
      '未识别（空窗口）': { count: 1, maxReadWaitMs: 85 },
      无人读取: { count: 1, maxReadWaitMs: 3045 },
    });
    expect(summary.renderFailures).toBe(1);
  });

  it('--since 之前开始的口述不计入', () => {
    const { runs } = summarizeDeliveries([...inserted, ...readOnly], {
      since: new Date('2026-10-13T01:00:30.000Z'),
    });

    expect(runs.map((run: { operationId: string }) => run.operationId)).toEqual(['run-ro']);
  });

  it('记录表留出「实测」一栏，汇总行写明次数与耗时', () => {
    const report = formatDeliveryReport(summarizeDeliveries([...inserted, ...timedOut]));

    expect(report).toContain(
      '| 时间 | 模式 | 可编辑 | 注入 | 取文字 ms | 读取程序 | 交出失败 | 系统判定 | 原因 | 实测 | 编号 |',
    );
    expect(report).toContain(
      '| dictation | true | injected | 85 | 未识别（空窗口） | 1（1418） | 已读取（写入不可判定） |  |  | run-ok |',
    );
    expect(report).toContain('- 口述 2 次：已读取（写入不可判定） 1，提示（已复制） 1。');
    expect(report).toContain('中位 85 ms，p95 85 ms，最大 85 ms');
  });

  it('--since 接受当天 HH:MM 与 ISO 时间，越界拒绝', () => {
    const now = new Date(2026, 9, 13, 18, 0, 0);

    expect(parseSince('09:30', now)).toEqual(new Date(2026, 9, 13, 9, 30, 0));
    expect(parseSince('2026-10-13T01:00:00Z')).toEqual(new Date('2026-10-13T01:00:00Z'));
    expect(parseSince(undefined)).toBeUndefined();
    expect(() => parseSince('25:99', now)).toThrow();
    expect(() => parseSince('昨天')).toThrow();
  });
});
