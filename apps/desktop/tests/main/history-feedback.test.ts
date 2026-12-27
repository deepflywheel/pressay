import { publicKey, readContext } from '../support/context-keys.js';
vi.mock('../../src/main/account/account-store.js', () => ({
  accountStore: { get: () => ({ encryptionPublicKey: publicKey }) },
}));
import {
  CREATE_FEEDBACK_REQUEST_SCHEMA,
  FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH,
  FEEDBACK_ENTRY_TEXT_MAX_LENGTH,
  FEEDBACK_MESSAGE_MAX_LENGTH,
  type CreateFeedbackBody,
} from '@pressay/contracts';
import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Main process submission for historical record feedback.
 *
 * Four rules to follow: The request body must be assembled according to the contract (no null values, no truncation due to excessive length, and oral input must always be null); recordings should be submitted first, then directly transmitted, and finally confirmed.
 * Report separately if the recording fails despite the text being delivered; immediately terminate the process if the account is switched or logged out, and no further network activity will occur.
 * Replace network, storage, and host boundaries with proxies, and follow the actual submission logic.
 */
const state = vi.hoisted(() => ({
  epoch: 1,
  ownerId: 'owner' as string | null,
  history: [] as HistoryEntry[],
  recordings: new Map<string, unknown>(),
  audio: null as Uint8Array | null,
  capabilities: { enabled: true, audio: true, maxAudioBytes: 17_280_044 } as {
    enabled: boolean;
    audio: boolean;
    maxAudioBytes: number;
  } | null,
  session: { token: 'session-token', userId: 'owner' } as { token: string; userId: string } | null,
  microphoneDeviceId: null as string | null,
  calls: [] as string[],
  changed: [] as Array<() => void>,
}));
const api = vi.hoisted(() => ({
  createFeedback: vi.fn(),
  uploadFeedbackAudio: vi.fn(),
  confirmFeedbackAudio: vi.fn(),
}));
const logger = vi.hoisted(() => ({ event: vi.fn(), log: vi.fn() }));
const invalidateSession = vi.hoisted(() => vi.fn());

vi.mock('../../src/main/api/api-client.js', () => ({ apiClient: api }));
vi.mock('../../src/main/diagnostics/logger.js', () => ({ logger }));
vi.mock('../../src/main/account/auth-store.js', () => ({
  authStore: {
    get feedbackCapabilities() {
      return state.capabilities;
    },
    accessTokenSnapshot: vi.fn(async () => state.session),
    invalidateSession,
  },
}));
vi.mock('../../src/main/storage/local-data.js', () => ({
  localData: {
    on: (_event: string, listener: () => void) => {
      state.changed.push(listener);
    },
  },
  ownerEpoch: {
    guard: () => {
      const captured = state.epoch;
      return { ownerId: state.ownerId, valid: () => state.epoch === captured };
    },
  },
}));
vi.mock('../../src/main/storage/history-store.js', () => ({
  historyStore: { find: (id: string) => state.history.find((row) => row.id === id) },
}));
vi.mock('../../src/main/storage/recording-store.js', () => ({
  recordingStore: {
    get: (id: string) => state.recordings.get(id) ?? null,
    readPlaybackAudio: (id: string) =>
      state.audio && state.recordings.has(id) ? { bytes: state.audio, expiresAt: null } : null,
  },
}));
vi.mock('../../src/main/storage/device-store.js', () => ({
  deviceStore: { get: () => ({ microphoneDeviceId: state.microphoneDeviceId }) },
}));
vi.mock('../../src/main/audio/audio-inputs.js', () => ({
  listAudioInputs: () => [{ deviceId: 'usb-1', label: 'Shure MV7' }],
}));
vi.mock('../../src/main/system/permission-monitor.js', () => ({
  permissionMonitor: {
    current: () => ({ accessibility: true, microphone: 'granted', keyMonitorRunning: true }),
  },
}));
vi.mock('../../src/main/settings/settings-view.js', () => ({
  resolveInterfaceLocale: () => 'zh-CN',
}));

const { HistoryFeedback, historyFeedback, buildFeedbackEntry, buildFeedbackEnvironment } =
  await import('../../src/main/history/history-feedback.js');

const feedbackId = '0f6d3a5e-6f0b-4c0c-9a55-2c1d8a2f3b10';
const recordingId = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
const HISTORY: HistoryEntry = {
  id: 'run-1',
  recordingId,
  status: 'inserted',
  text: '把周报的第三段改短一点。',
  mode: 'dictation',
  inputMode: 'translation',
  appName: 'Notion',
  detectedLanguage: 'zh-CN',
  durationMs: 4_000,
  wordCount: 12,
  createdAt: '2026-11-16T08:00:00.000Z',
  asrComplete: true,
};
const MANIFEST: RecordingManifest = {
  version: 1,
  id: recordingId,
  createdAt: '2026-11-16T08:00:00.000Z',
  mode: 'dictation',
  state: 'sealed',
  sampleCount: 32_000,
};
const upload = {
  url: 'https://uploads.invalid/feedback/object?signature=secret',
  contentType: 'audio/ogg' as const,
  expiresAt: '2026-11-16T08:15:00.000Z',
};
const request = (patch: Record<string, unknown> = {}) => ({
  feedbackId,
  feedbackText: '  识别把「周报」听成了「州报」  ',
  historyId: 'run-1',
  recordingId,
  ...patch,
});
const sentBody = (call = 0): CreateFeedbackBody =>
  api.createFeedback.mock.calls[call]![1] as CreateFeedbackBody;

beforeEach(() => {
  vi.clearAllMocks();
  state.epoch += 1;
  state.ownerId = 'owner';
  state.calls = [];
  state.history = [HISTORY];
  state.recordings = new Map([[recordingId, MANIFEST]]);
  state.audio = new Uint8Array(4_096).fill(7);
  state.capabilities = { enabled: true, audio: true, maxAudioBytes: 17_280_044 };
  state.session = { token: 'session-token', userId: 'owner' };
  state.microphoneDeviceId = null;
  api.createFeedback.mockImplementation(async () => {
    state.calls.push('create');
    return { ok: true, data: { audioUpload: upload } };
  });
  api.uploadFeedbackAudio.mockImplementation(async () => {
    state.calls.push('upload');
    return true;
  });
  api.confirmFeedbackAudio.mockImplementation(async () => {
    state.calls.push('confirm');
    return { ok: true, data: null };
  });
});

describe('请求体组装', () => {
  it('按契约组装所附记录与环境：文字 trim、旧记录没有口述原文报 null、键盘两项为 null，且整体通过契约 schema', async () => {
    await expect(new HistoryFeedback().submit(request())).resolves.toEqual({
      status: 'sent',
      audio: 'attached',
    });
    expect(api.createFeedback).toHaveBeenCalledOnce();
    expect(api.createFeedback.mock.calls[0]![0]).toBe('session-token');
    const body = sentBody();

    expect(CREATE_FEEDBACK_REQUEST_SCHEMA.safeParse({ body }).success).toBe(true);
    expect(body).toMatchObject({
      feedbackId,
      message: '识别把「周报」听成了「州报」',
      audioBytes: 4_096,
    });
    expect(body.entry).toEqual({
      id: 'run-1',
      recordingId,
      mode: 'dictation',
      inputMode: 'translation',
      status: 'inserted',
      delivery: null,
      text: '把周报的第三段改短一点。',
      transcript: null,
      original: null,
      instruction: null,
      appName: 'Notion',
      context: null,
      detectedLanguage: 'zh-CN',
      durationMs: 4_000,
      wordCount: 12,
      createdAt: '2026-11-16T08:00:00.000Z',
      asrComplete: true,
      recording: { state: 'sealed', noSpeech: null, cancelled: null },
    });
    expect(body.environment).toMatchObject({
      platform: process.platform === 'win32' ? 'windows' : 'macos',
      clientVersion: '0.0.0-test',
      locale: 'zh-CN',
      microphoneName: null,
      microphonePermission: 'granted',
      accessibilityPermission: process.platform === 'win32' ? null : true,
      keyboardEnabled: null,
      keyboardFullAccess: null,
    });
    expect(body.environment.osVersion.length).toBeGreaterThan(0);
  });

  it('超出接口上限的正文、原选区与指令由客户端截断，截断不落在代理对中间', () => {
    const emoji = '😀';
    const entry = buildFeedbackEntry({
      history: {
        ...HISTORY,
        mode: 'command',
        delivery: 'replace',
        text: `${'字'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH - 1)}${emoji}尾`,
        command: {
          original: '原'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH + 5),
          instruction: '令'.repeat(FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH + 5),
        },
        appName: 'A'.repeat(300),
      },
      recording: null,
    });
    // The upper limit is precisely cut at an emoji: Better to have one less character than half a character.
    expect(entry.text).toBe('字'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH - 1));
    expect(entry.original).toHaveLength(FEEDBACK_ENTRY_TEXT_MAX_LENGTH);
    expect(entry.instruction).toHaveLength(FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH);
    expect(entry.appName).toHaveLength(200);
    expect(entry).toMatchObject({
      delivery: 'replace',
      transcript: null,
      recording: null,
      recordingId,
    });
  });

  it('口述原文取历史行保存的 transcript，整体仍通过契约 schema；指令行与正文、指令各取各的', async () => {
    state.history = [{ ...HISTORY, transcript: '嗯把周报的第三段改短一点' }];
    await new HistoryFeedback().submit(request());
    const body = sentBody();

    expect(CREATE_FEEDBACK_REQUEST_SCHEMA.safeParse({ body }).success).toBe(true);
    expect(body.entry).toMatchObject({
      text: '把周报的第三段改短一点。',
      transcript: '嗯把周报的第三段改短一点',
    });

    expect(
      buildFeedbackEntry({
        history: {
          ...HISTORY,
          mode: 'command',
          text: 'The meeting moved to four.',
          transcript: '翻译成英文',
          command: { original: '会议改到四点。', instruction: '翻译成英文' },
        },
        recording: null,
      }),
    ).toMatchObject({
      text: 'The meeting moved to four.',
      transcript: '翻译成英文',
      original: '会议改到四点。',
      instruction: '翻译成英文',
    });
  });

  it('口述原文超出接口上限时截断，不落在代理对中间；缺失、坏值与空白都报 null', () => {
    const long = buildFeedbackEntry({
      history: { ...HISTORY, transcript: `${'字'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH - 1)}😀尾` },
      recording: null,
    });

    expect(long.transcript).toBe('字'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH - 1));
    expect(
      buildFeedbackEntry({
        history: { ...HISTORY, transcript: '原'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH + 5) },
        recording: null,
      }).transcript,
    ).toHaveLength(FEEDBACK_ENTRY_TEXT_MAX_LENGTH);
    expect(buildFeedbackEntry({ history: HISTORY, recording: null }).transcript).toBeNull();
    expect(
      buildFeedbackEntry({ history: { ...HISTORY, transcript: ' \n ' }, recording: null })
        .transcript,
    ).toBeNull();
    expect(
      buildFeedbackEntry({
        history: { ...HISTORY, transcript: 42 } as unknown as HistoryEntry,
        recording: null,
      }).transcript,
    ).toBeNull();
  });

  it('旧记录取不到的项报 null，不补默认值；没有录音关联时 recordingId 与 recording 都是 null', () => {
    const legacy: HistoryEntry = {
      id: 'legacy',
      status: 'closed',
      text: '旧记录',
      appName: null,
      detectedLanguage: null,
      durationMs: 0,
      wordCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    expect(buildFeedbackEntry({ history: legacy, recording: null })).toMatchObject({
      id: 'legacy',
      recordingId: null,
      mode: null,
      inputMode: null,
      status: 'closed',
      delivery: null,
      transcript: null,
      original: null,
      instruction: null,
      appName: null,
      context: null,
      detectedLanguage: null,
      asrComplete: null,
      recording: null,
    });
  });

  it('口述上下文取历史行保存的那一份原样上报，整体通过契约 schema；只有录音没有历史行时报 null', async () => {
    const context = {
      appId: 'com.notion.id',
      appName: 'Notion',
      windowTitle: '周报',
      pageTitle: '周报 - Notion',
      pageUrl: 'https://notion.invalid/weekly',
      input: { before: '上周', selected: '第三段', after: '下周' },
      relatedBefore: '前文',
      relatedAfter: '后文',
      visibleText: '星澜项目',
    };
    state.history = [{ ...HISTORY, context }];
    await new HistoryFeedback().submit(request());
    const body = sentBody();

    expect(CREATE_FEEDBACK_REQUEST_SCHEMA.safeParse({ body }).success).toBe(true);
    expect(readContext(body.entry.context)).toEqual(context);
    expect(buildFeedbackEntry({ history: null, recording: MANIFEST }).context).toBeNull();
  });

  it('口述上下文逐项按接口上限截断、不落在代理对中间；未知字段与非字符串项丢弃，一项不剩报 null', () => {
    const stored = {
      appId: 'a'.repeat(600),
      appName: 'n'.repeat(300),
      windowTitle: 'w'.repeat(1_200),
      pageTitle: 't'.repeat(1_200),
      pageUrl: 'u'.repeat(3_000),
      input: {
        before: `${'前'.repeat(9_999)}😀尾`,
        selected: '选'.repeat(30_005),
        after: '后'.repeat(10_005),
        caret: 3,
      },
      relatedBefore: 'b'.repeat(1_005),
      relatedAfter: 'c'.repeat(1_005),
      visibleText: '见'.repeat(10_005),
      screenshot: 'unexpected',
    };
    const entry = buildFeedbackEntry({
      history: { ...HISTORY, context: stored } as unknown as HistoryEntry,
      recording: null,
    });

    expect(CREATE_FEEDBACK_REQUEST_SCHEMA.shape.body.shape.entry.safeParse(entry).success).toBe(
      true,
    );
    const context = readContext(entry.context)!;

    expect(Object.keys(context).sort()).toEqual([
      'appId',
      'appName',
      'input',
      'pageTitle',
      'pageUrl',
      'relatedAfter',
      'relatedBefore',
      'visibleText',
      'windowTitle',
    ]);
    expect(
      [
        context.appId,
        context.appName,
        context.windowTitle,
        context.pageTitle,
        context.pageUrl,
        context.relatedBefore,
        context.relatedAfter,
        context.visibleText,
      ].map((value) => value!.length),
    ).toEqual([512, 256, 1_000, 1_000, 2_048, 1_000, 1_000, 10_000]);
    expect(context.input).toEqual({
      before: '前'.repeat(9_999),
      selected: '选'.repeat(30_000),
      after: '后'.repeat(10_000),
    });

    const build = (value: unknown) =>
      readContext(
        buildFeedbackEntry({
          history: { ...HISTORY, context: value } as unknown as HistoryEntry,
          recording: null,
        }).context,
      );
    // Non-string items discarded, the rest retained; no item left in input, so no input provided.
    expect(build({ appName: 42, windowTitle: '周报', input: { before: null } })).toEqual({
      windowTitle: '周报',
    });
    expect(build({ screenshot: 'unexpected', input: { caret: 3 } })).toBeNull();
    expect(build({})).toBeNull();
    expect(build('坏值')).toBeNull();
    expect(buildFeedbackEntry({ history: HISTORY, recording: null }).context).toBeNull();
  });

  it('closed 且 ASR 未完成的留存文字随附的是历史行显示的恢复全文', () => {
    const entry = buildFeedbackEntry({
      history: { ...HISTORY, status: 'closed', asrComplete: false, text: '残片' },
      recording: {
        ...MANIFEST,
        state: 'recovered',
        recoveredText: '恢复出来的全文',
        noSpeech: false,
        cancelled: false,
      },
    });

    expect(entry.text).toBe('恢复出来的全文');
    // The line displayed is the full text restored, while the historical lines are not rewritten. This full text is the original ASR text, and the fragmented historical text is not displayed.
    expect(entry.transcript).toBe('恢复出来的全文');
    expect(
      buildFeedbackEntry({
        history: {
          ...HISTORY,
          status: 'closed',
          asrComplete: false,
          text: '残片',
          transcript: '残片原话',
        },
        recording: { ...MANIFEST, state: 'recovered', recoveredText: '恢复出来的全文' },
      }).transcript,
    ).toBe('恢复出来的全文');
    // The lines that are delivered normally show the final version of the text: there are other recovered text recordings in the audio, but they are not used to replace the original text of the historical lines.
    expect(
      buildFeedbackEntry({
        history: { ...HISTORY, transcript: '成稿对应的原话' },
        recording: { ...MANIFEST, state: 'recovered', recoveredText: '恢复出来的全文' },
      }),
    ).toMatchObject({ text: HISTORY.text, transcript: '成稿对应的原话' });
    expect(entry.recording).toEqual({ state: 'recovered', noSpeech: false, cancelled: false });
  });

  it('重试成稿落成历史行后：随附的正文是成稿，口述原文是历史行里的识别原文，不拿清单的 recoveredText 顶替', () => {
    const entry = buildFeedbackEntry({
      history: {
        id: recordingId,
        recordingId,
        status: 'closed',
        asrComplete: true,
        mode: 'dictation',
        inputMode: 'dictation',
        text: '整理好的成稿。',
        transcript: '嗯识别原话',
        appName: null,
        detectedLanguage: 'zh',
        durationMs: 2_000,
        wordCount: 6,
        createdAt: MANIFEST.createdAt,
      },
      recording: { ...MANIFEST, state: 'recovered', recoveredText: '嗯识别原话' },
    });

    expect(entry).toMatchObject({
      id: recordingId,
      recordingId,
      status: 'closed',
      text: '整理好的成稿。',
      transcript: '嗯识别原话',
      asrComplete: true,
    });
  });

  it('只有录音没有历史行：status 为 null，正文与口述原文用恢复文字，尚未恢复时为空串与 null', async () => {
    state.history = [];
    state.recordings.set(recordingId, {
      ...MANIFEST,
      mode: 'command',
      state: 'incomplete',
      cancelled: true,
    });
    await new HistoryFeedback().submit(request({ historyId: null }));

    expect(sentBody().entry).toEqual({
      id: recordingId,
      recordingId,
      mode: 'command',
      inputMode: null,
      status: null,
      delivery: null,
      text: '',
      transcript: null,
      original: null,
      instruction: null,
      appName: null,
      context: null,
      detectedLanguage: null,
      durationMs: 2_000,
      wordCount: 0,
      createdAt: MANIFEST.createdAt,
      asrComplete: null,
      recording: { state: 'incomplete', noSpeech: null, cancelled: true },
    });
    // The recovered text is the same as the ASR original text; the result of the blank recovery still reports null.
    state.recordings.set(recordingId, {
      ...MANIFEST,
      state: 'recovered',
      recoveredText: '恢复文字',
    });
    await new HistoryFeedback().submit(request({ historyId: null }));

    expect(sentBody(1).entry).toMatchObject({ text: '恢复文字', transcript: '恢复文字' });
    expect(
      buildFeedbackEntry({
        history: null,
        recording: { ...MANIFEST, state: 'recovered', recoveredText: ' ', noSpeech: true },
      }).transcript,
    ).toBeNull();
  });

  it('所选麦克风报设备名称；跟随系统默认或清单里找不到名称时为 null', () => {
    expect(buildFeedbackEnvironment().microphoneName).toBeNull();
    state.microphoneDeviceId = 'usb-1';

    expect(buildFeedbackEnvironment().microphoneName).toBe('Shure MV7');
    state.microphoneDeviceId = 'unplugged';

    expect(buildFeedbackEnvironment().microphoneName).toBeNull();
  });

  it('页面交来的请求在边界上判定：空白文字、超长文字、缺身份与协议外字段都不出网', async () => {
    const feedback = new HistoryFeedback();

    await expect(feedback.submit(request({ feedbackText: '   ' }))).rejects.toThrow();
    await expect(
      feedback.submit(request({ feedbackText: '字'.repeat(FEEDBACK_MESSAGE_MAX_LENGTH + 1) })),
    ).rejects.toThrow();
    await expect(
      feedback.submit(request({ historyId: null, recordingId: null })),
    ).rejects.toThrow();
    await expect(feedback.submit(request({ feedbackId: 'not-a-uuid' }))).rejects.toThrow();
    await expect(feedback.submit({ ...request(), audioPath: '/tmp/audio.ogg' })).rejects.toThrow();
    // Audio must be uploaded: There is no audio switch on the page anymore. The old includeAudio field is also a non-protocol field. If it is included, it will be rejected instead of being considered an option to exit.
    await expect(feedback.submit({ ...request(), includeAudio: false })).rejects.toThrow();
    expect(api.createFeedback).not.toHaveBeenCalled();
  });
});

describe('录音随附', () => {
  it('先提交、再直传原字节、最后确认；上传用的是声明字节数的同一份音频', async () => {
    await expect(new HistoryFeedback().submit(request())).resolves.toEqual({
      status: 'sent',
      audio: 'attached',
    });
    expect(state.calls).toEqual(['create', 'upload', 'confirm']);
    const [grant, bytes] = api.uploadFeedbackAudio.mock.calls[0]! as [typeof upload, Uint8Array];

    expect(grant).toEqual(upload);
    expect(bytes).toBe(state.audio);
    expect(bytes.byteLength).toBe(sentBody().audioBytes);
    expect(api.confirmFeedbackAudio.mock.calls[0]!.slice(0, 2)).toEqual([
      'session-token',
      feedbackId,
    ]);
  });

  it('录音必传：请求里没有录音开关，有可回听录音且服务端接受就随附', async () => {
    const submitted = request();

    expect(Object.keys(submitted).sort()).toEqual([
      'feedbackId',
      'feedbackText',
      'historyId',
      'recordingId',
    ]);
    await expect(new HistoryFeedback().submit(submitted)).resolves.toEqual({
      status: 'sent',
      audio: 'attached',
    });
    expect(sentBody().audioBytes).toBe(state.audio!.byteLength);
    expect(api.uploadFeedbackAudio).toHaveBeenCalledOnce();
    expect(api.confirmFeedbackAudio).toHaveBeenCalledOnce();
  });

  it('服务端不接受录音或该行没有可回听录音时 audioBytes 为 null，不上传也不确认', async () => {
    const feedback = new HistoryFeedback();
    api.createFeedback.mockImplementation(async () => ({ ok: true, data: { audioUpload: null } }));
    state.capabilities = { enabled: true, audio: false, maxAudioBytes: 17_280_044 };

    await expect(feedback.submit(request())).resolves.toEqual({ status: 'sent', audio: 'none' });
    state.capabilities = { enabled: true, audio: true, maxAudioBytes: 17_280_044 };
    state.recordings.clear();

    await expect(feedback.submit(request())).resolves.toEqual({ status: 'sent', audio: 'none' });
    expect(api.createFeedback).toHaveBeenCalledTimes(2);
    for (const call of [0, 1]) expect(sentBody(call).audioBytes).toBeNull();

    expect(api.uploadFeedbackAudio).not.toHaveBeenCalled();
    expect(api.confirmFeedbackAudio).not.toHaveBeenCalled();
  });

  it('有录音但读不出或超出服务端上限：反馈照常送达，如实报录音未附上', async () => {
    const feedback = new HistoryFeedback();
    state.audio = null;

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'sent',
      audio: 'unavailable',
    });
    state.audio = new Uint8Array(4_096);
    state.capabilities = { enabled: true, audio: true, maxAudioBytes: 1_024 };

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'sent',
      audio: 'unavailable',
    });
    expect(sentBody(0).audioBytes).toBeNull();
    expect(sentBody(1).audioBytes).toBeNull();
    expect(api.uploadFeedbackAudio).not.toHaveBeenCalled();
  });

  it('文字成功但上传失败：结果是已送达加录音失败，不确认；同一 feedbackId 重试拿新地址后补传成功', async () => {
    const feedback = new HistoryFeedback();
    api.uploadFeedbackAudio.mockImplementationOnce(async () => {
      state.calls.push('upload');
      return false;
    });

    await expect(feedback.submit(request())).resolves.toEqual({ status: 'sent', audio: 'failed' });
    expect(state.calls).toEqual(['create', 'upload']);
    expect(api.confirmFeedbackAudio).not.toHaveBeenCalled();

    const renewed = { ...upload, url: 'https://uploads.invalid/feedback/object?signature=renewed' };
    api.createFeedback.mockImplementationOnce(async () => {
      state.calls.push('create');
      return { ok: true, data: { audioUpload: renewed } };
    });

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'sent',
      audio: 'attached',
    });
    expect(state.calls).toEqual(['create', 'upload', 'create', 'upload', 'confirm']);
    expect(sentBody(1).feedbackId).toBe(feedbackId);
    expect(api.uploadFeedbackAudio.mock.calls[1]![0]).toEqual(renewed);
  });

  it('确认失败同样只算录音失败；重试时服务端不再给地址，就直接问确认端点', async () => {
    const feedback = new HistoryFeedback();
    api.confirmFeedbackAudio.mockImplementationOnce(async () => ({
      ok: false,
      status: 409,
      code: 'conflict',
      message: '',
      action: 'report_defect',
    }));

    await expect(feedback.submit(request())).resolves.toEqual({ status: 'sent', audio: 'failed' });
    // The last confirmation actually took effect, but the receipt was lost. Retrying did not result in an uploaded address. Once the confirmation endpoint returned 204, the confirmation was attached.
    api.createFeedback.mockImplementationOnce(async () => ({
      ok: true,
      data: { audioUpload: null },
    }));

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'sent',
      audio: 'attached',
    });
    expect(api.uploadFeedbackAudio).toHaveBeenCalledOnce();
    expect(api.confirmFeedbackAudio).toHaveBeenCalledTimes(2);
  });
});

describe('失败与中止', () => {
  it('文字提交失败按原因上报：429 是发送过于频繁，其余是通用失败；401 作废本地会话', async () => {
    const feedback = new HistoryFeedback();
    api.createFeedback.mockResolvedValueOnce({
      ok: false,
      status: 429,
      code: 'rate_limited',
      message: '',
      action: 'retry_later',
    });

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'failed',
      reason: 'rate_limited',
    });
    api.createFeedback.mockResolvedValueOnce({
      ok: false,
      status: 0,
      message: '',
      action: 'network',
    });

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'failed',
      reason: 'failed',
    });
    expect(invalidateSession).not.toHaveBeenCalled();
    api.createFeedback.mockResolvedValueOnce({
      ok: false,
      status: 401,
      code: 'unauthorized',
      message: '',
      action: 'reauth',
    });

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'failed',
      reason: 'failed',
    });
    expect(invalidateSession).toHaveBeenCalledOnce();
    expect(api.uploadFeedbackAudio).not.toHaveBeenCalled();
  });

  it('未收到能力或收到旧开关时仍可提交文字，不附带录音', async () => {
    const feedback = new HistoryFeedback();
    api.createFeedback.mockImplementation(async () => ({ ok: true, data: { audioUpload: null } }));
    for (const capabilities of [null, { enabled: false, audio: false, maxAudioBytes: 1 }]) {
      state.capabilities = capabilities;
      await expect(feedback.submit(request())).resolves.toEqual({ status: 'sent', audio: 'none' });
    }
    expect(api.createFeedback).toHaveBeenCalledTimes(2);
    for (const call of [0, 1]) expect(sentBody(call).audioBytes).toBeNull();
    expect(api.uploadFeedbackAudio).not.toHaveBeenCalled();
  });

  it('未登录、记录已不存在或会话不属于发起账户时不出网', async () => {
    const feedback = new HistoryFeedback();
    state.ownerId = null;

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'failed',
      reason: 'failed',
    });
    state.ownerId = 'owner';
    state.history = [];

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'failed',
      reason: 'failed',
    });
    state.history = [HISTORY];
    state.session = { token: 'other-token', userId: 'someone-else' };

    await expect(feedback.submit(request())).resolves.toEqual({
      status: 'failed',
      reason: 'failed',
    });
    expect(api.createFeedback).not.toHaveBeenCalled();
  });

  it('提交在途时账户切换：回执作废，不上传、不确认，也不动新账户的会话', async () => {
    api.createFeedback.mockImplementationOnce(async () => {
      state.epoch += 1; // Log out of the same account and then log in again at the same advancement level.
      return { ok: false, status: 401, code: 'unauthorized', message: '', action: 'reauth' };
    });

    await expect(new HistoryFeedback().submit(request())).resolves.toEqual({
      status: 'failed',
      reason: 'failed',
    });
    expect(invalidateSession).not.toHaveBeenCalled();
    expect(api.uploadFeedbackAudio).not.toHaveBeenCalled();
  });

  it('文字送达后账户切换：不再上传录音', async () => {
    api.createFeedback.mockImplementationOnce(async () => {
      state.epoch += 1;
      return { ok: true, data: { audioUpload: upload } };
    });

    await expect(new HistoryFeedback().submit(request())).resolves.toEqual({
      status: 'failed',
      reason: 'failed',
    });
    expect(api.uploadFeedbackAudio).not.toHaveBeenCalled();
    expect(api.confirmFeedbackAudio).not.toHaveBeenCalled();
  });

  it('上传在途时账户切换：中止信号立即触发，上传结束后不确认', async () => {
    let signal: AbortSignal | undefined;
    api.uploadFeedbackAudio.mockImplementationOnce(
      async (_upload: unknown, _audio: unknown, uploadSignal: AbortSignal) => {
        signal = uploadSignal;
        // The broadcast for unbinding the account directory is subscribed by the module itself: the signal to stop an in-transit request is triggered accordingly.
        for (const listener of state.changed) listener();
        return true;
      },
    );

    await expect(historyFeedback.submit(request())).resolves.toEqual({
      status: 'sent',
      audio: 'failed',
    });
    expect(signal?.aborted).toBe(true);
    expect(api.confirmFeedbackAudio).not.toHaveBeenCalled();
  });

  it('cancelAll 中止全部在途提交的信号', async () => {
    const feedback = new HistoryFeedback();
    let signal: AbortSignal | undefined;
    api.uploadFeedbackAudio.mockImplementationOnce(
      async (_upload: unknown, _audio: unknown, uploadSignal: AbortSignal) => {
        signal = uploadSignal;
        feedback.cancelAll();
        return true;
      },
    );

    await expect(feedback.submit(request())).resolves.toEqual({ status: 'sent', audio: 'failed' });
    expect(signal?.aborted).toBe(true);
    expect(api.confirmFeedbackAudio).not.toHaveBeenCalled();
  });
});

it('反馈文字、随附正文、口述原文与上传地址不进任何诊断', async () => {
  const feedback = new HistoryFeedback();
  state.history = [{ ...HISTORY, transcript: '口述原文里的咕噜咕噜' }];
  api.uploadFeedbackAudio.mockResolvedValueOnce(false);
  await feedback.submit(request());
  api.createFeedback.mockResolvedValueOnce({
    ok: false,
    status: 500,
    code: 'internal_error',
    message: '把周报的第三段改短一点。',
    action: 'retry_later',
  });
  await feedback.submit(request());
  api.confirmFeedbackAudio.mockResolvedValueOnce({
    ok: false,
    status: 409,
    code: 'conflict',
    message: upload.url,
    action: 'report_defect',
  });
  await feedback.submit(request());

  expect(logger.event).toHaveBeenCalledTimes(3);
  expect(
    logger.event.mock.calls.map(
      (call) => (call[1] as { attrs: Record<string, unknown> }).attrs['feedback.step'],
    ),
  ).toEqual(['upload', 'create', 'confirm']);
  const logged = JSON.stringify([...logger.event.mock.calls, ...logger.log.mock.calls]);
  for (const secret of [
    '周报',
    '州报',
    '咕噜',
    'Notion',
    'uploads.invalid',
    'signature',
    'session-token',
  ])
    expect(logged).not.toContain(secret);
});
