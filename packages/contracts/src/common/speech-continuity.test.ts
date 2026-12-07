import { describe, expect, it } from 'vitest';
import {
  speechStopRoute,
  speechStreamLossAction,
  speechStreamLossLeavesGap,
} from './speech-continuity.js';

describe('speech stream loss: reconnect first, file as the safety net', () => {
  it.each([
    [{ stopped: false, canRecoverFile: true }, 'reconnect'],
    [{ stopped: false, canRecoverFile: false }, 'reconnect'],
    [{ stopped: true, canRecoverFile: true }, 'recover_file'],
    [{ stopped: true, canRecoverFile: false }, 'truncate'],
  ] as const)('%o → %s', (input, action) => {
    expect(speechStreamLossAction(input)).toBe(action);
  });

  it('only audio beyond the leading boundary leaves a gap', () => {
    expect(speechStreamLossLeavesGap({ submittedBytes: 0, leadingBoundaryBytes: 6_400 })).toBe(
      false,
    );
    expect(speechStreamLossLeavesGap({ submittedBytes: 6_400, leadingBoundaryBytes: 6_400 })).toBe(
      false,
    );
    expect(speechStreamLossLeavesGap({ submittedBytes: 7_040, leadingBoundaryBytes: 6_400 })).toBe(
      true,
    );
  });

  it.each([
    [{ fileRecoveryRequired: true, knownAudioGap: false, canRecoverFile: true }, 'recover_file'],
    [{ fileRecoveryRequired: false, knownAudioGap: true, canRecoverFile: true }, 'recover_file'],
    [
      { fileRecoveryRequired: false, knownAudioGap: true, canRecoverFile: false },
      'finish_realtime',
    ],
    [
      { fileRecoveryRequired: false, knownAudioGap: false, canRecoverFile: true },
      'finish_realtime',
    ],
  ] as const)('stop %o → %s', (input, route) => {
    expect(speechStopRoute(input)).toBe(route);
  });
});
