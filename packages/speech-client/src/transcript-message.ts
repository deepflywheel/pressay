import type { SpeechFlowClientMessage } from '@pressay/contracts';

type TranscriptType = 'transcript_partial' | 'transcript_final';

/** Project provider and IPC events before sending or retaining them for replay. */
export function transcriptMessage(
  type: TranscriptType,
  event: {
    readonly text: string;
    readonly startMs?: number | undefined;
    readonly endMs?: number | undefined;
    readonly language?: string | undefined;
  },
): Extract<SpeechFlowClientMessage, { type: TranscriptType }> {
  const { text, startMs, endMs } = event;
  const fields = {
    text,
    ...(startMs !== undefined ? { startMs } : {}),
    ...(endMs !== undefined ? { endMs } : {}),
  };
  if (type === 'transcript_partial') return { type, ...fields };
  return { type, ...fields, ...(event.language !== undefined ? { language: event.language } : {}) };
}
