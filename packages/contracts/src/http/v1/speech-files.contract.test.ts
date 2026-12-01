import { describe, expect, it } from 'vitest';
import {
  GRANT_SPEECH_FILE_ENDPOINT,
  COMPLETE_SPEECH_FILE_ENDPOINT,
  SPEECH_FILE_MAX_DURATION_MS,
  SPEECH_FILE_TASK_SCHEMA,
  grantSpeechFileContract,
  completeSpeechFileContract,
} from './speech-files.contract.js';

const body = { requestId: 'recording' };
const task = {
  id: '11111111-1111-4111-8111-111111111111',
  requestId: body.requestId,
  status: 'running',
  provider: 'elevenlabs',
  createdAt: '2026-10-26T00:00:00Z',
  expiresAt: '2026-10-27T00:00:00Z',
  retryAfterMs: 1000,
};
describe('两个文件恢复端点', () => {
  it('[pressay-rf-2026-10-26] Grant 任务只需身份和状态，完整任务信息仍由 Complete 返回', () => {
    const grantTask = { id: task.id, requestId: task.requestId, status: task.status };

    expect(
      grantSpeechFileContract.response.parse({ task: grantTask, grant: null, terms: [] }),
    ).toEqual({ task: grantTask, grant: null, terms: [] });
    expect(
      grantSpeechFileContract.response.parse({
        task: { ...task, durationMs: null },
        grant: null,
        terms: [],
      }).task,
    ).toEqual(grantTask);
    const completed = { ...task, status: 'succeeded', durationMs: 1000 };

    expect(completeSpeechFileContract.response.parse(completed)).toEqual(completed);
  });
  it.each(['dictation', 'command'])(
    '[speech.files-duration-policy-independent] [pressay-rf-2026-10-26] %s 的 Complete 时长不绑定产品录音上限',
    (mode) => {
      for (const durationMs of [
        1,
        SPEECH_FILE_MAX_DURATION_MS,
        SPEECH_FILE_MAX_DURATION_MS + 1,
        86_400_000,
      ]) {
        expect(
          completeSpeechFileContract.request.safeParse({
            body: { requestId: body.requestId, status: 'succeeded', mode, durationMs },
          }).success,
        ).toBe(true);
        expect(SPEECH_FILE_TASK_SCHEMA.safeParse({ ...task, durationMs }).success).toBe(true);
      }

      expect(SPEECH_FILE_TASK_SCHEMA.safeParse({ ...task, durationMs: null }).success).toBe(true);
    },
  );
  it.each([0, -1, 1.5, NaN, Infinity, '1000', null, undefined])(
    '拒绝非正整数的完成时长 %s',
    (durationMs) => {
      expect(
        completeSpeechFileContract.request.safeParse({
          body: { requestId: body.requestId, status: 'succeeded', mode: 'dictation', durationMs },
        }).success,
      ).toBe(false);
    },
  );
  it('授权只接受尝试身份，不接收格式、计量、语言或音频元数据', () => {
    expect(GRANT_SPEECH_FILE_ENDPOINT).toMatchObject({
      method: 'POST',
      path: '/v1/speech/files/grant',
      idempotent: true,
    });
    expect(grantSpeechFileContract.request.safeParse({ body }).success).toBe(true);
    for (const extra of [
      { contentType: 'audio/ogg' },
      { mode: 'dictation' },
      { durationMs: 1000 },
      { languageHints: ['zh'] },
      { byteLength: 4317 },
      { sha256: 'a'.repeat(64) },
      { audio: 'private' },
    ]) {
      expect(
        grantSpeechFileContract.request.safeParse({ body: { ...body, ...extra } }).success,
      ).toBe(false);
    }
  });
  it('已知结果需计量，纯放弃可不报告，拒绝半份计量和识别正文', () => {
    expect(COMPLETE_SPEECH_FILE_ENDPOINT).toMatchObject({
      method: 'POST',
      path: '/v1/speech/files/complete',
      idempotent: true,
    });
    for (const status of ['succeeded', 'failed', 'abandoned']) {
      const report = { requestId: body.requestId, status, mode: 'dictation', durationMs: 1000 };
      expect(completeSpeechFileContract.request.safeParse({ body: report }).success).toBe(true);
      expect(
        completeSpeechFileContract.request.safeParse({ body: { ...report, text: 'private' } })
          .success,
      ).toBe(false);
      expect(
        completeSpeechFileContract.request.safeParse({
          body: { requestId: body.requestId, status },
        }).success,
      ).toBe(status === 'abandoned');
      expect(
        completeSpeechFileContract.request.safeParse({
          body: { requestId: body.requestId, status, mode: 'dictation' },
        }).success,
      ).toBe(false);
    }
  });
});
