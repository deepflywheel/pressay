import { nextAdmission, admit, RESERVATION_MS } from '../../src/data-access/speech-admission.js';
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
    SpeechRunTicketRecord & {
      redeemed: boolean;
      superseded: boolean;
      budgetUntil?: number;
      activeRoot?: string;
    }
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
    async preparedUntil(userId, scope) {
      return (
        Math.max(
          0,
          ...[...rows.values()]
            .filter((r) => r.userId === userId && r.credential?.scope === scope && live(r))
            .map((r) => r.expiresAt),
        ) || null
      );
    },
    async reserve(request) {
      const active = [...rows.values()].filter(
        (r) => r.userId === request.userId && live(r) && !r.superseded && costly(r),
      );
      const result = admit(
        request,
        active.map((r) => ({
          id: r.grantId ?? r.ticket,
          file: r.file ?? false,
          pending: !r.redeemed,
          expiresAt: r.expiresAt,
          scope: r.credential?.scope ?? null,
          sealed: r.credential?.sealed || null,
        })),
        now(),
      );
      if (result.kind === 'reserved') {
        const expiresAt = now() + RESERVATION_MS;
        rows.set(result.reservation, {
          ticket: result.reservation,
          userId: request.userId,
          file: request.file,
          credentialSingleUse: true,
          redeemed: false,
          superseded: false,
          expiresAt,
          ...(result.credential
            ? { grantId: result.credential.id }
            : request.scope
              ? {
                  credential: {
                    id: result.reservation,
                    scope: request.scope,
                    sealed: '',
                    expiresAt,
                  },
                }
              : {}),
        });
      }
      return result;
    },
    async release(id) {
      rows.delete(id);
    },
    async record(input) {
      if (input.reservation) rows.delete(input.reservation);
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
      return new Set(
        [...rows.values()]
          .filter(
            (row) =>
              !row.file && row.userId === userId && live(row) && !row.superseded && costly(row),
          )
          .map((r) => r.grantId ?? r.ticket),
      ).size;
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
    async close(ticket) {
      const row = rows.get(ticket);
      if (row) delete row.activeRoot;
    },
    async redeem(ticket, budget) {
      const row = rows.get(ticket);
      if (!row || row.redeemed || !live(row)) return false;
      if (budget) {
        const account = [...rows.values()].filter((r) => r.userId === budget.userId);
        row.budgetUntil = nextAdmission(
          now(),
          Math.max(0, ...account.map((r) => r.budgetUntil ?? 0)),
          new Set(account.map((r) => r.activeRoot).filter((root) => root && root !== budget.root))
            .size,
          budget,
        );
        row.activeRoot = budget.root;
      }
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
