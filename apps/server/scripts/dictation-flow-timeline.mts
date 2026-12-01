export interface SimFinal {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  /** The time when the recorded ASR arrives, relative to ready; default is the audio end point plus the simulated ASR delay. */
  readonly arriveMs?: number;
}

type TimelineEvent = { readonly atMs: number } & (
  | {
      readonly type: 'transcript_final';
      readonly text: string;
      readonly startMs: number;
      readonly endMs: number;
    }
  | { readonly type: 'user_stop' | 'stop' }
);

/** Audio time and event arrival time are modeled separately; the model request does not participate in the clock here. */
export function makeTimeline(
  finals: readonly SimFinal[],
  pace: number,
  options: { readonly stopHoldMs?: number; readonly asrLagMs?: number } = {},
): TimelineEvent[] {
  const { stopHoldMs = 0, asrLagMs = 300 } = options;
  if (
    !Number.isFinite(pace) ||
    pace <= 0 ||
    finals.length === 0 ||
    !Number.isFinite(stopHoldMs) ||
    stopHoldMs < 0 ||
    !Number.isFinite(asrLagMs) ||
    asrLagMs < 0
  )
    throw new Error('无效的口述时间轴参数');
  let lastEnd = 0;
  let lastArrival = 0;
  const events: TimelineEvent[] = finals.map((final) => {
    const atMs =
      final.arriveMs === undefined ? final.endMs / pace + asrLagMs : final.arriveMs / pace;
    if (
      !final.text ||
      !Number.isFinite(final.startMs) ||
      !Number.isFinite(final.endMs) ||
      final.startMs < 0 ||
      final.endMs < final.startMs ||
      final.endMs < lastEnd ||
      !Number.isFinite(atMs) ||
      atMs < final.endMs / pace ||
      atMs < lastArrival
    ) {
      throw new Error('ASR 时间戳必须有序，final 不能早于对应音频完成');
    }
    lastEnd = final.endMs;
    lastArrival = atMs;
    return {
      type: 'transcript_final',
      atMs,
      text: final.text,
      startMs: Math.round(final.startMs / pace),
      endMs: Math.round(final.endMs / pace),
    };
  });
  const userStopAtMs = lastEnd / pace + stopHoldMs;
  events.push({ type: 'user_stop', atMs: userStopAtMs });
  // Consistent with the client: The stop is sent to the text service only after the ASR is completed.
  events.push({ type: 'stop', atMs: Math.max(userStopAtMs + asrLagMs, lastArrival) });
  return events.sort((left, right) => left.atMs - right.atMs);
}
