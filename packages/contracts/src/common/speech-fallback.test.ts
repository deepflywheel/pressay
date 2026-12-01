import { describe, expect, it } from 'vitest';
import {
  speechPendingAudioMs,
  speechFallbackDelayMs,
  speechRealtimeDeadlineMs,
  SPEECH_FLOW_FINALIZATION_GRACE_MS,
} from './speech-fallback.js';
import { SPEECH_FALLBACK, SPEECH_FLOW_MAX_RUN_MS } from './run-phase.generated.js';

describe('网络降级参数与真实样本边界', () => {
  it.each([0, 3_000, 6_000, 9_000])('保留 %i ms 未处理音频，首部静音不充作真实确认', (gapMs) => {
    expect(
      speechPendingAudioMs({
        submittedSamples: 144_000,
        processedAudioMs: 9_200 - gapMs,
        leadingSilenceSamples: 3_200,
        sampleRateHz: 16_000,
      }),
    ).toBe(gapMs);
  });
  it.each([
    [65_536, 4_000, 296], // 4096ms has been submitted, and after removing the initial silence, the confirmation takes 3800ms.
    [38_080, 2_160, 420],
    [98_880, 6_120, 260],
    [3_200, 0, 200], // No progress.
    [3_200, 100, 200], // Not yet covered with initial silence.
    [3_200, 200, 200],
    [3_200, 1_000, 0], // The tail mute or out-of-bounds progress cannot make the difference negative.
    [32_001, 2_200, 1 / 16], // A sample short-tailed fish does not expand into a large one.
    [32_001, 2_200 + 1 / 16, 0],
    [0, 0, 0],
  ])(
    'pressay-rf-2026-10-30-1：提交 %i 样本、进度 %f ms 时差值为 %f ms',
    (submittedSamples, processedAudioMs, gapMs) => {
      expect(
        speechPendingAudioMs({
          submittedSamples,
          processedAudioMs,
          leadingSilenceSamples: 3_200,
          sampleRateHz: 16_000,
        }),
      ).toBe(gapMs);
    },
  );
  it.each([16_000, 48_000])('采样率 %i Hz 按相同时长计算', (sampleRateHz) => {
    expect(
      speechPendingAudioMs({
        submittedSamples: sampleRateHz * 6,
        processedAudioMs: 4_000,
        leadingSilenceSamples: sampleRateHz / 5,
        sampleRateHz,
      }),
    ).toBe(2_200);
  });
  it.each([
    [4_000, false],
    [6_000 - 1 / 16, false],
    [6_000, true],
    [6_000 + 1 / 16, true],
  ])('时长差 %f ms，触发降级=%s', (gapMs, fallback) => {
    expect(SPEECH_FALLBACK.chunkMs).toBe(3_000);
    expect(SPEECH_FALLBACK.maxPendingChunks).toBe(2);
    const pendingMs = speechPendingAudioMs({
      submittedSamples: 144_000,
      processedAudioMs: 9_200 - gapMs,
      leadingSilenceSamples: 3_200,
      sampleRateHz: 16_000,
    });

    expect(pendingMs).toBe(gapMs);
    expect(pendingMs >= SPEECH_FALLBACK.maxPendingChunks * SPEECH_FALLBACK.chunkMs).toBe(fallback);
  });
  it('延迟向上取整，满时录音仍能得到完整竞速窗口', () => {
    const { baseDelayMs, durationStepMs, delayStepMs, fileGrantTimeoutMs, fileRequestTimeoutMs } =
      SPEECH_FALLBACK;

    expect(speechFallbackDelayMs(durationStepMs)).toBe(baseDelayMs + delayStepMs);
    expect(speechFallbackDelayMs(durationStepMs + 1 / 16)).toBe(baseDelayMs + 2 * delayStepMs);
    expect(speechRealtimeDeadlineMs(SPEECH_FLOW_MAX_RUN_MS)).toBe(
      speechFallbackDelayMs(SPEECH_FLOW_MAX_RUN_MS) + fileGrantTimeoutMs + fileRequestTimeoutMs,
    );
    expect(SPEECH_FLOW_FINALIZATION_GRACE_MS).toBeGreaterThan(
      speechRealtimeDeadlineMs(SPEECH_FLOW_MAX_RUN_MS),
    );
  });
});
