import { randomUUID } from 'node:crypto';

import { ProviderCooldown } from '@pressay/speech-client';
import {
  SPEECH_TICKET,
  type CreateSpeechRunResponse,
  type SpeechProvider,
} from '@pressay/contracts';
import type { DevlogTraceContext } from '@deepflywheel/devlog';

import { apiClient, unauthenticatedFailure } from '../api/api-client.js';
import { authStore, type AuthSnapshot } from '../account/auth-store.js';
import { logger } from '../diagnostics/logger.js';

const REFRESH_BEFORE_EXPIRY_MS = 60_000;
const MIN_REMAINING_AT_CLAIM_MS = 20_000;
const RETRY_DELAY_MS = 15_000;
const PREPARE_RETRY_DELAY_MS = 60_000;

type DirectProvider = SpeechProvider;
type TicketResult = Awaited<ReturnType<typeof apiClient.createVoiceRun>>;
export type VoiceTicketSource = 'warm_hit' | 'warm_in_flight' | 'online';

const obsoleteTicket = {
  ok: false,
  status: 0,
  action: 'network',
  transportFailure: 'cancelled',
  message: 'Voice ticket request superseded',
} as const;

interface WarmEntry {
  readonly response: CreateSpeechRunResponse & {
    providerGrant: NonNullable<CreateSpeechRunResponse['providerGrant']>;
  };
  readonly issuedAt: number;
  readonly usableUntil: number;
}

/**
 * Single Slot Voice Channel Ticket in main process memory.
 *
 * The ticket carries both a Pressay WebSocket ticket and a single-use provider grant; renderer.
 * Receive and prepare the connection after a full shortcut hit; remain ready without turning on the microphone or provider stream.
 */
class VoiceChannelWarmSlot {
  private readonly cooldown = new ProviderCooldown<DirectProvider>(
    SPEECH_TICKET.providerCooldownMs,
  );

  noteFailure(provider: DirectProvider): void {
    const snapshot = authStore.snapshot();
    if ((snapshot.preferences?.speechProvider ?? 'auto') === 'auto')
      this.cooldown.remember(snapshot.user?.id, provider);
  }

  coolingProvider(): DirectProvider | undefined {
    const snapshot = authStore.snapshot();
    return this.cooldown.current(snapshot.user?.id, snapshot.preferences?.speechProvider);
  }

  private entry: WarmEntry | null = null;
  private inFlight: Promise<TicketResult> | null = null;
  private prepareInFlight: ReturnType<typeof apiClient.prepareVoiceGrant> | null = null;
  private prepareOnServer = false;
  private refreshTimer: NodeJS.Timeout | null = null;
  private started = false;
  private runActive = false;
  private generation = 0;
  private identity: string | null = null;
  /** Idempotent key for the same preheating; reused for both timeout and cooling retries, invalidated after successful execution. */
  private pendingRequestId: string | null = null;
  /** The run owns any in-flight prewarm request it has taken over. This slot must not replenish that ticket automatically. */
  private handedOff: Promise<TicketResult> | null = null;
  /** Identity level: Logout, number change, provider change, and termination will all be advanced. Old levels of tickets cannot be returned. */
  private epoch = 0;
  private readonly claimEpoch = new WeakMap<CreateSpeechRunResponse, number>();
  private readonly onAuthChanged = (snapshot: AuthSnapshot) => this.syncIdentity(snapshot);

  start(): void {
    if (this.started) return;
    this.started = true;
    authStore.on('changed', this.onAuthChanged);
    this.syncIdentity(authStore.snapshot());
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    authStore.off('changed', this.onAuthChanged);
    this.reset();
  }

  /** ASR run has reached the final state; now complete the single slot ticket required for the next oral narration. */
  resumeAfterRun(): void {
    this.runActive = false;
    this.warmForNextRun();
  }

  /** The quota backup is still in the official start phase. The tickets are being collected, and the server is being prepared to handle provider credentials. */
  beginFormalRun(): void {
    if (!this.prepareOnServer) return;
    this.runActive = true;
    this.generation += 1;
    this.clearRefreshTimer();
  }

  private warmForNextRun(): void {
    if (!this.started || !this.identity) return;
    if (this.prepareOnServer) void this.ensurePrepared();
    else void this.ensureWarm();
  }

  /**
   * Shortcut key candidate period for atomic receipt; when hit, zero HTTP, otherwise reuse the ongoing warm request or cold issuance.
   */
  async claim(
    avoidProvider?: DirectProvider,
    traceContext?: DevlogTraceContext,
    onSource?: (source: VoiceTicketSource) => void,
  ): Promise<TicketResult> {
    const epoch = this.epoch;
    const result = await this.take(avoidProvider, traceContext, onSource);
    if (this.epoch !== epoch) return obsoleteTicket;
    if (result.ok) this.claimEpoch.set(result.data, epoch);
    return result;
  }

  /**
   * Run to take but without using the ticket, return the ticket to the slot: When the candidate invalidates the ticket before it is received, this ticket has not been connected to any connection.
   * Discarding it will only allow it to occupy the quota during its validity period. Only accept the ticket from this slot `claim` with unchanged identity level;
   * Tickets that have been connected cannot be returned (provider credentials may have been used).
   */
  returnUnused(response: CreateSpeechRunResponse | null): void {
    if (this.prepareOnServer) return;
    if (!this.started || !this.identity || this.runActive) return;
    if (response && !this.entry && !this.inFlight && this.claimEpoch.get(response) === this.epoch) {
      const entry = toWarmEntry(response);
      if (entry) {
        this.entry = entry;
        this.scheduleRefresh(entry);
        logger.log('voice-warm', `returned provider=${entry.response.providerGrant.provider}`);
        return;
      }
    }
    void this.ensureWarm();
  }

  private take(
    avoidProvider?: DirectProvider,
    traceContext?: DevlogTraceContext,
    onSource?: (source: VoiceTicketSource) => void,
  ): Promise<TicketResult> {
    this.runActive = true;
    const now = Date.now();
    const cooling = avoidProvider ? undefined : this.coolingProvider();
    const ready = this.entry;
    if (
      ready &&
      ready.usableUntil - now >= MIN_REMAINING_AT_CLAIM_MS &&
      ready.response.providerGrant.provider !== avoidProvider &&
      ready.response.providerGrant.provider !== cooling
    ) {
      this.entry = null;
      this.clearRefreshTimer();
      logger.log(
        'voice-warm',
        `hit provider=${ready.response.providerGrant.provider} ticket_age_ms=${String(now - ready.issuedAt)}`,
      );
      onSource?.('warm_hit');
      return Promise.resolve({ ok: true, data: ready.response });
    }

    if (ready) {
      this.entry = null;
      this.clearRefreshTimer();
    }
    logger.log(
      'voice-warm',
      `miss avoid=${avoidProvider ?? '-'} pending=${String(Boolean(this.inFlight))}`,
    );
    if (!avoidProvider && !cooling && this.inFlight) {
      // Once a pending request is handed over to run, it is no longer eligible to backfill the warm slot; otherwise, run will
      // When canceling before responding, the same single-use ticket may also become a cache for the next run.
      this.generation += 1;
      this.handedOff = this.inFlight;
      onSource?.('warm_in_flight');
      return this.inFlight;
    }
    onSource?.('online');
    return this.requestTicket(avoidProvider, traceContext, false, cooling);
  }

  private syncIdentity(snapshot: AuthSnapshot): void {
    const prepareOnServer = Boolean(snapshot.quotaBackupEnabled);
    const next =
      snapshot.user &&
      snapshot.quota &&
      (!prepareOnServer || snapshot.quota.noticeLevel !== 'exhausted')
        ? `${snapshot.user.id}:${snapshot.preferences?.speechProvider ?? 'auto'}:${prepareOnServer}`
        : null;
    if (next === this.identity) return;
    this.identity = next;
    this.prepareOnServer = prepareOnServer;
    this.runActive = false;
    this.reset(false);
    this.warmForNextRun();
  }

  private async ensurePrepared(): Promise<void> {
    if (
      !this.started ||
      !this.identity ||
      !this.prepareOnServer ||
      this.runActive ||
      this.prepareInFlight ||
      this.refreshTimer
    )
      return;
    if (this.coolingProvider()) {
      this.scheduleRetry();
      return;
    }
    const generation = this.generation;
    const request = authStore.accessToken().then((token) => {
      if (generation !== this.generation) return obsoleteTicket;
      return token
        ? apiClient.prepareVoiceGrant(
            token,
            authStore.snapshot().preferences?.speechProvider ?? 'auto',
          )
        : unauthenticatedFailure('登录已失效，请重新登录');
    });
    this.prepareInFlight = request;
    try {
      const result = await request;
      if (this.generation !== generation) return;
      if (!result.ok && result.status === 404) return;
      const expiresAt =
        result.ok && result.data.expiresAt ? Date.parse(result.data.expiresAt) : null;
      const delay =
        expiresAt === null
          ? PREPARE_RETRY_DELAY_MS
          : Math.max(1_000, expiresAt - Date.now() - MIN_REMAINING_AT_CLAIM_MS + 500);
      this.refreshTimer = setTimeout(() => {
        this.refreshTimer = null;
        void this.ensurePrepared();
      }, delay);
      this.refreshTimer.unref();
    } finally {
      if (this.prepareInFlight === request) {
        this.prepareInFlight = null;
        if (this.generation !== generation) void this.ensurePrepared();
      }
    }
  }

  private async ensureWarm(force = false): Promise<TicketResult | null> {
    if (!this.started || !this.identity || this.runActive) return null;
    if (this.coolingProvider()) {
      this.scheduleRetry();
      return null;
    }
    const remaining = this.entry ? this.entry.usableUntil - Date.now() : 0;
    if (!force && this.entry && remaining > REFRESH_BEFORE_EXPIRY_MS) {
      this.scheduleRefresh(this.entry);
      return { ok: true, data: this.entry.response };
    }
    if (this.inFlight) return this.inFlight;

    const requestGeneration = this.generation;
    const previous = this.entry;
    const request = this.requestTicket(undefined, undefined, true);
    this.inFlight = request;
    try {
      const result = await request;
      if (!this.started || this.runActive || requestGeneration !== this.generation) return null;
      if (result.ok) {
        const entry = toWarmEntry(result.data);
        if (entry) {
          this.entry = entry;
          this.scheduleRefresh(entry);
          logger.log('voice-warm', `ready provider=${entry.response.providerGrant.provider}`);
        } else this.scheduleRetry();
      } else if (result.action === 'reauth') {
        return result;
      }
      if (!result.ok && previous && previous.usableUntil > Date.now()) this.entry = previous;
      if (!result.ok) this.scheduleRetry();
      return result;
    } finally {
      const handedOff = this.handedOff === request;
      if (handedOff) this.handedOff = null;
      if (this.inFlight === request) {
        this.inFlight = null;
        if (handedOff) {
          // The ticket is taken back by the runner: when the run is still in progress, the ticket is replenished from the final state; when the run has been invalidated, wait for the runner to return the ticket.
          // Placed after the current microtask, to handle cases where events have not occurred, ensuring that a single slot is not left empty indefinitely.
          setTimeout(() => {
            if (
              this.started &&
              this.identity &&
              !this.runActive &&
              !this.entry &&
              !this.inFlight &&
              !this.refreshTimer
            ) {
              void this.ensureWarm();
            }
          }, 0).unref();
        } else if (
          this.started &&
          this.identity &&
          !this.runActive &&
          !this.entry &&
          !this.refreshTimer
        ) {
          queueMicrotask(() => void this.ensureWarm());
        }
      }
    }
  }

  private async requestTicket(
    avoidProvider?: DirectProvider,
    traceContext?: DevlogTraceContext,
    prewarm = false,
    cooling?: DirectProvider,
  ): Promise<TicketResult> {
    const epoch = this.epoch;
    const token = await authStore.accessToken();
    if (epoch !== this.epoch) return obsoleteTicket;
    if (!token) return unauthenticatedFailure('登录已失效，请重新登录');
    // Timeout retries must use the same idempotent key; otherwise, the server will preheat for the same attempt and generate a new provider grant.
    // avoidProvider has changed the candidate set, which is another warm-up. The previous ticket cannot be recalled.
    const requestId =
      avoidProvider || cooling ? randomUUID() : (this.pendingRequestId ??= randomUUID());
    const result = await apiClient.createVoiceRun(
      token,
      requestId,
      avoidProvider,
      traceContext,
      prewarm ? 'app' : undefined,
      undefined,
      false,
      authStore.snapshot().preferences?.speechProvider ?? 'auto',
      cooling,
    );
    if (epoch !== this.epoch) return obsoleteTicket;
    if (!result.ok && result.action === 'reauth') authStore.invalidateSession(token);
    if (result.ok && this.pendingRequestId === requestId) this.pendingRequestId = null;
    return result;
  }

  private scheduleRefresh(entry: WarmEntry): void {
    this.clearRefreshTimer();
    const delay = Math.max(1_000, entry.usableUntil - Date.now() - REFRESH_BEFORE_EXPIRY_MS);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.ensureWarm(true);
    }, delay);
    this.refreshTimer.unref();
  }

  private scheduleRetry(): void {
    if (!this.started || !this.identity || this.runActive || this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      if (this.prepareOnServer) void this.ensurePrepared();
      else void this.ensureWarm(true);
    }, RETRY_DELAY_MS);
    this.refreshTimer.unref();
  }

  private reset(clearIdentity = true): void {
    this.generation += 1;
    this.cooldown.clear();
    this.epoch += 1;
    this.entry = null;
    this.inFlight = null;
    this.prepareInFlight = null;
    this.handedOff = null;
    this.pendingRequestId = null;
    this.clearRefreshTimer();
    if (clearIdentity) this.identity = null;
  }

  private clearRefreshTimer(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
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

export const voiceChannelWarmSlot = new VoiceChannelWarmSlot();
