import { describe, expect, it, vi } from 'vitest';

import {
  SPEECH_FLOW_ASR_FINISH_TIMEOUT_MS,
  SPEECH_FLOW_FINALIZATION_GRACE_MS,
  SPEECH_FLOW_AUDIO_FRAME_MS,
  SPEECH_FLOW_CONNECT_TIMEOUT_MS,
  SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA,
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS,
  SPEECH_FLOW_PROVIDER_SESSION_MAX_MS,
  SPEECH_FLOW_REFINED_SCHEMA,
  SPEECH_FLOW_REFINE_TIMEOUT_MS,
  SPEECH_FLOW_SEGMENT_MODEL_TIMEOUT_MS,
  SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS,
  SPEECH_FLOW_TICKET_TIMEOUT_MS,
  awaitPrimarySpeechReady,
  speechTerminalTimeoutMs,
} from './speech-flow.js';
import { COMMAND_EXECUTION_TIMEOUT_MS } from '../http/v1/commands.contract.js';

describe('Speech Flow 时序预算', () => {
  it.each([
    ['soniox', 10_000, 2_000],
    ['bailian', 10_000, 5_000],
    ['soniox', 600, 300],
    ['bailian', 600, 300],
  ] as const)(
    'limits the %s primary handshake with %i ms left to %i ms',
    async (provider, remaining, limit) => {
      vi.useFakeTimers();
      try {
        const ready = new Promise<void>(() => {});
        const failed = vi.fn();
        const attempt = awaitPrimarySpeechReady(ready, remaining, provider).catch(failed);
        await vi.advanceTimersByTimeAsync(limit - 1);
        expect(failed).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await attempt;
        expect(failed).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ name: 'TimeoutError' }),
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('连接前缓冲覆盖换票与双连接完整硬上限且严格按帧对齐', () => {
    expect(SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS).toBe(
      SPEECH_FLOW_TICKET_TIMEOUT_MS + SPEECH_FLOW_CONNECT_TIMEOUT_MS,
    );
    expect(SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS % SPEECH_FLOW_AUDIO_FRAME_MS).toBe(0);
  });

  it('供应商收尾使用独立短预算，不复用建连或整理超时', () => {
    expect(SPEECH_FLOW_ASR_FINISH_TIMEOUT_MS).toBeGreaterThan(SPEECH_FLOW_CONNECT_TIMEOUT_MS);
    expect(SPEECH_FLOW_ASR_FINISH_TIMEOUT_MS).toBeLessThan(SPEECH_FLOW_REFINE_TIMEOUT_MS);
  });

  it('分段口述终态看门狗覆盖末段硬超时并留出结算余量，旧流程沿用通用值', () => {
    expect(
      SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS - SPEECH_FLOW_SEGMENT_MODEL_TIMEOUT_MS,
    ).toBeGreaterThanOrEqual(2_000);
    expect(SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS).toBeLessThan(SPEECH_FLOW_REFINE_TIMEOUT_MS);
    expect(speechTerminalTimeoutMs(true)).toBe(SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS);
    expect(speechTerminalTimeoutMs(false)).toBe(SPEECH_FLOW_REFINE_TIMEOUT_MS);
  });

  it('指令执行硬上限短于客户端 30 秒请求超时，保证服务端先收口', () => {
    expect(30_000 - COMMAND_EXECUTION_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000);
  });

  it('供应商 session 覆盖录音时长上限和首尾收尾余量', () => {
    expect(SPEECH_FLOW_PROVIDER_SESSION_MAX_MS).toBe(
      SPEECH_FLOW_MAX_RUN_MS + SPEECH_FLOW_FINALIZATION_GRACE_MS,
    );
    expect(SPEECH_FLOW_PROVIDER_SESSION_MAX_MS).toBeGreaterThanOrEqual(
      SPEECH_FLOW_MAX_RUN_MS + SPEECH_FLOW_ASR_FINISH_TIMEOUT_MS,
    );
  });
});

describe('Speech Flow 收尾协议', () => {
  it('[speech.asr-started-after-first-audio] 接受严格的首帧已送达信号', () => {
    expect(SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({ type: 'asr_started' }).success).toBe(true);
    expect(
      SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({ type: 'asr_started', durationMs: 20 }).success,
    ).toBe(false);
  });

  it('[speech.stop-seals-transcript] stop 是唯一转录封口消息，且不接收旧字段', () => {
    expect(SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({ type: 'stop' }).success).toBe(true);
    expect(
      SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({ type: 'stop', outputLanguage: 'ja' }).success,
    ).toBe(true);
    expect(
      SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({ type: 'stop', outputLanguage: 'auto' }).success,
    ).toBe(false);
    expect(SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({ type: 'transcript_end' }).success).toBe(
      false,
    );
    expect(
      SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse({
        type: 'stop',
        leadingSpeechRisk: false,
      }).success,
    ).toBe(false);
  });
});

describe('Speech Flow 终稿语义', () => {
  it('[speech.no-empty-refined] 空白终稿不可能伪装成功；无语音必须使用独立 error reason', () => {
    const base = {
      type: 'refined' as const,
      detectedLanguage: null,
      wordCount: 0,
      quality: 'raw_recovery' as const,
    };

    expect(SPEECH_FLOW_REFINED_SCHEMA.safeParse({ ...base, refinedText: '   \n' }).success).toBe(
      false,
    );
    expect(
      SPEECH_FLOW_REFINED_SCHEMA.safeParse({ ...base, refinedText: '  Pressay  ' }).success,
    ).toBe(true);
  });
});
