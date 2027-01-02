import { afterEach, expect, it, vi } from 'vitest';
import {
  CREATE_SPEECH_RUN_REQUEST_SCHEMA,
  SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA,
  deepStrict,
} from '@pressay/contracts';
import {
  ticketAllowsFile,
  ticketAction,
} from '../../harmony/entry/src/main/ets/ime/VoiceRunPolicy';

const { request, socket } = vi.hoisted(() => ({
  request: vi.fn(),
  socket: { on: vi.fn(), send: vi.fn(async (_data: string) => true), connect: vi.fn() },
}));
vi.mock('@ohos.net.webSocket', () => ({ default: { createWebSocket: () => socket } }));
vi.mock('@ohos.net.http', () => ({
  default: {
    RequestMethod: {},
    HttpDataType: {},
    createHttp: () => ({ request, destroy: vi.fn() }),
  },
}));
vi.mock('@ohos.bundle.bundleManager', () => ({
  default: { BundleFlag: {}, getBundleInfoForSelfSync: () => ({}) },
}));
vi.mock('@ohos.multimedia.audio', () => ({ default: {} }));
vi.mock('@ohos.util', () => ({ default: {} }));
vi.mock('@ohos.hilog', () => ({ default: { info: vi.fn() } }));
vi.mock('libpressay_codec.so', () => ({ finish: () => new Uint8Array() }));
vi.mock('../../harmony/entry/src/main/ets/ime/HostCaptureLink', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/LocalRecorder', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/FileTranscription', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/ime/ProviderAdapters', () => ({
  SUPPORTED_PROVIDER_IDS: ['soniox'],
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

async function session(mode = 'dictation') {
  const path = '../../harmony/entry/src/main/ets/ime/ImeVoiceSession';
  const { ImeVoiceSession } = await import(path);
  const auth = { ownerId: 'owner', accessToken: 'current' };
  const voice = new ImeVoiceSession(
    { authSnapshot: () => auth, hasDataSendingConsent: () => true },
    'pressay-harmony/1.0.0',
    'en-US',
    { onLive: vi.fn() },
  );
  Object.assign(voice, {
    auth,
    mode,
    config: {
      mode: mode === 'command' ? mode : 'dictation',
      outputLanguage: mode === 'translation' ? 'en' : 'auto',
      displayLocale: 'en-US',
      spokenLanguages: ['en'],
      vocabulary: [],
    },
  });
  return voice;
}

function messages() {
  return socket.send.mock.calls.map(([data]) =>
    deepStrict(SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA).parse(JSON.parse(data)),
  );
}

it.each(['dictation', 'translation', 'command'])(
  '鸿蒙 %s 接续重试复用请求标识，换票后重置，指令不协商分段',
  async (mode) => {
    const voice = await session(mode);
    request.mockResolvedValue({ responseCode: 503, result: '{}' });
    voice.serverFileCapability = true;
    voice.rememberTicket({ ticket: 'first-ticket-0001' });
    await voice.requestTicket('current', 'one');
    await voice.requestTicket('current', 'two', 'soniox');
    voice.rememberTicket({ ticket: 'second-ticket-0002' });
    await voice.requestTicket('current', 'three');
    const bodies = request.mock.calls.map(([, options]) => {
      expect(options.header['X-DF-Speech-Flow']).toBe(mode === 'command' ? undefined : 'segmented');
      return CREATE_SPEECH_RUN_REQUEST_SCHEMA.parse({ body: JSON.parse(options.extraData) }).body;
    });
    expect(bodies.map((body) => [body.requestId, body.continuationTicket])).toEqual([
      ['one', 'first-ticket-0001'],
      ['one', 'first-ticket-0001'],
      ['three', 'second-ticket-0002'],
    ]);
  },
);

it.each(['dictation', 'translation'])(
  '鸿蒙 %s 分段接续只重发快照游标后的原文，截止时保留临时尾部，忽略迟到的终稿',
  async (mode) => {
    vi.useFakeTimers();
    const voice = await session(mode);
    Object.assign(voice, {
      everActive: true,
      acceptedRawChars: 3,
      formatted: '甲😀。',
      committedRaw: '甲😀乙',
      finals: [{ text: '甲😀乙', language: 'zh', sequence: 1, localOnly: true }],
    });
    voice.openPressaySocket({ segmented: true, ticket: 'test', channelPath: '/test' });
    socket.on.mock.calls.find(([event]) => event === 'open')![1]();
    voice.onPressayMessage({ type: 'ready' });
    voice.onProviderEvent({ kind: 'transcript', isFinal: false, text: '丙' });
    Object.assign(voice, {
      active: true,
      confirmed: true,
      closeMicrophone: async () => {},
      finishHostCapture: async () => {},
      callbacks: { ...voice.callbacks, onPhase: vi.fn(), onStopped: vi.fn() },
      startedAt: Date.now() - 1000,
      adapter: { finishMessages: () => [] },
      drain: () => true,
    });
    await voice.stop();
    expect(voice.callbacks.onStopped).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(14999);
    expect(messages().some((message) => (message as { type?: string }).type === 'stop')).toBe(
      false,
    );
    await vi.advanceTimersByTimeAsync(1);
    voice.onProviderEvent({ kind: 'transcript', isFinal: true, text: '迟到' });
    await voice.textQueue;
    expect(messages()).toMatchObject([
      {
        type: 'start',
        config: { flow: 'segmented', resume: { formattedText: '甲😀。', acceptedRawChars: 3 } },
      },
      { type: 'transcript_final', text: '乙' },
      { type: 'recording_stopped' },
      { type: 'stop', completion: 'deadline', pendingText: '丙' },
    ]);
    expect(voice.formedText()).toBe('甲😀。乙丙');
  },
);

it('鸿蒙指令即使收到分段标志也只在服务端回显全部稳定转录后发送普通停止消息', async () => {
  vi.useFakeTimers();
  const voice = await session('command');
  voice.openPressaySocket({ segmented: true, ticket: 'test', channelPath: '/test' });
  socket.on.mock.calls.find(([event]) => event === 'open')![1]();
  voice.onPressayMessage({ type: 'ready' });
  voice.onProviderEvent({ kind: 'transcript', isFinal: true, text: 'run', language: 'en' });
  voice.finishRequested = true;
  voice.onProviderEvent({ kind: 'finalized' });
  await voice.textQueue;
  expect(messages().map((m) => (m as { type: string }).type)).toEqual([
    'start',
    'transcript_final',
  ]);
  expect(JSON.parse(socket.send.mock.calls[0]![0]).config.flow).toBeUndefined();
  voice.onPressayMessage({ type: 'transcript', committedText: 'run' });
  await voice.textQueue;
  expect(messages().at(-1)).toEqual({ type: 'stop' });
});

it('鸿蒙首次取票拒绝不能转文件，接续仅在明确拒绝或允许重试时恢复，401 优先重新登录', () => {
  expect(ticketAllowsFile(403, 'forbidden', false)).toBe(false);
  expect(ticketAllowsFile(403, 'forbidden', true)).toBe(true);
  expect(ticketAllowsFile(403, 'client_unsupported', true)).toBe(false);
  expect(ticketAllowsFile(429, 'quota_exhausted', false)).toBe(true);
  expect(ticketAllowsFile(429, 'quota_exhausted', true)).toBe(false);
  expect(ticketAllowsFile(400, 'invalid_request', false)).toBe(false);
  expect(ticketAllowsFile(503, 'upstream_unavailable', false)).toBe(true);
  expect(ticketAction(401, 'upstream_unavailable')).toBe('reauth');
});

it('arms the non-segmented watchdog once, when stop goes on the wire', async () => {
  vi.useFakeTimers();
  const voice = await session('command');
  Object.assign(voice, {
    pressayReady: true,
    sendText: vi.fn(),
    notifyStopped: vi.fn(),
    fail: vi.fn(),
  });
  voice.sendStop();
  expect(voice.sendText).toHaveBeenCalledWith({ type: 'stop' });
  await vi.advanceTimersByTimeAsync(19999);
  voice.sendStop();
  expect(voice.fail).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(voice.fail).toHaveBeenCalledExactlyOnceWith('refineTimeout', 'timeout');
});
