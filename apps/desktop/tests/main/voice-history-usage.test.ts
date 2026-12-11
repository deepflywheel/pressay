import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Desktop usage statistics follow delivery, not history: the history retention period and history
 * write failures must not decide whether a delivered task counts its dictionary terms.
 */

const mocks = vi.hoisted(() => ({
  appendEntry: vi.fn((_entry: unknown): 'inserted' | 'duplicate' | 'not-kept' => 'inserted'),
  noteTaskUsage: vi.fn(),
  syncRequest: vi.fn(async () => undefined),
  logEvent: vi.fn(),
}));

vi.mock('../../src/main/storage/history-store.js', () => ({
  historyStore: { appendEntry: mocks.appendEntry },
}));
vi.mock('../../src/main/dictionary/dictionary-store.js', () => ({
  dictionaryStore: { noteTaskUsage: mocks.noteTaskUsage },
}));
vi.mock('../../src/main/dictionary/dictionary-sync.js', () => ({
  dictionarySync: { request: mocks.syncRequest },
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { event: mocks.logEvent },
}));

const { recordVoiceHistory } = await import('../../src/main/history/voice-history.js');
type Outcome = Parameters<typeof recordVoiceHistory>[0];

const OUTCOME = {
  runId: 'run-1',
  serverRunId: 'server-run-1',
  text: '今天又提到了飞轮。',
  inputMode: 'dictation',
  detectedLanguage: 'zh',
  durationMs: 1_000,
} as unknown as Outcome;

function record(status: 'inserted' | 'copied' | 'failed' | 'closed'): string | null {
  return recordVoiceHistory(OUTCOME, status, {
    appName: 'Notes',
    asrComplete: true,
    ownerGuard: { valid: () => true } as never,
    traceContext: null,
  });
}

beforeEach(() => {
  mocks.appendEntry.mockReset().mockReturnValue('inserted');
  mocks.noteTaskUsage.mockReset();
  mocks.syncRequest.mockClear();
  mocks.logEvent.mockClear();
});

describe('桌面使用统计跟随交付而非历史', () => {
  it('写入宿主成功后按服务端运行 ID 统计一次，且不直接请求同步', () => {
    expect(record('inserted')).toBe('server-run-1');

    expect(mocks.noteTaskUsage).toHaveBeenCalledExactlyOnceWith('server-run-1', OUTCOME.text);
    expect(mocks.syncRequest).not.toHaveBeenCalled();
  });

  it('复制到剪贴板也算交付，同样统计', () => {
    record('copied');

    expect(mocks.noteTaskUsage).toHaveBeenCalledOnce();
  });

  it('历史保留设为「不保留」时，交付的任务仍然统计', () => {
    mocks.appendEntry.mockReturnValue('not-kept');

    expect(record('inserted')).toBeNull();
    expect(mocks.noteTaskUsage).toHaveBeenCalledOnce();
  });

  it('历史写入抛错时，交付的任务仍然统计', () => {
    mocks.appendEntry.mockImplementation(() => {
      throw new Error('disk full');
    });

    expect(record('inserted')).toBeNull();
    expect(mocks.noteTaskUsage).toHaveBeenCalledOnce();
  });

  it('历史已有同一 ID（重放交付）时不再统计', () => {
    mocks.appendEntry.mockReturnValue('duplicate');

    record('inserted');

    expect(mocks.noteTaskUsage).not.toHaveBeenCalled();
  });

  it('未交付的失败与关闭结果不统计', () => {
    record('failed');
    record('closed');

    expect(mocks.noteTaskUsage).not.toHaveBeenCalled();
  });

  it('账户在落盘前已变化时既不写历史也不统计', () => {
    const id = recordVoiceHistory(OUTCOME, 'inserted', {
      appName: null,
      asrComplete: true,
      ownerGuard: { valid: () => false } as never,
      traceContext: null,
    });

    expect(id).toBeNull();
    expect(mocks.appendEntry).not.toHaveBeenCalled();
    expect(mocks.noteTaskUsage).not.toHaveBeenCalled();
  });
});
