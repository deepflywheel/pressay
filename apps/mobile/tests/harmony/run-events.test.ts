import {
  CLIENT_EVENT_FAILURE_REASON_SCHEMA,
  CLIENT_PLATFORM_SCHEMA,
  CREATE_CLIENT_EVENT_REQUEST_SCHEMA,
} from '@pressay/contracts';
import { commandFailureReason } from '../../harmony/entry/src/main/ets/ime/CommandPolicy';
import { describe, expect, it } from 'vitest';

import {
  voiceFailureReason,
  deliveryEvent,
  RUN_EVENT_PLATFORM,
  RUN_FAILURE_REASONS,
  runTerminalBody,
  type RunEventMode,
  type RunTerminalInput,
  type RunTerminalName,
} from '../../harmony/entry/src/main/ets/ime/RunEvents';
import {
  AsrDiagnostics,
  type ClientAsrDiagnostics,
} from '../../harmony/entry/src/main/ets/ime/VoiceRunPolicy';

const EVENT_ID = '3f1c8a52-6d0b-4e7a-9c1d-2b5e7f9a0c34';
const SERVER_RUN_ID = '8b6e2c1d-0f4a-4b3c-a5d6-7e8f9a0b1c2d';

/** A realistic frozen snapshot: grant timed out, the file fallback succeeded. */
function fileRecoveredDiagnostics(): ClientAsrDiagnostics {
  let now = 1_000;
  const diagnostics = new AsrDiagnostics(() => now);
  diagnostics.reportRealtime('grant');
  diagnostics.beginFile();
  now += 4_200;
  diagnostics.reportRealtime('grant', 'superseded');
  diagnostics.reportFile('complete', 'succeeded');
  return diagnostics.freeze();
}

function parse(body: Record<string, unknown>) {
  return CREATE_CLIENT_EVENT_REQUEST_SCHEMA.safeParse({ body });
}

function build(overrides: Partial<RunTerminalInput> = {}): Record<string, unknown> {
  return runTerminalBody({
    eventId: EVENT_ID,
    name: 'run_editable_inserted',
    mode: 'dictation',
    clientVersion: '1.4.1',
    serverRunId: SERVER_RUN_ID,
    diagnostics: fileRecoveredDiagnostics(),
    ...overrides,
  });
}

describe('HarmonyOS IME run-terminal events', () => {
  it('终态按首次按键时间上报，未开始时不会伪造时间', () => {
    const body = build({ pressedAt: 1700000000123 });
    expect(body.startKeyPressedAt).toBe('2023-11-14T22:13:20.123Z');
    expect(parse(body).success).toBe(true);
    expect(build()).not.toHaveProperty('startKeyPressedAt');
  });
  it('drops non-contract values at the wire boundary', () => {
    const reason = 'private text' as RunTerminalInput['reason'] & string;
    expect(build({ name: 'run_failed', reason }).reason).toBe('unknown');
    expect(build({ name: 'run_cancelled', reason })).not.toHaveProperty('reason');
  });

  it('mirrors the contract failure reasons and reports as the android platform', () => {
    expect([...RUN_FAILURE_REASONS]).toEqual(CLIENT_EVENT_FAILURE_REASON_SCHEMA.options);
    expect(CLIENT_PLATFORM_SCHEMA.options).toContain(RUN_EVENT_PLATFORM);
  });

  const names: RunTerminalName[] = [
    'run_editable_inserted',
    'run_editable_clipboard',
    'run_editable_history',
    'run_editable_failed',
    'run_cancelled',
    'run_empty',
    'run_failed',
  ];
  const modes: RunEventMode[] = ['dictation', 'translation', 'command'];

  for (const name of names) {
    for (const mode of modes) {
      it(`builds a contract-valid ${name} body for ${mode}`, () => {
        const reason =
          name === 'run_failed'
            ? 'service_unavailable'
            : name === 'run_editable_failed'
              ? 'clipboard_write_failed'
              : undefined;
        const body = build({ name, mode, reason });
        const parsed = parse(body);
        expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
        expect(body.platform).toBe('android');
        expect(body.mode).toBe(mode === 'command' ? 'command' : 'dictation');
        expect(body.productMode).toBe(mode);
        expect(body.serverRunId).toBe(SERVER_RUN_ID);
        // The frozen ASR diagnostics ride on every run-terminal event.
        expect(body).toMatchObject({
          realtimeAsrResult: 'timeout',
          realtimeAsrFailureStep: 'grant',
          fileAsrResult: 'succeeded',
          fileAsrFailureStep: null,
          fileAsrWaitMs: 4_200,
        });
        if (reason) expect(body.reason).toBe(reason);
        else expect(body).not.toHaveProperty('reason');
      });
    }
  }

  it('keeps nulls from a realtime run and every diagnostic field the contract knows', () => {
    let now = 0;
    const diagnostics = new AsrDiagnostics(() => now);
    diagnostics.reportRealtime('stream');
    diagnostics.reportRealtime('finish');
    diagnostics.beginFinish();
    now += 350;
    diagnostics.endFinish('finalized');
    diagnostics.reportRealtime('finish', 'succeeded');
    const body = build({ diagnostics: diagnostics.freeze() });
    expect(parse(body).success).toBe(true);
    expect(body).toMatchObject({
      realtimeAsrResult: 'succeeded',
      realtimeAsrFailureStep: null,
      asrFinishWaitMs: 350,
      asrFinishResult: 'finalized',
    });
  });

  it('never leaks fields the strict contract would reject', () => {
    const polluted = {
      ...fileRecoveredDiagnostics(),
      transcript: 'secret text',
    } as ClientAsrDiagnostics;
    const body = build({ diagnostics: polluted });
    expect(body).not.toHaveProperty('transcript');
    expect(parse(body).success).toBe(true);
  });

  it('sends a non-GUID or missing server run id as null and a missing reason as unknown', () => {
    for (const serverRunId of ['', 'not-a-uuid', null, undefined]) {
      const body = build({ serverRunId, name: 'run_failed' });
      expect(body.serverRunId).toBeNull();
      expect(body.reason).toBe('unknown');
      expect(parse(body).success).toBe(true);
    }
  });

  it('carries the dictation observation only on inserted dictation', () => {
    const observed = build({ dictationObservation: 'modified', diagnostics: null });
    expect(observed.dictationObservation).toBe('modified');
    expect(parse(observed).success).toBe(true);
    for (const input of [
      { mode: 'translation' as const },
      { mode: 'command' as const },
      { name: 'run_editable_clipboard' as const },
    ]) {
      const body = build({ dictationObservation: 'unmodified', ...input });
      expect(body).not.toHaveProperty('dictationObservation');
      expect(parse(body).success).toBe(true);
    }
  });

  it('clips the client version to the contract length', () => {
    expect(build({ clientVersion: 'x'.repeat(40) }).clientVersion).toBe('x'.repeat(32));
    expect(build({ clientVersion: ' ' }).clientVersion).toBe('unknown');
  });

  it('maps where the text landed like Android reportLanding', () => {
    expect(deliveryEvent('inserted', true)).toEqual({ name: 'run_editable_inserted' });
    expect(deliveryEvent('copied', false)).toEqual({ name: 'run_editable_clipboard' });
    expect(deliveryEvent('failed', true)).toEqual({ name: 'run_editable_history' });
    expect(deliveryEvent('failed', false)).toEqual({
      name: 'run_editable_failed',
      reason: 'clipboard_write_failed',
    });
  });
});

it('keeps voice and command failure reasons distinct from recovery actions', () => {
  expect(voiceFailureReason('reauth', false)).toBe('authentication_failed');
  expect(voiceFailureReason('wait_quota', false)).toBe('quota_exhausted');
  expect(voiceFailureReason(undefined, true)).toBe('timeout');
  expect(voiceFailureReason('retry_later', false)).toBe('service_unavailable');
  expect(commandFailureReason('sessionExpired')).toBe('authentication_failed');
  expect(commandFailureReason('quotaExhausted')).toBe('quota_exhausted');
  expect(commandFailureReason('networkUnavailable')).toBe('network_unavailable');
  expect(commandFailureReason('commandRetryLater', true)).toBe('timeout');
  expect(commandFailureReason('commandFixInput')).toBe('command_failed');
});
