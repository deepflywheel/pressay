#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

// Write compatible hand-tested records table:
// Summarize the pre-determination, injection, and final destination by per-time from the Dev version diagnostics; the diagnostics themselves do not contain text, and the summary only includes these fields.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const defaultLog = path.join(repoRoot, 'artifacts/devlogs/desktop.ndjson');
const DELIVERY_EVENTS = new Set([
  'voice.run.action',
  'voice.delivery.preflight',
  'voice.delivery.injection',
  'voice.delivery.completed',
]);

class ReportError extends Error {}

function hasPasteRead(run) {
  // Older helpers tagged clipboard reads as injected.
  return (
    run.injection === 'paste_read' ||
    (run.injection === 'injected' && typeof run.readWaitMs === 'number')
  );
}

function verdictOf(run) {
  if (run.deliveryOutcome === 'inserted')
    return hasPasteRead(run) ? '已读取（写入不可判定）' : '已写入';
  if (run.deliveryOutcome === 'clipboard') return '提示（已复制）';
  if (run.deliveryOutcome) return `其他：${run.deliveryOutcome}`;
  if (run.blockReason && run.blockReason !== 'none') return '阻断';
  return '未到交付';
}

/** Reader of the helper: `none` opens the clipboard with an empty window (most Chromium targets are like this), `unknown` does not find a process in the window. */
function readerLabel(run) {
  if (run.readerApp === 'none') return '未识别（空窗口）';
  if (run.readerApp === 'unknown') return '未识别';
  if (run.readerApp) return run.readerApp;
  return run.injection === 'failed' ? '无人读取' : undefined;
}

/** p-th percentile (latest rank); no samples are null. */
function percentile(sorted, p) {
  return sorted.length === 0 ? null : sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

/**
 * Analyze the diagnosis line by line, merge them into oral descriptions according to operation.id; skip bad lines and unrelated events.
 * `since` The oral statements that started before this point are not counted. Return to the records and summaries sorted by time.
 */
export function summarizeDeliveries(lines, { since } = {}) {
  const runs = new Map();
  for (const line of lines) {
    if (!line.includes('"voice.')) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const name = event['event.name'];
    const operationId = event['operation.id'];
    if (!DELIVERY_EVENTS.has(name) || typeof operationId !== 'string') continue;
    const attrs = event.attributes ?? {};
    let run = runs.get(operationId);
    if (!run) {
      run = { operationId, time: event.time ?? null };
      runs.set(operationId, run);
    }
    if (name === 'voice.run.action') {
      run.mode = attrs['voice.mode'];
      run.time = event.time ?? run.time;
    } else if (name === 'voice.delivery.preflight') {
      run.editable = attrs['voice.is_target_editable'];
      run.blockReason = attrs['voice.delivery_block_reason'];
    } else if (name === 'voice.delivery.injection') {
      run.injection = attrs['voice.injection_outcome'];
      run.injectionReason = attrs['voice.injection_reason'];
      run.readWaitMs = attrs['voice.injection_read_wait_ms'];
      run.readerApp = attrs['voice.injection_reader_app'];
      run.skippedReaderApp = attrs['voice.injection_skipped_reader_app'];
      run.renderFailures = attrs['voice.injection_render_failure_count'];
      run.renderError = attrs['voice.injection_render_win32_status_code'];
    } else {
      run.deliveryOutcome = attrs['voice.delivery_outcome'];
      run.deliveryReason = attrs['voice.delivery_reason'];
    }
  }

  const sinceMs = since ? since.getTime() : null;
  const list = [...runs.values()]
    .filter((run) => sinceMs === null || (run.time !== null && Date.parse(run.time) >= sinceMs))
    .sort((a, b) => String(a.time).localeCompare(String(b.time)))
    .map((run) => ({ ...run, reader: readerLabel(run), verdict: verdictOf(run) }));

  const verdicts = {};
  for (const run of list) verdicts[run.verdict] = (verdicts[run.verdict] ?? 0) + 1;
  const waits = list
    .filter((run) => hasPasteRead(run) && typeof run.readWaitMs === 'number')
    .map((run) => run.readWaitMs)
    .sort((a, b) => a - b);
  const readers = {};
  for (const run of list) {
    if (run.injection === undefined) continue;
    const key = run.reader ?? '未识别';
    const entry = (readers[key] ??= { count: 0, maxReadWaitMs: null });
    entry.count += 1;
    if (typeof run.readWaitMs === 'number')
      entry.maxReadWaitMs = Math.max(entry.maxReadWaitMs ?? 0, run.readWaitMs);
  }
  const renderFailures = list.reduce(
    (sum, run) => sum + (typeof run.renderFailures === 'number' ? run.renderFailures : 0),
    0,
  );

  return {
    runs: list,
    summary: {
      runs: list.length,
      verdicts,
      readWaitMs: {
        samples: waits.length,
        p50: percentile(waits, 0.5),
        p95: percentile(waits, 0.95),
        max: waits.at(-1) ?? null,
      },
      readers,
      renderFailures,
    },
  };
}

const cell = (value) =>
  value === undefined || value === null ? '' : String(value).replaceAll('|', '/');

function localTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Markdown Record Table: The "Measured Results" column is reserved for testers to fill in five types of hand-testing results. */
export function formatDeliveryReport({ runs, summary }) {
  const rows = runs.map((run) =>
    [
      localTime(run.time),
      run.mode,
      run.editable,
      run.injection,
      run.readWaitMs,
      run.reader,
      run.renderFailures ? `${run.renderFailures}（${cell(run.renderError)}）` : '',
      run.verdict,
      run.deliveryReason ?? run.injectionReason,
      '',
      run.operationId.slice(0, 8),
    ]
      .map(cell)
      .join(' | '),
  );
  const { readWaitMs, verdicts, readers } = summary;
  const lines = [
    '| 时间 | 模式 | 可编辑 | 注入 | 取文字 ms | 读取程序 | 交出失败 | 系统判定 | 原因 | 实测 | 编号 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) => `| ${row} |`),
    '',
    `- 口述 ${summary.runs} 次：${
      Object.entries(verdicts)
        .map(([verdict, count]) => `${verdict} ${count}`)
        .join('，') || '无'
    }。`,
    readWaitMs.samples > 0
      ? `- 取文字耗时（${readWaitMs.samples} 次已读取）：中位 ${readWaitMs.p50} ms，p95 ${readWaitMs.p95} ms，最大 ${readWaitMs.max} ms。`
      : '- 没有读取成功的记录，无取文字耗时。',
    ...Object.entries(readers).map(
      ([reader, entry]) =>
        `- 读取程序 ${reader}：${entry.count} 次，最长 ${cell(entry.maxReadWaitMs)} ms。`,
    ),
    `- 交出文字失败（Windows）合计 ${summary.renderFailures} 次。`,
    '- 「已读取」表示剪贴板已交出文字，目标应用是否插入需手动核实。请按手测文档填写「实测」。',
  ];
  return lines.join('\n');
}

/** `--since` Accepts ISO time or local time of the current day `HH:MM`. */
export function parseSince(value, now = new Date()) {
  if (value === undefined) return undefined;
  const clock = /^(\d{1,2}):(\d{2})$/u.exec(value);
  if (clock) {
    const [hours, minutes] = [Number(clock[1]), Number(clock[2])];
    if (hours > 23 || minutes > 59) throw new ReportError('--since 须为 ISO 时间或当天的 HH:MM');
    const date = new Date(now);
    date.setHours(hours, minutes, 0, 0);
    return date;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ReportError('--since 须为 ISO 时间或当天的 HH:MM');
  return date;
}

function main() {
  const { values } = parseArgs({
    options: {
      file: { type: 'string' },
      since: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      '用法：node apps/desktop/scripts/summarize-delivery.mjs [--since HH:MM] [--file 诊断文件] [--json]',
    );
    console.log('默认读取 artifacts/devlogs/desktop.ndjson（Dev 版诊断），按次输出写入记录表。');
    return;
  }
  const file = values.file ? path.resolve(values.file) : defaultLog;
  if (!existsSync(file))
    throw new ReportError(`找不到诊断文件：${file}。请用 Dev 版测试，或用 --file 指定。`);
  const result = summarizeDeliveries(readFileSync(file, 'utf8').split('\n'), {
    since: parseSince(values.since),
  });
  console.log(values.json ? JSON.stringify(result, null, 2) : formatDeliveryReport(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(
      error instanceof ReportError ? error.message : '汇总未完成，请用 --help 查看用法。',
    );
    process.exitCode = 1;
  }
}
