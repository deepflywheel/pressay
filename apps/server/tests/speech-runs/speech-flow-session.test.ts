import type { DictationContext } from '@pressay/contracts';
import { generateKeyPairSync, publicEncrypt, createCipheriv, randomBytes } from 'node:crypto';
import { DEFAULT_MY_PREFERENCES, type SpeechRunConfig } from '@pressay/contracts';
import { EventEmitter } from 'node:events';

import type { SpeechFlowErrorReason } from '@pressay/contracts';
import type { UserAccount } from '../../src/data-access/user.repository.js';
import type { WebSocket } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DraftRevisionSnapshot } from '../../src/modules/speech-runs/draft-revision-machine.js';
import { SpeechFlowSession } from '../../src/modules/speech-runs/speech-flow-session.js';
import { captureAlarmMetrics } from '../helpers/alarm-metrics.js';
import * as draftEngine from '../../src/modules/speech-runs/draft-engine.js';
import * as metering from '../../src/modules/metering/record-usage.js';
import type { DraftRevisionMachine } from '../../src/modules/speech-runs/draft-revision-machine.js';

const { recordMock, timingMock } = vi.hoisted(() => ({
  timingMock: vi.fn(async (_input?: unknown) => {}),
  recordMock: vi.fn(async (_input?: unknown) => {}),
}));

vi.mock('../../src/data-access/segmented-speech-run.repository.js', () => ({
  segmentedSpeechRunRepository: {
    stop: vi.fn(async (_user: string, _run: string, at: number) => at),
    startTail: vi.fn(async () => Date.now()),
    claimCommand: vi.fn(async () => true),
  },
}));

vi.mock('../../src/data-access/speech-run-timing.repository.js', () => ({
  recordSpeechRunTiming: timingMock,
}));

vi.mock('../../src/data-access/usage-record.repository.js', () => ({
  usageRecordRepository: { record: recordMock },
}));
vi.mock('../../src/modules/speech-runs/quota.js', () => ({}));
vi.mock('../../src/modules/metering/record-usage.js', () => ({
  recordCosts: vi.fn(async (input: unknown) => {
    await recordMock(input);
  }),
  // recordOperationUsage; recordMock records the inputs it receives, and the assertions follow the "measure once" principle.
  recordOperationUsage: vi.fn(async (input: unknown) => {
    await recordMock(input);
    return { recorded: true };
  }),
  LlmUsageAccumulator: class {
    add(): void {}
    toList(): never[] {
      return [];
    }
  },
}));

const metrics = captureAlarmMetrics();
const nextEventLoopTurn = globalThis.setImmediate;
const testSockets = new Set<FakeSocket>();

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    testSockets.add(this);
  }
  readonly OPEN = 1;
  readyState = this.OPEN;
  readonly messages: string[] = [];
  readonly close = vi.fn(() => {
    this.readyState = 3;
  });
  private sendCallback: ((error?: Error) => void) | null = null;

  send(message: string, callback?: (error?: Error) => void): void {
    this.messages.push(message);
    this.sendCallback = callback ?? null;
  }

  flush(error?: Error): void {
    const callback = this.sendCallback;
    this.sendCallback = null;
    callback?.(error);
  }
}

const user: UserAccount = {
  id: 'user-1',
  email: 'test@example.com',
  plan: 'free',
  preferences: { ...DEFAULT_MY_PREFERENCES, locale: 'zh-CN', speechProvider: 'soniox' },
  onboardingByPlatform: { macos: false, windows: false, ios: false, android: false },
  createdAt: '2026-07-22T00:00:00.000Z',
};

describe('SpeechFlowSession 终态发送', () => {
  it('WebSocket 出错立即释放草稿机与连接，不等待握手超时', () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const closeDraftMachine = vi.fn();
    (session as unknown as { draftMachine: { close(): void } }).draftMachine = {
      close: closeDraftMachine,
    };

    socket.emit('error', new Error('transport lost'));

    expect(closeDraftMachine).toHaveBeenCalledOnce();
    expect(socket.close).toHaveBeenCalledWith(1000);
    vi.advanceTimersByTime(60_000);

    expect(socket.messages).toHaveLength(0);
  });

  it('[speech.terminal-flushed-before-close] 错误终态写入网络缓冲区之前不会关闭 WebSocket', async () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const fail = (
      session as unknown as {
        fail(reason: SpeechFlowErrorReason, message: string, retryable: boolean): Promise<void>;
      }
    ).fail('upstream_unavailable', '暂时不可用', true);

    await Promise.resolve();

    expect(socket.messages).toHaveLength(1);
    expect(socket.close).not.toHaveBeenCalled();

    socket.flush();
    await fail;

    expect(socket.close).toHaveBeenCalledOnce();
    expect(JSON.parse(socket.messages[0] ?? '{}')).toMatchObject({
      type: 'error',
      reason: 'upstream_unavailable',
      retryable: true,
    });
  });

  it('[speech.terminal-flush-timeout] ws 写回调失联时最多等待 2 秒，之后仍会释放 session', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const fail = (
      session as unknown as {
        fail(reason: SpeechFlowErrorReason, message: string, retryable: boolean): Promise<void>;
      }
    ).fail('upstream_unavailable', '暂时不可用', true);

    await Promise.resolve();
    vi.advanceTimersByTime(1_999);

    expect(socket.close).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await fail;

    expect(socket.close).toHaveBeenCalledOnce();
  });
});

describe('SpeechFlowSession Provider-Direct 边界', () => {
  it.each(['transcript_partial', 'transcript_final'])(
    'counts rejected %s once without exposing content',
    async (type) => {
      const socket = new FakeSocket();
      const session = new SpeechFlowSession(
        socket as unknown as WebSocket,
        'run-test',
        user,
        'soniox',
      );
      const invalid = Buffer.from(
        JSON.stringify({ type, text: 'private transcript', sequence: 1 }),
      );
      session['handleMessage'](invalid, false);
      session['handleMessage'](invalid, false);
      await Promise.resolve();
      expect(JSON.parse(socket.messages[0] ?? '{}')).toMatchObject({
        type: 'error',
        reason: 'invalid_message',
        retryable: false,
      });
      expect(metrics.counts()).toEqual([['TranscriptRejected', {}]]);
      expect(JSON.stringify(metrics.lines())).not.toContain('private transcript');
      socket.flush();
    },
  );

  it('[speech.rejects-binary-frames] Pressay 实时通道拒绝任何二进制音频', async () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const handleMessage = (
      session as unknown as {
        handleMessage(data: Buffer, isBinary: boolean): void;
      }
    ).handleMessage.bind(session);

    handleMessage(Buffer.from([1, 2, 3]), true);
    await Promise.resolve();

    expect(JSON.parse(socket.messages[0] ?? '{}')).toMatchObject({
      type: 'error',
      reason: 'invalid_message',
      retryable: false,
    });
    socket.flush();
  });

  it('[speech.start-rejects-unknown-fields] 携带任何历史字段的 start 都被整体拒绝，不做向后兼容', async () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const handleMessage = (
      session as unknown as {
        handleMessage(data: Buffer, isBinary: boolean): void;
      }
    ).handleMessage.bind(session);

    // All remaining fields from the historical client (protocolVersion/runId/intent/mode/tone/…) are now unknown fields.
    // `.strict()` Consider them as invalid_message as a whole —— the protocol no longer has a version number, nor is there a need for a separate version gate.
    handleMessage(
      Buffer.from(
        JSON.stringify({
          type: 'start',
          runId: 'legacy-060-run',
          protocolVersion: 6,
          config: {
            intent: 'write',
            mode: 'dictate',
            tone: 'auto',
            outputLanguage: 'auto',
            translateTargets: [],
            spokenLanguages: [],
            vocabulary: [],
            writingStyleProfile: null,
          },
        }),
      ),
      false,
    );
    await Promise.resolve();

    expect(JSON.parse(socket.messages[0] ?? '{}')).toMatchObject({
      type: 'error',
      reason: 'invalid_message',
      retryable: false,
    });
    socket.flush();
  });

  it('只按 ASR 音频时间戳识别真实停顿，不用事件到达间隔切半句', () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const append = vi.fn();
    const internals = session as unknown as {
      started: boolean;
      draftRawBuffer: string;
      lastDraftFinalEndMs: number | null;
      draftMachine: { append(raw: string): void; close(): void };
      handleTranscriptFinal(input: { text: string; startMs?: number; endMs?: number }): void;
    };
    internals.started = true;
    internals.draftMachine = { append, close: vi.fn() };
    internals.draftRawBuffer = 'I actually ';
    internals.lastDraftFinalEndMs = 1_000;
    // Even if the actual pause exceeds 550ms, the unfinished tail of 11 characters is merged with the next final first.
    internals.handleTranscriptFinal({ text: 'enjoyed the movie', startMs: 1_700, endMs: 2_000 });

    expect(append).not.toHaveBeenCalled();
    expect(internals.draftRawBuffer).toBe('I actually enjoyed the movie');
    internals.handleTranscriptFinal({ text: '下一句。', startMs: 2_700, endMs: 3_100 });

    expect(append.mock.calls.map((call) => call[0])).toEqual([
      'I actually enjoyed the movie',
      '下一句。',
    ]);
  });

  it('明确句末立即提交完整前缀，半句逐字留到下一语义边界', () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const append = vi.fn();
    const internals = session as unknown as {
      draftRawBuffer: string;
      draftMachine: { append(raw: string): void; close(): void };
      drainStableDraftPrefix(): void;
    };
    internals.draftMachine = { append, close: vi.fn() };
    internals.draftRawBuffer = '不能忽略。下一步还没说完';
    internals.drainStableDraftPrefix();

    expect(append).toHaveBeenCalledWith('不能忽略。');
    expect(internals.draftRawBuffer).toBe('下一步还没说完');
  });

  it('裸编号标题留在 Raw 尾巴，与随后正文合成一个语义批次', () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const append = vi.fn();
    const internals = session as unknown as {
      draftRawBuffer: string;
      draftMachine: { append(raw: string): void; close(): void };
      drainStableDraftPrefix(): void;
    };
    internals.draftMachine = { append, close: vi.fn() };
    internals.draftRawBuffer = '第二项是支付超时。';
    internals.drainStableDraftPrefix();

    expect(append).not.toHaveBeenCalled();
    expect(internals.draftRawBuffer).toBe('第二项是支付超时。');

    internals.draftRawBuffer += '进展是核心路径已经完成。';
    internals.drainStableDraftPrefix();

    expect(append).toHaveBeenCalledWith('第二项是支付超时。进展是核心路径已经完成。');
    expect(internals.draftRawBuffer).toBe('');
  });

  it('有音频时间戳时按动态时长下限成批：不足 2 秒的停顿批次继续合并', () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const append = vi.fn();
    const internals = session as unknown as {
      started: boolean;
      draftRawBuffer: string;
      lastDraftFinalEndMs: number | null;
      draftBatchStartMs: number | null;
      draftMachine: { append(raw: string): void; close(): void };
      handleTranscriptFinal(input: { text: string; startMs?: number; endMs?: number }): void;
    };
    internals.started = true;
    internals.draftMachine = { append, close: vi.fn() };
    // The first final batch is initiated, and the audio start point is recorded.
    internals.handleTranscriptFinal({
      text: '这一批已经积累了远超过二十四个字符的无标点稳定转录内容',
      startMs: 0,
      endMs: 1_000,
    });

    expect(internals.draftBatchStartMs).toBe(0);
    // Pause >550ms, but the batch duration is only 1 second < 2 seconds lower limit: No matter how many characters there are, it won't work.
    internals.handleTranscriptFinal({ text: '继续说没有标点', startMs: 1_700, endMs: 1_900 });

    expect(append).not.toHaveBeenCalled();
    // After the batch duration reaches 2.4 seconds, the next real pause will trigger batch processing.
    internals.handleTranscriptFinal({ text: '还在继续说话', startMs: 2_100, endMs: 2_400 });
    internals.handleTranscriptFinal({ text: '新句子', startMs: 3_200, endMs: 3_500 });

    expect(append).toHaveBeenCalledOnce();
    expect(append.mock.calls[0]?.[0]).toContain('还在继续说话');
  });

  it('英文未完连接词收尾时等待正文，不在停顿处切断', () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const append = vi.fn();
    const internals = session as unknown as {
      started: boolean;
      draftRawBuffer: string;
      lastDraftFinalEndMs: number | null;
      draftBatchStartMs: number | null;
      draftMachine: { append(raw: string): void; close(): void };
      handleTranscriptFinal(input: { text: string; startMs?: number; endMs?: number }): void;
    };
    internals.started = true;
    internals.draftMachine = { append, close: vi.fn() };
    internals.draftRawBuffer = 'we should review the proposal tomorrow and';
    internals.draftBatchStartMs = 0;
    internals.lastDraftFinalEndMs = 3_000;
    internals.handleTranscriptFinal({ text: ' ship it', startMs: 3_800, endMs: 4_200 });

    expect(append).not.toHaveBeenCalled();
    expect(internals.draftRawBuffer).toBe('we should review the proposal tomorrow and ship it');
  });

  it('持续说话且没有语义边界时以 15 秒硬兜底，短碎片继续等待', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const append = vi.fn();
    const internals = session as unknown as {
      started: boolean;
      draftRawBuffer: string;
      draftMachine: { append(raw: string): void; close(): void };
      scheduleDraftMaxBatch(): void;
    };
    internals.started = true;
    internals.draftMachine = { append, close: vi.fn() };
    internals.draftRawBuffer = '这是一段持续说话但始终没有任何标点且已经足够长的稳定原始转录';
    internals.scheduleDraftMaxBatch();
    await vi.advanceTimersByTimeAsync(14_999);

    expect(append).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(append).toHaveBeenCalledOnce();
    expect(append).toHaveBeenCalledWith(
      '这是一段持续说话但始终没有任何标点且已经足够长的稳定原始转录',
    );
  });
});

async function disposeTestSockets(): Promise<void> {
  for (const socket of testSockets) {
    socket.readyState = 3;
    socket.flush(new Error('test teardown'));
    socket.emit('close');
  }
  testSockets.clear();
  // All released asynchronous continuations are finalized first, followed by clearing the shared records.
  await new Promise<void>((resolve) => nextEventLoopTurn(resolve));
}

afterEach(async () => {
  await disposeTestSockets();
  vi.useRealTimers();
  recordMock.mockReset().mockImplementation(async () => {});
  timingMock.mockClear();
});

describe('SpeechFlowSession 握手与顺序', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const lastMessage = (socket: FakeSocket): Record<string, unknown> =>
    JSON.parse(socket.messages.at(-1) ?? '{}') as Record<string, unknown>;

  it('[speech.start-deadline-ten-seconds] 升级成功后 10 秒内没有 start 即以 invalid_message 终止，不让连接无限挂起', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    new SpeechFlowSession(socket as unknown as WebSocket, 'run-test', user, 'soniox');
    await vi.advanceTimersByTimeAsync(9_999);

    expect(socket.messages).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);

    expect(lastMessage(socket)).toMatchObject({
      type: 'error',
      reason: 'invalid_message',
      retryable: false,
    });
    socket.flush();
    await vi.advanceTimersByTimeAsync(0);

    expect(socket.close).toHaveBeenCalledWith(1000);
    // Termination due to client reasons is not counted in the failure rate described above.
    expect(metrics.counts()).toEqual([]);
  });

  it('最长录音的实时竞速可持续到停止后 65 秒，2 秒余量后才关闭 run', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    new SpeechFlowSession(socket as unknown as WebSocket, 'long-race', user, 'soniox');
    socket.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'start',
          config: {
            mode: 'command',
            outputLanguage: 'auto',
            spokenLanguages: [],
            vocabulary: [],
          },
        }),
      ),
      false,
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(lastMessage(socket)).toMatchObject({ type: 'ready' });

    await vi.advanceTimersByTimeAsync(540_000 + 65_000);

    expect(lastMessage(socket)).toMatchObject({ type: 'ready' });
    expect(socket.close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1999);

    expect(socket.close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(lastMessage(socket)).toMatchObject({ type: 'error', reason: 'upstream_unavailable' });
    socket.flush();
    // The longest timeout is mostly due to the client not issuing a stop command, regardless of the failure rate of the entry.
    expect(metrics.counts()).toEqual([]);
  });

  it('[speech.stop-before-start-is-order-error] start 之前收到 stop 判为顺序错误，而不是静默忽略', async () => {
    const socket = new FakeSocket();
    new SpeechFlowSession(socket as unknown as WebSocket, 'run-test', user, 'soniox');
    socket.emit('message', Buffer.from(JSON.stringify({ type: 'stop' })), false);
    await Promise.resolve();
    await Promise.resolve();

    expect(lastMessage(socket)).toMatchObject({
      type: 'error',
      reason: 'invalid_message',
      retryable: false,
    });
    socket.flush();
    await Promise.resolve();
    await Promise.resolve();

    expect(socket.close).toHaveBeenCalledWith(1000);
  });

  it('[speech.close-code-always-1000] 服务端主动关闭恒用状态码 1000，语义只在 error.reason', async () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    const fail = (
      session as unknown as {
        fail(reason: SpeechFlowErrorReason, message: string, retryable: boolean): Promise<void>;
      }
    ).fail('internal_error', '服务端内部错误', true);
    await Promise.resolve();
    socket.flush();
    await fail;

    expect(socket.close).toHaveBeenCalledWith(1000);
  });
});

describe('SpeechFlowSession 结算主权', () => {
  afterEach(() => {
    recordMock.mockClear();
  });

  const flushMicrotasks = async (rounds = 8): Promise<void> => {
    for (let index = 0; index < rounds; index += 1) await Promise.resolve();
  };
  const messageTypes = (socket: FakeSocket): string[] =>
    socket.messages.map((raw) => (JSON.parse(raw) as { type: string }).type);
  const emit = (socket: FakeSocket, message: Record<string, unknown>): void => {
    socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  };
  const snapshot: DraftRevisionSnapshot = {
    revision: 1,
    rawHistory: '嗯你好你好世界。',
    formattedText: '你好，世界。',
    acceptedRawChars: 8,
    quality: 'formatted',
  };

  it.each([
    ['dictation', 'dictate'],
    ['command', 'command'],
  ] as const)(
    '[cost-record.failed-asr-still-recorded] %s 首帧后异常断线只落 ASR 成本记录',
    async (mode, feature) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-22T00:00:00Z'));
      try {
        const socket = new FakeSocket();
        new SpeechFlowSession(socket as unknown as WebSocket, `failed-${mode}`, user, 'soniox');
        emit(socket, {
          type: 'start',
          config: { mode, outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
        });
        await flushMicrotasks();
        emit(socket, { type: 'asr_started' });
        vi.setSystemTime(new Date('2026-09-22T00:00:03Z'));
        socket.readyState = 3;
        socket.emit('close');
        await flushMicrotasks();

        expect(recordMock).toHaveBeenCalledOnce();
        expect(recordMock).toHaveBeenCalledWith({
          userId: 'user-1',
          requestId: `speech:failed-${mode}`,
          feature,
          llm: [],
          asr: { model: 'stt-rt-v6', asrDurationMs: 3_000 },
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('[cost-record.failed-asr-client-signal] 首帧前断线与取消都不产生 ASR 成本', async () => {
    const beforeAudio = new FakeSocket();
    new SpeechFlowSession(beforeAudio as unknown as WebSocket, 'before-audio', user, 'soniox');
    emit(beforeAudio, {
      type: 'start',
      config: { mode: 'dictation', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
    });
    await flushMicrotasks();
    beforeAudio.readyState = 3;
    beforeAudio.emit('close');

    const cancelledBeforeAudio = new FakeSocket();
    new SpeechFlowSession(
      cancelledBeforeAudio as unknown as WebSocket,
      'cancelled-before-audio',
      user,
      'soniox',
    );
    emit(cancelledBeforeAudio, { type: 'cancel' });
    await flushMicrotasks();

    expect(recordMock).not.toHaveBeenCalled();
  });

  it.each([
    ['dictation', 'dictate'],
    ['command', 'command'],
  ] as const)(
    '[cost-record.cancelled-asr-still-recorded] %s 首帧后显式取消只记录已经发生的 ASR 成本',
    async (mode, feature) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-22T00:00:00Z'));
      try {
        const socket = new FakeSocket();
        new SpeechFlowSession(socket as unknown as WebSocket, `cancelled-${mode}`, user, 'soniox');
        emit(socket, {
          type: 'start',
          config: { mode, outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
        });
        await flushMicrotasks();
        vi.setSystemTime(new Date('2026-09-22T00:00:02Z'));
        emit(socket, { type: 'asr_started' });
        vi.setSystemTime(new Date('2026-09-22T00:00:02.500Z'));
        emit(socket, { type: 'cancel' });
        await flushMicrotasks();

        expect(recordMock).toHaveBeenCalledOnce();
        expect(recordMock).toHaveBeenCalledWith({
          userId: 'user-1',
          requestId: `speech:cancelled-${mode}`,
          feature,
          llm: [],
          asr: { model: 'stt-rt-v6', asrDurationMs: 500 },
        });
        expect(messageTypes(socket)).not.toContain('error');
      } finally {
        vi.useRealTimers();
      }
    },
  );

  /**
   * Follow the complete sequence from start → transcript_final → stop, and replace draftMachine with a controllable doppelganger:
   * The return of flush is determined by testing, and it is used to inject cancel or disconnection in the 'Being Organized' window.
   */
  async function startRunAwaitingFlush(
    socket: FakeSocket,
    beforeStop: () => void = () => {},
  ): Promise<{
    resolveFlush(): void;
    close: ReturnType<typeof vi.fn>;
  }> {
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    emit(socket, {
      type: 'start',
      config: {
        outputLanguage: 'auto',
        spokenLanguages: [],
        vocabulary: [],
      },
    });
    await flushMicrotasks();
    expect(messageTypes(socket)).toEqual(['ready']);
    emit(socket, { type: 'asr_started' });

    let resolveFlush: () => void = () => {};
    const flushed = new Promise<DraftRevisionSnapshot>((resolve) => {
      resolveFlush = () => resolve(snapshot);
    });
    const close = vi.fn();
    (session as unknown as { draftMachine: unknown }).draftMachine = {
      append: vi.fn(),
      flush: vi.fn(() => flushed),
      close,
      pendingRawChars: () => 0,
    };
    emit(socket, { type: 'transcript_final', text: '你好，世界。' });
    beforeStop();
    emit(socket, { type: 'stop' });
    await flushMicrotasks();
    expect(messageTypes(socket)).toEqual(['ready', 'transcript', 'refining']);
    return { resolveFlush, close };
  }

  it('[speech.command-mode-settles-instruction] mode=command：独立结算指令转录，不混入 /commands 的 LLM 用量', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-22T00:00:00Z'));
    try {
      const socket = new FakeSocket();
      new SpeechFlowSession(socket as unknown as WebSocket, 'run-edit', user, 'soniox');
      emit(socket, {
        type: 'start',
        config: { mode: 'command', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
      });
      await flushMicrotasks();
      emit(socket, { type: 'transcript_final', text: '翻译成中文' });
      vi.setSystemTime(new Date('2026-08-22T00:00:04Z'));
      emit(socket, { type: 'stop' });
      await flushMicrotasks();

      expect(messageTypes(socket)).toEqual(['ready', 'transcript', 'refined']);
      const refined = JSON.parse(socket.messages.at(-1)!) as {
        refinedText: string;
        quality: string;
        wordCount: number;
      };

      expect(refined).toMatchObject({ refinedText: '翻译成中文', quality: 'instruction' });
      expect(recordMock).toHaveBeenCalledOnce();
      expect(recordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          requestId: 'speech:run-edit',
          feature: 'command',
          rawWordCount: refined.wordCount,
          wordCount: refined.wordCount,
          asrDurationMs: 4_000,
          detectedLanguage: null,
          llm: [],
          asr: expect.objectContaining({ model: 'stt-rt-v6', asrDurationMs: 4_000 }),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('[usage-record.raw-word-count-from-transcript] 听写分别记录完整 Raw History 与整理终稿字数', async () => {
    const socket = new FakeSocket();
    const run = await startRunAwaitingFlush(socket);

    run.resolveFlush();
    await flushMicrotasks();

    expect(recordMock).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: 'dictate',
        rawWordCount: 7,
        wordCount: 4,
      }),
    );
  });

  it('[speech.cancel-during-refine-skips-usage] stop 后整理期间取消：只记 ASR 成本，不写用户用量或 refined', async () => {
    const socket = new FakeSocket();
    const run = await startRunAwaitingFlush(socket);

    emit(socket, { type: 'cancel' });
    await flushMicrotasks();

    expect(socket.close).toHaveBeenCalledWith(1000);

    run.resolveFlush();
    await flushMicrotasks();

    expect(recordMock).toHaveBeenCalledOnce();
    expect(recordMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        requestId: 'speech:run-test',
        feature: 'dictate',
        llm: [],
        asr: expect.objectContaining({ model: 'stt-rt-v6' }),
      }),
    );
    expect(messageTypes(socket)).toEqual(['ready', 'transcript', 'refining']);
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('[usage-record.asr-duration-server-clock] ASR 会话时长取服务端 ready→stop 墙钟，stop 消息不再携带时长', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-22T00:00:00Z'));
    try {
      const socket = new FakeSocket();
      const run = await startRunAwaitingFlush(socket, () =>
        vi.setSystemTime(new Date('2026-08-22T00:00:09Z')),
      );
      run.resolveFlush();
      await flushMicrotasks();

      expect(recordMock).toHaveBeenCalledOnce();
      expect(recordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          asrDurationMs: 9_000,
          asr: expect.objectContaining({ asrDurationMs: 9_000 }),
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('[speech.disconnect-after-stop-still-settles] stop 后连接断开不等于 cancel：整理完成仍按 run 计量且只计一次', async () => {
    const socket = new FakeSocket();
    const run = await startRunAwaitingFlush(socket);

    // Network disconnection: The ws triggers close, instead of the client sending cancel.
    socket.readyState = 3;
    socket.emit('close');

    run.resolveFlush();
    await flushMicrotasks();

    expect(recordMock).toHaveBeenCalledOnce();
    expect(recordMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        requestId: 'speech:run-test',
      }),
    );
    // The connection is no longer available, and refined cannot be written; however, the run state has been settled, and there is no second measurement.
    expect(messageTypes(socket)).toEqual(['ready', 'transcript', 'refining']);
  });

  it('[speech.terminated-ignores-messages] refined 下发后再来的 stop/cancel/转录一律忽略：无第二条终态、无二次计量', async () => {
    const socket = new FakeSocket();
    const run = await startRunAwaitingFlush(socket);

    run.resolveFlush();
    await flushMicrotasks();

    expect(messageTypes(socket)).toEqual(['ready', 'transcript', 'refining', 'refined']);
    socket.flush();
    await flushMicrotasks();

    expect(socket.close).toHaveBeenCalledWith(1000);
    expect(recordMock).toHaveBeenCalledOnce();

    emit(socket, { type: 'stop' });
    emit(socket, { type: 'cancel' });
    emit(socket, { type: 'transcript_final', text: '多余的' });
    await flushMicrotasks();

    expect(messageTypes(socket)).toEqual(['ready', 'transcript', 'refining', 'refined']);
    expect(recordMock).toHaveBeenCalledOnce();
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('[speech.cancel-before-stop-closes-silently] stop 之前的 cancel：不整理、不计量，直接以 1000 关闭且不下发 error', async () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
    );
    emit(socket, {
      type: 'start',
      config: {
        outputLanguage: 'auto',
        spokenLanguages: [],
        vocabulary: [],
      },
    });
    await flushMicrotasks();
    const flush = vi.fn();
    (session as unknown as { draftMachine: unknown }).draftMachine = {
      append: vi.fn(),
      flush,
      close: vi.fn(),
      pendingRawChars: () => 0,
    };
    emit(socket, { type: 'transcript_final', text: '你好。' });
    emit(socket, { type: 'cancel' });
    await flushMicrotasks();

    expect(flush).not.toHaveBeenCalled();
    expect(recordMock).not.toHaveBeenCalled();
    expect(messageTypes(socket)).toEqual(['ready', 'transcript']);
    expect(socket.close).toHaveBeenCalledWith(1000);
  });
});

describe('口述上下文更新', () => {
  const emit = (socket: FakeSocket, message: unknown) =>
    socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  it.each([
    ['zh-TW', 'zh-CN', '中文片段使用繁體中文'],
    ['zh-CN', 'zh-TW', '中文片段使用简体中文'],
    [undefined, 'zh-TW', '中文片段使用繁體中文'],
    ['en-US', 'zh-TW', null],
    [undefined, null, null],
  ] as const)(
    'run 界面 %s 优先于账户 %s，并进入两级成稿',
    async (displayLocale, accountLocale, instruction) => {
      const format = vi
        .spyOn(draftEngine, 'formatDraftRevision')
        .mockImplementation(async (input) => ({
          formattedText: input.newRaw,
          patch: [],
          metrics: { modelMs: 1, attempts: 1 },
          system: input.system ?? '',
        }));
      const socket = new FakeSocket();
      const session = new SpeechFlowSession(
        socket as unknown as WebSocket,
        'run-locale',
        {
          ...user,
          preferences: { ...user.preferences, locale: accountLocale },
        },
        'soniox',
      );
      try {
        emit(socket, {
          type: 'start',
          config: {
            mode: 'dictation',
            outputLanguage: 'auto',
            ...(displayLocale ? { displayLocale } : {}),
            spokenLanguages: [],
            vocabulary: [],
          },
        });
        const machine = (session as unknown as { draftMachine: DraftRevisionMachine }).draftMachine;
        machine.append('我们晨会改到九点半。');
        await machine.flush({ recoverRaw: false });

        expect(format).toHaveBeenCalledOnce();
        const input = format.mock.calls[0]![0];

        expect(input.outputLanguage).toBe('auto');
        for (const system of [input.system, input.boundedSystem]) {
          if (instruction) expect(system).toContain(instruction);
          else expect(system).not.toContain('中文片段使用');
        }
      } finally {
        socket.emit('close');
        format.mockRestore();
      }
    },
  );
  it('补充进入后续模型调用，已发出的模型入参保持原快照', async () => {
    let releaseFirst!: () => void;
    const firstPending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const calls: draftEngine.DraftRevisionInput[] = [];
    const format = vi
      .spyOn(draftEngine, 'formatDraftRevision')
      .mockImplementation(async (input) => {
        calls.push(input);
        if (calls.length === 1) await firstPending;
        return {
          formattedText: input.formattedSnapshot + input.newRaw,
          patch: [],
          metrics: { modelMs: 1, attempts: 1 },
          system: input.system ?? '',
        };
      });
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-context',
      user,
      'soniox',
    );
    try {
      emit(socket, {
        type: 'start',
        config: {
          mode: 'dictation',
          outputLanguage: 'auto',
          spokenLanguages: [],
          vocabulary: [],
          context: { input: { before: '初始输入' } },
        },
      });
      const machine = (session as unknown as { draftMachine: DraftRevisionMachine }).draftMachine;
      machine.append('第一句。');
      const first = machine.flush({ recoverRaw: false });
      await Promise.resolve();

      expect(calls).toHaveLength(1);
      emit(socket, {
        type: 'context_update',
        revision: 2,
        context: { visibleText: '项目名：星澜', input: { before: '后来输入' } },
      });

      expect(calls).toHaveLength(1);
      expect(calls[0]?.context).toEqual({ input: { before: '初始输入' } });
      releaseFirst();
      await first;
      machine.append('第二句。');
      await machine.flush({ recoverRaw: false });

      expect(calls[1]?.context).toEqual({
        input: { before: '初始输入' },
        visibleText: '项目名：星澜',
      });
    } finally {
      releaseFirst();
      socket.emit('close');
      format.mockRestore();
    }
  });

  it('新客户端的 start 和补充在认证后进入模型；坏信封仍可开始与停止', () => {
    const keys = generateKeyPairSync('rsa', { modulusLength: 3072 });
    function seal(plain: DictationContext) {
      const key = randomBytes(32);
      const aes = createCipheriv('aes-256-gcm', key, Buffer.alloc(12));
      return {
        _encrypted: true,
        _v: 1,
        _type: 'json',
        _key: publicEncrypt({ key: keys.publicKey, oaepHash: 'sha256' }, key).toString('base64'),
        _data: Buffer.concat([
          aes.update(JSON.stringify(plain)),
          aes.final(),
          aes.getAuthTag(),
        ]).toString('base64'),
      };
    }
    for (const valid of [true, false]) {
      const socket = new FakeSocket();
      const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      const session = new SpeechFlowSession(
        socket as unknown as WebSocket,
        'run-sealed',
        user,
        'soniox',
        null,
        undefined,
        undefined,
        privateKey,
      );
      try {
        const start = seal({ input: { before: '初始输入' } });
        emit(socket, {
          type: 'start',
          config: {
            mode: 'dictation',
            outputLanguage: 'auto',
            spokenLanguages: [],
            vocabulary: [],
            context: valid ? start : { ...start, _key: 'broken' },
          },
        });
        const state = session as unknown as { config: { context?: DictationContext } };
        expect(state.config.context).toEqual(valid ? { input: { before: '初始输入' } } : undefined);
        emit(socket, {
          type: 'context_update',
          revision: 2,
          context: valid
            ? seal({ visibleText: '补充' })
            : { ...start, _data: Buffer.alloc(24).toString('base64') },
        });
        expect(state.config.context).toEqual(
          valid ? { input: { before: '初始输入' }, visibleText: '补充' } : undefined,
        );
      } finally {
        socket.emit('close');
      }
    }
  });

  it('[speech.context-first-update-preserves-input] 只接收一次补充并冻结原始输入，更新本身不触发整理', () => {
    const socket = new FakeSocket();
    const session = new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-context',
      user,
      'soniox',
    );
    const append = vi.fn();
    const internals = session as unknown as {
      started: boolean;
      config: SpeechRunConfig;
      draftMachine: unknown;
    };
    internals.started = true;
    internals.config = {
      mode: 'dictation',
      outputLanguage: 'auto',
      spokenLanguages: [],
      vocabulary: [],
      context: { input: { before: '初始输入' } },
    };
    internals.draftMachine = { append, close: vi.fn() };
    emit(socket, {
      type: 'context_update',
      revision: 2,
      context: { visibleText: '星澜', input: { before: '后来输入' } },
    });
    emit(socket, { type: 'context_update', revision: 2, context: { visibleText: '重复补充' } });

    expect(internals.config.context).toEqual({
      input: { before: '初始输入' },
      visibleText: '星澜',
    });
    expect(append).not.toHaveBeenCalled();
    expect(socket.messages).toHaveLength(0);
    socket.emit('close');

    expect(internals.config.context).toBeUndefined();
  });

  it.each(['stop', 'cancel'])(
    '[speech.context-after-stop-ignored] %s 之后拒绝迟到的补充',
    (terminal) => {
      const socket = new FakeSocket();
      const session = new SpeechFlowSession(
        socket as unknown as WebSocket,
        'run-context',
        user,
        'soniox',
      );
      const internals = session as unknown as { started: boolean; config: SpeechRunConfig };
      internals.started = true;
      internals.config = {
        mode: 'dictation',
        outputLanguage: 'auto',
        spokenLanguages: [],
        vocabulary: [],
      };
      emit(socket, { type: terminal });
      emit(socket, { type: 'context_update', revision: 2, context: { visibleText: '迟到正文' } });

      expect(internals.config.context).toBeUndefined();
      socket.emit('close');
    },
  );
});

it('用例收尾完成终态回调并释放所有计时器，不能在下一用例补写诊断', async () => {
  vi.useFakeTimers();
  const socket = new FakeSocket();
  new SpeechFlowSession(socket as unknown as WebSocket, 'teardown-run', user, 'soniox');
  const emit = (message: object) =>
    socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  emit({
    type: 'start',
    config: { mode: 'command', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
  });
  emit({ type: 'transcript_final', text: '翻译成中文' });
  emit({ type: 'stop' });
  await new Promise<void>((resolve) => nextEventLoopTurn(resolve));

  expect(socket.messages.some((message) => JSON.parse(message).type === 'refined')).toBe(true);
  expect(timingMock).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBeGreaterThan(0);

  await disposeTestSockets();

  expect(timingMock).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ runId: 'teardown-run' }),
  );
  expect(vi.getTimerCount()).toBe(0);
  timingMock.mockClear();
  recordMock.mockClear();
  await vi.advanceTimersByTimeAsync(60_000);

  expect(timingMock).not.toHaveBeenCalled();
  expect(recordMock).not.toHaveBeenCalled();
});

it('[speech.stop-timing] 起点为 stop，终点不包含发送回调等待，重复 stop 不重复记录', async () => {
  timingMock.mockClear();
  let now = 100;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const startClock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-22T02:03:04.567Z'));
  recordMock.mockImplementationOnce(async () => {
    now += 25;
  });
  const socket = new FakeSocket();
  new SpeechFlowSession(socket as unknown as WebSocket, 'timed-run', user, 'soniox');
  const emit = (message: object) =>
    socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  try {
    emit({
      type: 'start',
      config: { mode: 'command', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
    });
    emit({ type: 'transcript_final', text: '翻译成中文' });
    emit({ type: 'stop' });
    emit({ type: 'stop' });
    await vi.waitFor(() =>
      expect(socket.messages.some((message) => JSON.parse(message).type === 'refined')).toBe(true),
    );

    expect(timingMock).not.toHaveBeenCalled();
    now += 900;
    socket.flush();
    await vi.waitFor(() => expect(timingMock).toHaveBeenCalledOnce());

    expect(timingMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 'timed-run',
        startedAt: '2026-10-22T02:03:04.567Z',
        stopReceivedToFinalSendMs: 25,
        settlementMs: 25,
        tailFullInputChars: null,
        tailFullOutputChars: null,
        tailMs: 0,
        calls: [],
      }),
    );
  } finally {
    clock.mockRestore();
    startClock.mockRestore();
  }
});

it.each([7, 0, null])(
  'stop 尾轮累计 full 输入但输出只取胜方结果，败方和迟到诊断不得污染（胜方输出 %s）',
  async (outputChars) => {
    timingMock.mockClear();
    let now = 100;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let count = 0;
    const format = vi
      .spyOn(draftEngine, 'formatDraftRevision')
      .mockImplementation(async (input) => {
        const startMs = now;
        const old = ++count === 1;
        if (old) await pending;
        else now += 50;
        input.onModelCall?.({
          revision: input.baseRevision,
          tier: input.tier ?? 'full',
          attempt: 1,
          model: 'fake-model',
          startMs,
          endMs: now,
          inputTokens: 10,
          outputTokens: 2,
          cacheReadInputTokens: null,
          cacheWriteInputTokens: null,
          outcome: 'completed',
          inputChars: 1234,
          outputChars: 56,
          diagnostics: {
            durationMs: 50,
            providerLatencyMs: 40,
            sdkAttempts: 1,
            requestId: 'bedrock-tail',
          },
        });
        if (!old)
          input.onModelCall?.({
            revision: input.baseRevision,
            tier: 'full',
            attempt: 2,
            model: 'fake-model',
            startMs: now,
            endMs: now,
            inputTokens: null,
            outputTokens: null,
            cacheReadInputTokens: null,
            cacheWriteInputTokens: null,
            outcome: 'cancelled',
            inputChars: 2345,
            outputChars: null,
          });
        if (old) {
          input.onEscalation?.('patch_rejected');
          input.onPatchRejected?.({ attempt: 1, code: 'invalid_shape', output: 'secret' });
        }
        return {
          formattedText: input.formattedSnapshot + input.newRaw,
          patch: [],
          metrics: { modelMs: now - startMs, attempts: 1 },
          system: '',
          ...(old || outputChars === null ? {} : { fullOutputChars: outputChars }),
        };
      });
    const socket = new FakeSocket();
    new SpeechFlowSession(socket as unknown as WebSocket, 'timed-phases', user, 'soniox');
    const emit = (message: object) =>
      socket.emit('message', Buffer.from(JSON.stringify(message)), false);
    try {
      emit({
        type: 'start',
        config: { mode: 'dictation', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
      });
      emit({ type: 'transcript_final', text: '你好，世界。' });
      await vi.waitFor(() => expect(count).toBe(1));
      now = 200;
      emit({ type: 'transcript_final', text: '还有尾批' });
      emit({ type: 'stop' });
      await vi.waitFor(() =>
        expect(socket.messages.some((message) => JSON.parse(message).type === 'refined')).toBe(
          true,
        ),
      );
      socket.flush();
      await vi.waitFor(() => expect(timingMock).toHaveBeenCalledOnce());

      expect(timingMock).toHaveBeenCalledWith(
        expect.objectContaining({
          tailFullInputChars: 3579,
          tailFullOutputChars: outputChars,
          tailMs: 50,
          stopReceivedToFinalSendMs: 50,
          calls: [
            expect.objectContaining({
              phase: 'tail',
              startMs: 0,
              endMs: 50,
              diagnostics: {
                durationMs: 50,
                providerLatencyMs: 40,
                sdkAttempts: 1,
                requestId: 'bedrock-tail',
              },
            }),
            expect.objectContaining({ phase: 'tail', attempt: 2, startMs: 50, endMs: 50 }),
          ],
        }),
      );
      expect(format.mock.calls[1]?.[0]).toMatchObject({
        newRaw: '你好，世界。还有尾批',
        rawHistory: '',
        formattedSnapshot: '',
        tier: 'full',
        finalTail: true,
      });
      const recorded = JSON.stringify(timingMock.mock.calls);
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(JSON.stringify(timingMock.mock.calls)).toBe(recorded);
      expect(recorded).not.toContain('inputChars');
      expect(recorded).not.toContain('outputChars');
      expect(recorded).not.toContain('secret');
      expect(recorded).not.toContain('patch_rejected');
    } finally {
      release();
      clock.mockRestore();
      format.mockRestore();
    }
  },
);

it('full 胜出结果先发送，败方分支收尾后才结算成本', async () => {
  recordMock.mockClear();
  let release!: () => void;
  const background = new Promise<void>((resolve) => {
    release = resolve;
  });
  let settled = false;
  const format = vi.spyOn(draftEngine, 'formatDraftRevision').mockImplementation(async (input) => {
    const pending = background.then(() => {
      settled = true;
      input.onModelCall?.({
        revision: input.baseRevision,
        tier: 'full',
        attempt: 1,
        model: 'us.openai.gpt-6-sol',
        startMs: 0,
        endMs: 1,
        inputChars: 10,
        outputChars: 5,
        inputTokens: 10,
        outputTokens: 5,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        outcome: 'completed',
      });
    });
    input.onModelWork?.(pending);
    return {
      formattedText: input.formattedSnapshot + input.newRaw,
      patch: [],
      metrics: { modelMs: 1, attempts: 1 },
      system: '',
    };
  });
  const socket = new FakeSocket();
  new SpeechFlowSession(socket as unknown as WebSocket, 'full-race-cost', user, 'soniox');
  const emit = (message: object) =>
    socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  try {
    emit({
      type: 'start',
      config: { mode: 'dictation', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
    });
    emit({ type: 'transcript_final', text: '我们周四发布。' });
    emit({ type: 'stop' });
    await vi.waitFor(() =>
      expect(socket.messages.some((message) => JSON.parse(message).type === 'refined')).toBe(true),
    );

    expect(settled).toBe(false);
    expect(recordMock).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(recordMock).toHaveBeenCalledOnce());

    expect(settled).toBe(true);
  } finally {
    release();
    format.mockRestore();
  }
});

describe('文件转录文字整理', () => {
  const emit = (socket: FakeSocket, message: unknown) =>
    socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  it.each(['dictation', 'command'] as const)(
    '[speech.file-refine-revocation] %s 在处理前被撤销，不调用模型、不交付、不计量',
    async (mode) => {
      const format = vi.spyOn(draftEngine, 'formatDraftRevision');
      const socket = new FakeSocket();
      new SpeechFlowSession(socket as unknown as WebSocket, 'revoked-file', user, 'soniox', null, {
        taskId: 'file-task',
        text: '完整文件原文',
        durationMs: 12_000,
        canContinue: async () => false,
      });
      try {
        emit(socket, {
          type: 'start',
          config: { mode, outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
        });
        emit(socket, { type: 'stop' });
        await vi.waitFor(() => expect(socket.close).toHaveBeenCalledOnce());

        expect(format).not.toHaveBeenCalled();
        expect(recordMock).not.toHaveBeenCalled();
        expect(socket.messages.map((raw) => JSON.parse(raw).type)).not.toContain('refined');
      } finally {
        socket.emit('close');
        format.mockRestore();
      }
    },
  );
  it('文件授权查询失败时停止，不将查询错误当成继续许可', async () => {
    const format = vi.spyOn(draftEngine, 'formatDraftRevision');
    const socket = new FakeSocket();
    new SpeechFlowSession(
      socket as unknown as WebSocket,
      'unknown-file-auth',
      user,
      'soniox',
      null,
      {
        taskId: 'file-task',
        text: '完整文件原文',
        durationMs: 12_000,
        canContinue: async () => {
          throw new Error('database unavailable');
        },
      },
    );
    try {
      emit(socket, {
        type: 'start',
        config: { mode: 'dictation', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
      });
      emit(socket, { type: 'stop' });
      await vi.waitFor(() => expect(socket.close).toHaveBeenCalledOnce());

      expect(format).not.toHaveBeenCalled();
      expect(recordMock).not.toHaveBeenCalled();
    } finally {
      socket.emit('close');
      format.mockRestore();
    }
  });
  it('文件授权查询期间连接中止，迟到的许可不启动新模型工作', async () => {
    let release!: (allowed: boolean) => void;
    const pending = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    const canContinue = vi.fn(() => pending);
    const format = vi.spyOn(draftEngine, 'formatDraftRevision');
    const socket = new FakeSocket();
    new SpeechFlowSession(
      socket as unknown as WebSocket,
      'disconnected-file-auth',
      user,
      'soniox',
      null,
      {
        taskId: 'file-task',
        text: '完整文件原文。',
        durationMs: 12_000,
        canContinue,
      },
    );
    try {
      emit(socket, {
        type: 'start',
        config: { mode: 'dictation', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
      });
      await vi.waitFor(() => expect(canContinue).toHaveBeenCalledOnce());
      socket.emit('close');
      await vi.waitFor(() => expect(socket.close).toHaveBeenCalledOnce());
      release(true);
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(format).not.toHaveBeenCalled();
      expect(recordMock).not.toHaveBeenCalled();
    } finally {
      release(true);
      socket.emit('close');
      format.mockRestore();
    }
  });
  it('[speech.file-revoked-cost-only] HTTP 撤销无需 WS cancel，整理迟到后仅结算模型成本一次', async () => {
    let authorized = true;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const usage: ReturnType<metering.LlmUsageAccumulator['toList']> = [];
    const usageList = vi
      .spyOn(metering.LlmUsageAccumulator.prototype, 'toList')
      .mockImplementation(() => usage);
    const format = vi
      .spyOn(draftEngine, 'formatDraftRevision')
      .mockImplementation(async (input) => {
        await blocked;
        usage.push({
          model: 'test-model',
          inputTokens: 10,
          outputTokens: 5,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          estimatedCallCount: 0,
        });
        return {
          formattedText: input.formattedSnapshot + input.newRaw,
          patch: [],
          metrics: { modelMs: 1, attempts: 1 },
          system: input.system ?? '',
        };
      });
    const socket = new FakeSocket();
    new SpeechFlowSession(
      socket as unknown as WebSocket,
      'file-revoked-during-format',
      user,
      'soniox',
      null,
      {
        taskId: 'file-task',
        text: '完整文件原文',
        durationMs: 12_000,
        canContinue: async () => authorized,
      },
    );
    try {
      emit(socket, {
        type: 'start',
        config: { mode: 'dictation', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
      });
      emit(socket, { type: 'stop' });
      await vi.waitFor(() => expect(format).toHaveBeenCalledOnce());
      authorized = false;
      release();
      await vi.waitFor(() => expect(socket.close).toHaveBeenCalledOnce());

      expect(recordMock).toHaveBeenCalledExactlyOnceWith({
        userId: user.id,
        requestId: 'speech:file-revoked-during-format',
        feature: 'dictate',
        llm: usage,
        asr: undefined,
      });
      expect(socket.messages.map((raw) => JSON.parse(raw).type)).not.toEqual(
        expect.arrayContaining(['refined']),
      );
      expect(socket.messages.map((raw) => JSON.parse(raw).type)).not.toContain('draft_snapshot');
    } finally {
      release();
      socket.emit('close');
      usageList.mockRestore();
      format.mockRestore();
    }
  });
  it.each(['dictation', 'command'] as const)(
    '完整文件替换原文，%s 整理不重复结算 ASR',
    async (mode) => {
      const format = vi
        .spyOn(draftEngine, 'formatDraftRevision')
        .mockImplementation(async (input) => ({
          formattedText: input.formattedSnapshot + input.newRaw,
          patch: [],
          metrics: { modelMs: 1, attempts: 1 },
          system: input.system ?? '',
        }));
      const socket = new FakeSocket();
      new SpeechFlowSession(socket as unknown as WebSocket, 'file-run', user, 'soniox', null, {
        taskId: 'file-task',
        text: '这是完整恢复的文字。',
        durationMs: 12_000,
        canContinue: async () => true,
      });
      try {
        emit(socket, {
          type: 'start',
          config: { mode, outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
        });
        emit(socket, { type: 'stop' });
        await vi.waitFor(() =>
          expect(socket.messages.some((raw) => JSON.parse(raw).type === 'refined')).toBe(true),
        );
        const final = socket.messages
          .map((raw) => JSON.parse(raw))
          .find((message) => message.type === 'refined');

        expect(final.refinedText).toBe('这是完整恢复的文字。');
        expect(recordMock).toHaveBeenCalledOnce();
        expect(recordMock).toHaveBeenCalledWith(
          expect.objectContaining({ asr: undefined, asrDurationMs: 12_000 }),
        );
        socket.flush();
      } finally {
        socket.emit('close');
        format.mockRestore();
      }
    },
  );
  it.each(['asr_started', 'transcript_final', 'transcript_partial'])(
    '拒绝文件通道伪造 %s',
    async (type) => {
      const socket = new FakeSocket();
      new SpeechFlowSession(socket as unknown as WebSocket, 'file-run', user, 'soniox', null, {
        taskId: 'file-task',
        text: '完整原文',
        durationMs: 10_000,
        canContinue: async () => true,
      });
      try {
        emit(socket, {
          type: 'start',
          config: { mode: 'command', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
        });
        emit(socket, { type, ...(type === 'asr_started' ? {} : { text: '伪造追加' }) });
        await vi.waitFor(() =>
          expect(socket.messages.map((raw) => JSON.parse(raw))).toContainEqual(
            expect.objectContaining({ type: 'error', reason: 'invalid_message' }),
          ),
        );

        expect(recordMock).not.toHaveBeenCalled();
        socket.flush();
      } finally {
        socket.emit('close');
      }
    },
  );
});

it.each(['auto', 'en'] as const)(
  '输出语言 %s 结算不变，翻译同样保留 timing 供产品模式筛选',
  async (outputLanguage) => {
    const format = vi
      .spyOn(draftEngine, 'formatDraftRevision')
      .mockImplementation(async (input) => ({
        formattedText: 'Finished text.',
        patch: [],
        metrics: { modelMs: 1, attempts: 1 },
        system: input.system ?? '',
      }));
    const socket = new FakeSocket();
    new SpeechFlowSession(socket as unknown as WebSocket, 'mode-timing', user, 'soniox');
    const emit = (message: object) =>
      socket.emit('message', Buffer.from(JSON.stringify(message)), false);
    try {
      emit({
        type: 'start',
        config: { mode: 'dictation', outputLanguage, spokenLanguages: [], vocabulary: [] },
      });
      emit({ type: 'transcript_final', text: '待整理的正文。' });
      emit({ type: 'stop' });
      await vi.waitFor(() =>
        expect(socket.messages.some((message) => JSON.parse(message).type === 'refined')).toBe(
          true,
        ),
      );
      socket.flush();
      await vi.waitFor(() => expect(socket.close).toHaveBeenCalledOnce());

      expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({ feature: 'dictate' }));
      expect(timingMock).toHaveBeenCalledOnce();
    } finally {
      socket.emit('close');
      format.mockRestore();
    }
  },
);

it('翻译切换后终稿使用最后目标，完整源文重译而非保留旧语言草稿', async () => {
  const emit = (socket: FakeSocket, message: object) =>
    socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  const format = vi.spyOn(draftEngine, 'formatDraftRevision').mockImplementation(async (input) => ({
    formattedText: input.outputLanguage === 'ja' ? '日本語の全文' : 'English draft',
    patch: [],
    metrics: { modelMs: 1, attempts: 1 },
    system: input.system ?? '',
  }));
  const socket = new FakeSocket();
  const session = new SpeechFlowSession(
    socket as unknown as WebSocket,
    'run-target',
    user,
    'soniox',
  );
  try {
    emit(socket, {
      type: 'start',
      config: { mode: 'dictation', outputLanguage: 'en-US', spokenLanguages: [], vocabulary: [] },
    });
    emit(socket, { type: 'transcript_final', text: '第一段。' });
    const active = session as unknown as {
      drainDraftRawBuffer(reason: string): void;
      draftMachine: DraftRevisionMachine;
    };
    active.drainDraftRawBuffer('stop');

    expect((await active.draftMachine.flush({ recoverRaw: true })).formattedText).toBe(
      'English draft',
    );
    emit(socket, { type: 'transcript_final', text: '第二段。' });
    emit(socket, { type: 'stop', outputLanguage: 'ja' });
    await vi.waitFor(() =>
      expect(socket.messages.map((value) => JSON.parse(value))).toContainEqual(
        expect.objectContaining({ type: 'refined', refinedText: '日本語の全文' }),
      ),
    );

    expect(format).toHaveBeenCalledWith(
      expect.objectContaining({
        outputLanguage: 'ja',
        newRaw: '第一段。第二段。',
        formattedSnapshot: '',
      }),
    );
  } finally {
    socket.emit('close');
    format.mockRestore();
  }
});

describe('分段实时会话', () => {
  afterEach(() => vi.restoreAllMocks());
  const config = {
    mode: 'dictation',
    flow: 'segmented',
    spokenLanguages: [],
    outputLanguage: 'auto',
    vocabulary: [],
  };
  function connect(flow?: 'segmented') {
    const socket = new FakeSocket();
    new SpeechFlowSession(
      socket as unknown as WebSocket,
      'run-test',
      user,
      'soniox',
      null,
      undefined,
      { periodStart: '2026-11-01T00:00:00.000Z', rootRunId: 'run-test', ...(flow ? { flow } : {}) },
    );
    const send = (event: object) =>
      socket.emit('message', Buffer.from(JSON.stringify(event)), false);
    return { socket, send };
  }

  it('[speech.segmented-opt-in] 旧票据无法启用分段流程', async () => {
    const { socket, send } = connect();
    send({ type: 'start', config });
    await vi.waitFor(() =>
      expect(socket.messages.map((message) => JSON.parse(message))).toEqual([
        expect.objectContaining({ type: 'error', reason: 'invalid_message' }),
      ]),
    );
    socket.flush();
  });

  it('[speech.command-not-segmented] 指令不协商分段流程：执行在转录后经 HTTP 指令完成', async () => {
    const { socket, send } = connect('segmented');
    send({ type: 'start', config: { ...config, mode: 'command' } });
    await vi.waitFor(() =>
      expect(socket.messages.map((message) => JSON.parse(message))).toEqual([
        expect.objectContaining({ type: 'error', reason: 'invalid_message' }),
      ]),
    );
    socket.flush();
  });

  it('[speech.segmented-draft-rest] 分段快照包含游标之后的剩余原文', async () => {
    vi.spyOn(draftEngine, 'formatDraftRevision')
      .mockResolvedValueOnce({
        formattedText: '已整理。',
        rest: '半句',
        system: '',
        patch: [],
        metrics: { modelMs: 1, attempts: 1 },
      })
      .mockResolvedValueOnce({
        formattedText: '已整理。半句补全。',
        rest: '',
        system: '',
        patch: [],
        metrics: { modelMs: 1, attempts: 1 },
      });
    const { socket, send } = connect('segmented');
    send({ type: 'start', config });
    send({ type: 'transcript_final', text: '原文半句', startMs: 0, endMs: 30_000 });
    await vi.waitFor(() =>
      expect(JSON.parse(socket.messages.at(-1)!)).toMatchObject({
        type: 'draft_snapshot',
        revision: 1,
        acceptedRawChars: 2,
        rest: '半句',
      }),
    );
    send({ type: 'transcript_final', text: '补全', startMs: 30_000, endMs: 60_000 });
    await vi.waitFor(() =>
      expect(JSON.parse(socket.messages.at(-1)!)).toMatchObject({
        type: 'draft_snapshot',
        revision: 2,
        acceptedRawChars: 6,
        rest: '',
      }),
    );
    socket.emit('close');
  });

  it('[speech.segmented-tail-takes-over] 超时尾部独立上行，合并在途段且计降级', async () => {
    const ordinary = new Promise<draftEngine.DraftRevisionResult>(() => {});
    const format = vi.spyOn(draftEngine, 'formatDraftRevision').mockImplementation((input) =>
      input.finalTail
        ? Promise.resolve({
            formattedText: '整理末段',
            rest: '',
            system: '',
            patch: [],
            metrics: { modelMs: 1, attempts: 1 },
          })
        : ordinary,
    );
    const { socket, send } = connect('segmented');
    send({ type: 'start', config });
    send({ type: 'transcript_final', text: '原文', startMs: 0, endMs: 30_000 });
    send({ type: 'recording_stopped' });
    send({ type: 'stop', completion: 'deadline', pendingText: '临时尾部' });

    expect(format.mock.calls[0]?.[0].signal?.aborted).toBe(true);

    await vi.waitFor(() =>
      expect(socket.messages.map((message) => JSON.parse(message))).toEqual([
        { type: 'ready' },
        { type: 'refining' },
        expect.objectContaining({ type: 'refined', refinedText: '整理末段' }),
      ]),
    );

    expect(format.mock.calls[1]?.[0]).toMatchObject({ finalTail: true, newRaw: '原文临时尾部' });
    socket.flush();
  });
});
