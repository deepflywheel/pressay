import { expect, it } from 'vitest';
import {
  CLIENT_ASR_DIAGNOSTICS_SCHEMA,
  SPEECH_TRACE_SCHEMA,
  CREATE_CLIENT_EVENT_REQUEST_SCHEMA,
  REALTIME_ASR_RESULT_SCHEMA,
  REALTIME_ASR_FAILURE_STEP_SCHEMA,
} from './events.contract.js';

it('ASR 失败诊断只接受固定结果、非负整数与已声明字段，旧事件不需要新字段', () => {
  const body = {
    eventId: '00000000-0000-4000-8000-000000000001',
    name: 'run_failed',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.3.2',
    reason: 'service_unavailable',
  };

  expect(CREATE_CLIENT_EVENT_REQUEST_SCHEMA.safeParse({ body }).success).toBe(true);
  const fields = {
    realtimeAsrResult: 'error',
    realtimeAsrFailureStep: 'connect',
    asrFinishWaitMs: 1200,
    asrFinishResult: 'closed',
    fileAsrWaitMs: 20041,
    fileAsrFailureStep: 'request',
    fileAsrResult: 'timeout',
  };

  expect(
    CREATE_CLIENT_EVENT_REQUEST_SCHEMA.safeParse({ body: { ...body, ...fields } }).success,
  ).toBe(true);
  for (const invalid of [
    { asrFinishWaitMs: -1 },
    { fileAsrWaitMs: 1.5 },
    { realtimeAsrResult: 'private error message' },
    { realtimeAsrFailureStep: 'grant_timeout' },
    { fileAsrResult: 'private error message' },
    { fileAsrFailureStep: 'upload_url' },
    { prompt: 'secret' },
  ]) {
    expect(CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse(invalid).success).toBe(false);
  }

  expect(CLIENT_ASR_DIAGNOSTICS_SCHEMA.parse({ asrFinishWaitMs: 0, fileAsrResult: null })).toEqual({
    asrFinishWaitMs: 0,
    fileAsrResult: null,
  });
});

it('实时 ASR 的全部结果和阶段可投影，旧客户端的未知状态保持为空', () => {
  for (const result of REALTIME_ASR_RESULT_SCHEMA.options) {
    expect(
      CLIENT_ASR_DIAGNOSTICS_SCHEMA.parse({
        realtimeAsrResult: result,
        realtimeAsrFailureStep: null,
      }),
    ).toEqual({ realtimeAsrResult: result, realtimeAsrFailureStep: null });
  }
  for (const step of REALTIME_ASR_FAILURE_STEP_SCHEMA.options) {
    expect(
      CLIENT_ASR_DIAGNOSTICS_SCHEMA.parse({
        realtimeAsrResult: 'error',
        realtimeAsrFailureStep: step,
      }),
    ).toEqual({ realtimeAsrResult: 'error', realtimeAsrFailureStep: step });
  }

  expect(CLIENT_ASR_DIAGNOSTICS_SCHEMA.parse({})).toEqual({});
});

it('链路诊断拒绝任意正文、未知阶段、超量尝试和非法时间', () => {
  const row = { kind: 'realtime', startMs: 0, durationMs: 20, stage: 'tls' };
  for (const speechTrace of [
    [],
    Array(17).fill(row),
    [{ ...row, url: 'private' }],
    [{ ...row, stage: 'private' }],
    [{ ...row, lookupMs: -1 }],
    [{ ...row, error: 'private' }],
  ]) {
    expect(SPEECH_TRACE_SCHEMA.safeParse(speechTrace).success).toBe(false);
  }
  expect(SPEECH_TRACE_SCHEMA.safeParse([row]).success).toBe(true);
  expect(CLIENT_ASR_DIAGNOSTICS_SCHEMA.safeParse({ speechTrace: [row] }).success).toBe(false);
  const event = {
    eventId: '00000000-0000-4000-8000-000000000001',
    name: 'run_failed',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.8.0',
    reason: 'service_unavailable',
    speechTrace: [row],
  };
  expect(CREATE_CLIENT_EVENT_REQUEST_SCHEMA.parse({ body: event })).toMatchObject({ body: event });
});
