import {
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_URGENT_COUNTDOWN_MS,
  SPEECH_FLOW_WARNING_AT_MS,
} from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

import {
  durationClock,
  recordingRunId,
  runDurationNotice,
} from '../../../src/renderer/shared/run-duration.js';

describe('桌面录音时长边界', () => {
  it('预警阈值前隐藏，达到阈值从一分钟开始逐秒倒数', () => {
    expect(runDurationNotice(SPEECH_FLOW_WARNING_AT_MS - 1)).toBeNull();
    expect(runDurationNotice(SPEECH_FLOW_WARNING_AT_MS)).toEqual({
      kind: 'warning',
      remainingSeconds: 60,
    });
    expect(runDurationNotice(SPEECH_FLOW_WARNING_AT_MS + 1_000)).toEqual({
      kind: 'warning',
      remainingSeconds: 59,
    });
    expect(runDurationNotice(SPEECH_FLOW_MAX_RUN_MS - SPEECH_FLOW_URGENT_COUNTDOWN_MS - 1)).toEqual(
      { kind: 'warning', remainingSeconds: 11 },
    );
  });

  it('强提醒区间从 10 开始逐秒强化，达到上限交给正常停止事务而不闪 0', () => {
    expect(runDurationNotice(SPEECH_FLOW_MAX_RUN_MS - SPEECH_FLOW_URGENT_COUNTDOWN_MS)).toEqual({
      kind: 'urgent',
      remainingSeconds: 10,
    });
    expect(runDurationNotice(SPEECH_FLOW_MAX_RUN_MS - 9_001)).toEqual({
      kind: 'urgent',
      remainingSeconds: 10,
    });
    expect(runDurationNotice(SPEECH_FLOW_MAX_RUN_MS - 1)).toEqual({
      kind: 'urgent',
      remainingSeconds: 1,
    });
    expect(runDurationNotice(SPEECH_FLOW_MAX_RUN_MS)).toBeNull();
  });

  it('sustained 是唯一采音相位，准备与整理不计时', () => {
    expect(recordingRunId('sustained', 'run-current')).toBe('run-current');
    expect(recordingRunId('preparing', 'run-current')).toBeNull();
    expect(recordingRunId('refining', 'run-current')).toBeNull();
  });
});

it('紧凑倒数从预警到最后一秒始终使用紧凑格式', () => {
  expect(durationClock({ kind: 'warning', remainingSeconds: 60 })).toBe('1:00');
  expect(durationClock({ kind: 'urgent', remainingSeconds: 10 })).toBe('0:10');
  expect(durationClock({ kind: 'urgent', remainingSeconds: 1 })).toBe('0:01');
});
