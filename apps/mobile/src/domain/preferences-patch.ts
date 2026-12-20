import type { MyPreferences } from '@pressay/contracts';

import type { PendingPreferencesPatch } from './mobile-store';

/**
 * Queue of "Local Preferred → PATCH → Failed Resend" for account preferences.
 *
 * Focus only on patching, sending patches, and deciding whether to keep them after failures, without touching React or the disk: AppProvider projects memory externally.
 * `account.json` Cached and connected to the `pendingPatch` field. Patches are recorded by owner, and if the owner changes, the patch is discarded.
 */
export type PatchFailureDisposition =
  /** Temporary failures such as network or session issues: Save the patch for the next startup or reissue when returning to the foreground. */
  | 'retry'
  /** Server explicitly refused: these fields will not be resent, and the local process will revert to the server's response. */
  | 'drop';

export type PatchFlushOutcome =
  | { status: 'idle' }
  | { status: 'sent'; preferences: MyPreferences; stillPending: PendingPreferencesPatch }
  | {
      status: 'failed';
      error: unknown;
      disposition: PatchFailureDisposition;
      sent: PendingPreferencesPatch;
    };

export class PreferencesPatchQueue {
  private pending: { ownerId: string; patch: PendingPreferencesPatch } | null = null;
  private inFlight: { ownerId: string; patch: PendingPreferencesPatch } | null = null;
  private generation = 0;
  private receipts = 0;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly send: (
      ownerId: string,
      patch: PendingPreferencesPatch,
    ) => Promise<MyPreferences>,
    private readonly classify: (error: unknown) => PatchFailureDisposition,
  ) {}

  /** Starts from `account.json`'s `pendingPatch` and loads back. */
  load(ownerId: string, patch: PendingPreferencesPatch): void {
    this.reset();
    this.pending = Object.keys(patch).length > 0 ? { ownerId, patch: { ...patch } } : null;
  }

  reset(): void {
    this.generation++;
    this.inFlight = null;
    this.pending = null;
  }

  /** The field not yet confirmed by the server; other owners are empty. */
  peek(ownerId: string | null): PendingPreferencesPatch {
    return {
      ...(this.inFlight?.ownerId === ownerId ? this.inFlight.patch : {}),
      ...(this.pending?.ownerId === ownerId ? this.pending.patch : {}),
    };
  }

  /** A GET started before a PATCH receipt may still contain the old destructive retention policy. */
  get receiptRevision(): number {
    return this.receipts;
  }

  /** Local modification: Incorporated into pending patches (patches for the previous account are invalidated when the owner changes). */
  apply(ownerId: string, patch: PendingPreferencesPatch): void {
    if (this.pending && this.pending.ownerId !== ownerId) this.reset();
    this.pending = { ownerId, patch: { ...this.pending?.patch, ...patch } };
  }

  /**
   * Send the current pending patch. Call the serial queue: Each caller will receive the transmission that contains their own patch.
   * Fields newly incorporated during transit will not be sent this time, and they will still be reflected on the `sent` receipt (=`stillPending`).
   */
  flush(ownerId: string): Promise<PatchFlushOutcome> {
    const generation = this.generation;
    const run = this.chain.then<PatchFlushOutcome>(() =>
      generation === this.generation ? this.sendOnce(ownerId) : { status: 'idle' },
    );
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async sendOnce(ownerId: string): Promise<PatchFlushOutcome> {
    const sent = this.peek(ownerId);
    if (Object.keys(sent).length === 0) return { status: 'idle' };
    const flight = { ownerId, patch: sent };
    this.inFlight = flight;
    this.pending = { ownerId, patch: {} };
    try {
      const preferences = await this.send(ownerId, sent);
      if (this.inFlight !== flight) return { status: 'idle' };
      this.inFlight = null;
      this.receipts++;
      return { status: 'sent', preferences, stillPending: this.peek(ownerId) };
    } catch (error) {
      if (this.inFlight !== flight) return { status: 'idle' };
      this.inFlight = null;
      const disposition = this.classify(error);
      if (disposition === 'retry') {
        // During the sending process, fields were updated again, so they are marked as "sent".
        this.pending = { ownerId, patch: { ...sent, ...this.peek(ownerId) } };
      }
      return { status: 'failed', error, disposition, sent };
    }
  }
}
