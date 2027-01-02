import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { failMove, encoded } = vi.hoisted(() => ({
  failMove: vi.fn(),
  encoded: vi.fn(),
}));

vi.mock('@ohos.file.fs', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  return {
    default: {
      OpenMode: {
        CREATE: fs.constants.O_CREAT,
        WRITE_ONLY: fs.constants.O_WRONLY,
        READ_WRITE: fs.constants.O_RDWR,
        TRUNC: fs.constants.O_TRUNC,
        APPEND: fs.constants.O_APPEND,
      },
      openSync: (name: string, flags: number) => ({
        fd: fs.openSync(name, flags),
        tryLock: vi.fn(),
      }),
      closeSync: (file: { fd: number }) => fs.closeSync(file.fd),
      writeSync: (fd: number, data: ArrayBuffer) => fs.writeSync(fd, new Uint8Array(data)),
      fsyncSync: fs.fsyncSync,
      accessSync: fs.existsSync,
      mkdirSync: (name: string, recursive = false) => fs.mkdirSync(name, { recursive }),
      rmdirSync: (name: string) => fs.rmSync(name, { recursive: true }),
      readTextSync: (name: string) => fs.readFileSync(name, 'utf8'),
      renameSync: fs.renameSync,
      unlinkSync: fs.unlinkSync,
      statSync: fs.statSync,
      listFileSync: fs.readdirSync,
      moveDirSync: (from: string, to: string) => {
        failMove();
        fs.renameSync(from, path.join(to, path.basename(from)));
      },
      moveFileSync: fs.renameSync,
    },
  };
});
vi.mock('@ohos.hilog', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@ohos.util', () => ({
  default: {
    generateRandomUUID: () => 'fixture',
    TextEncoder: class {
      encodeInto(value: string) {
        return new TextEncoder().encode(value);
      }
    },
  },
}));
vi.mock('@ohos.security.cryptoFramework', async () => {
  const { createHash } = await import('node:crypto');
  return {
    default: {
      createMd: () => {
        const hash = createHash('sha256');
        return {
          updateSync: ({ data }: { data: Uint8Array }) => hash.update(data),
          digestSync: () => ({ data: hash.digest() }),
        };
      },
    },
  };
});
vi.mock('libpressay_codec.so', async () => ({
  countWords: (await import('@pressay/word-count')).countWords,
  open: () => 1,
  free: vi.fn(),
  write: (_encoder: number, bytes: ArrayBuffer) => {
    encoded();
    return bytes;
  },
  finish: () => new ArrayBuffer(0),
}));
vi.mock('@ohos.net.http', () => ({ default: {} }));
vi.mock('@ohos.net.webSocket', () => ({ default: {} }));
vi.mock('@ohos.multimedia.audio', () => ({ default: {} }));
vi.mock('@ohos.bundle.bundleManager', () => ({
  default: { BundleFlag: {}, getBundleInfoForSelfSync: () => ({}) },
}));
vi.mock('../../harmony/entry/src/main/ets/pressay/FileTranscription', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/ime/ProviderAdapters', () => ({}));

const rootPath = '../../harmony/entry/src/main/ets';
const id = '11111111-1111-4111-8111-111111111111';
const login = { userId: 'a', session: { accessToken: 'first' } };
const first = { ownerId: 'a', accessToken: 'first' };
const row = {
  id,
  status: 'closed',
  text: '应删除',
  appName: null,
  detectedLanguage: null,
  durationMs: 15,
  wordCount: 3,
  createdAt: '2026-01-01T12:00:00Z',
};
let directory: string;
beforeEach(() => {
  directory = nodeFs.mkdtempSync(join(tmpdir(), 'pressay-harmony-'));
  failMove.mockReset();
  encoded.mockClear();
});
afterEach(() => {
  nodeFs.rmSync(directory, { recursive: true, force: true });
});

async function fixture() {
  const { PressayStore } = await import(rootPath + '/pressay/PressayStore');
  const { RecordingStore } = await import(rootPath + '/pressay/RecordingStore');
  const filesDir = join(directory, 'app');
  const group = join(directory, 'shared');
  const context = { filesDir, getGroupDir: async () => group };
  const store = new PressayStore(join(filesDir, 'pressay'));
  const setRetention = (historyRetention: string) =>
    store.writeState(store.accountFile('a'), JSON.stringify({ preferences: { historyRetention } }));
  store.writeState(store.authFile, JSON.stringify(login));
  setRetention('forever');
  const recordings = new RecordingStore(store);
  return { PressayStore, context, filesDir, store, setRetention, recordings };
}

it('键盘记录在永久保留下删除时立即从文件抹去正文，保留其他记录并阻止迟到的追加', async () => {
  const { store } = await fixture();
  expect(store.appendKeyboardHistory('a', row)).toBe(true);
  expect(store.appendKeyboardHistory('a', { ...row, id: 'other', text: '其他' })).toBe(true);
  store.writeHistory('a', JSON.stringify({ id, deletedAt: new Date().toISOString() }));
  const raw = nodeFs.readFileSync(store.keyboardHistoryFile('a'), 'utf8');
  expect(raw).not.toContain('应删除');
  expect(raw).toContain('其他');
  expect(store.appendKeyboardHistory('a', row)).toBe(false);
});

it('永久保留下离线删除待放弃的录音时不保留恢复文本且清理意图不超过一天', async () => {
  const { recordings } = await fixture();
  expect(recordings.begin('a', id, 'dictation')).toBe(true);
  recordings.update('a', id, {
    state: 'recovered',
    recoveredText: '删除的原文',
    attemptRequestId: 'attempt',
    abandonRequested: true,
  });
  recordings.remove('a', id);
  const [stub] = recordings.list('a');
  expect(stub.attemptRequestId).toBe('attempt');
  expect(stub.recoveredText).toBeUndefined();
  expect(
    nodeFs.readFileSync(join(recordings.directory('a', id), 'recording.json'), 'utf8'),
  ).not.toContain('删除的原文');
  recordings.write('a', { ...stub, createdAt: new Date(Date.now() - 86400001).toISOString() });
  expect(recordings.list('a')).toEqual([]);
  expect(recordings.read('a', id)).toBeNull();
});

it('录制中关闭保留后立即恢复永久保存，原录音已删除且下一帧和尾页都不再写入', async () => {
  const { recordings, setRetention } = await fixture();
  const { LocalRecorder } = await import(rootPath + '/pressay/LocalRecorder');
  const recorder = LocalRecorder.start(recordings, 'a', id, 'dictation');
  recorder.append(new Uint8Array(640));
  expect(recordings.audioBytes('a', id)).toBe(640);
  setRetention('none');
  expect(recordings.list('a')).toEqual([]);
  expect(recordings.audioBytes('a', id)).toBe(0);
  setRetention('forever');
  recorder.append(new Uint8Array(640));
  expect(recorder.finish(true)).toBeNull();
  expect(encoded).toHaveBeenCalledOnce();
  expect(recordings.read('a', id)).toBeNull();
});

it('输入法先启动并创建共享目录，主应用迁移失败后重启仍能找回账号、键盘历史和录音', async () => {
  const { PressayStore, context, filesDir, store, recordings } = await fixture();
  store.appendKeyboardHistory('a', row);
  recordings.begin('a', id, 'dictation');
  nodeFs.writeFileSync(recordings.audioFile('a', id), 'audio');
  const keyboard = await PressayStore.open(context);
  expect(keyboard.authSnapshot().ownerId).toBeNull();
  failMove.mockImplementationOnce(() => {
    throw new Error('busy');
  });
  await expect(PressayStore.open(context, filesDir)).rejects.toThrow('busy');
  expect(store.authSnapshot()).toEqual(first);
  const host = await PressayStore.open(context, filesDir);
  expect(host.authSnapshot()).toEqual(first);
  expect(keyboard.keyboardHistory('a')).toContain(row.text);
  expect(
    nodeFs.readFileSync(join(host.accountDirectory('a'), 'recordings', id, 'audio.ogg'), 'utf8'),
  ).toBe('audio');
  host.writeState(host.authFile, null);
  expect((await PressayStore.open(context, filesDir)).authSnapshot().ownerId).toBeNull();
});

it('迁移时共享目录已有另一登录与同名日志，保留当前账号并幂等合并历史', async () => {
  const { PressayStore, context, filesDir, store } = await fixture();
  store.appendKeyboardHistory('a', row);
  const shared = await PressayStore.open(context);
  shared.writeState(
    shared.authFile,
    JSON.stringify({ userId: 'b', session: { accessToken: 'second' } }),
  );
  shared.writeAtomic(
    shared.keyboardHistoryFile('a'),
    JSON.stringify({ ...row, id: 'other', text: '另一条' }) + '\n',
  );
  await PressayStore.open(context, filesDir);
  await PressayStore.open(context, filesDir);
  expect(shared.authSnapshot().ownerId).toBe('b');
  expect(
    shared
      .keyboardHistory('a')
      .split('\n')
      .map((line: string) => JSON.parse(line))
      .map((entry: { id: string }) => entry.id)
      .sort(),
  ).toEqual([id, 'other']);
  shared.writeState(shared.authFile, null);
  expect((await PressayStore.open(context, filesDir)).authSnapshot().ownerId).toBeNull();
});

async function activeVoice() {
  const { store } = await fixture();
  store.writeState(store.deviceFile, JSON.stringify({ consentOwnerIds: [first.ownerId] }));
  const { ImeVoiceSession } = await import(rootPath + '/ime/ImeVoiceSession');
  const callbacks = { onLevel: vi.fn(), onDone: vi.fn(), onFailed: vi.fn(), onPhase: vi.fn() };
  const { ProviderWrites } = await import(rootPath + '/ime/VoiceRunPolicy');
  const send = vi.fn(async () => true);
  const close = vi.fn(async () => undefined);
  const session = Object.assign(new ImeVoiceSession(store, 'client', 'en-US', callbacks), {
    auth: first,
    confirmed: true,
    active: true,
    encoder: 1,
    adapter: { networkFrameBytes: 640 },
    providerSocket: { send, close },
    providerWrites: new ProviderWrites(() => {
      throw new Error('unexpected write failure');
    }),
    pressaySocket: { send: vi.fn(), close },
    pressayReady: true,
  });
  return { session, store, send, close, callbacks };
}

it.each([
  ['退出', null],
  ['原账号重新登录', JSON.stringify({ ...login, session: { accessToken: 'new' } })],
])('键盘挂起后主应用%s，旧语音流在下一帧前关闭且不再传输', async (_, auth) => {
  const { session, store, send, close } = await activeVoice();
  session.onPcm(new Uint8Array(640));
  expect(send).toHaveBeenCalledOnce();
  store.writeState(store.authFile, auth);
  session.onPcm(new Uint8Array(640));
  expect(send).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledTimes(2);
  expect(session.running).toBe(false);
});

it('同一登录撤回数据发送许可后，下一帧不再上传且不误删登录', async () => {
  const { session, store, send, close } = await activeVoice();
  session.onPcm(new Uint8Array(640));
  expect(send).toHaveBeenCalledOnce();
  store.writeState(store.deviceFile, JSON.stringify({ consentOwnerIds: [] }));
  session.onPcm(new Uint8Array(640));
  expect(send).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledTimes(2);
  expect(session.running).toBe(false);
  expect(store.authSnapshot()).toEqual(first);
});

it('指令断流后只能识别后半句且无法整段恢复，停止时拒绝改写并关闭连接', async () => {
  const { session, callbacks, close } = await activeVoice();
  Object.assign(session, { mode: 'command', knownAudioGap: true, committedRaw: '删除价格' });
  await session.stop();
  expect(callbacks.onFailed).toHaveBeenCalledOnce();
  expect(callbacks.onDone).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(2);
});

it.each([
  [401, 'unauthorized'],
  [403, 'forbidden'],
  [403, 'client_unsupported'],
  [429, 'quota_exhausted'],
] as const)('键盘重连申请的是新票据，收到 %i %s 时不再重试或走文件恢复', async (status, code) => {
  const { session, callbacks } = await activeVoice();
  const recover = vi.fn();
  const requestTicket = vi.fn(async () => ({ kind: 'http', status, code, message: '拒绝' }));
  Object.assign(session, {
    reconnecting: true,
    canRecoverFile: () => true,
    enterFileMode: recover,
    requestTicket,
  });
  await session.reconnect();
  expect(requestTicket).toHaveBeenCalledOnce();
  expect(recover).not.toHaveBeenCalled();
  expect(callbacks.onFailed).toHaveBeenCalledOnce();
  expect(session.running).toBe(false);
});

it('指令断流但允许恢复，停止后仅启动整段录音恢复', async () => {
  const { session, callbacks } = await activeVoice();
  const recover = vi.fn();
  Object.assign(session, {
    mode: 'command',
    knownAudioGap: true,
    canRecoverFile: () => true,
    recoverFromFile: recover,
  });
  await session.stop();
  expect(recover).toHaveBeenCalledOnce();
  expect(callbacks.onDone).not.toHaveBeenCalled();
  expect(callbacks.onFailed).not.toHaveBeenCalled();
  session.cancel();
});

it('收到迟到的整理结果时即使已知指令存在缺口也不能完成改写', async () => {
  const { session, callbacks } = await activeVoice();
  Object.assign(session, { mode: 'command', knownAudioGap: true });
  session.onPressayMessage({ type: 'refined', refinedText: '删除价格' });
  expect(callbacks.onDone).not.toHaveBeenCalled();
  expect(callbacks.onFailed).toHaveBeenCalledOnce();
});

it('保留网络失败时不足一秒的有效录音', async () => {
  const { session, store } = await activeVoice();
  const { RecordingStore } = await import(rootPath + '/pressay/RecordingStore');
  const { LocalRecorder } = await import(rootPath + '/pressay/LocalRecorder');
  const recordings = new RecordingStore(store);
  const recorder = LocalRecorder.start(recordings, 'a', id, 'translation');
  recorder.append(new Uint8Array(640));
  Object.assign(session, { recorder, recording: { store: recordings, id } });
  session.fail('offline', 'error', 'network_unavailable', false);
  expect(recordings.read('a', id)).toMatchObject({
    sampleCount: 320,
    inputMode: 'translation',
    state: 'incomplete',
  });
  expect(session.recordingId).toBe(id);
});

it('进入安全输入时丢弃本地录音，不发取消消息也不封存音频', async () => {
  const { session, store } = await activeVoice();
  const { RecordingStore } = await import(rootPath + '/pressay/RecordingStore');
  const { LocalRecorder } = await import(rootPath + '/pressay/LocalRecorder');
  const recordings = new RecordingStore(store);
  const recorder = LocalRecorder.start(recordings, 'a', id, 'dictation');
  recorder.append(new Uint8Array(640));
  const socket = session.pressaySocket;
  Object.assign(session, { recorder, recording: { store: recordings, id } });
  session.cancel(true);
  expect(socket.send).not.toHaveBeenCalled();
  expect(session.recordingId).toBe('');
  expect(recordings.audioBytes('a', id)).toBe(0);
  expect(recordings.list('a')).toEqual([]);
});

it('鸿蒙键盘已携带接续票据，接续被明确拒绝且允许文件恢复时只恢复一次', async () => {
  const { session, callbacks } = await activeVoice();
  const recover = vi.fn();
  Object.assign(session, {
    reconnecting: true,
    continuationTicket: 'continuation-0001',
    canRecoverFile: () => true,
    enterFileMode: recover,
    requestTicket: async () => ({ kind: 'http', status: 403, code: 'forbidden', message: '拒绝' }),
  });
  await session.reconnect();
  expect(recover).toHaveBeenCalledOnce();
  expect(callbacks.onFailed).not.toHaveBeenCalled();
  session.cancel();
});

it.each([
  ['translation', '你好世界'],
  ['dictation', '你好，世界'],
])('鸿蒙 %s 整理超时保留原始转录，翻译不混入已翻译前缀', async (mode, expected) => {
  const { session, callbacks } = await activeVoice();
  Object.assign(session, {
    mode,
    segmented: true,
    stopped: true,
    asrWinner: 'realtime',
    committedRaw: '你好世',
    pendingSegment: '界',
    formatted: mode === 'translation' ? 'Hello' : '你好，',
    acceptedRawChars: 2,
    finals: [{ text: '你好世', language: 'zh' }],
  });
  session.deliverLocalTranscript();
  expect(callbacks.onDone).toHaveBeenCalledWith(
    expect.objectContaining({
      text: expected,
      transcript: '你好世界',
      quality: 'raw_recovery',
    }),
  );
});

it.each(['空终稿', '错误静音', '文件超时', '文件拒绝'])(
  '鸿蒙分段任务只剩临时尾部时收到%s，交付并区分是否需要核对',
  async (kind) => {
    const { session, callbacks } = await activeVoice();
    Object.assign(session, {
      segmented: true,
      stopped: true,
      asrWinner: kind.startsWith('文件') ? null : 'realtime',
      pendingSegment: '尾部',
      mode: 'dictation',
    });
    if (kind.startsWith('文件')) {
      const attempt = { cancelled: false, session: null };
      Object.assign(session, { fileAttempt: attempt, realtimeDropped: true });
      session.endFileAttempt(attempt, null, kind === '文件拒绝' ? 'rejected' : 'timeout');
    } else {
      session.onPressayMessage(
        kind === '空终稿'
          ? { type: 'refined', refinedText: '' }
          : { type: 'error', reason: 'no_speech_detected' },
      );
    }
    expect(callbacks.onDone).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '尾部',
        quality: 'raw_recovery',
        partialAsr: kind.startsWith('文件'),
      }),
    );
  },
);

it.each(['none', 'forever'])(
  '鸿蒙临时录音在保留期为 %s 时封口后可恢复，更新、列举与清理均不写入磁盘',
  async (retention) => {
    const { recordings, setRetention } = await fixture();
    const { LocalRecorder } = await import(rootPath + '/pressay/LocalRecorder');
    setRetention(retention);
    const recorder = LocalRecorder.start(recordings, 'a', id, 'dictation', true);
    recorder.append(Uint8Array.of(1, 2));
    recorder.append(Uint8Array.of(3, 4));
    expect(() => recordings.transcriptionSource('a', id)).toThrow();
    expect(recorder.finish(true)).toMatchObject({ state: 'sealed', sampleCount: 2 });
    expect(recordings.update('a', id, { taskId: id })).toMatchObject({ taskId: id });
    expect(new Uint8Array(recordings.transcriptionSource('a', id))).toEqual(
      Uint8Array.of(1, 2, 3, 4),
    );
    expect(recordings.list('a')).toEqual([]);
    expect(recordings.audioBytes('a', id)).toBe(0);
    expect(nodeFs.existsSync(recordings.directory('a', id))).toBe(false);
    recorder.discard();
    expect(recordings.read('a', id)).toBeNull();
  },
);

it('鸿蒙同一账户重新登录后旧临时音频不能上传或转为持久历史', async () => {
  const { recordings, store, setRetention } = await fixture();
  const { LocalRecorder } = await import(rootPath + '/pressay/LocalRecorder');
  setRetention('none');
  const recorder = LocalRecorder.start(recordings, 'a', id, 'dictation', true);
  recorder.append(new Uint8Array(640));
  recorder.finish(true);
  setRetention('forever');
  store.writeState(store.authFile, JSON.stringify({ ...login, session: { accessToken: 'new' } }));
  expect(() => recordings.transcriptionSource('a', id)).toThrow();
  expect(recordings.read('a', id)).toBeNull();
  expect(nodeFs.existsSync(recordings.directory('a', id))).toBe(false);
});

it('鸿蒙键盘取消任务会释放内存录音且不向历史报告录音标识', async () => {
  const { session, store } = await activeVoice();
  const { RecordingStore } = await import(rootPath + '/pressay/RecordingStore');
  const { LocalRecorder } = await import(rootPath + '/pressay/LocalRecorder');
  const recordings = new RecordingStore(store);
  const recorder = LocalRecorder.start(recordings, 'a', id, 'command', true);
  recorder.append(new Uint8Array(640));
  Object.assign(session, { recorder, recording: { store: recordings, id } });
  expect(session.recordingId).toBe('');
  session.cancel();
  expect(recordings.read('a', id)).toBeNull();
  expect(nodeFs.existsSync(recordings.directory('a', id))).toBe(false);
});

it('requires the original digest and an exact final Ogg end page even after recovery', async () => {
  const { createHash } = await import('node:crypto');
  const { recordings, setRetention } = await fixture();
  expect(recordings.begin('a', id, 'dictation')).toBe(true);
  const bytes = new Uint8Array(29);
  bytes.set([79, 103, 103, 83, 0, 4]);
  bytes.set([1, 1, 42], 26);
  const save = () => {
    nodeFs.writeFileSync(recordings.audioFile('a', id), bytes);
    recordings.write('a', {
      ...recordings.read('a', id),
      state: 'recovered',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  };
  const read = () => recordings.feedbackAudio('a', id, () => bytes.slice().buffer);
  save();
  expect(read().byteLength).toBe(bytes.length);
  bytes[28] = 43;
  expect(read).toThrow();
  bytes[5] = 0;
  save();
  expect(read).toThrow();
  bytes[5] = 4;
  bytes[27] = 2;
  save();
  expect(read).toThrow();
  bytes[27] = 1;
  save();
  setRetention('none');
  expect(read).toThrow();
});

it.each(['timeout', 'error', 'rejected'] as const)(
  '鸿蒙文件请求 %s 且实时已断开时立即检查原地重试资格',
  async (failure) => {
    const { session, callbacks } = await activeVoice();
    const attempt = { cancelled: false, session: null };
    const offerRetry = vi.fn(() => true);
    Object.assign(session, {
      fileAttempt: attempt,
      realtimeDropped: true,
      stopped: true,
      offerRetry,
    });
    session.diagnostics.beginFile();
    session.diagnostics.reportFile('request');
    session.endFileAttempt(attempt, null, failure);
    expect(offerRetry).toHaveBeenCalledOnce();
    expect(callbacks.onFailed).not.toHaveBeenCalled();
  },
);
