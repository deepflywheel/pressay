import { describe, expect, it } from 'vitest';

import {
  emptyRunTextView,
  pendingDraftTail,
  visibleRunText,
  voiceRecoverySnapshot,
} from '../../../src/renderer/audio/run-text.js';
import {
  capsulePresentation,
  formatElapsed,
  isRecordingSurfaceReady,
} from '../../../src/renderer/capsule/surface-state.js';

describe('胶囊形态', () => {
  it('首样本前没有胶囊，开始后连续到整理；两个终态都不是工作形态', () => {
    expect(isRecordingSurfaceReady('preparing')).toBe(false);
    expect(isRecordingSurfaceReady('sustained')).toBe(true);
    expect(capsulePresentation(undefined, false)).toBe('idle');
    expect(capsulePresentation('idle', false)).toBe('idle');
    expect(capsulePresentation('preparing', false)).toBe('idle');
    expect(capsulePresentation('preparing', true)).toBe('idle');
    expect(capsulePresentation('sustained', true)).toBe('recording');
    expect(capsulePresentation('refining', true)).toBe('refining');
    // The run of `T_speak` has not been proven to be organized, and no capsules are displayed: no unorganized section should appear on the screen.
    expect(capsulePresentation('refining', false)).toBe('idle');
    // Success: Rendering layer completes the presentation within the original capsule and then exits; Failure: Exits immediately.
    expect(capsulePresentation('succeeded', true)).toBe('idle');
    expect(capsulePresentation('failed', true)).toBe('idle');
  });
});

describe('本机可恢复文字', () => {
  it('完整快照之后尚未被 revision 接受的原始尾巴', () => {
    expect(pendingDraftTail('原文尾巴', 0)).toBe('原文尾巴');
    expect(pendingDraftTail('已接纳尾巴', 3)).toBe('尾巴');
    expect(pendingDraftTail('短', 10)).toBe('');
  });

  it('把 raw 到 formatted 的接管表达为同一段文字的连续前后状态', () => {
    const acceptedRaw = '测试。今天是3月15号，哦不对，今天是3月16号。';
    const pendingRaw = '今天我要去北京，哦不对，我今天要去南京';
    const runningRaw = acceptedRaw + pendingRaw;

    expect(visibleRunText({ ...emptyRunTextView(), runningRaw })).toBe(runningRaw);
    expect(
      visibleRunText({
        runningRaw,
        revision: 1,
        formattedSnapshot: '测试。今天是3月16号。',
        acceptedRawChars: acceptedRaw.length,
        quality: 'formatted',
      }),
    ).toBe(`测试。今天是3月16号。${pendingRaw}`);
    expect(
      visibleRunText({
        runningRaw,
        revision: 2,
        formattedSnapshot: '测试。今天是3月16号。今天我要去南京。',
        acceptedRawChars: runningRaw.length,
        quality: 'formatted',
      }),
    ).toBe('测试。今天是3月16号。今天我要去南京。');
  });

  it('恢复快照一律标 raw_recovery：没有正常终态的 run 不得把整段冒充成稿', () => {
    const snapshot = voiceRecoverySnapshot(
      'run-1',
      'wire-1',
      {
        runningRaw: '原文原文尾巴',
        revision: 1,
        formattedSnapshot: '成稿。',
        acceptedRawChars: 4,
        quality: 'formatted',
      },
      -5,
    );

    expect(snapshot).toEqual({
      runId: 'run-1',
      serverRunId: 'wire-1',
      rawText: '原文原文尾巴',
      runText: '成稿。尾巴',
      durationMs: 0,
      quality: 'raw_recovery',
    });
  });
});

describe('已录时长', () => {
  it('分:秒格式，秒补零', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(7_400)).toBe('0:07');
    expect(formatElapsed(61_000)).toBe('1:01');
    expect(formatElapsed(19 * 60_000)).toBe('19:00');
  });
});
