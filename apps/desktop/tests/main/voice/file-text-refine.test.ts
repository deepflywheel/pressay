import {
  SPEECH_FLOW_CONNECT_TIMEOUT_MS,
  SPEECH_FLOW_REFINE_TIMEOUT_MS,
  type SpeechRunConfig,
} from '@pressay/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Independent step of the file text channel: Historical pages actively retry after recognition.
 * Use the same file for task assignment and text organization channels. `start` → `ready` → `stop` → `refined` to retrieve the final draft.
 * Same contract as automatic file recovery within run; here, the protocol order, failure classification, timeout, abort, and main text are not logged.
 */
const api = vi.hoisted(() => ({
  createFileVoiceRun: vi.fn(),
  voiceWebSocketUrl: vi.fn(
    (path: string, ticket: string) => `wss://pressay.invalid${path}?ticket=${ticket}`,
  ),
}));
const auth = vi.hoisted(() => ({ invalidateSession: vi.fn() }));
const logger = vi.hoisted(() => ({ event: vi.fn(), log: vi.fn() }));
vi.mock('../../../src/main/api/api-client.js', () => ({ apiClient: api }));
vi.mock('../../../src/main/account/auth-store.js', () => ({ authStore: auth }));
vi.mock('../../../src/main/diagnostics/logger.js', () => ({ logger }));
const { refineFileTranscript } = await import('../../../src/main/voice/file-text-refine.js');

class FakeSocket {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  readonly sent: unknown[] = [];
  closed = false;
  constructor(readonly url: string) {}
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  open(): void {
    this.onopen?.({});
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const taskId = '539d3965-42c8-41eb-9e07-d2ba9fedbd6f';
const config: SpeechRunConfig = {
  mode: 'dictation',
  outputLanguage: 'auto',
  displayLocale: 'zh-CN',
  spokenLanguages: ['zh'],
  vocabulary: [],
};
const issued = {
  ok: true,
  data: {
    runId: 'wire-run',
    channelPath: '/ws/speech/runs/wire-run',
    ticket: 'text-ticket',
    providerGrant: null,
  },
};
const refined = {
  type: 'refined',
  refinedText: '整理好的成稿。',
  detectedLanguage: 'zh',
  wordCount: 6,
  quality: 'formatted',
};
let sockets: FakeSocket[];
let abort: AbortController;
const start = () =>
  refineFileTranscript({
    token: 'session-token',
    requestId: 'attempt:file',
    taskId,
    transcript: '嗯整段识别原话',
    config,
    signal: abort.signal,
    openSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
  });
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  sockets = [];
  abort = new AbortController();
  api.createFileVoiceRun.mockResolvedValue(issued);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('文件文字通道', () => {
  it('领取文字票据后 start → ready → stop → refined：整段文字随领票交出，通道上不发转录事件', async () => {
    const pending = start();
    await settle();

    expect(api.createFileVoiceRun).toHaveBeenCalledExactlyOnceWith(
      'session-token',
      'attempt:file',
      taskId,
      '嗯整段识别原话',
    );
    const socket = sockets[0]!;

    expect(socket.url).toBe('wss://pressay.invalid/ws/speech/runs/wire-run?ticket=text-ticket');
    expect(socket.sent).toEqual([]);
    socket.open();

    expect(socket.sent).toEqual([{ type: 'start', config }]);
    socket.receive({ type: 'ready' });

    expect(socket.sent).toEqual([{ type: 'start', config }, { type: 'stop' }]);
    // Intermediate messages do not affect the final state.
    socket.receive({ type: 'refining' });
    socket.receive(refined);

    await expect(pending).resolves.toEqual({
      ok: true,
      text: '整理好的成稿。',
      wordCount: 6,
      detectedLanguage: 'zh',
    });
    expect(socket.closed).toBe(true);
    // Identifying text and finalizing the content is user-generated: no logs are recorded.
    const logged = JSON.stringify([logger.event.mock.calls, logger.log.mock.calls]);
    for (const secret of ['识别原话', '成稿', 'text-ticket']) expect(logged).not.toContain(secret);
  });

  it('额度用完原样回报，会话失效时作废本机会话；其余领票失败都是整理未成功，且不建连接', async () => {
    api.createFileVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 402,
      code: 'quota_exhausted',
      action: 'wait_quota',
    });

    await expect(start()).resolves.toEqual({ ok: false, reason: 'quota_exhausted' });
    api.createFileVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 401,
      code: 'unauthorized',
      action: 'reauth',
    });

    await expect(start()).resolves.toEqual({ ok: false, reason: 'failed' });
    expect(auth.invalidateSession).toHaveBeenCalledOnce();
    api.createFileVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: 'conflict',
      action: 'give_up',
    });

    await expect(start()).resolves.toEqual({ ok: false, reason: 'failed' });
    // Tickets with ASR credentials are not text-based channels.
    api.createFileVoiceRun.mockResolvedValueOnce({
      ok: true,
      data: { ...issued.data, providerGrant: { provider: 'soniox' } },
    });

    await expect(start()).resolves.toEqual({ ok: false, reason: 'failed' });
    expect(sockets).toHaveLength(0);
  });

  it.each([
    [
      '模型硬失败后的原文保全不是成稿',
      (socket: FakeSocket) => socket.receive({ ...refined, quality: 'raw_recovery' }),
    ],
    [
      '通道报错',
      (socket: FakeSocket) =>
        socket.receive({
          type: 'error',
          reason: 'upstream_unavailable',
          message: 'x',
          retryable: true,
        }),
    ],
    ['协议不匹配', (socket: FakeSocket) => socket.receive({ type: 'refined', refinedText: '' })],
    ['连接中断', (socket: FakeSocket) => socket.onclose?.({})],
    ['连接出错', (socket: FakeSocket) => socket.onerror?.({})],
  ])('%s：整理未成功', async (_name, fail) => {
    const pending = start();
    await settle();
    const socket = sockets[0]!;
    socket.open();
    socket.receive({ type: 'ready' });
    fail(socket);

    await expect(pending).resolves.toEqual({ ok: false, reason: 'failed' });
    expect(socket.closed).toBe(true);
  });

  it('建连与整理各有超时：就绪前按建连预算，就绪后重新按整理预算计', async () => {
    const connecting = start();
    await settle();
    sockets[0]!.open();
    await vi.advanceTimersByTimeAsync(SPEECH_FLOW_CONNECT_TIMEOUT_MS);

    await expect(connecting).resolves.toEqual({ ok: false, reason: 'failed' });

    const refining = start();
    await settle();
    const socket = sockets[1]!;
    socket.open();
    await vi.advanceTimersByTimeAsync(SPEECH_FLOW_CONNECT_TIMEOUT_MS - 1);
    socket.receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(SPEECH_FLOW_REFINE_TIMEOUT_MS - 1);
    socket.receive(refined);

    await expect(refining).resolves.toMatchObject({ ok: true });

    const stalled = start();
    await settle();
    sockets[2]!.open();
    sockets[2]!.receive({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(SPEECH_FLOW_REFINE_TIMEOUT_MS);

    await expect(stalled).resolves.toEqual({ ok: false, reason: 'failed' });
    expect(sockets[2]!.closed).toBe(true);
  });

  it('账户切换或取消：中止信号关闭通道，迟到的终态不再生效；领票前已中止则不发请求', async () => {
    const pending = start();
    await settle();
    const socket = sockets[0]!;
    socket.open();
    socket.receive({ type: 'ready' });
    abort.abort();

    await expect(pending).resolves.toEqual({ ok: false, reason: 'failed' });
    expect(socket.closed).toBe(true);
    expect(socket.onmessage).toBeNull();

    api.createFileVoiceRun.mockClear();

    await expect(start()).resolves.toEqual({ ok: false, reason: 'failed' });
    expect(api.createFileVoiceRun).not.toHaveBeenCalled();
  });
});
