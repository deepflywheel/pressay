import { expect, it } from 'vitest';
import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';
import { mergeHistoryRecords } from '../../../src/renderer/hub/pages/history/history-records.js';
const history: HistoryEntry = {
  id: 'server-run',
  recordingId: 'local-run',
  createdAt: '2026-10-22T10:00:00Z',
  text: '最终文字',
  mode: 'dictation',
  status: 'closed',
  asrComplete: true,
  appName: null,
  detectedLanguage: null,
  durationMs: 0,
  wordCount: 4,
};
const recording: RecordingManifest = {
  id: 'local-run',
  version: 1,
  mode: 'dictation',
  state: 'sealed',
  sampleCount: 16_000,
  createdAt: '2026-10-22T09:59:00Z',
};
it('明确关联去重，保留历史正文与时间，独立录音一起按时间倒序排列', () => {
  const newer = { ...recording, id: 'newer', createdAt: '2026-10-23T10:00:00Z' };
  const older = {
    ...recording,
    id: 'older',
    createdAt: '2026-10-21T10:00:00Z',
    recoveredText: '恢复文字',
  };
  const rows = mergeHistoryRecords(
    [history],
    [older, newer, { ...recording, recoveredText: '不要覆盖' }],
  );

  expect(rows.map((row) => row.text)).toEqual(['', '最终文字', '恢复文字']);
  expect(rows[1]).toMatchObject({
    id: 'server-run',
    createdAt: history.createdAt,
    history,
    recording: { id: 'local-run' },
  });
});
it('翻译录音在没有历史行或旧历史行缺少输入模式时仍归入翻译', () => {
  const translation: RecordingManifest = { ...recording, inputMode: 'translation' };
  for (const entries of [[], [history]]) {
    expect(mergeHistoryRecords(entries, [translation])).toMatchObject([{ mode: 'translation' }]);
  }
  expect(mergeHistoryRecords([], [recording])).toMatchObject([{ mode: 'dictation' }]);
});

it.each([false, undefined])(
  '[pressay-rf-2026-10-23-6] ASR 完成事实 %s 的残片允许恢复，完整结果替换残片',
  (asrComplete) => {
    const partial = { ...history, text: '城中有', asrComplete };
    const before = mergeHistoryRecords([partial], [recording]);

    expect(before[0]).toMatchObject({ text: '城中有', asrIncomplete: true });
    const after = mergeHistoryRecords(
      [partial],
      [{ ...recording, state: 'recovered', recoveredText: '这是语音识别过程中有短暂的网络中断。' }],
    );

    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: history.id,
      createdAt: history.createdAt,
      text: '这是语音识别过程中有短暂的网络中断。',
      asrIncomplete: false,
    });
  },
);
it.each(['inserted', 'copied', 'failed'] as const)('正常终稿 %s 不被恢复文字替换', (status) => {
  expect(
    mergeHistoryRecords([{ ...history, status }], [{ ...recording, recoveredText: '其他文字' }])[0],
  ).toMatchObject({ text: '最终文字', asrIncomplete: false });
});
it('旧数据只按同名身份匹配，不按同时间、同文本匹配，空白文字仍可恢复', () => {
  const { recordingId: _, ...old } = history;

  expect(mergeHistoryRecords([old], [recording])).toHaveLength(2);
  expect(mergeHistoryRecords([{ ...old, id: recording.id }], [recording])).toHaveLength(1);
  expect(mergeHistoryRecords([{ ...history, text: '  ' }], [recording])[0]?.text).toBe('');
});
it('重试成稿落成的历史行与同 id 录音合并为一行：显示历史行的成稿与录音的创建时刻，不显示清单里的识别原文', () => {
  const id = '016eb5de-2cd7-4808-9ab2-cb73380c0b18';
  const manifest: RecordingManifest = {
    ...recording,
    id,
    state: 'recovered',
    recoveredText: '嗯识别原话',
  };
  const refined: HistoryEntry = {
    id,
    recordingId: id,
    createdAt: manifest.createdAt,
    status: 'closed',
    asrComplete: true,
    mode: 'dictation',
    inputMode: 'dictation',
    text: '整理好的成稿。',
    transcript: '嗯识别原话',
    appName: null,
    detectedLanguage: 'zh',
    durationMs: 1_000,
    wordCount: 6,
  };
  // Before organization is completed: Only audio recordings are available; the lines represent the original text.
  expect(mergeHistoryRecords([], [manifest])).toMatchObject([
    { id: `recording:${id}`, text: '嗯识别原话' },
  ]);
  const rows = mergeHistoryRecords([refined], [manifest]);

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    id,
    createdAt: manifest.createdAt,
    mode: 'dictation',
    text: '整理好的成稿。',
    asrIncomplete: false,
    history: refined,
    recording: manifest,
  });
});
