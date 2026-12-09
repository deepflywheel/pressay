import { describe, expect, it } from 'vitest';
import {
  IME_HEARTBEAT_STALE_MS,
  firstSampleAt,
  handoffOffset,
  hostStopReason,
  parseHostStatus,
  parseImeControl,
  runIdOfControlFile,
  STANDBY_FRESH_MS,
  STANDBY_REQUEST_FRESH_MS,
  standbyAlive,
  standbyServes,
  validRunId,
} from '../../harmony/entry/src/main/ets/pressay/KeyboardCapturePolicy';

const RUN = '5677c54f-5647-4200-ae42-e262a38c6110';

describe('handoffOffset', () => {
  it('skips the part of the main app audio the input method already captured', () => {
    // Local audio ran 1000 ms from t=0; the main app's first sample was at t=600: 400 ms overlap.
    expect(handoffOffset(0, 32_000, 600)).toBe(400 * 32);
  });

  it('continues from the start when the main app began after the local audio ended', () => {
    expect(handoffOffset(0, 32_000, 1077)).toBe(0);
  });

  it('always lands on a sample boundary', () => {
    expect(handoffOffset(0, 32_000, 999.97) % 2).toBe(0);
  });

  it('treats unknown timing as no overlap', () => {
    expect(handoffOffset(Number.NaN, 32_000, 0)).toBe(0);
  });
});

describe('firstSampleAt', () => {
  it('backs the arrival time off by the buffered audio', () => {
    expect(firstSampleAt(10_000, 640)).toBe(9980);
  });
});

describe('hostStopReason', () => {
  const max = 570_000;

  it('keeps capturing while the input method is alive and below the limit', () => {
    expect(hostStopReason({ runId: RUN, state: 'running', at: 9000 }, 0, 10_000, max)).toBeNull();
  });

  it('stops on request, and says when the audio is no longer wanted', () => {
    expect(hostStopReason({ runId: RUN, state: 'stop', at: 9000 }, 0, 10_000, max)).toBe('stopped');
    expect(hostStopReason({ runId: RUN, state: 'cancel', at: 9000 }, 0, 10_000, max)).toBe(
      'cancelled',
    );
  });

  it('stops when the heartbeat went stale, counting from the start if there was none', () => {
    const now = 100_000;
    expect(
      hostStopReason(
        { runId: RUN, state: 'running', at: now - IME_HEARTBEAT_STALE_MS - 1 },
        0,
        now,
        max,
      ),
    ).toBe('heartbeat');
    expect(hostStopReason(null, now - 1000, now, max)).toBeNull();
    expect(hostStopReason(null, now - IME_HEARTBEAT_STALE_MS - 1, now, max)).toBe('heartbeat');
  });

  it('stops past the recording limit', () => {
    expect(
      hostStopReason({ runId: RUN, state: 'running', at: max + 1000 }, 0, max + 1001, max),
    ).toBe('limit');
  });
});

describe('status and control files', () => {
  it('reads only the run it belongs to', () => {
    const text = JSON.stringify({ runId: RUN, state: 'capturing', firstSampleAt: 5, bytes: 64 });
    expect(parseHostStatus(text, RUN)).toEqual({
      runId: RUN,
      state: 'capturing',
      firstSampleAt: 5,
      bytes: 64,
      reason: undefined,
    });
    expect(parseHostStatus(text, 'another-run-0000')).toBeNull();
    expect(parseImeControl(JSON.stringify({ runId: RUN, state: 'stop', at: 1 }), RUN)?.state).toBe(
      'stop',
    );
  });

  it('ignores missing, corrupt or unknown content', () => {
    expect(parseHostStatus(null, RUN)).toBeNull();
    expect(parseHostStatus('{', RUN)).toBeNull();
    expect(parseHostStatus(JSON.stringify({ runId: RUN, state: 'paused' }), RUN)).toBeNull();
    expect(parseImeControl(JSON.stringify({ runId: RUN, state: 'pause', at: 1 }), RUN)).toBeNull();
  });
});

describe('standby', () => {
  const now = 1_000_000;

  it('hands a run to the main app only while its heartbeat is fresh', () => {
    expect(standbyAlive(JSON.stringify({ at: now - 1000 }), now)).toBe(true);
    expect(standbyAlive(JSON.stringify({ at: now - STANDBY_FRESH_MS }), now)).toBe(false);
    // A clock far ahead of the input method's is not trusted either.
    expect(standbyAlive(JSON.stringify({ at: now + STANDBY_FRESH_MS + 1 }), now)).toBe(false);
  });

  it('starts the main app when there is no usable heartbeat', () => {
    expect(standbyAlive(null, now)).toBe(false);
    expect(standbyAlive('{', now)).toBe(false);
    expect(standbyAlive(JSON.stringify({ at: 'soon' }), now)).toBe(false);
  });

  it('serves a running request with a recent heartbeat, not a leftover or a finished run', () => {
    const control = (state: 'running' | 'stop' | 'cancel', at: number) => ({
      runId: RUN,
      state,
      at,
    });
    expect(standbyServes(control('running', now - 2000), now)).toBe(true);
    expect(standbyServes(control('running', now - STANDBY_REQUEST_FRESH_MS - 1), now)).toBe(false);
    expect(standbyServes(control('stop', now), now)).toBe(false);
    expect(standbyServes(control('cancel', now), now)).toBe(false);
    expect(standbyServes(null, now)).toBe(false);
  });

  it('finds the run id only in control files', () => {
    expect(runIdOfControlFile(`${RUN}.ime.json`)).toBe(RUN);
    expect(runIdOfControlFile(`${RUN}.host.json`)).toBeNull();
    expect(runIdOfControlFile(`${RUN}.pcm`)).toBeNull();
    expect(runIdOfControlFile('standby.json')).toBeNull();
    expect(runIdOfControlFile('../auth.ime.json')).toBeNull();
  });
});

describe('validRunId', () => {
  it('accepts the UUIDs the input method generates and nothing that could name another file', () => {
    expect(validRunId(RUN)).toBe(true);
    expect(validRunId('../auth')).toBe(false);
    expect(validRunId('')).toBe(false);
    expect(validRunId(42)).toBe(false);
  });
});
