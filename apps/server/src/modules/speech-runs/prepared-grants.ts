import type { CreateSpeechRunResponse, SpeechProvider } from '@pressay/contracts';

const MAX_PREPARED_GRANTS = 256;
const MIN_CLAIM_LIFETIME_MS = 20_000;

export interface PreparedGrant {
  readonly runId: string;
  readonly grant: NonNullable<CreateSpeechRunResponse['providerGrant']>;
}

interface Slot {
  readonly session: string;
  readonly provider: SpeechProvider;
  readonly preparation: Promise<PreparedGrant>;
  expiresAt: number;
}

/** Credentials are stored in the memory of the issuing instance, with one slot per account, and can be retrieved only once. The same path used across instances is followed for retrieval. */
export class PreparedSpeechGrants {
  private readonly slots = new Map<string, Slot>();

  async prepare(
    userId: string,
    session: string,
    provider: SpeechProvider,
    issue: () => Promise<PreparedGrant>,
  ): Promise<string | null> {
    let slot = this.slots.get(userId);
    if (slot && slot.expiresAt - Date.now() < MIN_CLAIM_LIFETIME_MS) {
      this.slots.delete(userId);
      slot = undefined;
    }
    if (slot && (slot.session !== session || slot.provider !== provider)) return null;
    if (!slot) {
      if (this.slots.size >= MAX_PREPARED_GRANTS) return null;
      const preparation = issue();
      slot = { session, provider, preparation, expiresAt: Number.POSITIVE_INFINITY };
      this.slots.set(userId, slot);
    }
    try {
      const prepared = await slot.preparation;
      slot.expiresAt = Date.parse(prepared.grant.expiresAt);
      if (
        this.slots.get(userId) !== slot ||
        prepared.grant.provider !== provider ||
        !(slot.expiresAt - Date.now() >= MIN_CLAIM_LIFETIME_MS)
      ) {
        if (this.slots.get(userId) === slot) this.slots.delete(userId);
        return null;
      }
      return prepared.grant.expiresAt;
    } catch {
      if (this.slots.get(userId) === slot) this.slots.delete(userId);
      return null;
    }
  }

  async take(
    userId: string,
    session: string,
    provider: string,
    minimumMs = MIN_CLAIM_LIFETIME_MS,
  ): Promise<PreparedGrant | null> {
    const slot = this.slots.get(userId);
    if (!slot || slot.session !== session || slot.provider !== provider) return null;
    const prepared = await slot.preparation.catch(() => null);
    if (this.slots.get(userId) !== slot) return null;
    this.slots.delete(userId);
    return prepared &&
      prepared.grant.provider === provider &&
      Date.parse(prepared.grant.expiresAt) - Date.now() >= minimumMs
      ? prepared
      : null;
  }

  forget(predicate: (userId: string, session: string, expiresAt: number) => boolean): void {
    for (const [userId, slot] of this.slots) {
      if (predicate(userId, slot.session, slot.expiresAt)) this.slots.delete(userId);
    }
  }
}
