/**
 * Run-terminal product events of the HarmonyOS IME (POST /api/v1/events), pure part: event names, failure reasons,
 * and the request body (Android `PressayWirePayloads.runTerminal`). The network send lives in ImeRunEvents.ts.
 *
 * The HarmonyOS project cannot import `@pressay/contracts`, so the enums below are local mirrors of
 * packages/contracts/src/http/v1/events.contract.ts; apps/mobile/tests/harmony/run-events.test.ts parses every
 * built body with CREATE_CLIENT_EVENT_REQUEST_SCHEMA.
 *
 * No `@ohos` imports here: this file is also loaded by the mobile vitest suite.
 */
import type { ClientAction } from '../generated/PressayClientAction.generated';
import { RUN_FAILURE_REASONS } from '../generated/PressayRunFailure.generated';
import type { ClientAsrDiagnostics } from './VoiceRunPolicy';

/** Product mode of a run (same values as ImeVoiceSession `RunMode`, kept local so this file stays @ohos-free). */
export type RunEventMode = 'dictation' | 'translation' | 'command';

/** Run-terminal event names the IME sends (the subset of the contract the keyboard can reach). */
export type RunTerminalName =
  | 'run_editable_inserted'
  | 'run_editable_clipboard'
  | 'run_editable_history'
  | 'run_editable_failed'
  | 'run_cancelled'
  | 'run_empty'
  | 'run_failed';

export { RUN_FAILURE_REASONS };
export type RunFailureReason = (typeof RUN_FAILURE_REASONS)[number];

/** Prefer a specific terminal cause over a generic service failure. */
export function voiceFailureReason(
  action: ClientAction | undefined,
  timedOut: boolean,
): RunFailureReason {
  if (action === 'reauth') return 'authentication_failed';
  if (action === 'wait_quota') return 'quota_exhausted';
  if (timedOut) return 'timeout';
  return action === 'fix_input' ? 'command_failed' : 'service_unavailable';
}

/**
 * HarmonyOS reports as the android platform (like the HarmonyOS host app, apps/mobile/src/services/api-client.ts);
 * its own version group travels in the X-DF-Client header.
 */
export const RUN_EVENT_PLATFORM = 'android';

/** Where a run's text physically went: the field, the clipboard, or neither (clipboard write failed). */
export type DeliveryStatus = 'inserted' | 'copied' | 'failed';

/**
 * Event for where the text ended up (Android `deliverDirect` / `reportLanding`): written into the field, else the
 * clipboard, else History, else a delivery failure (`clipboard_write_failed`).
 */
export function deliveryEvent(
  status: DeliveryStatus,
  savedToHistory: boolean,
): { name: RunTerminalName; reason?: RunFailureReason } {
  if (status === 'inserted') return { name: 'run_editable_inserted' };
  if (status === 'copied') return { name: 'run_editable_clipboard' };
  if (savedToHistory) return { name: 'run_editable_history' };
  return { name: 'run_editable_failed', reason: 'clipboard_write_failed' };
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Contract `clientVersion`: 1..32 characters. */
function wireClientVersion(version: string): string {
  const trimmed = version.trim();
  return trimmed ? trimmed.slice(0, 32) : 'unknown';
}

/** Only the contract diagnostic fields (nulls kept), so a strict body never carries anything else. */
function diagnosticFields(
  diagnostics: ClientAsrDiagnostics | null | undefined,
): ClientAsrDiagnostics {
  if (!diagnostics) return {};
  const fields: ClientAsrDiagnostics = {};
  if (diagnostics.runDiagnostics) fields.runDiagnostics = diagnostics.runDiagnostics;
  if (diagnostics.realtimeAsrResult !== undefined)
    fields.realtimeAsrResult = diagnostics.realtimeAsrResult;
  if (diagnostics.realtimeAsrFailureStep !== undefined)
    fields.realtimeAsrFailureStep = diagnostics.realtimeAsrFailureStep;
  if (diagnostics.asrFinishWaitMs !== undefined)
    fields.asrFinishWaitMs = diagnostics.asrFinishWaitMs;
  if (diagnostics.asrFinishResult !== undefined)
    fields.asrFinishResult = diagnostics.asrFinishResult;
  if (diagnostics.fileAsrWaitMs !== undefined) fields.fileAsrWaitMs = diagnostics.fileAsrWaitMs;
  if (diagnostics.fileAsrFailureStep !== undefined)
    fields.fileAsrFailureStep = diagnostics.fileAsrFailureStep;
  if (diagnostics.fileAsrResult !== undefined) fields.fileAsrResult = diagnostics.fileAsrResult;
  if (diagnostics.realtimeGrantWaitMs !== undefined)
    fields.realtimeGrantWaitMs = diagnostics.realtimeGrantWaitMs;
  if (diagnostics.realtimeGrantAttempts !== undefined)
    fields.realtimeGrantAttempts = diagnostics.realtimeGrantAttempts;
  return fields;
}

export interface RunTerminalInput {
  /** The run's local UUID: every terminal event of one run reuses it (the server deduplicates on it). */
  eventId: string;
  name: RunTerminalName;
  mode: RunEventMode;
  clientVersion: string;
  /** Required by `run_failed` / `run_editable_failed`; dropped for every other name. */
  reason?: RunFailureReason;
  /** Run id the server issued with the realtime ticket; anything that is not a GUID goes out as null. */
  serverRunId?: string | null;
  /** Inserted dictation only: whether the user edited the text afterwards (observation window). */
  dictationObservation?: 'unmodified' | 'modified';
  /** Frozen ASR diagnostics of the run (ImeVoiceSession.asrDiagnostics()). */
  pressedAt?: number;
  diagnostics?: ClientAsrDiagnostics | null;
}

/**
 * Request body of one run-terminal event (Android `PressayWirePayloads.runTerminal`): translation stays `dictation`
 * on the wire and only `productMode` says it was a translation. No text, audio, or host identity.
 */
export function runTerminalBody(input: RunTerminalInput): Record<string, unknown> {
  const failed = input.name === 'run_failed' || input.name === 'run_editable_failed';
  const serverRunId = input.serverRunId && GUID.test(input.serverRunId) ? input.serverRunId : null;
  const body: Record<string, unknown> = {
    eventId: input.eventId,
    serverRunId,
    name: input.name,
    mode: input.mode === 'command' ? 'command' : 'dictation',
    platform: RUN_EVENT_PLATFORM,
    clientVersion: wireClientVersion(input.clientVersion),
    productMode: input.mode,
    ...diagnosticFields(input.diagnostics),
  };
  if (input.pressedAt && input.pressedAt > 0)
    body.startKeyPressedAt = new Date(input.pressedAt).toISOString();
  if (failed)
    body.reason =
      input.reason && RUN_FAILURE_REASONS.includes(input.reason) ? input.reason : 'unknown';
  if (
    input.dictationObservation &&
    input.name === 'run_editable_inserted' &&
    input.mode === 'dictation'
  )
    body.dictationObservation = input.dictationObservation;
  return body;
}
