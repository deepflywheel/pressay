import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CREATE_FEEDBACK_REQUEST_SCHEMA,
  FEEDBACK_AUDIO_MAX_BYTES,
  FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH,
  FEEDBACK_ENTRY_TEXT_MAX_LENGTH,
  type CreateFeedbackBody,
  type FeedbackCapabilities,
} from '@pressay/contracts';
import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';

const mocks = vi.hoisted(() => ({
  platform: { OS: 'ios', Version: '18.1', constants: {} as Record<string, unknown> },
  origin: { platform: 'ios', clientVersion: '1.2.1' },
  getPlatformInfo: vi.fn(),
  audioBytes: vi.fn(),
  uploadFeedback: vi.fn(),
  create: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: mocks.platform }));
vi.mock('../../../native/mobile-runtime', () => ({
  mobileRuntime: { getPlatformInfo: mocks.getPlatformInfo },
  mobileRecordings: { audioBytes: mocks.audioBytes, uploadFeedback: mocks.uploadFeedback },
}));
vi.mock('../../../services/api-client', () => ({
  CLIENT_EVENT_ORIGIN: mocks.origin,
  createFeedback: mocks.create,
  confirmFeedbackAudio: mocks.confirm,
}));

import {
  buildFeedbackEntry,
  buildFeedbackContext,
  buildFeedbackEnvironment,
  clipFeedbackText,
  probeFeedbackAudio,
  readFeedbackEnvironment,
  submitFeedback,
} from './feedback';
import { mergeRecordingHistory } from './recording-history';

const RECORDING_ID = '11111111-1111-4111-8111-111111111111';
const FEEDBACK_ID = '22222222-2222-4222-8222-222222222222';
const CREATED_AT = '2026-11-16T03:00:00.000Z';
const UPLOAD = {
  url: 'https://feedback.example.test/audio?signature=secret',
  contentType: 'audio/ogg',
  expiresAt: '2026-11-16T03:15:00.000Z',
};

const stored: HistoryEntry = {
  id: 'run-1',
  status: 'inserted',
  text: '明天下午三点开会',
  mode: 'dictation',
  inputMode: 'translation',
  appName: 'Notes',
  detectedLanguage: 'zh',
  durationMs: 2_000,
  wordCount: 8,
  createdAt: CREATED_AT,
};
const recording: RecordingManifest = {
  version: 1,
  id: RECORDING_ID,
  createdAt: CREATED_AT,
  mode: 'command',
  state: 'sealed',
  sampleCount: 16_000,
};
const capabilities: FeedbackCapabilities = { enabled: true, audio: true, maxAudioBytes: 1_000_000 };

function body(audioBytes: number | null = null): CreateFeedbackBody {
  return {
    feedbackId: FEEDBACK_ID,
    message: '结果里少了一句话',
    entry: buildFeedbackEntry(stored, stored),
    environment: buildFeedbackEnvironment({
      platform: 'ios',
      clientVersion: '1.2.1',
      osVersion: '18.1',
      deviceModel: null,
      locale: 'zh-CN',
      info: null,
    }),
    audioBytes,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(mocks.platform, { OS: 'ios', Version: '18.1', constants: {} });
  Object.assign(mocks.origin, { platform: 'ios', clientVersion: '1.2.1' });
});

describe('所附记录（FEEDBACK_ENTRY）', () => {
  it('历史行原样随附，取不到的项报 null；没有口述原文的旧记录 transcript 为 null', () => {
    expect(buildFeedbackEntry(stored, stored)).toEqual({
      id: 'run-1',
      recordingId: null,
      mode: 'dictation',
      inputMode: 'translation',
      status: 'inserted',
      delivery: null,
      text: '明天下午三点开会',
      transcript: null,
      original: null,
      instruction: null,
      appName: 'Notes',
      context: null,
      detectedLanguage: 'zh',
      durationMs: 2_000,
      wordCount: 8,
      createdAt: CREATED_AT,
      asrComplete: null,
      recording: null,
    });
  });

  it('口述上下文：历史行保存的那一份原样随附，契约已知字段逐项按上限截断', () => {
    const context = {
      appId: 'com.example.notes',
      input: { before: '前文', selected: '选中', after: '' },
    };
    const entry = buildFeedbackEntry(stored, { ...stored, context });

    expect(entry.context).toBeNull();
    expect(buildFeedbackContext(context)).toEqual(context);
    const sealed = {
      _encrypted: true,
      _v: 1,
      _type: 'json',
      _key: 'a'.repeat(512),
      _data: 'b'.repeat(24),
    } as const;

    expect(buildFeedbackEntry(stored, { ...stored, context: sealed }).context).toEqual(sealed);
    expect(CREATE_FEEDBACK_REQUEST_SCHEMA.shape.body.safeParse({ ...body(), entry }).success).toBe(
      true,
    );

    const long = buildFeedbackContext({
      appId: 'a'.repeat(600),
      appName: 'n'.repeat(300),
      windowTitle: 'w'.repeat(1_200),
      pageTitle: 'p'.repeat(1_200),
      pageUrl: 'u'.repeat(3_000),
      relatedBefore: 'b'.repeat(1_200),
      relatedAfter: 'c'.repeat(1_200),
      visibleText: 'v'.repeat(12_000),
      // Truncate without cutting the proxy in the middle: When the upper limit falls exactly in the middle of an expression, one symbol is omitted.
      input: {
        before: `${'前'.repeat(9_999)}😀`,
        selected: 's'.repeat(30_001),
        after: '后'.repeat(10_001),
      },
    })!;

    expect(
      [
        long.appId,
        long.appName,
        long.windowTitle,
        long.pageTitle,
        long.pageUrl,
        long.relatedBefore,
        long.relatedAfter,
        long.visibleText,
      ].map((value) => value?.length),
    ).toEqual([512, 256, 1000, 1000, 2048, 1000, 1000, 10_000]);
    expect(long.input).toEqual({
      before: '前'.repeat(9_999),
      selected: 's'.repeat(30_000),
      after: '后'.repeat(10_000),
    });
    expect(
      CREATE_FEEDBACK_REQUEST_SCHEMA.shape.body.safeParse({
        ...body(),
        entry: { ...buildFeedbackEntry(stored, stored), context: long },
      }).success,
    ).toBe(true);
  });

  it('口述上下文：未知字段与非字符串项丢弃；没有上下文、只有录音的行或丢完一项不剩时报 null', () => {
    const dirty = {
      appId: 'com.example.notes',
      appName: 42,
      secret: '不认识的字段',
      input: { before: '前文', after: null, extra: 'x' },
    };
    const entry = buildFeedbackEntry(stored, {
      ...stored,
      context: dirty as unknown as NonNullable<HistoryEntry['context']>,
    });

    expect(entry.context).toBeNull();
    expect(buildFeedbackContext(dirty)).toEqual({
      appId: 'com.example.notes',
      input: { before: '前文' },
    });
    // The request-side contract is strict: if an unknown field is not discarded, it will be rejected here.
    expect(CREATE_FEEDBACK_REQUEST_SCHEMA.shape.body.safeParse({ ...body(), entry }).success).toBe(
      true,
    );

    expect(buildFeedbackEntry(stored, stored).context).toBeNull();
    expect(buildFeedbackEntry(stored, null).context).toBeNull();
    for (const empty of [
      {},
      { input: {} },
      { unknown: 'x', input: { extra: 'y' } },
      { appId: 7, input: 'bad' },
    ]) {
      expect(
        buildFeedbackEntry(stored, {
          ...stored,
          context: empty as unknown as NonNullable<HistoryEntry['context']>,
        }).context,
      ).toBeNull();
    }
  });

  it('缺模式的旧记录模式为 null；指令记录带原选区、指令与交付意图；录音状态未知项为 null', () => {
    const legacy = buildFeedbackEntry(
      { ...stored, mode: undefined, inputMode: undefined, appName: null, detectedLanguage: null },
      { ...stored, mode: undefined, inputMode: undefined, appName: null, detectedLanguage: null },
    );

    expect(legacy).toMatchObject({
      mode: null,
      inputMode: null,
      appName: null,
      detectedLanguage: null,
    });

    const command: HistoryEntry = {
      ...stored,
      mode: 'command',
      delivery: 'replace',
      asrComplete: true,
      recordingId: RECORDING_ID,
      command: { original: '原选区', instruction: '改得正式一点' },
    };
    const [row] = mergeRecordingHistory([command], [{ ...recording, noSpeech: false }]);

    expect(buildFeedbackEntry(row!, command)).toMatchObject({
      mode: 'command',
      delivery: 'replace',
      asrComplete: true,
      recordingId: RECORDING_ID,
      original: '原选区',
      instruction: '改得正式一点',
      recording: { state: 'sealed', noSpeech: false, cancelled: null },
    });
  });

  it('只有录音没有历史行：出口状态与其余历史字段为 null，不拿合并占位值冒充', () => {
    const [row] = mergeRecordingHistory(
      [],
      [{ ...recording, state: 'incomplete', cancelled: true }],
    );

    expect(row!.status).toBe('closed');
    const entry = buildFeedbackEntry(row!, null);

    expect(entry).toMatchObject({
      id: RECORDING_ID,
      recordingId: RECORDING_ID,
      mode: 'command',
      inputMode: null,
      status: null,
      delivery: null,
      text: '',
      transcript: null,
      appName: null,
      detectedLanguage: null,
      asrComplete: null,
      durationMs: 1_000,
      wordCount: 0,
      recording: { state: 'incomplete', noSpeech: null, cancelled: true },
    });
  });

  it('口述原文取历史行的 transcript：与正文各是一份，空串按缺失，超长按正文上限截断且不切开代理对', () => {
    const withTranscript: HistoryEntry = { ...stored, transcript: '嗯明天下午三点开会' };

    expect(buildFeedbackEntry(withTranscript, withTranscript)).toMatchObject({
      text: '明天下午三点开会',
      transcript: '嗯明天下午三点开会',
    });
    expect(buildFeedbackEntry({ ...stored, transcript: '' }, stored).transcript).toBeNull();

    const long = `${'字'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH - 1)}😀`;
    const clipped = buildFeedbackEntry({ ...stored, transcript: long }, stored).transcript;

    expect(clipped).toBe('字'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH - 1));
    const request = {
      body: {
        ...body(),
        entry: buildFeedbackEntry(
          { ...stored, transcript: '字'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH + 10) },
          stored,
        ),
      },
    };

    expect(request.body.entry.transcript).toHaveLength(FEEDBACK_ENTRY_TEXT_MAX_LENGTH);
    expect(CREATE_FEEDBACK_REQUEST_SCHEMA.safeParse(request).success).toBe(true);
  });

  it('手动恢复出的整段文字就是 ASR 原文：正文取它的行，口述原文也取它；已有正文的行不拿录音文字冒充', () => {
    const recovered = { ...recording, state: 'recovered' as const, recoveredText: '完整恢复原文' };
    const [audioOnly] = mergeRecordingHistory([], [recovered]);

    expect(buildFeedbackEntry(audioOnly!, null)).toMatchObject({
      text: '完整恢复原文',
      transcript: '完整恢复原文',
    });

    // Old historical lines (no transcript) will be merged as usual: the text remains unchanged, and the spoken original is still missing.
    const legacy: HistoryEntry = { ...stored, recordingId: RECORDING_ID };
    const [merged] = mergeRecordingHistory([legacy], [recovered]);

    expect(merged).toMatchObject({ text: legacy.text, recordingId: RECORDING_ID });
    expect(merged).not.toHaveProperty('transcript');
    expect(buildFeedbackEntry(merged!, legacy).transcript).toBeNull();

    // When giving oral presentations, the original text should be retained as is.
    const [kept] = mergeRecordingHistory([{ ...legacy, transcript: '行自带的原文' }], [recovered]);

    expect(buildFeedbackEntry(kept!, legacy).transcript).toBe('行自带的原文');

    // The unrestored recording contains no text or spoken original.
    const [pending] = mergeRecordingHistory([], [{ ...recording, state: 'incomplete' }]);

    expect(pending).not.toHaveProperty('transcript');
  });

  it('超长正文、原选区与指令按契约上限截断，且不切开代理对；超长语言代码按取不到处理', () => {
    const long = '字'.repeat(FEEDBACK_ENTRY_TEXT_MAX_LENGTH + 10);
    const entry = buildFeedbackEntry(
      { ...stored, text: long },
      {
        ...stored,
        appName: 'A'.repeat(300),
        detectedLanguage: 'x'.repeat(33),
        command: {
          original: long,
          instruction: '令'.repeat(FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH + 1),
        },
      },
    );

    expect(entry.text).toHaveLength(FEEDBACK_ENTRY_TEXT_MAX_LENGTH);
    expect(entry.original).toHaveLength(FEEDBACK_ENTRY_TEXT_MAX_LENGTH);
    expect(entry.instruction).toHaveLength(FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH);
    expect(entry.appName).toHaveLength(200);
    expect(entry.detectedLanguage).toBeNull();
    expect(clipFeedbackText('ab😀', 3)).toBe('ab');
    expect(clipFeedbackText('ab😀', 4)).toBe('ab😀');
  });

  it('组装出的请求体通过契约 request schema', () => {
    const [row] = mergeRecordingHistory([], [{ ...recording, createdAt: '2026-11-16T03:00:00Z' }]);
    const request = { body: { ...body(4_096), entry: buildFeedbackEntry(row!, null) } };

    expect(CREATE_FEEDBACK_REQUEST_SCHEMA.safeParse(request).success).toBe(true);
    expect(CREATE_FEEDBACK_REQUEST_SCHEMA.safeParse({ body: body() }).success).toBe(true);
  });
});

describe('发送时刻的环境（FEEDBACK_ENVIRONMENT）', () => {
  const info = { keyboardEnabled: true, keyboardFullAccess: false, microphone: 'denied' } as const;

  it('iOS：带键盘已添加与完全访问；桌面专有项为 null，平台常量没有硬件型号', async () => {
    mocks.getPlatformInfo.mockResolvedValue(info);

    expect(await readFeedbackEnvironment('zh-TW')).toEqual({
      platform: 'ios',
      clientVersion: '1.2.1',
      osVersion: '18.1',
      deviceModel: null,
      locale: 'zh-TW',
      microphoneName: null,
      microphonePermission: 'denied',
      accessibilityPermission: null,
      keyboardEnabled: true,
      keyboardFullAccess: false,
    });
  });

  it('Android：完全访问为 null，系统版本与机型取平台常量', async () => {
    Object.assign(mocks.platform, {
      OS: 'android',
      Version: 34,
      constants: { Release: '14', Manufacturer: 'samsung', Model: 'SM-S9280' },
    });
    Object.assign(mocks.origin, { platform: 'android' });
    mocks.getPlatformInfo.mockResolvedValue({ ...info, microphone: 'granted' });

    expect(await readFeedbackEnvironment('en-US')).toMatchObject({
      platform: 'android',
      osVersion: '14',
      deviceModel: 'samsung SM-S9280',
      locale: 'en-US',
      microphonePermission: 'granted',
      keyboardEnabled: true,
      keyboardFullAccess: null,
    });
  });

  it('系统查询失败时权限与键盘状态报 null，不补默认值', async () => {
    mocks.getPlatformInfo.mockRejectedValue(new Error('native unavailable'));

    expect(await readFeedbackEnvironment('en-US')).toMatchObject({
      microphonePermission: null,
      keyboardEnabled: null,
      keyboardFullAccess: null,
    });
  });
});

describe('录音开关判据', () => {
  const [row] = mergeRecordingHistory([], [recording]);

  it('有可回听的本机录音且服务端收录音时给出字节数', async () => {
    mocks.audioBytes.mockResolvedValue(4_096);

    expect(await probeFeedbackAudio(row!, capabilities)).toBe(4_096);
    expect(mocks.audioBytes).toHaveBeenCalledWith(RECORDING_ID);
  });

  it('服务端不收录音、该行没有录音、录音不可回听或超过上限时为 null', async () => {
    mocks.audioBytes.mockResolvedValue(4_096);

    expect(await probeFeedbackAudio(row!, { ...capabilities, audio: false })).toBeNull();
    expect(await probeFeedbackAudio(stored, capabilities)).toBeNull();
    expect(mocks.audioBytes).not.toHaveBeenCalled();
    expect(await probeFeedbackAudio(row!, { ...capabilities, maxAudioBytes: 4_095 })).toBeNull();
    mocks.audioBytes.mockResolvedValue(FEEDBACK_AUDIO_MAX_BYTES + 1);

    expect(
      await probeFeedbackAudio(row!, {
        ...capabilities,
        maxAudioBytes: FEEDBACK_AUDIO_MAX_BYTES * 2,
      }),
    ).toBeNull();
    mocks.audioBytes.mockRejectedValue(new Error('recording_unavailable'));

    expect(await probeFeedbackAudio(row!, capabilities)).toBeNull();
  });
});

describe('提交状态机', () => {
  const input = (overrides: Partial<Parameters<typeof submitFeedback>[0]> = {}) => ({
    token: 'token',
    body: body(),
    recordingId: null,
    current: () => true,
    ...overrides,
  });

  it('不附录音：只提交文字即送达，不上传也不确认', async () => {
    mocks.create.mockResolvedValue({ audioUpload: null });
    const request = input();

    await expect(submitFeedback(request)).resolves.toBe('sent');
    expect(mocks.create).toHaveBeenCalledWith('token', request.body, undefined);
    expect(mocks.uploadFeedback).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('附录音：文字成功后把录音直传到签发地址，再确认', async () => {
    mocks.create.mockResolvedValue({ audioUpload: UPLOAD });
    mocks.uploadFeedback.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(null);
    const signal = new AbortController().signal;

    await expect(
      submitFeedback(input({ body: body(4_096), recordingId: RECORDING_ID, signal })),
    ).resolves.toBe('sent');
    expect(mocks.uploadFeedback).toHaveBeenCalledWith(RECORDING_ID, UPLOAD.url, 4_096, 'token');
    expect(mocks.confirm).toHaveBeenCalledWith('token', FEEDBACK_ID, signal);
    expect(mocks.uploadFeedback.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.confirm.mock.invocationCallOrder[0]!,
    );
  });

  it('Requires confirmation without a grant and handles a lost receipt on retry', async () => {
    mocks.confirm.mockRejectedValueOnce(new Error('409')).mockResolvedValueOnce(null);
    mocks.create.mockResolvedValue({ audioUpload: null });

    const request = input({ body: body(4_096), recordingId: RECORDING_ID });
    await expect(submitFeedback(request)).resolves.toBe('audio_failed');
    await expect(submitFeedback(request)).resolves.toBe('sent');
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.uploadFeedback).not.toHaveBeenCalled();
  });

  it('文字提交失败：原样抛出，不上传录音', async () => {
    const failure = new Error('offline');
    mocks.create.mockRejectedValue(failure);

    await expect(
      submitFeedback(input({ body: body(4_096), recordingId: RECORDING_ID })),
    ).rejects.toBe(failure);
    expect(mocks.uploadFeedback).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('文字成功但录音上传或确认失败：返回 audio_failed；同一请求体重试会重新提交、上传并确认', async () => {
    mocks.create.mockResolvedValue({ audioUpload: UPLOAD });
    mocks.uploadFeedback.mockRejectedValueOnce(new Error('recording_unavailable'));
    const request = input({ body: body(4_096), recordingId: RECORDING_ID });

    await expect(submitFeedback(request)).resolves.toBe('audio_failed');
    expect(mocks.confirm).not.toHaveBeenCalled();

    mocks.uploadFeedback.mockResolvedValue(undefined);
    mocks.confirm.mockRejectedValueOnce(new Error('conflict'));

    await expect(submitFeedback(request)).resolves.toBe('audio_failed');

    const reissued = { ...UPLOAD, url: 'https://feedback.example.test/audio?signature=fresh' };
    mocks.create.mockResolvedValue({ audioUpload: reissued });
    mocks.confirm.mockResolvedValue(null);

    await expect(submitFeedback(request)).resolves.toBe('sent');
    expect(mocks.create).toHaveBeenCalledTimes(3);
    expect(mocks.create.mock.calls.every((call) => call[1] === request.body)).toBe(true);
    expect(mocks.uploadFeedback).toHaveBeenLastCalledWith(
      RECORDING_ID,
      reissued.url,
      4_096,
      'token',
    );
  });

  it('账户已切换：发起前不提交；提交回来后不再上传；上传回来后不再确认', async () => {
    await expect(submitFeedback(input({ current: () => false }))).resolves.toBe('aborted');
    expect(mocks.create).not.toHaveBeenCalled();

    let owner = true;
    mocks.create.mockImplementation(async () => {
      owner = false;
      return { audioUpload: UPLOAD };
    });

    await expect(
      submitFeedback(input({ body: body(4_096), recordingId: RECORDING_ID, current: () => owner })),
    ).resolves.toBe('aborted');
    expect(mocks.uploadFeedback).not.toHaveBeenCalled();

    owner = true;
    mocks.create.mockResolvedValue({ audioUpload: UPLOAD });
    mocks.uploadFeedback.mockImplementation(async () => {
      owner = false;
    });

    await expect(
      submitFeedback(input({ body: body(4_096), recordingId: RECORDING_ID, current: () => owner })),
    ).resolves.toBe('aborted');
    expect(mocks.confirm).not.toHaveBeenCalled();

    // Account switch during submission: If failed, consider it a textual failure and report it to the interface.
    owner = true;
    mocks.create.mockImplementation(async () => {
      owner = false;
      throw new Error('aborted');
    });

    await expect(submitFeedback(input({ current: () => owner }))).resolves.toBe('aborted');
  });
});

it('reports the translation mode of an audio-only run and replaces only closed partial text', () => {
  const audio = {
    ...recording,
    mode: 'dictation' as const,
    inputMode: 'translation' as const,
    recoveredText: 'complete',
  };
  const [audioOnly] = mergeRecordingHistory([], [audio]);
  expect(buildFeedbackEntry(audioOnly!, null).inputMode).toBe('translation');
  const fragment = {
    ...stored,
    recordingId: audio.id,
    status: 'closed' as const,
    asrComplete: false,
  };
  const [row] = mergeRecordingHistory([fragment], [audio]);
  expect(buildFeedbackEntry(row!, fragment)).toMatchObject({
    text: 'complete',
    transcript: 'complete',
  });
  const [complete] = mergeRecordingHistory([{ ...fragment, asrComplete: true }], [audio]);
  expect(complete?.text).toBe(stored.text);
});
