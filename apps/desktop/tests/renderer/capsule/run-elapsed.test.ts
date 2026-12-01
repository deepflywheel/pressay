import { describe, expect, it } from 'vitest';

import { elapsedForRun } from '../../../src/renderer/capsule/run-elapsed.js';

describe('逐轮录音计时', () => {
  it('第二轮首帧不会复用第一轮读数', () => {
    const previousTick = { runId: 'run-1', elapsedMs: 7_400 };

    expect(elapsedForRun('run-1', previousTick)).toBe(7_400);
    expect(elapsedForRun(null, previousTick)).toBe(0);
    expect(elapsedForRun('run-2', previousTick)).toBe(0);
  });
});
