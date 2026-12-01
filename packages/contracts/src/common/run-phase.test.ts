import baseline from './fixtures/run-phase-baseline.json';
import { describe, expect, it } from 'vitest';

import {
  isLegalRunPhaseTransition,
  isRecordingRunPhase,
  isTerminalRunPhase,
  RUN_PHASE_TRANSITIONS,
  RUN_PHASES,
  type RunPhase,
} from './run-phase.js';
import {
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_RECORDING_MAX_AUDIO_BYTES,
  SPEECH_RECORDING_MAX_PCM_BYTES,
  SPEECH_RECORDING_MAX_SAMPLES,
} from './run-phase.generated.js';

it('保全与文件恢复的派生边界均与录音时长一致', () => {
  expect(SPEECH_RECORDING_MAX_SAMPLES).toBe((SPEECH_FLOW_MAX_RUN_MS / 1_000) * 16_000);
  expect(SPEECH_RECORDING_MAX_PCM_BYTES).toBe(SPEECH_RECORDING_MAX_SAMPLES * 2);
  expect(SPEECH_RECORDING_MAX_AUDIO_BYTES).toBe(SPEECH_RECORDING_MAX_PCM_BYTES + 44);
});

describe('可见 run 相位跨语言一致性与行为回归', () => {
  it('相位枚举与合法迁移保持既有行为', () => {
    expect(RUN_PHASES).toEqual(baseline.phases);
    expect(
      Object.fromEntries(
        RUN_PHASES.map((phase) => [phase, [...RUN_PHASE_TRANSITIONS[phase]].sort()]),
      ),
    ).toEqual(baseline.transitions);
  });

  it('每个相位都可达，也都能回到 idle——没有能把用户困住的死相位', () => {
    for (const phase of RUN_PHASES) {
      if (phase !== 'idle') {
        const reachable = RUN_PHASES.some(
          (from) => isLegalRunPhaseTransition(from, phase) && from !== phase,
        );
        expect(reachable, `${phase} 不可达`).toBe(true);
      }
      const escapes = RUN_PHASES.filter(
        (next) => next !== phase && isLegalRunPhaseTransition(phase, next),
      );
      expect(escapes.length, `${phase} 是死相位`).toBeGreaterThan(0);
    }
  });
});

describe('相位判定', () => {
  it('同相位重发是幂等广播，不算迁移', () => {
    for (const phase of RUN_PHASES) expect(isLegalRunPhaseTransition(phase, phase)).toBe(true);
  });

  it('空转录从整理静默回待命，不经过失败', () => {
    expect(isLegalRunPhaseTransition('refining', 'idle')).toBe(true);
  });

  it('待命不能直接开录：任何 run 都要先经过准备', () => {
    const illegal: RunPhase[] = ['sustained', 'refining', 'succeeded', 'failed'];
    for (const phase of illegal) expect(isLegalRunPhaseTransition('idle', phase)).toBe(false);
  });

  it('采音中与终态的分类', () => {
    expect(RUN_PHASES.filter(isRecordingRunPhase)).toEqual(['sustained']);
    expect(RUN_PHASES.filter(isTerminalRunPhase)).toEqual(['succeeded', 'failed']);
  });
});
