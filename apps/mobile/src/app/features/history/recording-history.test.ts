import { expect, it } from 'vitest';
import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';
import { mergeRecordingHistory } from './recording-history';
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
