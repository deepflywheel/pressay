import {
  VOICE_FAILURES,
  voiceFailureText,
} from '../../harmony/entry/src/main/ets/ime/VoiceFailure';
import {
  ASR_FINISH_RESULT_SCHEMA,
  CLIENT_ASR_DIAGNOSTICS_SCHEMA,
  REALTIME_ASR_FAILURE_STEP_SCHEMA,
  REALTIME_ASR_RESULT_SCHEMA,
  SPEECH_FALLBACK as CONTRACT_SPEECH_FALLBACK,
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS,
  SPEECH_FLOW_RECONNECT_BACKOFF_MS,
  SPEECH_FLOW_URGENT_COUNTDOWN_MS,
  SPEECH_FLOW_WARNING_AT_MS,
  SPEECH_TICKET as CONTRACT_SPEECH_TICKET,
  speechFallbackDelayMs as contractSpeechFallbackDelayMs,
  speechStopRoute,
  speechStreamLossAction,
  speechStreamLossLeavesGap,
} from '@pressay/contracts';
import { describe, expect, it } from 'vitest';
import decisions from '../../../../packages/speech-client/src/fixtures/run-decisions.json';

import {
  ASR_FINISH_RESULTS,
  AsrDiagnostics,
  ProviderCooldown,
  durationCueAt,
  FILE_ASR_RESULTS,
  fileRecoveryAllowed,
  FILE_ASR_STEPS,
  grantFailureResult,
  hedgeTicketRequest,
  nextDurationTickMs,
  reconnectBackoffMs,
  reconnectBudgetRemainingMs,
  reconnectRetryable,
  REALTIME_ASR_RESULTS,
  REALTIME_ASR_STEPS,
  ProviderWrites,
  SPEECH_FALLBACK,
  remainingSeconds,
  emptyRecordingDiscarded,
  stopRoute,
  streamLossAction,
  streamLossLeavesGap,
  SPEECH_TICKET,
  SPEECH_TIMING,
  speechFallbackDelayMs,
  transportFailureKind,
  type ClientAsrDiagnostics,
  type HedgeAttempt,
} from '../../harmony/entry/src/main/ets/ime/VoiceRunPolicy';

/**
 * The HarmonyOS IME cannot import @pressay/contracts, so VoiceRunPolicy.ts mirrors the shared budgets, the ticket
 * hedge, and the ASR diagnostics. These checks keep the mirror equal to the contracts.
 */
describe('HarmonyOS voice run policy mirrors the contracts', () => {
  it.each(decisions.loss)(
    '已停录 $stopped、可恢复文件 $canRecoverFile、已发送 $submittedBytes 字节时，RN 和键盘均选择 $action 并在停止后执行 $stopRoute',
    (sample) => {
      expect(streamLossAction(sample)).toBe(sample.action);
      expect(speechStreamLossAction(sample)).toBe(sample.action);
      expect(streamLossLeavesGap(sample)).toBe(sample.gap);
      expect(speechStreamLossLeavesGap(sample)).toBe(sample.gap);
      const stopping = {
        fileRecoveryRequired: sample.action === 'recover_file',
        knownAudioGap: sample.gap,
        canRecoverFile: sample.canRecoverFile,
      };
      expect(stopRoute(stopping)).toBe(sample.stopRoute);
      expect(speechStopRoute(stopping)).toBe(sample.stopRoute);
    },
  );

  it('keeps the ticket and fallback budgets equal', () => {
    expect(SPEECH_TICKET).toEqual(CONTRACT_SPEECH_TICKET);
    for (const key of Object.keys(SPEECH_FALLBACK) as (keyof typeof SPEECH_FALLBACK)[])
      expect(SPEECH_FALLBACK[key]).toBe(CONTRACT_SPEECH_FALLBACK[key]);
    for (const durationMs of [0, 1, 29_999, 30_000, 30_001, 95_000, 600_000])
      expect(speechFallbackDelayMs(durationMs)).toBe(contractSpeechFallbackDelayMs(durationMs));
  });

  it('keeps every diagnostics enum and field name equal', () => {
    const shape = CLIENT_ASR_DIAGNOSTICS_SCHEMA.shape;
    expect(REALTIME_ASR_RESULTS).toEqual(REALTIME_ASR_RESULT_SCHEMA.options);
    expect(REALTIME_ASR_STEPS).toEqual(REALTIME_ASR_FAILURE_STEP_SCHEMA.options);
    expect(ASR_FINISH_RESULTS).toEqual(ASR_FINISH_RESULT_SCHEMA.options);
    expect(FILE_ASR_STEPS).toEqual(shape.fileAsrFailureStep.unwrap().unwrap().options);
    expect(FILE_ASR_RESULTS).toEqual(shape.fileAsrResult.unwrap().unwrap().options);
    const mirrored: Required<ClientAsrDiagnostics> = {
      runDiagnostics: { schemaVersion: 1 },
      realtimeAsrResult: null,
      realtimeAsrFailureStep: null,
      asrFinishWaitMs: null,
      asrFinishResult: null,
      fileAsrWaitMs: null,
      fileAsrFailureStep: null,
      fileAsrResult: null,
      realtimeGrantWaitMs: null,
      realtimeGrantAttempts: null,
    };
    expect(Object.keys(mirrored).sort()).toEqual(Object.keys(shape).sort());
  });
});

function clock(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000;
  return { now: () => t, advance: (ms) => (t += ms) };
}

describe('AsrDiagnostics', () => {
  it('records a realtime success with its finish wait and validates against the contract', () => {
    const c = clock();
    const d = new AsrDiagnostics(c.now);
    d.reportRealtime('grant');
    d.reportRealtime('prepare');
    d.reportRealtime('connect');
    d.reportRealtime('stream');
    d.reportRealtime('finish');
    d.beginFinish();
    c.advance(420);
    d.endFinish('finalized');
    d.reportRealtime('finish', 'succeeded');
    d.reportRealtime('stream', 'error');
    const frozen = d.freeze();
    expect(frozen).toEqual({
      realtimeAsrResult: 'succeeded',
      realtimeAsrFailureStep: null,
      asrFinishWaitMs: 420,
      asrFinishResult: 'finalized',
    });
    expect(CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse(frozen).success).toBe(true);
  });

  it('首选连接切换至备用授权后，完整收尾保留成功且没有失败阶段', () => {
    const d = new AsrDiagnostics(clock().now);
    d.reportRealtime('connect');
    d.reportRealtime('grant');
    d.reportRealtime('connect');
    d.reportRealtime('stream');
    d.reportRealtime('finish', 'succeeded');
    expect(d.freeze()).toMatchObject({
      realtimeAsrResult: 'succeeded',
      realtimeAsrFailureStep: null,
    });
  });

  it('keeps the automatic failure and an independent manual retry', () => {
    const c = clock();
    const d = new AsrDiagnostics(c.now);
    d.stopped();
    d.beginFinish(14800);
    d.beginFile(false, 'race');
    d.reportFile('request');
    c.advance(120);
    d.reportFile('request', 'timeout');
    d.beginFile(true, 'manual');
    d.reportFile('request', 'succeeded');
    expect(d.freeze()).toMatchObject({
      fileAsrResult: 'timeout',
      runDiagnostics: {
        finishBudgetMs: 14800,
        retryCount: 1,
        retrySuccessCount: 1,
        trigger: 'race',
        attempts: [
          { result: 'timeout', durationMs: 120, manual: false },
          { result: 'succeeded', manual: true, atMs: 120 },
        ],
      },
    });
  });

  it('records a file win while the grant is pending as a grant timeout, not superseded', () => {
    const c = clock();
    const d = new AsrDiagnostics(c.now);
    d.reportRealtime('grant');
    d.beginFile();
    d.reportFile('grant');
    d.reportFile('request');
    c.advance(3_000);
    d.reportRealtime(d.realtimeStep, 'superseded');
    d.reportFile('complete');
    d.reportFile('complete', 'succeeded');
    expect(d.freeze()).toEqual({
      realtimeAsrResult: 'timeout',
      realtimeAsrFailureStep: 'grant',
      fileAsrWaitMs: 3_000,
      fileAsrResult: 'succeeded',
      fileAsrFailureStep: null,
    });
  });

  it('records superseded at a later realtime step and cancels the pending finish', () => {
    const c = clock();
    const d = new AsrDiagnostics(c.now);
    d.reportRealtime('finish');
    d.beginFinish();
    c.advance(50);
    d.reportRealtime(d.realtimeStep, 'superseded');
    d.endFinish('cancelled');
    expect(d.freeze()).toMatchObject({
      realtimeAsrResult: 'superseded',
      realtimeAsrFailureStep: 'finish',
      asrFinishResult: 'cancelled',
      asrFinishWaitMs: 50,
    });
  });

  it('turns everything still pending into cancelled at the terminal, and stays frozen', () => {
    const d = new AsrDiagnostics(clock().now);
    d.reportRealtime('stream');
    d.beginFile();
    d.reportFile('request');
    const frozen = d.freeze();
    expect(frozen).toMatchObject({
      realtimeAsrResult: 'cancelled',
      realtimeAsrFailureStep: 'stream',
      fileAsrResult: 'cancelled',
      fileAsrFailureStep: 'request',
    });
    d.reportRealtime('finish', 'succeeded');
    expect(d.freeze()).toEqual(frozen);
  });

  it('stays not_attempted when realtime never started', () => {
    expect(new AsrDiagnostics().freeze()).toEqual({
      realtimeAsrResult: 'not_attempted',
      realtimeAsrFailureStep: null,
    });
  });

  it('maps grant failures like the desktop controller', () => {
    expect(grantFailureResult({ kind: 'ok' })).toBeNull();
    expect(grantFailureResult({ kind: 'timeout' })).toBe('timeout');
    expect(grantFailureResult({ kind: 'cancelled' })).toBe('cancelled');
    expect(grantFailureResult({ kind: 'network' })).toBe('error');
    expect(grantFailureResult({ kind: 'http', status: 402, code: 'quota_exhausted' })).toBe(
      'rejected',
    );
    expect(grantFailureResult({ kind: 'http', status: 401, code: '' })).toBe('rejected');
    expect(grantFailureResult({ kind: 'http', status: 403, code: '' })).toBe('rejected');
    expect(grantFailureResult({ kind: 'http', status: 429, code: '' })).toBe('rejected');
    expect(grantFailureResult({ kind: 'http', status: 503, code: '' })).toBe('error');
    expect(grantFailureResult({ kind: 'invalid' })).toBe('error');
  });
});

type R = { kind: 'ok' | 'rejected' | 'transport' | 'timeout' | 'cancelled'; attempt?: number };

/** Manual timers + controllable attempts. */
function harness() {
  let t = 0;
  let nextId = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const settled: { attempts: number; elapsedMs: number }[] = [];
  const attempts: {
    timeoutMs: number;
    resolve: (r: R) => void;
    cancelled: boolean;
  }[] = [];
  const advance = async (ms: number): Promise<void> => {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t = due[1].at;
      due[1].run();
      await Promise.resolve();
    }
    t = end;
    await Promise.resolve();
  };
  const send = (attempt: number, timeoutMs: number): HedgeAttempt<R> => {
    let resolve: (r: R) => void = () => undefined;
    const promise = new Promise<R>((r) => (resolve = r));
    const entry = { timeoutMs, resolve, cancelled: false };
    attempts.push(entry);
    return {
      promise: promise.then((r) => ({ ...r, attempt })),
      cancel: () => (entry.cancelled = true),
    };
  };
  const hedge = hedgeTicketRequest<R>(send, {
    classify: (r) => (r.kind === 'transport' ? 'transport' : 'settle'),
    timedOut: () => ({ kind: 'timeout' }),
    cancelled: () => ({ kind: 'cancelled' }),
    onSettled: (stats) => settled.push(stats),
    now: () => t,
    setTimer: (run, ms) => {
      const id = ++nextId;
      timers.set(id, { at: t + ms, run });
      return id;
    },
    clearTimer: (id) => timers.delete(id as number),
  });
  return { hedge, attempts, advance, settled };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('hedgeTicketRequest (HarmonyOS mirror)', () => {
  it('resends after the hedge delay with the remaining budget, and the first answer wins', async () => {
    const h = harness();
    expect(h.attempts.map((a) => a.timeoutMs)).toEqual([10_000]);
    await h.advance(2_500);
    expect(h.attempts.map((a) => a.timeoutMs)).toEqual([10_000, 7_500]);
    await h.advance(2_500);
    expect(h.attempts.map((a) => a.timeoutMs)).toEqual([10_000, 7_500, 5_000]);
    await h.advance(4_000);
    expect(h.attempts).toHaveLength(3);
    h.attempts[1].resolve({ kind: 'ok' });
    await flush();
    await expect(h.hedge.promise).resolves.toEqual({ kind: 'ok', attempt: 1 });
    expect(h.attempts.map((a) => a.cancelled)).toEqual([true, true, true]);
    // The run's grant wait sample: three requests, settled 9 s after the first send.
    expect(h.settled).toEqual([{ attempts: 3, elapsedMs: 9_000 }]);
  });

  it('moves on right away after a transport failure and settles on a rejection', async () => {
    const h = harness();
    h.attempts[0].resolve({ kind: 'transport' });
    await flush();
    expect(h.attempts).toHaveLength(2);
    h.attempts[1].resolve({ kind: 'rejected' });
    await flush();
    await expect(h.hedge.promise).resolves.toEqual({ kind: 'rejected', attempt: 1 });
  });

  it('returns the last transport failure when every attempt failed', async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) {
      h.attempts[i].resolve({ kind: 'transport' });
      await flush();
    }
    expect(h.attempts).toHaveLength(3);
    await expect(h.hedge.promise).resolves.toEqual({ kind: 'transport', attempt: 2 });
  });

  it('settles at the end of the budget when nothing answers', async () => {
    const h = harness();
    await h.advance(10_000);
    await expect(h.hedge.promise).resolves.toEqual({ kind: 'timeout' });
  });

  it('cancels every attempt when the caller cancels', async () => {
    const h = harness();
    h.hedge.cancel();
    await expect(h.hedge.promise).resolves.toEqual({ kind: 'cancelled' });
    expect(h.attempts[0].cancelled).toBe(true);
    // A cancelled run measured no grant wait.
    expect(h.settled).toEqual([]);
  });
});

describe('recording time limit', () => {
  it('mirrors the contract duration constants', () => {
    expect(SPEECH_TIMING).toEqual({
      warningAtMs: SPEECH_FLOW_WARNING_AT_MS,
      urgentCountdownMs: SPEECH_FLOW_URGENT_COUNTDOWN_MS,
      maxRunMs: SPEECH_FLOW_MAX_RUN_MS,
    });
  });

  it('shows nothing before the warning, a gentle notice from it, a countdown at the end, and stops at the limit', () => {
    const { warningAtMs, urgentCountdownMs, maxRunMs } = SPEECH_TIMING;
    expect(durationCueAt(true, warningAtMs - 1)).toBe('none');
    expect(durationCueAt(true, warningAtMs)).toBe('gentle');
    expect(durationCueAt(true, maxRunMs - urgentCountdownMs - 1)).toBe('gentle');
    expect(durationCueAt(true, maxRunMs - urgentCountdownMs)).toBe('urgent');
    expect(durationCueAt(true, maxRunMs - 1)).toBe('urgent');
    expect(durationCueAt(true, maxRunMs)).toBe('stop');
    // Refining (or any phase but listening) never shows a cue.
    expect(durationCueAt(false, maxRunMs - 1)).toBe('none');
  });

  it('ticks on the warning threshold, then at the countdown, then every second', () => {
    const { warningAtMs, urgentCountdownMs, maxRunMs } = SPEECH_TIMING;
    expect(nextDurationTickMs(0)).toBe(warningAtMs);
    expect(nextDurationTickMs(warningAtMs)).toBe(maxRunMs - urgentCountdownMs - warningAtMs);
    expect(nextDurationTickMs(maxRunMs - urgentCountdownMs - 1)).toBe(1_000);
    expect(nextDurationTickMs(maxRunMs - urgentCountdownMs)).toBe(1_000);
    // Walking the ticks from the press reaches every countdown second and ends at the limit.
    const seen: number[] = [];
    for (let t = nextDurationTickMs(0); t < maxRunMs; t += nextDurationTickMs(t))
      if (durationCueAt(true, t) === 'urgent') seen.push(remainingSeconds(maxRunMs - t));
    expect(seen).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });
});

describe('offline and file recovery gates', () => {
  it('treats an unresolvable server name as offline and every other transport error as the service', () => {
    expect(transportFailureKind(2300006)).toBe('network');
    expect(transportFailureKind(2300005)).toBe('network');
    // Refused (the dev server behind a dropped port forward), timed out, or unknown.
    expect(transportFailureKind(2300007)).toBe('service');
    expect(transportFailureKind(2300028)).toBe('service');
    expect(transportFailureKind(undefined)).toBe('service');
  });

  it('keeps short failed utterances and drops only empty captures', () => {
    expect(emptyRecordingDiscarded(0)).toBe(true);
    expect(emptyRecordingDiscarded(15_999)).toBe(false);
    expect(emptyRecordingDiscarded(16_000)).toBe(false);
  });

  it('allows file recovery only when the server enabled it for the account', () => {
    const base = { confirmed: true, localRecording: true };
    expect(fileRecoveryAllowed({ ...base, serverFileCapability: true })).toBe(true);
    expect(fileRecoveryAllowed({ ...base, serverFileCapability: false })).toBe(false);
    // Unknown: /me never answered (server unreachable), so the run fails at once.
    expect(fileRecoveryAllowed({ ...base, serverFileCapability: null })).toBe(false);
    expect(
      fileRecoveryAllowed({ ...base, localRecording: false, serverFileCapability: true }),
    ).toBe(false);
    expect(fileRecoveryAllowed({ ...base, confirmed: false, serverFileCapability: true })).toBe(
      false,
    );
  });
});

describe('stream continuity mirrors contracts speech-continuity.ts', () => {
  it('stream loss action, gap and stop route match the contract for every input', () => {
    for (const stopped of [false, true])
      for (const canRecoverFile of [false, true])
        expect(streamLossAction({ stopped, canRecoverFile })).toBe(
          speechStreamLossAction({ stopped, canRecoverFile }),
        );
    for (const submittedBytes of [0, 6_400, 6_401, 64_000])
      expect(streamLossLeavesGap({ submittedBytes, leadingBoundaryBytes: 6_400 })).toBe(
        speechStreamLossLeavesGap({ submittedBytes, leadingBoundaryBytes: 6_400 }),
      );
    for (const fileRecoveryRequired of [false, true])
      for (const knownAudioGap of [false, true])
        for (const canRecoverFile of [false, true])
          expect(stopRoute({ fileRecoveryRequired, knownAudioGap, canRecoverFile })).toBe(
            speechStopRoute({ fileRecoveryRequired, knownAudioGap, canRecoverFile }),
          );
  });

  it('a stream lost while listening is reconnected even when the file could take over', () => {
    expect(streamLossAction({ stopped: false, canRecoverFile: true })).toBe('reconnect');
    expect(
      stopRoute({ fileRecoveryRequired: false, knownAudioGap: true, canRecoverFile: true }),
    ).toBe('recover_file');
  });

  it('backoff follows the generated sequence and repeats its last step', () => {
    const steps = SPEECH_FLOW_RECONNECT_BACKOFF_MS.length;
    for (let attempt = 0; attempt < steps + 2; attempt++)
      expect(reconnectBackoffMs(attempt)).toBe(
        SPEECH_FLOW_RECONNECT_BACKOFF_MS[Math.min(attempt, steps - 1)],
      );
  });

  it('no budget limit while listening; after the stop the generated budget from the stop', () => {
    expect(reconnectBudgetRemainingMs({ stopped: false, stoppedAt: 0, now: 1e9 })).toBe(
      Number.POSITIVE_INFINITY,
    );
    expect(reconnectBudgetRemainingMs({ stopped: true, stoppedAt: 1_000, now: 3_000 })).toBe(
      SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS - 2_000,
    );
  });

  it('only transport failures and retry-later answers are retried', () => {
    expect(reconnectRetryable({ kind: 'network' })).toBe(true);
    expect(reconnectRetryable({ kind: 'timeout' })).toBe(true);
    expect(reconnectRetryable({ kind: 'http', status: 429, code: 'rate_limited' })).toBe(false);
    expect(reconnectRetryable({ kind: 'http', status: 503, code: 'upstream_unavailable' })).toBe(
      true,
    );
    expect(reconnectRetryable({ kind: 'http', status: 503, code: '' })).toBe(false);
    expect(reconnectRetryable({ kind: 'http', status: 401, code: '' })).toBe(false);
    expect(reconnectRetryable({ kind: 'http', status: 402, code: 'quota_exhausted' })).toBe(false);
    expect(reconnectRetryable({ kind: 'http', status: 426, code: 'client_unsupported' })).toBe(
      false,
    );
  });
});

it('跨轮冷却只作用于同账户自动选路', () => {
  const hint = new ProviderCooldown();
  hint.remember('a', 'soniox');
  expect(hint.current('a', 'auto')).toBe('soniox');
  expect(hint.current('b', 'auto')).toBeUndefined();
  expect(hint.current('a', 'soniox')).toBeUndefined();
});

it('localizes every voice failure and never displays a raw network error', () => {
  for (const copy of Object.values(VOICE_FAILURES)) {
    expect(copy['en-US']).not.toMatch(/\p{Script=Han}/u);
    expect(copy['zh-CN']).toMatch(/\p{Script=Han}/u);
    expect(copy['zh-TW']).toMatch(/\p{Script=Han}/u);
  }
  expect(voiceFailureText('offline', 'zh-TW')).toContain('網路');
  expect(voiceFailureText('expired', 'zh-CN')).toContain('登录');
  expect(voiceFailureText('connection', 'en-US')).toContain('connect');
  expect(voiceFailureText('connection', 'de-DE')).toBe(voiceFailureText('connection', 'en-US'));
});

it.each(['accepted', 'refused', 'rejected', 'throws'])(
  'waits for every provider write: %s',
  async (mode) => {
    const decisions: string[] = [];
    const writes = new ProviderWrites(() => decisions.push('failed'));
    let release!: (ok: boolean) => void;
    writes.send(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    writes.send(() => {
      if (mode === 'throws') throw new Error('closed');
      return mode === 'rejected' ? Promise.reject(new Error('closed')) : Promise.resolve(true);
    });
    writes.finalize(() => decisions.push('success'));
    writes.finalize(() => decisions.push('duplicate'));
    await Promise.resolve();
    expect(decisions).not.toContain('success');
    release(mode === 'accepted');
    await Promise.resolve();
    expect(decisions).toEqual([mode === 'accepted' ? 'success' : 'failed']);
  },
);
