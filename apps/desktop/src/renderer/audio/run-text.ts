import type { VoiceRecoverySnapshot } from '../../shared/ipc-contract.js';

/**
 * One run of the native text view: ASR stable original text and latest server organized snapshot, never containing partial information.
 *
 * The product does not have an editing area; this text never appears on the screen. It is used for two purposes: failure recovery before the final state.
 * (Aborts and failures are recorded as closed) and telemetry.
 */
export interface RunTextView {
  readonly runningRaw: string;
  readonly revision: number;
  readonly formattedSnapshot: string;
  readonly acceptedRawChars: number;
  readonly quality: 'formatted' | 'raw_recovery' | 'instruction';
}

export function emptyRunTextView(): RunTextView {
  return {
    runningRaw: '',
    revision: 0,
    formattedSnapshot: '',
    acceptedRawChars: 0,
    quality: 'formatted',
  };
}

/** The original version that has not been accepted by the server revision after the complete snapshot is released. */
export function pendingDraftTail(runningRaw: string, acceptedRawChars: number): string {
  if (acceptedRawChars <= 0) return runningRaw;
  return runningRaw.length > acceptedRawChars ? runningRaw.slice(acceptedRawChars) : '';
}

/** Current recoverable text in this round: the latest organized snapshot plus the raw tail that has not been accepted yet; without the snapshot, it is the original text. */
export function visibleRunText(view: RunTextView): string {
  if (view.revision > 0) {
    return view.formattedSnapshot + pendingDraftTail(view.runningRaw, view.acceptedRawChars);
  }
  return view.runningRaw;
}

/**
 * Freeze the authoritative visible text of the renderer into a failed snapshot that can be independently held by the Main Process.
 *
 * Here, `raw_recovery` is intentionally marked: Even if a formatted revision has already been received, as long as it is run
 * There is no normal final state. The raw text that has not been processed yet cannot be considered a complete final version. It cannot be used to represent the final manuscript.
 */
export function voiceRecoverySnapshot(
  runId: string,
  serverRunId: string | null,
  view: RunTextView,
  durationMs: number,
): VoiceRecoverySnapshot {
  return {
    runId,
    serverRunId,
    rawText: view.runningRaw,
    runText: visibleRunText(view),
    durationMs: Math.max(0, durationMs),
    quality: 'raw_recovery',
  };
}
