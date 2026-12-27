import { expect, it } from 'vitest';
import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';
import { keptRecordings, mergeRecordingHistory } from './recording-history';
const recording: RecordingManifest = {
  version: 1,
  id: '11111111-1111-4111-8111-111111111111',
  createdAt: '2026-10-25T00:00:00Z',
  mode: 'dictation',
  state: 'sealed',
  sampleCount: 16000,
};
it('有文字与无文字的录音只出现一次，键盘 run 身份也能关联回听', () => {
  const history: HistoryEntry = {
    id: recording.id,
    text: '最终成稿',
    status: 'inserted',
    appName: null,
    durationMs: 1000,
    wordCount: 2,
    detectedLanguage: null,
    createdAt: recording.createdAt,
  };

  expect(mergeRecordingHistory([history], [recording])).toHaveLength(1);
  expect(mergeRecordingHistory([history], [recording])[0]).toMatchObject({
    text: '最终成稿',
    recordingId: recording.id,
    asrComplete: true,
  });
  expect(mergeRecordingHistory([], [{ ...recording, state: 'incomplete' }])[0]).toMatchObject({
    text: '',
    recordingId: recording.id,
  });
});
it('手动恢复的完整文字可取回；无音频清理标记不出现在历史中', () => {
  expect(
    mergeRecordingHistory([], [{ ...recording, state: 'recovered', recoveredText: '整段原文' }])[0]
      ?.text,
  ).toBe('整段原文');
  expect(
    mergeRecordingHistory([], [{ ...recording, sampleCount: 0, abandonRequested: true }]),
  ).toEqual([]);
});
it('改保留期后立即按新保留期隐藏过期录音，不等原生层读到新值（QA F-8）', () => {
  const now = Date.parse('2026-10-25T12:00:00Z');
  const fresh = { ...recording, createdAt: '2026-10-25T11:00:00Z' };
  const old = {
    ...recording,
    id: '22222222-2222-4222-8222-222222222222',
    createdAt: '2026-10-23T00:00:00Z',
  };
  const rows = [fresh, old];

  expect(keptRecordings(rows, 'none', now)).toEqual([]);
  expect(keptRecordings(rows, '1d', now)).toEqual([fresh]);
  expect(keptRecordings(rows, '7d', now)).toBe(rows);
  expect(keptRecordings(rows, 'forever', now)).toBe(rows);
  // 「不保存」时，已删的历史不会以「转录尚未完成」的录音行留在列表里。
  expect(mergeRecordingHistory([], keptRecordings(rows, 'none', now))).toEqual([]);
});

it('keeps translation on audio-only and legacy rows without overriding explicit history modes', () => {
  const translated = { ...recording, inputMode: 'translation' as const };
  const row = mergeRecordingHistory([], [translated])[0]!;
  expect(row).toMatchObject({ mode: 'dictation', inputMode: 'translation' });
  expect(
    mergeRecordingHistory([{ ...row, inputMode: undefined }], [translated])[0]?.inputMode,
  ).toBe('translation');
  expect(
    mergeRecordingHistory([{ ...row, inputMode: 'command' }], [translated])[0]?.inputMode,
  ).toBe('command');
});
