import type {
  SpeechRunTicketLedger,
  SpeechRunTicketRecord,
} from '../../src/data-access/speech-run-ticket.repository.js';

/**
 * Shared in-process proxy for route cases that do not build a database.
 *
 * They are not the second production implementation: production only uses PostgreSQL. The proxy and the actual implementation run together.
 * tests/speech-runs/speech-run-ticket-store.test.ts - Same contract,
 * Semantic drift on either side will fail there.
 */
/**
 * Add real asynchronous round-trips for each invocation of the substitute. The substitute returns within the microtask, hiding the fact that it is delayed until the "await" period.
 * Event "no one answers" is a temporal defect that only occurs in real databases; the test case explicitly includes it when needed.
 */
export function withLatency<T extends object>(store: T, ms: number): T {
  return new Proxy(store, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return (value as (...input: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

export function createMemorySpeechRunTicketLedger(
  now: () => number = () => Date.now(),
): SpeechRunTicketLedger {
  const rows = new Map<
    string,
    SpeechRunTicketRecord & { redeemed: boolean; superseded: boolean }
  >();
  const live = (row: { expiresAt: number }): boolean => row.expiresAt > now();
  const costly = (row: { redeemed: boolean; credentialSingleUse: boolean }): boolean =>
    !row.redeemed || !row.credentialSingleUse;
  const replaceable = (userId: string, warmSlot: string) =>
    [...rows.values()].filter(
      (row) =>
        row.userId === userId &&
        row.warmSlot === warmSlot &&
        live(row) &&
        !row.redeemed &&
        !row.superseded,
    );
  return {
    async record(input) {
      if (
        input.continuationFrom &&
        [...rows.values()].some((row) => row.continuationFrom === input.continuationFrom)
      ) {
        const { SpeechTicketAlreadyContinued } =
          await import('../../src/data-access/speech-run-ticket.repository.js');
        throw new SpeechTicketAlreadyContinued();
      }
      rows.set(input.ticket, { ...input, redeemed: false, superseded: false });
    },
    async countLive(userId) {
      return [...rows.values()].filter(
        (row) => row.userId === userId && live(row) && !row.superseded && costly(row),
      ).length;
    },
    async countSuperseded(userId) {
      return [...rows.values()].filter(
        (row) => row.userId === userId && live(row) && row.superseded && costly(row),
      ).length;
    },
    async countReplaceable(userId, warmSlot) {
      return replaceable(userId, warmSlot).length;
    },
    async supersede(userId, warmSlot) {
      const targets = replaceable(userId, warmSlot);
      for (const row of targets) row.superseded = true;
      return targets.length;
    },
    async isContinued(continuationFrom) {
      return [...rows.values()].some((row) => row.continuationFrom === continuationFrom);
    },
    async isRedeemable(ticket) {
      const row = rows.get(ticket);
      return row !== undefined && !row.redeemed && live(row);
    },
    async redeem(ticket) {
      const row = rows.get(ticket);
      if (!row || row.redeemed || !live(row)) return false;
      row.redeemed = true;
      return true;
    },
    async sweep() {
      for (const [ticket, row] of rows)
        if (!live(row) && (row.retainUntil ?? 0) <= now()) rows.delete(ticket);
    },
    async reset() {
      rows.clear();
    },
  };
}
