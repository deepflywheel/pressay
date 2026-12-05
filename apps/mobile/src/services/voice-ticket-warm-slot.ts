import type { CreateSpeechRunResponse, SpeechProvider } from '@pressay/contracts';

const REFRESH_BEFORE_EXPIRY_MS = 60_000;
const MIN_REMAINING_AT_CLAIM_MS = 20_000;
const RETRY_DELAY_MS = 15_000;

type DirectProvider = SpeechProvider;
type TicketLoader = (avoidProvider?: DirectProvider) => Promise<CreateSpeechRunResponse>;

interface WarmEntry {
  response: CreateSpeechRunResponse & {
    providerGrant: NonNullable<CreateSpeechRunResponse['providerGrant']>;
  };
  issuedAt: number;
  usableUntil: number;
}

/** React Native runtime memory slot; process recycling means natural termination, without entering a persistent state. */
class VoiceTicketWarmSlot {
  private identity: string | null = null;
  private loader: TicketLoader | null = null;
  private entry: WarmEntry | null = null;
  private inFlight: Promise<CreateSpeechRunResponse> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private runActive = false;
  private prewarmEnabled = false;
  private generation = 0;
  /** Identity level: Changing numbers, changing providers, and clearing out will all be promoted. Old levels of tickets cannot be returned. */
  private epoch = 0;
  private readonly claimEpoch = new WeakMap<CreateSpeechRunResponse, number>();

  configure(
    identity: string | null,
    loader: TicketLoader | null,
    prewarmEnabled = true,
  ): Promise<void> {
    this.prewarmEnabled = prewarmEnabled;
    if (!prewarmEnabled) this.clearTimer();
    const changed = identity !== this.identity;
    this.identity = identity;
    this.loader = loader;
    if (changed) {
      this.generation += 1;
      this.epoch += 1;
      this.entry = null;
      this.inFlight = null;
      this.runActive = false;
      this.clearTimer();
    }
    if (identity && loader && !this.runActive) {
      return this.ensureWarm().then(
        () => undefined,
        () => undefined,
      );
    }
    return Promise.resolve();
  }

  /** The ordinary backend cut only pauses the scheduling, does not change the account level, does not discard single slots or pending issuance. */
  pause(): void {
    this.prewarmEnabled = false;
    this.clearTimer();
  }

  async claim(
    avoidProvider: DirectProvider | undefined,
    coldLoader: TicketLoader,
  ): Promise<CreateSpeechRunResponse> {
    const epoch = this.epoch;
    const response = await this.take(avoidProvider, coldLoader);
    this.claimEpoch.set(response, epoch);
    return response;
  }

  /**
   * "Run" takes the unused ticket back to the slot: When "run" is canceled before the ticket is received, this ticket has not been connected to any connection."
   * Discarding it will only result in it occupying a quota during its validity period. The host app does not preheat in the background, and each oral statement initiated via the keyboard is issued coldly.
   * This path is particularly common. Only the ticket of this slot `claim` is accepted; tickets with unchanged identity levels are not allowed. Tickets that have already been connected cannot be returned.
   */
  returnUnused(response: CreateSpeechRunResponse): void {
    if (!this.identity || this.runActive || this.entry || this.inFlight) return;
    if (this.claimEpoch.get(response) !== this.epoch) return;
    const entry = toWarmEntry(response);
    if (!entry) return;
    this.entry = entry;
    this.scheduleRefresh(entry);
  }

  private async take(
    avoidProvider: DirectProvider | undefined,
    coldLoader: TicketLoader,
  ): Promise<CreateSpeechRunResponse> {
    this.runActive = true;
    const ready = this.entry;
    const now = Date.now();
    if (
      ready &&
      ready.usableUntil - now >= MIN_REMAINING_AT_CLAIM_MS &&
      ready.response.providerGrant.provider !== avoidProvider
    ) {
      this.entry = null;
      this.clearTimer();
      return ready.response;
    }
    this.entry = null;
    this.clearTimer();
    if (!avoidProvider && this.inFlight) {
      // The ongoing request has been transferred to the current run. It is not allowed to be re-populated into the next run during a race condition cancellation.
      this.generation += 1;
      return this.inFlight;
    }
    return coldLoader(avoidProvider);
  }

  /**
   * The run ended. A ticket it claimed but never connected (it arrived after the file path took over) goes back to
   * the slot first, so its live credential serves the next run instead of being issued again.
   */
  resumeAfterRun(unused?: CreateSpeechRunResponse | null): void {
    this.runActive = false;
    if (unused) this.returnUnused(unused);
    if (this.identity && this.loader) void this.ensureWarm().catch(() => undefined);
  }

  clear(): void {
    this.identity = null;
    this.loader = null;
    this.prewarmEnabled = false;
    this.runActive = false;
    this.generation += 1;
    this.epoch += 1;
    this.entry = null;
    this.inFlight = null;
    this.clearTimer();
  }

  private async ensureWarm(force = false): Promise<CreateSpeechRunResponse | null> {
    if (!this.prewarmEnabled || !this.identity || !this.loader || this.runActive) return null;
    const remaining = this.entry ? this.entry.usableUntil - Date.now() : 0;
    if (!force && this.entry && remaining > REFRESH_BEFORE_EXPIRY_MS) {
      this.scheduleRefresh(this.entry);
      return this.entry.response;
    }
    if (this.inFlight) return this.inFlight;

    const generation = this.generation;
    const previous = this.entry;
    const request = this.loader();
    this.inFlight = request;
    try {
      const response = await request;
      if (!this.runActive && generation === this.generation) {
        const entry = toWarmEntry(response);
        if (entry) {
          this.entry = entry;
          this.scheduleRefresh(entry);
        } else this.scheduleRetry();
      }
      return response;
    } catch (error) {
      if (generation === this.generation && !this.runActive) {
        if (previous && previous.usableUntil > Date.now()) this.entry = previous;
        this.scheduleRetry();
      }
      throw error;
    } finally {
      if (this.inFlight === request) {
        this.inFlight = null;
        if (this.prewarmEnabled && this.identity && !this.runActive && !this.entry && !this.timer) {
          queueMicrotask(() => void this.ensureWarm().catch(() => undefined));
        }
      }
    }
  }

  private scheduleRefresh(entry: WarmEntry): void {
    this.clearTimer();
    if (!this.prewarmEnabled) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        void this.ensureWarm(true).catch(() => undefined);
      },
      Math.max(1_000, entry.usableUntil - Date.now() - REFRESH_BEFORE_EXPIRY_MS),
    );
  }

  private scheduleRetry(): void {
    if (!this.prewarmEnabled || !this.identity || !this.loader || this.runActive || this.timer)
      return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.ensureWarm(true).catch(() => undefined);
    }, RETRY_DELAY_MS);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

function toWarmEntry(response: CreateSpeechRunResponse): WarmEntry | null {
  if (!response.providerGrant) return null;
  const usableUntil = Math.min(
    Date.parse(response.expiresAt),
    Date.parse(response.providerGrant.expiresAt),
  );
  if (!Number.isFinite(usableUntil) || usableUntil - Date.now() < MIN_REMAINING_AT_CLAIM_MS) {
    return null;
  }
  return {
    response: { ...response, providerGrant: response.providerGrant },
    issuedAt: Date.now(),
    usableUntil,
  };
}

export const voiceTicketWarmSlot = new VoiceTicketWarmSlot();
