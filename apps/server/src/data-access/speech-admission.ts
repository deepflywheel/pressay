import { randomUUID } from 'node:crypto';

export interface Credential {
  id: string;
  scope: string;
  sealed: string;
  expiresAt: number;
}

export interface AdmissionRow {
  id: string;
  file: boolean;
  pending: boolean;
  expiresAt: number;
  scope: string | null;
  sealed: string | null;
}

export interface AdmissionRequest {
  userId: string;
  file: boolean;
  scope?: string;
}

export type Admission =
  | { kind: 'reserved'; reservation: string; credential?: Credential }
  | { kind: 'wait' }
  | { kind: 'limited'; retryAfterSeconds: number; resource: 'ticket' | 'credential' | 'file' };

const CAPACITY = 8;
export const RESERVATION_MS = 30_000;
export const REUSE_MARGIN_MS = 30_000;

/** Called under the account lock. Only the original ticket stores ciphertext.
 * The same key can back many tickets but never more than eight pending handshakes. */
export function admit(request: AdmissionRequest, rows: AdmissionRow[], now: number): Admission {
  const active = rows.filter((row) => row.file === request.file && row.expiresAt > now);
  const pending = active.filter((row) => row.pending);
  const limited = (
    resource: 'file' | 'ticket' | 'credential',
    occupied: AdmissionRow[],
  ): Admission => ({
    kind: 'limited',
    resource,
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((Math.min(...occupied.map((row) => row.expiresAt)) - now) / 1000),
    ),
  });
  if (pending.length >= CAPACITY) return limited(request.file ? 'file' : 'ticket', pending);
  const reservation = randomUUID();
  if (request.scope) {
    const matching = active.filter((row) => row.scope === request.scope);
    const ready = matching
      .filter((row) => row.sealed && row.expiresAt - now >= REUSE_MARGIN_MS)
      .sort((a, b) => b.expiresAt - a.expiresAt)[0];
    if (ready?.sealed)
      return {
        kind: 'reserved',
        reservation,
        credential: {
          id: ready.id,
          scope: request.scope,
          sealed: ready.sealed,
          expiresAt: ready.expiresAt,
        },
      };
    if (matching.some((row) => !row.sealed)) return { kind: 'wait' };
  }
  if (new Set(active.map((row) => row.id)).size >= CAPACITY) return limited('credential', active);
  return { kind: 'reserved', reservation };
}

export class SpeechCapacityExceeded extends Error {
  constructor(readonly resource: 'account' | 'active' | 'instance') {
    super(resource);
  }
}
export interface HandshakeBudget {
  userId: string;
  root: string;
  instanceAvailable: () => boolean;
}

/** Virtual completion time of the queued work. One session takes 2/3 s of
 * capacity. The queue can hold 12 immediate starts, regardless of clock jumps. */
export function nextAdmission(
  now: number,
  queuedUntil: number,
  otherRoots: number,
  budget: HandshakeBudget,
) {
  if (otherRoots >= 4) throw new SpeechCapacityExceeded('active');
  const next = Math.max(now, queuedUntil) + 1000 / 1.5;
  if (next > now + 8000.01) throw new SpeechCapacityExceeded('account');
  if (!budget.instanceAvailable()) throw new SpeechCapacityExceeded('instance');
  return next;
}
