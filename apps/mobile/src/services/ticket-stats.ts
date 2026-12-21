import type { TicketHedgeStats } from '@pressay/speech-client';

/**
 * Requests sent and wait to the settled answer, per ticket result (or thrown error) of `createVoiceRun`; read by the
 * run to report `realtimeGrantWaitMs` / `realtimeGrantAttempts`. Kept apart from the API client so tests that mock
 * the client still resolve it. A WeakMap: dropped results take their stats with them.
 */
const stats = new WeakMap<object, TicketHedgeStats>();

export function recordTicketStats(outcome: unknown, value: TicketHedgeStats): void {
  if (typeof outcome === 'object' && outcome !== null) stats.set(outcome, value);
}

export function ticketStatsOf(outcome: unknown): TicketHedgeStats | undefined {
  return typeof outcome === 'object' && outcome !== null ? stats.get(outcome) : undefined;
}
