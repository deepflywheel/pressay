import { SpeechError } from '@deepflywheel/speech/client';
import { CLIENT_ASR_DIAGNOSTICS_SCHEMA } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

import { ApiError, FileRequestError, NoResponseError } from './api-error';
import {
  VoiceAsrDiagnostics,
  fileAsrFailureResult,
  realtimeConnectFailureResult,
  realtimeGrantFailureResult,
} from './voice-asr-diagnostics';

describe('VoiceAsrDiagnostics', () => {
  it('取票等待与请求次数只记本 run 第一次；没有统计时保持缺省', () => {
    const none = new VoiceAsrDiagnostics();
    none.reportGrantWait(undefined);
    expect(none.freeze()).not.toHaveProperty('realtimeGrantWaitMs');

    const diagnostics = new VoiceAsrDiagnostics();
    diagnostics.reportGrantWait({ attempts: 3, elapsedMs: 5_300.6 });
    diagnostics.reportGrantWait({ attempts: 1, elapsedMs: 200 });
    const frozen = diagnostics.freeze();

    expect(frozen).toMatchObject({ realtimeGrantWaitMs: 5_301, realtimeGrantAttempts: 3 });
    expect(CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse(frozen).success).toBe(true);
  });

  it('未进入实时链路：冻结后仍是 not_attempted', () => {
    const diagnostics = new VoiceAsrDiagnostics();

    expect(diagnostics.freeze()).toEqual({
      realtimeAsrResult: 'not_attempted',
      realtimeAsrFailureStep: null,
    });
  });

  it('首个终态胜出；冻结把仍在进行的步骤记为 cancelled', () => {
    const diagnostics = new VoiceAsrDiagnostics();
    diagnostics.reportRealtime('grant');
    diagnostics.reportRealtime('connect');
    diagnostics.reportRealtime('connect', 'rejected');
    diagnostics.reportRealtime('finish', 'succeeded');

    expect(diagnostics.freeze()).toMatchObject({
      realtimeAsrResult: 'rejected',
      realtimeAsrFailureStep: 'connect',
    });

    const pending = new VoiceAsrDiagnostics();
    pending.reportRealtime('stream');
    pending.beginFinish();

    expect(pending.freeze()).toMatchObject({
      realtimeAsrResult: 'cancelled',
      realtimeAsrFailureStep: 'stream',
      asrFinishResult: 'cancelled',
    });
  });

  it('文件接管：票据仍在等待记为 grant 处 timeout，实时已在进行才是 superseded', () => {
    const grantPending = new VoiceAsrDiagnostics();
    grantPending.reportRealtime('grant');
    grantPending.supersedeRealtime();

    expect(grantPending.freeze()).toMatchObject({
      realtimeAsrResult: 'timeout',
      realtimeAsrFailureStep: 'grant',
    });

    for (const step of ['connect', 'stream', 'finish'] as const) {
      const underway = new VoiceAsrDiagnostics();
      underway.reportRealtime(step);
      underway.supersedeRealtime();

      expect(underway.freeze()).toMatchObject({
        realtimeAsrResult: 'superseded',
        realtimeAsrFailureStep: step,
      });
    }

    const recorded = new VoiceAsrDiagnostics();
    recorded.reportRealtime('grant', 'rejected');
    recorded.supersedeRealtime();

    expect(recorded.freeze()).toMatchObject({ realtimeAsrResult: 'rejected' });
  });

  it('收尾等待与文件恢复各记一次；成功时文件失败步骤为 null，撤回记 cancelled', () => {
    const diagnostics = new VoiceAsrDiagnostics();
    diagnostics.beginFinish();
    diagnostics.reportFinish('timeout');
    diagnostics.reportFinish('closed');
    diagnostics.beginFile();
    diagnostics.reportFile('grant');
    diagnostics.reportFile('request', 'succeeded');
    diagnostics.reportFile('request', 'error');
    const frozen = diagnostics.freeze();

    expect(frozen).toMatchObject({
      asrFinishResult: 'timeout',
      fileAsrResult: 'succeeded',
      fileAsrFailureStep: null,
    });
    expect(CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse(frozen).success).toBe(true);

    const withdrawn = new VoiceAsrDiagnostics();
    withdrawn.beginFile();
    withdrawn.reportFile('request');
    withdrawn.cancelFile();

    expect(withdrawn.freeze()).toMatchObject({
      fileAsrResult: 'cancelled',
      fileAsrFailureStep: 'request',
    });
  });

  it('冻结后不再变化；未冻结时没有可上报的快照', () => {
    const diagnostics = new VoiceAsrDiagnostics();
    diagnostics.reportRealtime('grant');

    expect(diagnostics.snapshot()).toBeNull();

    diagnostics.freeze();
    diagnostics.reportRealtime('grant', 'error');

    expect(diagnostics.snapshot()).toMatchObject({ realtimeAsrResult: 'cancelled' });
  });
});

describe('失败原因映射（与桌面端一致）', () => {
  it('票据：超时 timeout，账户/客户端裁决 rejected，其余 error', () => {
    expect(realtimeGrantFailureResult(new NoResponseError('x', true))).toBe('timeout');
    expect(realtimeGrantFailureResult(new NoResponseError('offline'))).toBe('error');
    expect(realtimeGrantFailureResult(new ApiError('q', 429, 'quota_exhausted'))).toBe('rejected');
    expect(realtimeGrantFailureResult(new ApiError('a', 401, 'unauthorized'))).toBe('rejected');
    expect(realtimeGrantFailureResult(new ApiError('f', 403, 'forbidden'))).toBe('rejected');
    expect(realtimeGrantFailureResult(new ApiError('u', 503, 'upstream_unavailable'))).toBe(
      'error',
    );
  });

  it('建连与文件恢复', () => {
    expect(realtimeConnectFailureResult(new SpeechError('connect_timeout', 'slow', true))).toBe(
      'timeout',
    );
    expect(realtimeConnectFailureResult(new SpeechError('invalid_grant', 'bad', false))).toBe(
      'rejected',
    );
    expect(fileAsrFailureResult(new NoResponseError('x', true), 'grant', 1)).toBe('timeout');
    expect(fileAsrFailureResult(new ApiError('q', 429, 'rate_limited'), 'grant', 1)).toBe(
      'rejected',
    );
    expect(fileAsrFailureResult(new Error('mobile.recording.unavailable'), 'prepare', 0)).toBe(
      'recording_empty',
    );
    expect(fileAsrFailureResult(new Error('mobile.recording.unavailable'), 'prepare', 10)).toBe(
      'recording_invalid',
    );
    for (const cause of ['timeout', 'rejected'] as const) {
      const error = new FileRequestError(cause);
      expect(fileAsrFailureResult(error, 'request', 1)).toBe(cause);
      expect(fileAsrFailureResult(error, 'grant', 1)).toBe('error');
    }
    expect(fileAsrFailureResult(new Error('upload'), 'request', 10)).toBe('error');
  });
});
