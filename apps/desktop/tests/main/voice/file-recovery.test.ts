import type { createApiClient as CreateApiClient } from '../../../src/main/api/api-client.js';
import { SPEECH_FLOW_MAX_RUN_MS } from '@pressay/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type * as ApiClientModule from '../../../src/main/api/api-client.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginSpeechTrace, freezeSpeechTrace } from '../../../src/main/diagnostics/speech-trace.js';
const state = vi.hoisted(() => ({
  epoch: 1,
  manifest: {} as Record<string, unknown>,
  order: [] as string[],
  languages: [] as string[],
}));
vi.mock('../../../src/main/account/account-store.js', () => ({
  accountStore: { preferences: () => ({ spokenLanguages: state.languages }) },
}));
const restoredHistory = vi.hoisted(() => vi.fn());
const retranscribedHistory = vi.hoisted(() => vi.fn());
const historyHasText = vi.hoisted(() => vi.fn(() => false));
const canRetranscribe = vi.hoisted(() => vi.fn(() => false));
const hasRecordingRow = vi.hoisted(() => vi.fn(() => true));
const acceptsNewRows = vi.hoisted(() => vi.fn(() => true));
const appendedHistory = vi.hoisted(() => vi.fn(() => true));
const refine = vi.hoisted(() => vi.fn());
const syncUser = vi.hoisted(() => vi.fn(async () => undefined));
const api = vi.hoisted(() => ({ grantSpeechFile: vi.fn(), completeSpeechFile: vi.fn() }));
vi.mock('electron', () => ({ app: { isPackaged: false } }));
const { createRecordingEncoder } = await import('../../../src/main/audio/recording-audio.js');
function encoded(seconds: number): Buffer {
  const encoder = createRecordingEncoder();
  const chunks: Buffer[] = [];
  try {
    for (let second = 0; second < seconds; second++)
      chunks.push(encoder.encode(new Uint8Array(32_000)));
    chunks.push(encoder.finish());
    return Buffer.concat(chunks);
  } finally {
    encoder.free();
  }
}
let audio: Buffer;
let fullDurationAudio: Buffer;
beforeAll(() => {
  audio = encoded(1);
  fullDurationAudio = encoded(SPEECH_FLOW_MAX_RUN_MS / 1_000);
}, 30_000);
const store = {
  get: vi.fn(() => state.manifest),
  readAudio: vi.fn(() => audio),
  update: vi.fn((_id, patch) => Object.assign(state.manifest, patch)),
  recovered: vi.fn((_id, text) => {
    state.order.push('persist');
    Object.assign(state.manifest, {
      state: 'recovered',
      recoveredText: text,
      noSpeech: false,
      cancelled: false,
    });
  }),
  remove: vi.fn(),
  list: vi.fn(() => [state.manifest]),
  sweepExpired: vi.fn(),
  on: vi.fn(),
};
vi.mock('../../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({ apiBaseUrl: 'https://pressay.invalid', allowsApiOverride: false }),
}));
vi.mock('../../../src/main/diagnostics/logger.js', () => ({
  logger: { event: vi.fn(), log: vi.fn() },
}));
vi.mock('../../../src/main/storage/recording-store.js', () => ({ recordingStore: store }));
vi.mock('../../../src/main/storage/history-store.js', () => ({
  historyStore: {
    restoreRecording: restoredHistory,
    retranscribeRecording: retranscribedHistory,
    hasRecordingText: historyHasText,
    canRetranscribe,
    hasRecordingRow,
    acceptsNewRows,
    append: appendedHistory,
  },
}));
vi.mock('../../../src/main/voice/file-text-refine.js', () => ({ refineFileTranscript: refine }));
vi.mock('../../../src/main/dictionary/dictionary-store.js', () => ({
  dictionaryStore: { injection: () => [{ term: 'Pressay' }] },
}));
vi.mock('../../../src/main/settings/settings-view.js', () => ({
  resolveInterfaceLocale: () => 'zh-CN',
}));
vi.mock('../../../src/main/api/api-client.js', () => ({ apiClient: api }));
vi.mock('../../../src/main/account/auth-store.js', () => ({
  authStore: {
    accessTokenSnapshot: vi.fn(async () => ({ token: 'session-token', userId: 'owner' })),
    invalidateSession: vi.fn(),
    syncUser,
  },
}));
vi.mock('../../../src/main/storage/local-data.js', () => ({
  localData: { on: vi.fn() },
  ownerEpoch: {
    guard: () => {
      const captured = state.epoch;
      return { ownerId: 'owner', valid: () => state.epoch === captured };
    },
  },
}));
const FileRecoveryModule = await import('../../../src/main/voice/file-recovery.js');
const { FileRecovery } = FileRecoveryModule;
const id = '016eb5de-2cd7-4808-9ab2-cb73380c0b18';
const taskId = '539d3965-42c8-41eb-9e07-d2ba9fedbd6f';
const task = { id: taskId, requestId: id, status: 'running' };
const success = { ...task, status: 'succeeded' };
const fetchMock = vi.fn();
const credential = {
  version: 1,
  provider: 'elevenlabs',
  model: 'scribe_v2',
  region: 'us',
  credentialSecret: 'temporary',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};
function issued(requestId = id, fileTaskId = taskId) {
  return {
    ok: true,
    data: { task: { ...task, id: fileTaskId, requestId }, terms: ['Pressay'], grant: credential },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  store.readAudio.mockReturnValue(audio);
  state.epoch += 1;
  state.order = [];
  state.languages = [];
  state.manifest = {
    id,
    mode: 'dictation',
    state: 'sealed',
    sampleCount: 16000,
    sha256: createHash('sha256').update(audio).digest('hex'),
    createdAt: new Date().toISOString(),
  };
  store.get.mockImplementation(() => state.manifest);
  store.list.mockImplementation(() => [state.manifest]);
  store.update.mockImplementation((_id, patch) => Object.assign(state.manifest, patch));
  store.recovered.mockImplementation((_id, text) => {
    state.order.push('persist');
    Object.assign(state.manifest, {
      state: 'recovered',
      recoveredText: text,
      noSpeech: false,
      cancelled: false,
    });
  });
  api.grantSpeechFile.mockImplementation(async (_token, body) => issued(body.requestId));
  api.completeSpeechFile.mockImplementation(async (_token, { requestId, status }) => {
    state.order.push(status);
    return { ok: true, data: { ...task, requestId, status } };
  });
  fetchMock.mockImplementation(async () => Response.json({ text: '完整转录' }));
  vi.stubGlobal('fetch', fetchMock);
});
describe('两个接口共用的文件恢复', () => {
  it.each([[[]], [['ja']]])(
    '[pressay-rf-2026-11-02-2] 文件恢复使用有效语言且不改保存值：%j',
    async (saved) => {
      state.languages = saved;
      await new FileRecovery().recover(id);
      const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
      const form = request.body as FormData;

      expect(form.get('language_code')).toBe(saved.length ? 'ja' : null);
      expect(state.languages).toEqual(saved);
    },
  );
  it('竞速先取得已落盘的全文，胜出后 Complete 不重复授权或上传', async () => {
    const recovery = new FileRecovery();

    await expect(recovery.recover(id, true, true)).resolves.toBe('完整转录');
    expect(state.order).toEqual(['persist']);
    expect(api.completeSpeechFile).not.toHaveBeenCalled();
    await expect(recovery.recover(id, true)).resolves.toBe('完整转录');
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(state.order).toEqual(['persist', 'succeeded']);
  });

  it('[pressay-rf-2026-10-25-2] 永久保留的录音可恢复，不把无期限误判为过期', async () => {
    expect(state.manifest).not.toHaveProperty('expiresAt');
    await expect(new FileRecovery().recover(id)).resolves.toBe('完整转录');
    expect(restoredHistory).toHaveBeenCalledWith(id, '完整转录');
  });
  it('[pressay-rf-2026-10-25-2] 授权等待中缩短期限到期，不上传也不保存迟到结果', async () => {
    api.grantSpeechFile.mockImplementation(async () => {
      store.get.mockReturnValue(null!);
      return issued();
    });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('expired');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.recovered).not.toHaveBeenCalled();
    expect(restoredHistory).not.toHaveBeenCalled();
  });
  it('[pressay-rf-2026-10-25-2] 选择从不保存清除录音后，供应商迟到结果不能落地', async () => {
    fetchMock.mockImplementation(async () => {
      store.get.mockReturnValue(null!);
      return Response.json({ text: '不得重新保存' });
    });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('expired');
    expect(store.recovered).not.toHaveBeenCalled();
    expect(restoredHistory).not.toHaveBeenCalled();
  });
  it('[pressay-rf-2026-10-25-2] 音频被清理时立即中止供应商请求', async () => {
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          entered();
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        }),
    );
    const recovery = new FileRecovery();
    const pending = recovery.recover(id);
    const rejected = expect(pending).rejects.toThrow();
    await waiting;
    store.get.mockReturnValue(null!);
    recovery.cancelUnavailable();
    await rejected;

    expect(store.recovered).not.toHaveBeenCalled();
    expect(restoredHistory).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    '[pressay-rf-2026-10-24] 真实 API 客户端与文件识别组合只发送 Grant、供应商请求和 Complete，automatic=%s',
    async (automatic) => {
      const { apiClient: realClient } = await vi.importActual<typeof ApiClientModule>(
        '../../../src/main/api/api-client.js',
      );
      api.grantSpeechFile.mockImplementation(realClient.grantSpeechFile);
      api.completeSpeechFile.mockImplementation(realClient.completeSpeechFile);
      const wireTask = {
        ...task,
        provider: 'elevenlabs',
        retryAfterMs: 1000,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        durationMs: 1000,
      };
      fetchMock.mockImplementation(async (url, init) => {
        if (url === 'https://pressay.invalid/api/v1/speech/files/grant') {
          expect(JSON.parse(init.body)).toEqual({ requestId: id });
          return Response.json({ task, grant: credential, terms: ['Pressay'] });
        }
        if (url === 'https://pressay.invalid/api/v1/speech/files/complete') {
          expect(state.manifest.recoveredText).toBe('组合验证全文');
          expect(JSON.parse(init.body)).toEqual({
            requestId: id,
            status: 'succeeded',
            mode: 'dictation',
            durationMs: 1000,
          });
          return Response.json({ ...wireTask, status: 'succeeded' });
        }
        expect(url).toBe('https://api.elevenlabs.io/v1/speech-to-text?token=temporary');
        return Response.json({ text: '组合验证全文' });
      });

      await expect(new FileRecovery().recover(id, automatic)).resolves.toBe('组合验证全文');
      expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
        'https://pressay.invalid/api/v1/speech/files/grant',
        'https://api.elevenlabs.io/v1/speech-to-text?token=temporary',
        'https://pressay.invalid/api/v1/speech/files/complete',
      ]);
      if (automatic) expect(restoredHistory).not.toHaveBeenCalled();
      else expect(restoredHistory).toHaveBeenCalledWith(id, '组合验证全文');
    },
  );
  it('[pressay-rf-2026-10-24] 自动 fallback 只授权和完成，全文先落盘，供原 run 整理而不写手动历史', async () => {
    await expect(new FileRecovery().recover(id, true)).resolves.toBe('完整转录');
    expect(state.order).toEqual(['persist', 'succeeded']);
    expect(restoredHistory).not.toHaveBeenCalled();
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
    expect(api.completeSpeechFile).toHaveBeenCalledOnce();
    expect(state.manifest).toMatchObject({ taskId, recoveredText: '完整转录' });
  });
  it('[speech.files-manual-history-only] [pressay-rf-2026-10-24] 主动恢复同录音并发合并，只直传一次并还原历史全文', async () => {
    const recovery = new FileRecovery();
    const pending = recovery.recover(id);

    expect(recovery.recover(id)).toBe(pending);
    await expect(pending).resolves.toBe('完整转录');
    expect(restoredHistory).toHaveBeenCalledWith(id, '完整转录');
    expect(state.order).toEqual(['persist', 'succeeded']);
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
    expect(api.completeSpeechFile).toHaveBeenCalledOnce();
    expect(api.grantSpeechFile.mock.calls[0]![1]).toEqual({ requestId: id });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.elevenlabs.io/v1/speech-to-text?token=temporary',
      expect.objectContaining({ method: 'POST', redirect: 'error' }),
    );
    expect(
      Buffer.from(
        await (fetchMock.mock.calls[0]![1].body.get('file') as File).arrayBuffer(),
      ).equals(audio),
    ).toBe(true);
    expect(JSON.stringify(api.grantSpeechFile.mock.calls)).not.toContain('credentialSecret');
  });
  it.each([false, true])(
    '[speech.files-complete-retry] Complete 响应丢失后跨实例只重报终态，automatic=%s',
    async (automatic) => {
      api.completeSpeechFile.mockResolvedValueOnce({ ok: false, status: 0, action: 'network' });

      await expect(new FileRecovery().recover(id, automatic)).rejects.toThrow('unavailable');
      expect(state.manifest.recoveredText).toBe('完整转录');
      await expect(new FileRecovery().recover(id, automatic)).resolves.toBe('完整转录');
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(api.grantSpeechFile).toHaveBeenCalledOnce();
      expect(api.completeSpeechFile).toHaveBeenCalledTimes(2);
      expect(api.completeSpeechFile.mock.calls.map((call) => call[1])).toEqual(
        Array(2).fill({ requestId: id, status: 'succeeded', mode: 'dictation', durationMs: 1000 }),
      );
    },
  );
  it('已保存的全文在离线时仍可恢复本地历史，网络对账不抹掉成果', async () => {
    state.manifest.recoveredText = '本机全文';
    state.manifest.attemptRequestId = id;
    api.completeSpeechFile.mockResolvedValueOnce({ ok: false, status: 0, action: 'network' });

    await expect(new FileRecovery().recover(id)).resolves.toBe('本机全文');
    expect(restoredHistory).toHaveBeenCalledWith(id, '本机全文');
    expect(api.grantSpeechFile).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('[pressay-rf-2026-10-23-6] 手动恢复先可靠更新历史；历史写失败重试只复用本机全文', async () => {
    restoredHistory.mockImplementationOnce(() => {
      throw new Error('history write failed');
    });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('history write failed');
    await expect(new FileRecovery().recover(id)).resolves.toBe('完整转录');
    expect(restoredHistory).toHaveBeenLastCalledWith(id, '完整转录');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
  });
  it.each(['request_rate'])(
    '[pressay-rf-2026-10-23-6] %s 原因完整传到 IPC，保留录音且不上传',
    async (reason) => {
      api.grantSpeechFile.mockResolvedValueOnce({
        ok: false,
        status: 429,
        code: 'rate_limited',
        action: 'retry_later',
        speechFileLimit: reason,
      });

      await expect(new FileRecovery().recoverForHistory(id)).resolves.toEqual({
        ok: false,
        reason,
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(store.remove).not.toHaveBeenCalled();
      await expect(new FileRecovery().recoverForHistory(id)).resolves.toEqual({ ok: true });
    },
  );
  it('[speech.files-request-persisted] Grant 响应丢失后复用原键找回未知状态，不重复上传或新建尝试', async () => {
    api.grantSpeechFile.mockResolvedValueOnce({ ok: false, status: 0, action: 'network' });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('unavailable');
    expect(state.manifest.attemptRequestId).toBe(id);
    api.grantSpeechFile.mockResolvedValueOnce({ ok: true, data: { task, grant: null, terms: [] } });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('did not finish');
    expect(api.grantSpeechFile.mock.calls.map((call) => call[1].requestId)).toEqual([id, id]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(api.completeSpeechFile).not.toHaveBeenCalled();
  });
  it('自动文件请求结果未知时记录供应商与固定错误，不上传第二次', async () => {
    beginSpeechTrace(id);
    fetchMock.mockRejectedValueOnce(new Error('private network detail'));
    await expect(new FileRecovery().recover(id, true)).rejects.toMatchObject({
      code: 'create_unknown',
    });
    const rows = freezeSpeechTrace(id).speechTrace;
    expect(rows).toMatchObject([
      { kind: 'file_request', provider: 'elevenlabs', error: 'create_unknown' },
    ]);
    expect(JSON.stringify(rows)).not.toContain('private');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('[speech.files-unknown-create] 供应商响应丢失后只用 Grant 找回状态，不重复上传或伪造失败', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network'));

    await expect(new FileRecovery().recover(id)).rejects.toMatchObject({ code: 'create_unknown' });
    api.grantSpeechFile.mockResolvedValueOnce({ ok: true, data: { task, grant: null, terms: [] } });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('did not finish');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(api.completeSpeechFile).not.toHaveBeenCalled();
  });
  it('明确失败后的主动重试先保存新身份；授权响应丢失后继续复用新身份', async () => {
    state.manifest.taskId = taskId;
    state.manifest.attemptRequestId = id;
    api.grantSpeechFile.mockResolvedValueOnce({
      ok: true,
      data: { task: { ...task, status: 'failed' }, grant: null, terms: [] },
    });
    api.grantSpeechFile.mockResolvedValueOnce({ ok: false, status: 0, action: 'network' });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('unavailable');
    const pendingId = state.manifest.attemptRequestId;

    expect(pendingId).not.toBe(id);
    const nextTaskId = '3036b01f-8418-4d6d-97cb-ccf81378fafe';
    api.grantSpeechFile.mockImplementationOnce(async (_token, body) =>
      issued(body.requestId, nextTaskId),
    );

    await expect(new FileRecovery().recover(id)).resolves.toBe('完整转录');
    expect(api.grantSpeechFile.mock.calls.map((call) => call[1].requestId)).toEqual([
      id,
      pendingId,
      pendingId,
    ]);
    expect(state.manifest.taskId).toBe(nextTaskId);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('自动路径遇到失败旧任务不会新建第二次自动尝试', async () => {
    api.grantSpeechFile.mockResolvedValueOnce({
      ok: true,
      data: { task: { ...task, status: 'failed' }, grant: null, terms: [] },
    });

    await expect(new FileRecovery().recover(id, true)).rejects.toThrow('did not finish');
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('[speech.files-definite-failure] 供应商明确拒绝时 Complete failed 释放名额，不自动重发', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));

    await expect(new FileRecovery().recover(id)).rejects.toMatchObject({
      createOutcome: 'rejected',
    });
    expect(api.completeSpeechFile).toHaveBeenCalledWith(
      'session-token',
      { requestId: id, status: 'failed', mode: 'dictation', durationMs: 1000 },
      expect.any(AbortSignal),
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('[speech.files-abandon-retry] 显式放弃只 Complete，不借查询触发新授权；报告失败保留意图重试', async () => {
    api.grantSpeechFile.mockResolvedValueOnce({ ok: false, status: 0, action: 'network' });
    const recovery = new FileRecovery();

    await expect(recovery.recover(id)).rejects.toThrow('unavailable');
    api.completeSpeechFile.mockResolvedValueOnce({ ok: false, status: 0, action: 'network' });

    await expect(recovery.abandon(id)).rejects.toThrow('cleanup');
    expect(state.manifest.abandonRequested).toBe(true);

    await recovery.resumeCleanup();

    expect(state.manifest.abandonRequested).toBe(false);
    expect(api.completeSpeechFile).toHaveBeenLastCalledWith(
      'session-token',
      { requestId: id, status: 'abandoned', mode: 'dictation', durationMs: 1000 },
      expect.any(AbortSignal),
    );
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('[speech.files-abandon-missing] Grant 尚未建成就被放弃，确认缺席后主动恢复使用新身份，不陷入永久清理等待', async () => {
    api.grantSpeechFile.mockResolvedValueOnce({ ok: false, status: 0, action: 'network' });
    const recovery = new FileRecovery();

    await expect(recovery.recover(id)).rejects.toThrow('unavailable');
    api.completeSpeechFile.mockResolvedValueOnce({
      ok: false,
      status: 404,
      action: 'give_up',
      code: 'not_found',
    });
    await recovery.abandon(id);

    expect(state.manifest.abandonRequested).toBe(false);
    const nextId = state.manifest.attemptRequestId;

    expect(nextId).not.toBe(id);
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
    await expect(recovery.recoverForHistory(id)).resolves.toEqual({ ok: true });
    expect(api.grantSpeechFile.mock.calls.map((call) => call[1].requestId)).toEqual([id, nextId]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('删除本地录音同时报告放弃，不生成新授权', async () => {
    state.manifest.attemptRequestId = id;
    state.manifest.taskId = taskId;
    await new FileRecovery().remove(id);

    expect(store.remove).toHaveBeenCalledWith(id);
    expect(api.grantSpeechFile).not.toHaveBeenCalled();
    expect(api.completeSpeechFile).toHaveBeenCalledWith(
      'session-token',
      { requestId: id, status: 'abandoned', mode: 'dictation', durationMs: 1000 },
      expect.any(AbortSignal),
    );
  });
  it('远端放弃失败不阻断本机删除流程', async () => {
    state.manifest.attemptRequestId = id;
    api.completeSpeechFile.mockResolvedValueOnce({ ok: false, status: 0, action: 'network' });

    await expect(new FileRecovery().remove(id)).resolves.toBeUndefined();
    expect(store.remove).toHaveBeenCalledWith(id);
    expect(api.grantSpeechFile).not.toHaveBeenCalled();
  });
  it('成功空白结果保存无单词结论，保留录音，不重复上传', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ text: '   ' }));

    await expect(new FileRecovery().recover(id)).resolves.toBe('');
    expect(state.manifest).toMatchObject({ noSpeech: true, recoveredText: '' });
    await expect(new FileRecovery().recover(id)).resolves.toBe('');
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
    expect(api.completeSpeechFile).toHaveBeenCalledOnce();
    expect(store.remove).not.toHaveBeenCalled();
  });
  it('无单词结论只约束自动恢复与「恢复文字」：主动重试用新身份重新识别整段录音，得到文字即清除结论', async () => {
    state.manifest.noSpeech = true;
    state.manifest.recoveredText = '';
    state.manifest.attemptRequestId = id;
    const recovery = new FileRecovery();

    await expect(recovery.recover(id, true)).resolves.toBe('');
    await expect(recovery.recover(id)).resolves.toBe('');
    expect(api.grantSpeechFile).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(recovery.recoverForHistory(id, true)).resolves.toEqual({ ok: true });
    // The last attempt has yielded a conclusion. Authorization can only be granted once: the retry must use a different attempt identity and be persisted before the request.
    const requestId = api.grantSpeechFile.mock.calls[0]![1].requestId as string;

    expect(requestId).not.toBe(id);
    expect(state.manifest.attemptRequestId).toBe(requestId);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(state.manifest).toMatchObject({
      noSpeech: false,
      recoveredText: '完整转录',
      state: 'recovered',
    });
    expect(state.order).toEqual(['persist', 'succeeded']);
    // Existing historical lines that are not reorganizable oral lines (instructions, translations): Only the recognized text is restored, no text reorganization is performed.
    expect(refine).not.toHaveBeenCalled();
    expect(retranscribedHistory).not.toHaveBeenCalled();
    expect(appendedHistory).not.toHaveBeenCalled();
    expect(restoredHistory).toHaveBeenCalledExactlyOnceWith(id, '完整转录');
  });
  it.each([false, true])(
    '翻译录音重试只保存识别原文，不触发口述整理及计量，已有残片 %s',
    async (hasRow) => {
      state.manifest.cancelled = true;
      state.manifest.inputMode = 'translation';
      hasRecordingRow.mockReturnValue(hasRow);
      canRetranscribe.mockReturnValue(hasRow);

      await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({ ok: true });
      expect(store.recovered).toHaveBeenCalledWith(id, '完整转录');
      expect(restoredHistory).toHaveBeenCalledExactlyOnceWith(id, '完整转录');
      expect(refine).not.toHaveBeenCalled();
      expect(appendedHistory).not.toHaveBeenCalled();
      expect(retranscribedHistory).not.toHaveBeenCalled();
    },
  );

  it('没有历史行的口述录音主动重试：整理成功后成稿落成一条历史行，识别原文留在录音清单', async () => {
    state.manifest.cancelled = true;
    state.manifest.createdAt = '2026-11-16T08:00:00.000Z';
    hasRecordingRow.mockReturnValue(false);
    refine.mockResolvedValueOnce({
      ok: true,
      text: '整理好的成稿。',
      wordCount: 6,
      detectedLanguage: 'zh',
    });

    await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({ ok: true });
    expect(refine).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ taskId, transcript: '完整转录' }),
    );
    // Identity and time recording of own; duration converted based on the number of samples (16 kHz); the application name that cannot be obtained is null.
    expect(appendedHistory).toHaveBeenCalledExactlyOnceWith({
      id,
      recordingId: id,
      status: 'closed',
      asrComplete: true,
      text: '整理好的成稿。',
      transcript: '完整转录',
      mode: 'dictation',
      inputMode: 'dictation',
      appName: null,
      detectedLanguage: 'zh',
      durationMs: 1_000,
      wordCount: 6,
      createdAt: '2026-11-16T08:00:00.000Z',
    });
    expect(retranscribedHistory).not.toHaveBeenCalled();
    expect(restoredHistory).not.toHaveBeenCalled();
    // `recoveredText` remains the original identifier with unchanged meaning.
    expect(state.manifest).toMatchObject({
      recoveredText: '完整转录',
      state: 'recovered',
      cancelled: false,
    });
    expect(syncUser).toHaveBeenCalledOnce();
  });
  it.each([
    ['failed', 'refine_raw'],
    ['quota_exhausted', 'quota_exhausted'],
  ] as const)(
    '没有历史行的口述录音整理没有成功（%s）：不建历史行，识别原文由清单承载，可再次重试',
    async (reason, reported) => {
      hasRecordingRow.mockReturnValue(false);
      restoredHistory.mockReturnValue(false);
      refine.mockResolvedValueOnce({ ok: false, reason });

      await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({
        ok: false,
        reason: reported,
      });
      expect(appendedHistory).not.toHaveBeenCalled();
      expect(retranscribedHistory).not.toHaveBeenCalled();
      expect(state.manifest).toMatchObject({ recoveredText: '完整转录', state: 'recovered' });
    },
  );
  it.each([
    [
      '保存期限为「从不」',
      () => {
        acceptsNewRows.mockReturnValue(false);
      },
    ],
    [
      '指令录音',
      () => {
        state.manifest.mode = 'command';
      },
    ],
  ])('没有历史行的录音在%s时不整理也不建行，只保留识别原文', async (_name, arrange) => {
    hasRecordingRow.mockReturnValue(false);
    arrange();

    await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({ ok: true });
    expect(refine).not.toHaveBeenCalled();
    expect(appendedHistory).not.toHaveBeenCalled();
    expect(state.manifest.recoveredText).toBe('完整转录');
  });
  it('没有历史行的录音整理在途时账户切换：迟到的成稿不建行', async () => {
    hasRecordingRow.mockReturnValue(false);
    refine.mockImplementationOnce(async () => {
      state.epoch += 1;
      return { ok: true, text: '旧账户的成稿', wordCount: 3, detectedLanguage: null };
    });

    await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({
      ok: false,
      reason: 'failed',
    });
    expect(appendedHistory).not.toHaveBeenCalled();
  });
  it('原本没有正文的行主动重试仍得到空白：记为无单词，可再次重试', async () => {
    state.manifest.noSpeech = true;
    state.manifest.recoveredText = '';
    fetchMock.mockImplementation(async () => Response.json({ text: '  ' }));
    const recovery = new FileRecovery();

    await expect(recovery.recoverForHistory(id, true)).resolves.toEqual({ ok: true });
    expect(state.manifest).toMatchObject({ noSpeech: true, recoveredText: '' });
    expect(retranscribedHistory).not.toHaveBeenCalled();
    expect(refine).not.toHaveBeenCalled();
    await expect(recovery.recoverForHistory(id, true)).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      new Set(api.grantSpeechFile.mock.calls.map((call) => call[1].requestId as string)).size,
    ).toBe(2);
  });
  it('口述行主动重试是重新识别再重新整理：成稿写回历史行，口述原文是新的识别结果，字数取整理结果', async () => {
    state.manifest.state = 'recovered';
    state.manifest.recoveredText = '旧的全文';
    historyHasText.mockReturnValue(true);
    canRetranscribe.mockReturnValue(true);
    const recovery = new FileRecovery();
    // "Restored text" allows for the automatic restoration of the original full text without re-uploading or reorganizing it.
    await expect(recovery.recover(id)).resolves.toBe('旧的全文');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(restoredHistory).toHaveBeenCalledWith(id, '旧的全文');
    expect(refine).not.toHaveBeenCalled();
    api.completeSpeechFile.mockClear();
    restoredHistory.mockClear();
    state.order = [];
    refine.mockImplementationOnce(async () => {
      state.order.push('refine');
      return { ok: true, text: '整理好的成稿。', wordCount: 6, detectedLanguage: 'zh' };
    });

    await expect(recovery.recoverForHistory(id, true)).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    // The recording list retains the original text; it is first saved to the disk, then completed, and finally the text channel is obtained (the server only issues the task if it has been successfully completed).
    expect(state.manifest.recoveredText).toBe('完整转录');
    expect(state.order).toEqual(['persist', 'succeeded', 'refine']);
    const attempt = api.grantSpeechFile.mock.calls[0]![1].requestId as string;

    expect(refine).toHaveBeenCalledExactlyOnceWith({
      token: 'session-token',
      requestId: `${attempt}:file`,
      taskId,
      transcript: '完整转录',
      signal: expect.any(AbortSignal),
      // Without old cursors, old selections, or old context information; spoken text is automatically organized and outputted.
      config: {
        mode: 'dictation',
        outputLanguage: 'auto',
        displayLocale: 'zh-CN',
        spokenLanguages: expect.any(Array),
        vocabulary: [{ term: 'Pressay' }],
      },
    });
    expect(retranscribedHistory).toHaveBeenCalledExactlyOnceWith(id, {
      text: '整理好的成稿。',
      transcript: '完整转录',
      wordCount: 6,
    });
    expect(restoredHistory).not.toHaveBeenCalled();
    expect(syncUser).toHaveBeenCalledOnce();
  });
  it.each([
    ['已有完整正文', false, 'failed', 'refine_failed'],
    ['未完成的残片', true, 'failed', 'refine_raw'],
    ['额度用完', false, 'quota_exhausted', 'quota_exhausted'],
  ] as const)(
    '重新识别成功而整理没有成功（%s）：不替换成稿，只按恢复规则保全残片并如实回报',
    async (_name, residue, reason, reported) => {
      historyHasText.mockReturnValue(true);
      canRetranscribe.mockReturnValue(true);
      restoredHistory.mockReturnValue(residue);
      refine.mockResolvedValueOnce({ ok: false, reason });

      await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({
        ok: false,
        reason: reported,
      });
      expect(retranscribedHistory).not.toHaveBeenCalled();
      // `restoreRecording` Only completes the closed fragments that are not yet completed by ASR. Lines with a complete main text will not be modified.
      expect(restoredHistory).toHaveBeenCalledExactlyOnceWith(id, '完整转录');
      expect(state.order).toEqual(['persist', 'succeeded']);
      expect(syncUser).not.toHaveBeenCalled();
    },
  );
  it('整理在途时账户切换：迟到的成稿不写入历史', async () => {
    historyHasText.mockReturnValue(true);
    canRetranscribe.mockReturnValue(true);
    refine.mockImplementationOnce(async () => {
      state.epoch += 1;
      return { ok: true, text: '旧账户的成稿', wordCount: 3, detectedLanguage: null };
    });

    await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({
      ok: false,
      reason: 'failed',
    });
    expect(retranscribedHistory).not.toHaveBeenCalled();
    expect(restoredHistory).not.toHaveBeenCalled();
  });
  it('整理在途时取消（账户清场走同一个中止信号）：信号传给文字通道，结果不写入历史', async () => {
    historyHasText.mockReturnValue(true);
    canRetranscribe.mockReturnValue(true);
    const recovery = new FileRecovery();
    refine.mockImplementationOnce(async ({ signal }: { signal: AbortSignal }) => {
      recovery.cancel(id);
      expect(signal.aborted).toBe(true);
      return { ok: false, reason: 'failed' };
    });

    await expect(recovery.recoverForHistory(id, true)).resolves.toEqual({
      ok: false,
      reason: 'failed',
    });
    expect(retranscribedHistory).not.toHaveBeenCalled();
    expect(restoredHistory).not.toHaveBeenCalled();
  });
  it('指令与翻译的录音主动重试只恢复识别文字：不领取文字整理通道，不执行指令或翻译', async () => {
    state.manifest.mode = 'command';
    canRetranscribe.mockReturnValue(false);

    await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({ ok: true });
    expect(refine).not.toHaveBeenCalled();
    expect(retranscribedHistory).not.toHaveBeenCalled();
    expect(restoredHistory).toHaveBeenCalledExactlyOnceWith(id, '完整转录');
    expect(state.manifest.recoveredText).toBe('完整转录');
  });
  it.each([
    ['历史行有正文', true, undefined],
    ['录音已有恢复全文', false, '旧的全文'],
  ])(
    '主动重试得到空白而%s：保留原文与原状态，不改判无单词，只回报 empty',
    async (_name, historyText, recoveredText) => {
      historyHasText.mockReturnValue(historyText);
      canRetranscribe.mockReturnValue(true);
      if (recoveredText !== undefined)
        Object.assign(state.manifest, { state: 'recovered', recoveredText });
      const before = { ...state.manifest };
      fetchMock.mockImplementation(async () => Response.json({ text: ' \n ' }));

      await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({
        ok: false,
        reason: 'empty',
      });
      expect(store.recovered).not.toHaveBeenCalled();
      expect(retranscribedHistory).not.toHaveBeenCalled();
      expect(refine).not.toHaveBeenCalled();
      expect(state.manifest.state).toBe(before.state);
      expect(state.manifest.recoveredText).toBe(before.recoveredText);
      expect(state.manifest.noSpeech).toBeUndefined();
      // Success in identification, report completion as usual, no pending tasks.
      expect(state.order).toEqual(['succeeded']);
    },
  );
  it('主动重试失败或被限流：原文与录音状态不动，限流原因原样回报', async () => {
    state.manifest.state = 'recovered';
    state.manifest.recoveredText = '旧的全文';
    historyHasText.mockReturnValue(true);
    canRetranscribe.mockReturnValue(true);
    fetchMock.mockRejectedValueOnce(new Error('network'));

    await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({
      ok: false,
      reason: 'failed',
    });
    api.grantSpeechFile.mockResolvedValueOnce({
      ok: false,
      status: 429,
      speechFileLimit: 'request_rate',
      action: 'retry_later',
    });

    await expect(new FileRecovery().recoverForHistory(id, true)).resolves.toEqual({
      ok: false,
      reason: 'request_rate',
    });
    expect(state.manifest).toMatchObject({ state: 'recovered', recoveredText: '旧的全文' });
    expect(store.recovered).not.toHaveBeenCalled();
    expect(retranscribedHistory).not.toHaveBeenCalled();
    expect(refine).not.toHaveBeenCalled();
  });
  it.each(['failed', 'abandoned'])('Complete 返回 %s 不能伪装为成功', async (status) => {
    api.completeSpeechFile.mockResolvedValueOnce({ ok: true, data: { ...task, status } });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('did not finish');
    expect(restoredHistory).not.toHaveBeenCalled();
  });
  it('[speech.files-client-owner-guard] 上传完成时账户切换禁止旧结果落盘', async () => {
    fetchMock.mockImplementationOnce(async () => {
      state.epoch += 1;
      return Response.json({ text: '旧账户' });
    });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('ownership');
    expect(store.recovered).not.toHaveBeenCalled();
  });
  it('授权返回时账户切换不持久化旧身份或上传', async () => {
    api.grantSpeechFile.mockImplementationOnce(async () => {
      state.epoch += 1;
      return issued();
    });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('ownership');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.manifest.taskId).toBeUndefined();
  });
  it('能力关闭时保全本地，不请求供应商', async () => {
    api.grantSpeechFile.mockResolvedValueOnce({
      ok: false,
      status: 503,
      code: 'upstream_unavailable',
    });

    await expect(new FileRecovery().recover(id)).rejects.toThrow('unavailable');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });
  it('[pressay-rf-2026-10-23-4] 离线自动恢复失败后联网可主动恢复同一录音并持久化文字', async () => {
    const createdAt = state.manifest.createdAt;
    api.grantSpeechFile.mockResolvedValueOnce({ ok: false, status: 0, action: 'network' });

    await expect(new FileRecovery().recover(id, true)).rejects.toThrow('unavailable');
    expect(state.manifest).toMatchObject({ state: 'sealed', createdAt });
    await expect(new FileRecovery().recoverForHistory(id)).resolves.toEqual({ ok: true });
    expect(state.manifest).toMatchObject({ recoveredText: '完整转录', createdAt });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('自动路径拒绝不完整或取消录音，主动恢复允许，成功清除取消状态', async () => {
    state.manifest.state = 'incomplete';
    state.manifest.cancelled = true;

    await expect(new FileRecovery().recover(id, true)).rejects.toThrow('not complete');
    expect(api.grantSpeechFile).not.toHaveBeenCalled();
    await expect(new FileRecovery().recover(id)).resolves.toBe('完整转录');
    expect(state.manifest.cancelled).toBe(false);
  });
});

function longRecording(seconds: number): Buffer {
  const bytes = fullDurationAudio;
  store.readAudio.mockReturnValue(bytes);
  state.manifest.sampleCount = seconds * 16_000;
  state.manifest.sha256 = createHash('sha256').update(bytes).digest('hex');
  return bytes;
}
describe('最长录音整文件恢复', () => {
  it('[pressay-rf-2026-10-23-7] 达到时长上限只授权、上传一次，原始 Ogg/Opus 无切片且先保存完整文字', async () => {
    const full = longRecording(SPEECH_FLOW_MAX_RUN_MS / 1_000);
    api.completeSpeechFile.mockImplementationOnce(async () => {
      expect(state.manifest.recoveredText).toBe('完整转录');
      expect(restoredHistory).not.toHaveBeenCalled();
      return { ok: true, data: success };
    });

    await expect(new FileRecovery().recover(id)).resolves.toBe('完整转录');
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
    expect(api.completeSpeechFile).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(api.completeSpeechFile.mock.calls[0]![1]).toMatchObject({
      durationMs: SPEECH_FLOW_MAX_RUN_MS,
    });
    expect(
      Buffer.from(
        await (fetchMock.mock.calls[0]![1].body.get('file') as File).arrayBuffer(),
      ).equals(full),
    ).toBe(true);
    expect(state.manifest.segmentTexts).toBeUndefined();
    expect(state.manifest.segmentIndex).toBeUndefined();
  });
  it.each(['dictation', 'command'] as const)(
    '[pressay-rf-2026-10-25-8] %s 超过产品时长上限不授权或出网',
    async (mode) => {
      state.manifest.mode = mode;
      longRecording(SPEECH_FLOW_MAX_RUN_MS / 1_000 + 1);

      await expect(new FileRecovery().recover(id)).rejects.toThrow(
        'Recording duration limit exceeded',
      );
      expect(api.grantSpeechFile).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

function fakeTimeouts() {
  vi.useFakeTimers();
  return vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), ms);
    return controller.signal;
  });
}
const recoveryModes = [
  { mode: '自动恢复', automatic: true, historyWrites: 0 },
  { mode: '手动恢复', automatic: false, historyWrites: 1 },
];

it.each(recoveryModes)(
  '[pressay-rf-2026-10-25-6] $mode 的授权、识别和完成报告各自计时',
  async ({ automatic, historyWrites }) => {
    const timeout = fakeTimeouts();
    try {
      api.grantSpeechFile.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 9_000));
        return issued();
      });
      api.completeSpeechFile.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 9_000));
        return { ok: true, data: success };
      });
      fetchMock.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 39_000));
        return Response.json({ text: '完整转录' });
      });
      let finished = false;
      const pending = new FileRecovery().recover(id, automatic).finally(() => {
        finished = true;
      });
      await vi.advanceTimersByTimeAsync(48_000);

      expect(store.recovered).toHaveBeenCalledWith(id, '完整转录');
      expect(finished).toBe(false);

      await vi.advanceTimersByTimeAsync(9_000);

      await expect(pending).resolves.toBe('完整转录');
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(restoredHistory).toHaveBeenCalledTimes(historyWrites);
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  },
);

it.each(recoveryModes)(
  '[pressay-rf-2026-10-25-6] $mode 的识别请求在第 40000 毫秒中止，保留录音，不伪报失败或重新上传',
  async ({ automatic }) => {
    const timeout = fakeTimeouts();
    try {
      fetchMock.mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
          }),
      );
      const report = vi.fn();
      const pending = new FileRecovery().recover(id, automatic, false, report);
      const rejected = expect(pending).rejects.toMatchObject({ code: 'create_unknown' });
      await vi.advanceTimersByTimeAsync(39_999);

      expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;

      expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
      expect(report).toHaveBeenLastCalledWith('request', 'timeout');
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(store.recovered).not.toHaveBeenCalled();
      expect(store.remove).not.toHaveBeenCalled();
      expect(api.completeSpeechFile).not.toHaveBeenCalled();
      expect(restoredHistory).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  },
);

it.each(recoveryModes)(
  '[pressay-rf-2026-10-25-6] $mode 的传输忽略 abort 时，迟到结果不落盘或交付',
  async ({ automatic }) => {
    const timeout = fakeTimeouts();
    try {
      fetchMock.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 40_001));
        return Response.json({ text: '迟到文字' });
      });
      const pending = new FileRecovery().recover(id, automatic);
      const rejected = expect(pending).rejects.toThrow('timeout');
      await vi.advanceTimersByTimeAsync(40_001);
      await rejected;

      expect(store.recovered).not.toHaveBeenCalled();
      expect(restoredHistory).not.toHaveBeenCalled();
      expect(api.completeSpeechFile).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  },
);

it.each(['stereo-16k', 'mono-24k'])(
  'Pressay上传前拒绝不符产品录音格式的文件：%s',
  async (fixture) => {
    const bytes = readFileSync(
      new URL(`../../fixtures/recording-formats/${fixture}.ogg`, import.meta.url),
    );
    store.readAudio.mockReturnValue(bytes);
    state.manifest.sha256 = createHash('sha256').update(bytes).digest('hex');

    await expect(new FileRecovery().recover(id)).rejects.toThrow(
      'Invalid Pressay recording format',
    );
    expect(api.grantSpeechFile).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it('同一录音超过32次明确失败后仍允许主动重试，成功后保存完整文字', async () => {
  let requestId = id;
  let fileTaskId = taskId;
  state.manifest.taskId = taskId;
  state.manifest.attemptRequestId = id;
  api.grantSpeechFile.mockImplementation(async (_token, body) => {
    if (body.requestId === requestId)
      return {
        ok: true,
        data: {
          task: { ...task, id: fileTaskId, requestId, status: 'failed' },
          grant: null,
          terms: [],
        },
      };
    requestId = body.requestId;
    fileTaskId = randomUUID();
    return issued(requestId, fileTaskId);
  });
  fetchMock.mockImplementation(async () => new Response(null, { status: 429 }));
  const recovery = new FileRecovery();
  for (let attempt = 0; attempt < 33; attempt++) {
    await expect(recovery.recover(id)).rejects.toMatchObject({ createOutcome: 'rejected' });
  }
  fetchMock.mockImplementation(async () => Response.json({ text: '重试成功的完整文字' }));

  await expect(recovery.recover(id)).resolves.toBe('重试成功的完整文字');
  expect(api.grantSpeechFile).toHaveBeenCalledTimes(68);
  expect(fetchMock).toHaveBeenCalledTimes(34);
  expect(state.manifest).toMatchObject({ recoveredText: '重试成功的完整文字' });
  expect(state.manifest).not.toHaveProperty('retryCount');
  expect(state.manifest).not.toHaveProperty('previousTaskIds');
});
it('重复找回同一恢复任务不创建新尝试，未知结果不重复上传', async () => {
  state.manifest.taskId = taskId;
  state.manifest.attemptRequestId = id;
  api.grantSpeechFile.mockResolvedValue({ ok: true, data: { task, grant: null, terms: [] } });

  await expect(new FileRecovery().recover(id)).rejects.toThrow('did not finish');
  await expect(new FileRecovery().recover(id)).rejects.toThrow('did not finish');
  expect(state.manifest).not.toHaveProperty('retryCount');
  expect(api.grantSpeechFile.mock.calls.map((call) => call[1].requestId)).toEqual([id, id]);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('文件恢复空录音在 prepare 留下固定原因，不触发授权和供应商请求', async () => {
  state.manifest.sampleCount = 0;
  const report = vi.fn();

  await expect(new FileRecovery().recover(id, true, true, report)).rejects.toThrow(
    'Recording empty',
  );
  expect(report).toHaveBeenLastCalledWith('prepare', 'recording_empty');
  expect(api.grantSpeechFile).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('文件授权失败保留 grant 步骤，不记录动态错误信息', async () => {
  api.grantSpeechFile.mockResolvedValueOnce({ ok: false, action: 'give_up', status: 503 });
  const report = vi.fn();

  await expect(new FileRecovery().recover(id, true, true, report)).rejects.toThrow();
  expect(report).toHaveBeenLastCalledWith('grant', 'unavailable');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('完成确认失败与识别失败区分，已识别文字仍可靠保存', async () => {
  api.completeSpeechFile.mockResolvedValueOnce({ ok: false, action: 'give_up', status: 503 });
  const report = vi.fn();

  await expect(new FileRecovery().recover(id, true, false, report)).rejects.toThrow();
  expect(report).toHaveBeenLastCalledWith('complete', 'unavailable');
  expect(store.recovered).toHaveBeenCalledWith(id, '完整转录');
});

it.each(['grant', 'complete'] as const)(
  '%s HTTP 超时经真实 API 适配层保留 timeout 诊断',
  async (step) => {
    const { createApiClient } = await vi.importActual<{ createApiClient: typeof CreateApiClient }>(
      '../../../src/main/api/api-client.js',
    );
    const client = createApiClient({
      fetch: async () => {
        throw new DOMException('deadline reached', 'TimeoutError');
      },
      timeoutSignal: () => new AbortController().signal,
    });
    if (step === 'grant') api.grantSpeechFile.mockImplementationOnce(client.grantSpeechFile);
    else api.completeSpeechFile.mockImplementationOnce(client.completeSpeechFile);
    const report = vi.fn();

    await expect(new FileRecovery().recover(id, true, false, report)).rejects.toThrow();
    expect(report).toHaveBeenLastCalledWith(step, 'timeout');
  },
);

describe('[DF-216] 自动恢复的授权在窗口内重试', () => {
  const { isFileRecoveryNetworkFailure } = FileRecoveryModule;
  const unreachable = { ok: false, status: 0, action: 'network' };
  const timedOut = { ...unreachable, transportFailure: 'timeout' };

  it('授权先超时、再连不上、第三次成功：同一身份重发，整段录音只上传一次并取回文字', async () => {
    vi.useFakeTimers();
    try {
      api.grantSpeechFile.mockResolvedValueOnce(timedOut).mockResolvedValueOnce(unreachable);
      const report = vi.fn();
      const recovering = new FileRecovery().recover(id, true, true, report, false, {
        grantRetryForMs: 56_000,
      });
      await vi.advanceTimersByTimeAsync(1_000);

      expect(api.grantSpeechFile).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(2_000);

      await expect(recovering).resolves.toBe('完整转录');
      expect(api.grantSpeechFile).toHaveBeenCalledTimes(3);
      expect(new Set(api.grantSpeechFile.mock.calls.map(([, body]) => body.requestId))).toEqual(
        new Set([id]),
      );
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(report).toHaveBeenLastCalledWith('request', 'succeeded');
    } finally {
      vi.useRealTimers();
    }
  });

  it('窗口内始终连不上：到期按连接失败结束，不上传音频，录音身份不变可再手动恢复', async () => {
    vi.useFakeTimers();
    try {
      api.grantSpeechFile.mockResolvedValue(unreachable);
      const report = vi.fn();
      const recovering = new FileRecovery().recover(id, true, true, report, false, {
        grantRetryForMs: 10_000,
      });
      const failure = recovering.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(12_000);

      expect(isFileRecoveryNetworkFailure(await failure)).toBe(true);
      // Backoff: 1, 2, 3, 3 seconds; requests at 0, 1, 3, 6, 9 seconds, the next request will be made after the window has been exceeded.
      expect(api.grantSpeechFile).toHaveBeenCalledTimes(5);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(report).toHaveBeenLastCalledWith('grant', 'unavailable');
      expect(state.manifest).toMatchObject({ attemptRequestId: id });
      expect(state.manifest).not.toHaveProperty('taskId');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['服务端 503', { ok: false, action: 'give_up', status: 503 }],
    ['限流 429', { ok: false, action: 'retry_later', status: 429 }],
    ['鉴权失效', { ok: false, action: 'reauth', status: 401 }],
  ])('服务端已作出裁决（%s）不重试，也不算连接失败', async (_name, rejection) => {
    api.grantSpeechFile.mockResolvedValue(rejection);
    const failure = await new FileRecovery()
      .recover(id, true, true, undefined, false, { grantRetryForMs: 56_000 })
      .catch((error: unknown) => error);

    expect(isFileRecoveryNetworkFailure(failure)).toBe(false);
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
  });

  it.each([
    ['自动恢复未给窗口', true, {}],
    ['手动恢复即使给了窗口', false, { grantRetryForMs: 56_000 }],
  ])('%s：授权连不上只请求一次', async (_name, automatic, options) => {
    api.grantSpeechFile.mockResolvedValue(unreachable);

    await expect(
      new FileRecovery().recover(id, automatic, automatic, undefined, false, options),
    ).rejects.toThrow();
    expect(api.grantSpeechFile).toHaveBeenCalledOnce();
  });

  it('退避等待中被取消：立即结束，不再发起下一次授权', async () => {
    vi.useFakeTimers();
    try {
      api.grantSpeechFile.mockResolvedValue(unreachable);
      const recovery = new FileRecovery();
      const report = vi.fn();
      const failure = recovery
        .recover(id, true, true, report, false, { grantRetryForMs: 56_000 })
        .catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(500);
      recovery.cancel(id);
      await vi.advanceTimersByTimeAsync(0);

      expect(isFileRecoveryNetworkFailure(await failure)).toBe(false);

      await vi.advanceTimersByTimeAsync(10_000);

      expect(api.grantSpeechFile).toHaveBeenCalledOnce();
      expect(report).toHaveBeenLastCalledWith('grant', 'cancelled');
    } finally {
      vi.useRealTimers();
    }
  });
});
