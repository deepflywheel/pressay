/**
 * Command mode rules with no `@ohos` imports, so the mobile vitest suite can load them (Android
 * `PressayCommandModePolicy` and `PressayRewriteClient.parseResult`). Limits come from the generated contract copy.
 */
import { COMMAND_LIMITS } from '../generated/PressayRunPhase.generated';
import { clientActionForCode, type ClientAction } from '../generated/PressayClientAction.generated';
import type { RunFailureReason } from './RunEvents';
import { transportFailureKind } from './VoiceRunPolicy';

export type CommandDelivery = 'replace' | 'insert';

export interface CommandResult {
  text: string;
  delivery: CommandDelivery;
  wordCount: number;
}

/**
 * Same decision as Android `PressayCommandModePolicy.delivery`: the reply must state its intent, and without a
 * frozen selection only insertion is possible.
 */
export function commandDelivery(wire: unknown, frozen: string): CommandDelivery | null {
  if (wire === 'replace') return frozen ? 'replace' : null;
  if (wire === 'insert') return 'insert';
  return null;
}

/**
 * Write-back gate (Android `PressayCommandModePolicy.canWriteBack`): replace only while the same selection is still
 * selected, insert only when nothing was selected at the press and nothing is selected now.
 */
export function canWriteBack(
  delivery: CommandDelivery,
  frozen: string,
  current: string | null,
): boolean {
  return delivery === 'replace' ? frozen.length > 0 && current === frozen : !frozen && !current;
}

/**
 * The instruction a command run executes (same rule on every client): the stable transcript, else the server's
 * final text, trimmed. Null when nothing was heard.
 */
export function commandInstruction(transcript: string, text: string): string | null {
  return transcript.trim() || text.trim() || null;
}

/**
 * Whether the request may leave the device. Lengths are UTF-16 code units (JavaScript `length`); an instruction
 * or selection over the limit fails on the client and is never truncated.
 */
export function instructionWithinLimit(instruction: string): boolean {
  return instruction.length <= COMMAND_LIMITS.instructionMaxLength;
}

export function selectionWithinLimit(selection: string): boolean {
  return selection.length <= COMMAND_LIMITS.textMaxLength;
}

/**
 * Strict reading of a successful `COMMAND_RESULT` (the shared schema's rules on desktop and iOS): the echoed
 * `requestId`, a non-blank `text`, a non-negative integer `wordCount`, and a delivery that fits the frozen
 * selection. Anything else is rejected and never reaches the host.
 */
export function parseCommandResult(
  body: string,
  requestId: string,
  selection: string,
): CommandResult | null {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const reply = payload as Record<string, unknown>;
  if (reply.requestId !== requestId) return null;
  if (typeof reply.text !== 'string' || !reply.text.trim()) return null;
  const wordCount = reply.wordCount;
  if (typeof wordCount !== 'number' || !Number.isInteger(wordCount) || wordCount < 0) return null;
  const delivery = commandDelivery(reply.delivery, selection);
  if (!delivery) return null;
  return { text: reply.text, delivery, wordCount };
}

/** Notice copy keys of the keyboard's TEXT table, one per failure class (Android `PressayNativeStrings`). */
export type CommandFailureKey =
  | 'sessionExpired'
  | 'consentRequired'
  | 'quotaExhausted'
  | 'commandFixInput'
  | 'commandRetryLater'
  | 'commandGiveUp'
  | 'commandUpdateClient'
  | 'commandReportDefect'
  | 'commandRereadThenRetry'
  | 'commandRestartFlow'
  | 'networkUnavailable'
  | 'keptOriginal';

export function commandFailureReason(key: CommandFailureKey, timedOut = false): RunFailureReason {
  if (key === 'sessionExpired') return 'authentication_failed';
  if (key === 'quotaExhausted') return 'quota_exhausted';
  if (key === 'networkUnavailable') return 'network_unavailable';
  if (timedOut) return 'timeout';
  return key === 'commandRetryLater' ? 'service_unavailable' : 'command_failed';
}

const KEY_BY_ACTION: Readonly<Record<ClientAction, CommandFailureKey>> = {
  reauth: 'sessionExpired',
  wait_quota: 'quotaExhausted',
  fix_input: 'commandFixInput',
  retry_later: 'commandRetryLater',
  give_up: 'commandGiveUp',
  update_client: 'commandUpdateClient',
  report_defect: 'commandReportDefect',
  reread_then_retry: 'commandRereadThenRetry',
  restart_flow: 'commandRestartFlow',
};

/** A rejected reply: error body `code` → contract action → copy (an unreadable body is an unknown code). */
export function commandRejectionKey(status: number, body: string): CommandFailureKey {
  if (status === 401) return 'sessionExpired';
  let code: string | null = null;
  try {
    const payload = JSON.parse(body) as { code?: unknown } | null;
    code = typeof payload?.code === 'string' ? payload.code : null;
  } catch {
    code = null;
  }
  return KEY_BY_ACTION[clientActionForCode(code)];
}

/**
 * A request that got no answer: a name that does not resolve means the device is offline (a network problem);
 * anything else (refused, reset, timed out) is a service failure. Same rule as dictation (`transportFailureKind`,
 * Android `PressayConnectionFailurePolicy`).
 */
export function commandTransportKey(error: unknown): CommandFailureKey {
  const code = (error as { code?: unknown } | null)?.code;
  return transportFailureKind(typeof code === 'number' ? code : undefined) === 'network'
    ? 'networkUnavailable'
    : 'commandRetryLater';
}
