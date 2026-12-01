import { getPool } from '../platform/db/database.js';
import type { LlmCallDiagnostics } from '@deepflywheel/llm';

export interface SpeechRunCallTiming {
  phase: 'active_revision' | 'tail';
  diagnostics?: LlmCallDiagnostics;
  revision: number;
  tier: 'bounded' | 'full';
  attempt: number;
  model: string;
  startMs: number;
  endMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outcome: 'completed' | 'failed' | 'timeout' | 'cancelled';
  rejection?: string;
  escalation?: 'model_requested' | 'unsafe_patch' | 'invisible_prefix' | 'patch_rejected';
}

export interface SpeechRunTiming {
  runId: string;
  userId: string;
  mode: string;
  startedAt?: string;
  stopReceivedToFinalSendMs: number | null;
  tailMs: number;
  settlementMs: number;
  tailFullInputChars: number | null;
  tailFullOutputChars: number | null;
  calls: SpeechRunCallTiming[];
}

export async function recordSpeechRunTiming(timing: SpeechRunTiming): Promise<void> {
  await getPool().query(
    `INSERT INTO speech_run_timings
    (run_id, user_id, mode, stop_received_to_final_send_ms, tail_ms,
     settlement_ms, tail_full_input_chars, tail_full_output_chars, calls, started_at, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp()) ON CONFLICT DO NOTHING`,
    [
      timing.runId,
      timing.userId,
      timing.mode,
      timing.stopReceivedToFinalSendMs,
      Math.round(timing.tailMs),
      Math.round(timing.settlementMs),
      timing.tailFullInputChars,
      timing.tailFullOutputChars,
      JSON.stringify(timing.calls),
      timing.startedAt ?? null,
    ],
  );
}
