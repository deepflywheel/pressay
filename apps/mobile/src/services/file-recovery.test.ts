import { beforeEach, expect, it, vi } from 'vitest';
import type { RecordingManifest } from '@pressay/local-storage';
const mocks = vi.hoisted(() => ({
  begin: vi.fn(),
  list: vi.fn(),
  update: vi.fn(),
  upload: vi.fn(),
  grant: vi.fn(),
  complete: vi.fn(),
  cancel: vi.fn(),
  remove: vi.fn(),
  seal: vi.fn(),
  discardTransient: vi.fn(),
}));
vi.mock('../native/mobile-runtime', () => ({
  mobileRecordings: mocks,
  FileTranscriptionError: class extends Error {
    constructor(readonly outcome: string) {
      super(outcome);
    }
  },
}));
vi.mock('./api-client', () => ({
  grantSpeechFile: mocks.grant,
  completeSpeechFile: mocks.complete,
}));
import {
  RecordingSession,
  recoverRecording,
  removeRecording,
  cleanupAbandonedRecordings,
  retranscribeRecording,
} from './file-recovery';
import { FileTranscriptionError } from '../native/mobile-runtime';
import { ApiError } from './api-error';
const id = '11111111-1111-4111-8111-111111111111';
let manifest: RecordingManifest;
const task = (status = 'running') => ({
  id: '22222222-2222-4222-8222-222222222222',
  requestId: manifest.attemptRequestId,
  status,
});
beforeEach(() => {
  vi.clearAllMocks();
  manifest = {
    version: 1,
    id,
    createdAt: '2026-10-25T00:00:00Z',
    mode: 'dictation',
    state: 'sealed',
    sampleCount: 16000,
    sha256: 'a'.repeat(64),
  };
  mocks.list.mockImplementation(async () => [manifest]);
  mocks.update.mockImplementation(async (_id, patch) => {
    manifest = { ...manifest, ...patch };
    return manifest;
  });
  mocks.grant.mockImplementation(async () => ({
    task: task(),
    grant: { provider: 'elevenlabs' },
    terms: [],
  }));
  mocks.upload.mockResolvedValue('完整口述');
  mocks.cancel.mockResolvedValue(undefined);
  mocks.remove.mockResolvedValue(undefined);
  mocks.complete.mockResolvedValue({ status: 'succeeded' });
  mocks.seal.mockImplementation(async () => manifest);
  mocks.discardTransient.mockResolvedValue(undefined);
});
const sessionFor = () => {
  const session = new RecordingSession(
    { token: 'token', current: () => true, hints: [] },
    'dictation',
    id,
  );
  session.enabled = true;
  return session;
};
it('确认无声的任务不留历史：实时判空后删除本机录音，不记无声行', async () => {
  await sessionFor().finish(true);

  expect(mocks.seal).toHaveBeenCalledWith(id, true);
  expect(mocks.remove).toHaveBeenCalledWith(id);
  expect(mocks.update).not.toHaveBeenCalledWith(id, { noSpeech: true }, 'token');
  // No file task was granted, so there is nothing to settle on the server.
  expect(mocks.complete).not.toHaveBeenCalled();
});
it('文件识别判空后确认无声：先结算文件任务，再撤销并删除本机录音', async () => {
  mocks.upload.mockResolvedValue('');
  const session = sessionFor();
  await expect(session.recover(true)).resolves.toMatchObject({ noSpeech: true });
  void session.recover().catch(() => undefined);

  await session.finish(true);

  expect(mocks.complete.mock.calls.map(([, body]) => body.status)).toEqual([
    'succeeded',
    'abandoned',
  ]);
  expect(mocks.remove).toHaveBeenCalledWith(id);
});
it('撤销报告丢失仍删除无声录音，只留无正文的清理意图', async () => {
  manifest = { ...manifest, attemptRequestId: id, noSpeech: true, state: 'recovered' };
  mocks.complete.mockRejectedValueOnce(new Error('offline'));

  await sessionFor().finish(true);

  expect(manifest.abandonRequested).toBe(true);
  expect(mocks.remove).toHaveBeenCalledWith(id);
});
it('有结果的任务照常保留录音', async () => {
  await sessionFor().finish();

  expect(mocks.seal).toHaveBeenCalledWith(id, true);
  expect(mocks.remove).not.toHaveBeenCalled();
});
it.each([[[]], [['ja']]])(
  '[pressay-rf-2026-11-02-2] 文件恢复解析语言默认且不改调用方保存值：%j',
  async (saved) => {
    const options = { token: 'token', current: () => true, hints: saved };
    await recoverRecording(id, options);

    expect(mocks.upload).toHaveBeenCalledWith(
      id,
      { provider: 'elevenlabs' },
      [],
      saved.length ? saved : ['zh', 'en'],
      'token',
    );
    expect(options.hints).toEqual(saved);
  },
);
it('全文可靠保存先于完成报告；丢失报告后的手动重试不重新上传', async () => {
  mocks.complete.mockRejectedValueOnce(new Error('offline'));
  const options = { token: 'token', current: () => true, hints: [] };

  await expect(recoverRecording(id, options)).rejects.toThrow('offline');
  expect(manifest.recoveredText).toBe('完整口述');
  await expect(recoverRecording(id, options)).resolves.toMatchObject({ recoveredText: '完整口述' });
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(mocks.grant).toHaveBeenCalledTimes(1);
  expect(mocks.grant).toHaveBeenCalledWith('token', { requestId: id }, undefined);
});
it('未知提交不重发 token 或音频；明确失败后用户可新建尝试', async () => {
  mocks.grant.mockImplementationOnce(async () => ({ task: task(), grant: null, terms: [] }));

  await expect(
    recoverRecording(id, { token: 'token', current: () => true, hints: [] }),
  ).rejects.toThrow('mobile.recording.result_unknown');
  expect(mocks.upload).not.toHaveBeenCalled();
  mocks.grant.mockImplementationOnce(async () => ({
    task: task('failed'),
    grant: null,
    terms: [],
  }));
  await recoverRecording(id, { token: 'token', current: () => true, hints: [] });

  expect(manifest.attemptRequestId).not.toBe(id);
  expect(mocks.upload).toHaveBeenCalledTimes(1);
});
it('账户代次失效后的迟到全文不落盘也不上报成功', async () => {
  let current = true;
  mocks.upload.mockImplementation(async () => {
    current = false;
    return '旧账户正文';
  });

  await expect(
    recoverRecording(id, { token: 'token', current: () => current, hints: [] }),
  ).rejects.toThrow();
  expect(manifest.recoveredText).toBeUndefined();
  expect(mocks.complete).not.toHaveBeenCalled();
});
it('重启遗留的不完整录音只允许手动重试，同一录音并发只上传一次', async () => {
  manifest.state = 'incomplete';
  const options = { token: 'token', current: () => true, hints: [] };

  await expect(recoverRecording(id, options, true)).rejects.toThrow();

  await Promise.all([recoverRecording(id, options), recoverRecording(id, options)]);

  expect(mocks.upload).toHaveBeenCalledTimes(1);
});

it('明确空白结果保留音频但不保存空原文，也不重新上传', async () => {
  mocks.upload.mockResolvedValue('  ');
  const options = { token: 'token', current: () => true, hints: [] };
  await recoverRecording(id, options);

  expect(manifest.noSpeech).toBe(true);
  expect(manifest.recoveredText).toBeUndefined();

  await recoverRecording(id, options);

  expect(mocks.upload).toHaveBeenCalledOnce();
  expect(mocks.remove).not.toHaveBeenCalled();
});
it.each(['timeout', 'rejected'] as const)(
  'retains %s for diagnostics without guessing the upload outcome',
  async (outcome) => {
    mocks.upload.mockRejectedValueOnce(new FileTranscriptionError(outcome));
    await expect(
      recoverRecording(id, { token: 'token', current: () => true, hints: [] }),
    ).rejects.toMatchObject({
      message: 'mobile.recording.unavailable',
      result: outcome,
    });
    expect(mocks.complete).toHaveBeenCalledTimes(outcome === 'rejected' ? 1 : 0);
  },
);
it('供应商明确拒绝才结算失败；未知网络结果不假装失败', async () => {
  mocks.upload.mockRejectedValueOnce(new FileTranscriptionError('rejected'));

  await expect(
    recoverRecording(id, { token: 'token', current: () => true, hints: [] }),
  ).rejects.toThrow();
  expect(mocks.complete).toHaveBeenCalledWith('token', {
    requestId: id,
    status: 'failed',
    mode: 'dictation',
    durationMs: 1000,
  });
  mocks.complete.mockClear();
  mocks.upload.mockRejectedValueOnce(new FileTranscriptionError('unknown'));

  await expect(
    recoverRecording(id, { token: 'token', current: () => true, hints: [] }),
  ).rejects.toThrow();
  expect(mocks.complete).not.toHaveBeenCalled();
});
it('远端放弃报告丢失也删除本机录音，只留无正文清理意图', async () => {
  manifest.attemptRequestId = id;
  mocks.complete.mockRejectedValueOnce(new Error('offline'));
  await removeRecording(id, { token: 'token', current: () => true, hints: [] });

  expect(mocks.cancel).toHaveBeenCalledWith(id);
  expect(manifest.abandonRequested).toBe(true);
  expect(mocks.remove).toHaveBeenCalledWith(id);
});
it('不存在的远端任务无需继续保留清理标记', async () => {
  manifest = { ...manifest, sampleCount: 0, abandonRequested: true, attemptRequestId: id };
  mocks.complete.mockRejectedValueOnce(new ApiError('missing', 404, 'not_found'));
  await cleanupAbandonedRecordings([manifest], { token: 'token', current: () => true, hints: [] });

  expect(manifest.abandonRequested).toBe(false);
  expect(mocks.remove).toHaveBeenCalledWith(id);
});

it('竞速候选只等待全文落盘；选中后 Complete 不会重复上传', async () => {
  const options = { token: 'token', current: () => true, hints: [] };

  await expect(recoverRecording(id, options, true, true)).resolves.toMatchObject({
    recoveredText: '完整口述',
  });
  expect(mocks.complete).not.toHaveBeenCalled();

  await recoverRecording(id, options, true);

  expect(mocks.complete).toHaveBeenCalledOnce();
  expect(mocks.upload).toHaveBeenCalledOnce();
});

it('实时胜出取消上传，迟到文件正文不能保存，放弃使用原 requestId', async () => {
  let finish!: (text: string) => void;
  mocks.upload.mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const session = new RecordingSession(
    { token: 'token', current: () => true, hints: [] },
    'dictation',
    id,
  );
  session.enabled = true;
  const pending = session.recover(true);
  const rejected = expect(pending).rejects.toThrow('mobile.recording.unavailable');
  await vi.waitFor(() => expect(mocks.upload).toHaveBeenCalledOnce());
  await session.cancelRecovery();
  finish('迟到候选');
  await rejected;

  expect(manifest.recoveredText).toBeUndefined();
  expect(mocks.cancel).toHaveBeenCalledWith(id);
  expect(mocks.complete).toHaveBeenCalledWith('token', {
    requestId: id,
    status: 'abandoned',
    mode: 'dictation',
    durationMs: 1000,
  });
});
it('取消授权中的分支会中止请求，迟到授权不启动上传', async () => {
  let finish!: (value: unknown) => void;
  mocks.grant.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const session = new RecordingSession(
    { token: 'token', current: () => true, hints: [] },
    'dictation',
    id,
  );
  session.enabled = true;
  const pending = session.recover(true);
  const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(mocks.grant).toHaveBeenCalledOnce());
  await session.cancelRecovery();

  expect(mocks.grant.mock.calls[0]![2].aborted).toBe(true);
  finish({ task: task(), grant: { provider: 'elevenlabs' }, terms: [] });
  await rejected;

  expect(mocks.upload).not.toHaveBeenCalled();
});

it('用户主动重试已判无声的录音照常重新识别：换新尝试身份，得到文字后清除无声标记', async () => {
  manifest = { ...manifest, state: 'recovered', noSpeech: true, attemptRequestId: id };
  const options = { token: 'token', current: () => true, hints: [] };

  await expect(retranscribeRecording(id, options)).resolves.toMatchObject({
    text: '完整口述',
    manifest: { recoveredText: '完整口述', noSpeech: false },
  });
  expect(mocks.upload).toHaveBeenCalledOnce();
  expect(manifest.attemptRequestId).not.toBe(id);
  expect(mocks.grant).toHaveBeenCalledWith(
    'token',
    { requestId: manifest.attemptRequestId },
    undefined,
  );
  expect(mocks.complete).toHaveBeenCalledWith(
    'token',
    expect.objectContaining({ requestId: manifest.attemptRequestId, status: 'succeeded' }),
  );
});
it('主动重试已有恢复文字的录音：得到非空文字即更新；空白结果不以判空覆盖已有文字', async () => {
  manifest = { ...manifest, state: 'recovered', recoveredText: '旧原文', attemptRequestId: id };
  const options = { token: 'token', current: () => true, hints: [] };
  mocks.upload.mockResolvedValueOnce(' ');

  await expect(retranscribeRecording(id, options)).resolves.toMatchObject({ text: null });
  expect(manifest).toMatchObject({ recoveredText: '旧原文', state: 'recovered' });
  expect(manifest.noSpeech).toBeUndefined();
  await expect(retranscribeRecording(id, options)).resolves.toMatchObject({ text: '完整口述' });
  expect(manifest.recoveredText).toBe('完整口述');
  expect(mocks.upload).toHaveBeenCalledTimes(2);
});
it('已有正文的行主动重试得到空白：清单保持原状不记无声；再次重试时已结算的尝试轮换新身份', async () => {
  const options = { token: 'token', current: () => true, hints: [] };
  mocks.upload.mockResolvedValueOnce('');

  await expect(retranscribeRecording(id, options, true)).resolves.toMatchObject({ text: null });
  expect(manifest.state).toBe('sealed');
  expect(manifest.noSpeech).toBeUndefined();
  expect(manifest.recoveredText).toBeUndefined();
  expect(mocks.complete).toHaveBeenCalledWith(
    'token',
    expect.objectContaining({ requestId: id, status: 'succeeded' }),
  );
  mocks.grant.mockImplementationOnce(async () => ({
    task: task('succeeded'),
    grant: null,
    terms: [],
  }));

  await expect(retranscribeRecording(id, options, true)).resolves.toMatchObject({
    text: '完整口述',
  });
  expect(manifest.attemptRequestId).not.toBe(id);
  expect(mocks.upload).toHaveBeenCalledTimes(2);
});
it('主动重试失败：清单保持原样，原无声结论与原文字都不丢', async () => {
  manifest = { ...manifest, state: 'recovered', noSpeech: true };
  mocks.upload.mockRejectedValueOnce(new FileTranscriptionError('unknown'));

  await expect(
    retranscribeRecording(id, { token: 'token', current: () => true, hints: [] }),
  ).rejects.toThrow('mobile.recording.unavailable');
  expect(manifest).toMatchObject({ state: 'recovered', noSpeech: true });
  expect(manifest.recoveredText).toBeUndefined();
});
it('自动流程不变：已判无声与已有文字的录音不重复识别', async () => {
  const options = { token: 'token', current: () => true, hints: [] };
  manifest = { ...manifest, state: 'recovered', noSpeech: true };
  await recoverRecording(id, options, true);
  manifest = { ...manifest, noSpeech: false, recoveredText: '旧原文' };
  await recoverRecording(id, options, true);

  expect(mocks.upload).not.toHaveBeenCalled();
});

it('starts a translated recording with the confirmed input mode before the history row exists', async () => {
  mocks.begin.mockResolvedValue(true);
  await sessionFor().begin(true);
  expect(mocks.begin).toHaveBeenCalledWith(id, 'translation', 'token');
  const command = new RecordingSession(
    { token: 'token', current: () => true, hints: [] },
    'command',
    id,
    true,
  );
  await command.begin(true);
  expect(mocks.begin).toHaveBeenLastCalledWith(id, 'command', 'token', true);
});
