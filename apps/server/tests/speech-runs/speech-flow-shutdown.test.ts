import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import { EventEmitter } from 'node:events';

import type { UserAccount } from '../../src/data-access/user.repository.js';
import type { WebSocket } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DraftRevisionSnapshot } from '../../src/modules/speech-runs/draft-revision-machine.js';
import {
  __resetSpeechFlowShutdownForTests,
  drainSpeechFlowSessions,
  SPEECH_FLOW_SHUTDOWN_DRAIN_MS,
  SpeechFlowSession,
} from '../../src/modules/speech-runs/speech-flow-session.js';
import { captureAlarmMetrics } from '../helpers/alarm-metrics.js';

/**
 * In-transit work behavior evidence (see In-transit work evidence collection method):
 * During the session, a shutdown signal is injected into the process, and the client receives a final state indicating the completed part.
 * Real deployment is not a prerequisite for access control. Here, `drainSpeechFlowSessions` is used as an equivalent process within SIGTERM.
 * The file path is registered in the deployment registration of `inFlight.evidence`.
 */

const metrics = captureAlarmMetrics();

const { recordMock } = vi.hoisted(() => ({
  recordMock: vi.fn(async (_input?: unknown) => {}),
}));

vi.mock('../../src/data-access/usage-record.repository.js', () => ({
  usageRecordRepository: { record: recordMock },
}));
vi.mock('../../src/modules/speech-runs/quota.js', () => ({}));
vi.mock('../../src/modules/metering/record-usage.js', () => ({
  recordCosts: vi.fn(async () => {}),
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
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = this.OPEN;
  readonly messages: string[] = [];
  readonly close = vi.fn(() => {
    this.readyState = 3;
  });

  /** Write the callback to return immediately: This verifies the order in which the final state occurs before closing, not the flush timeout. */
  send(message: string, callback?: (error?: Error) => void): void {
    this.messages.push(message);
    callback?.();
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

const snapshot: DraftRevisionSnapshot = {
  revision: 1,
  rawHistory: '你好，世界。',
  formattedText: '你好，世界。',
  acceptedRawChars: 6,
  quality: 'formatted',
};

const flushMicrotasks = async (rounds = 8): Promise<void> => {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
};
const parsed = (socket: FakeSocket): Record<string, unknown>[] =>
  socket.messages.map((raw) => JSON.parse(raw) as Record<string, unknown>);
const types = (socket: FakeSocket): string[] =>
  parsed(socket).map((message) => message.type as string);
const emit = (socket: FakeSocket, message: Record<string, unknown>): void => {
  socket.emit('message', Buffer.from(JSON.stringify(message)), false);
};

/** Complete start → transcript, optional stop; replace DraftMachine with a dummy for testing and release. */
async function startRun(
  socket: FakeSocket,
  options: { stop: boolean },
): Promise<{ resolveFlush(): void }> {
  const session = new SpeechFlowSession(socket as unknown as WebSocket, 'run-test', user, 'soniox');
  emit(socket, {
    type: 'start',
    config: { outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
  });
  await flushMicrotasks();
  let resolveFlush: () => void = () => {};
  const flushed = new Promise<DraftRevisionSnapshot>((resolve) => {
    resolveFlush = () => resolve(snapshot);
  });
  (session as unknown as { draftMachine: unknown }).draftMachine = {
    append: vi.fn(),
    flush: vi.fn(() => flushed),
    close: vi.fn(),
    pendingRawChars: () => 0,
  };
  emit(socket, { type: 'transcript_final', text: '你好，世界。' });
  if (options.stop) {
    emit(socket, { type: 'stop' });
    await flushMicrotasks();
    expect(types(socket)).toEqual(['ready', 'transcript', 'refining']);
  }
  return { resolveFlush };
}

describe('SpeechFlowSession 关停排空', () => {
  afterEach(() => {
    vi.useRealTimers();
    recordMock.mockClear();
    __resetSpeechFlowShutdownForTests();
  });

  it('[speech.shutdown-drains-refining-run] stop 后整理中注入关停：refined 仍携带整理结果送达，且先于关闭', async () => {
    const socket = new FakeSocket();
    const run = await startRun(socket, { stop: true });

    let drained = false;
    const drain = drainSpeechFlowSessions(SPEECH_FLOW_SHUTDOWN_DRAIN_MS).then(() => {
      drained = true;
    });
    await flushMicrotasks();

    expect(drained).toBe(false);
    expect(socket.close).not.toHaveBeenCalled();

    run.resolveFlush();
    await drain;

    expect(types(socket)).toEqual(['ready', 'transcript', 'refining', 'refined']);
    expect(parsed(socket).at(-1)).toMatchObject({ type: 'refined', refinedText: '你好，世界。' });
    expect(socket.close).toHaveBeenCalledWith(1000);
    expect(recordMock).toHaveBeenCalledOnce();
    expect(metrics.counts()).toEqual([['VoiceFlow', { Outcome: 'completed' }]]);
  });

  it('[speech.shutdown-fails-open-run] 还在转录的 run 收到关停：以可重试 upstream_unavailable 终止，不计量', async () => {
    const socket = new FakeSocket();
    await startRun(socket, { stop: false });

    await drainSpeechFlowSessions(SPEECH_FLOW_SHUTDOWN_DRAIN_MS);

    expect(parsed(socket).at(-1)).toMatchObject({
      type: 'error',
      reason: 'upstream_unavailable',
      retryable: true,
    });
    expect(socket.close).toHaveBeenCalledWith(1000);
    expect(recordMock).not.toHaveBeenCalled();
    // The termination caused by release emptying is not a failure, and does not count towards the failure rate mentioned earlier.
    expect(metrics.counts()).toEqual([]);
  });

  it('[speech.shutdown-budget-terminates] 预算用尽整理仍未完成：以可重试错误终态收尾而不是断连，且不计量', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const run = await startRun(socket, { stop: true });

    const drain = drainSpeechFlowSessions(SPEECH_FLOW_SHUTDOWN_DRAIN_MS);
    await vi.advanceTimersByTimeAsync(SPEECH_FLOW_SHUTDOWN_DRAIN_MS - 1);

    expect(socket.close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await drain;

    expect(parsed(socket).at(-1)).toMatchObject({
      type: 'error',
      reason: 'upstream_unavailable',
      retryable: true,
    });
    expect(socket.close).toHaveBeenCalledOnce();

    // The late-organized results will not be issued as the second final state, nor will they be measured.
    run.resolveFlush();
    await flushMicrotasks();

    expect(types(socket).filter((type) => type === 'refined')).toHaveLength(0);
    expect(recordMock).not.toHaveBeenCalled();
  });

  it('排空预算与 deployment registration 的 drainBudgetMs 同值', () => {
    expect(SPEECH_FLOW_SHUTDOWN_DRAIN_MS).toBe(10_000);
  });
});
