import type { TicketHedgeStats } from '@pressay/speech-client';

/**
 * Requests sent and wait to the settled answer, per ticket result object `createVoiceRun` returned; read by the run
 * to report `realtimeGrantWaitMs` / `realtimeGrantAttempts`. Kept apart from the API client so callers that mock
 * the client still resolve it. A WeakMap: results that are dropped take their stats with them.
 */
const stats = new WeakMap<object, TicketHedgeStats>();

export function recordTicketStats(result: object, value: TicketHedgeStats): void {
  stats.set(result, value);
}

export function ticketStatsOf(result: object): TicketHedgeStats | undefined {
  return stats.get(result);
}
