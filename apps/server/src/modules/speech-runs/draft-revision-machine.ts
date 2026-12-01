import type { DraftModelMetrics, DraftRevisionResult, DraftRevisionTier } from './draft-engine.js';
import { captureDictationExchange } from '../../platform/capture.js';

export type DraftSnapshotQuality = 'formatted' | 'raw_recovery';

const INITIAL_FAILURE_RETRY_GROWTH_CHARS = 48;
const MAX_FAILURE_RETRY_GROWTH_CHARS = 256;

export interface DraftRevisionSnapshot {
  readonly revision: number;
  readonly rawHistory: string;
  readonly formattedText: string;
  readonly acceptedRawChars: number;
  readonly rest?: string;
  readonly quality: DraftSnapshotQuality;
}

export interface DraftFormatInput {
  readonly baseRevision: number;
  readonly rawHistory: string;
  readonly formattedSnapshot: string;
  readonly newRaw: string;
  readonly tier: DraftRevisionTier;
  /** Empty tail batch stop: The entire context is forced to be reconciled with the complete Raw version. */
  readonly finalTail: boolean;
  readonly system: string;
  readonly boundedSystem: string;
  readonly signal?: AbortSignal;
}

export interface DraftRevisionMachineOptions {
  readonly system: string;
  readonly boundedSystem: string;
  readonly debounceMs: number;
  /** Used only for development machine local capture association, not involved in business semantics. */
  readonly operationId?: string;
  format(input: DraftFormatInput): Promise<DraftRevisionResult>;
  onSnapshot(snapshot: DraftRevisionSnapshot, metrics: DraftModelMetrics): void;
  onFormatFailure(error: unknown, pendingRawChars: number): void;
}

/**
 * Server authoritative state machine for single speech runs.
 *
 * Raw only appends, Formatted is only advanced by mechanically verified patches; concurrent final will be merged
 * pendingRaw: The call to the effective model is strictly serial. The "stop" can be canceled and used to replace the old round. The client always sees the complete text of onSnapshot.
 *
 * Two-tier routing: Regular batches are submitted with tier=bounded (limited context round-robin priority, upgrades within the engine as needed);
 * stop: Empty the empty tail batch directly to tier=full, allowing the final draft to receive a complete context for finishing.
 */
export class DraftRevisionMachine {
  private revision = 0;
  private rawHistory = '';
  private formattedText = '';
  private pendingRaw = '';
  private queue: Promise<void> = Promise.resolve();
  private draining = false;
  private active: { raw: string; controller: AbortController; finalTail: boolean } | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private failed = false;
  private failureRetryGrowth = INITIAL_FAILURE_RETRY_GROWTH_CHARS;
  private failureRetryAtChars = 0;
  private closed = false;
  private flushing = false;
  private lastQuality: DraftSnapshotQuality = 'formatted';

  constructor(private readonly options: DraftRevisionMachineOptions) {}

  append(raw: string): void {
    if (this.closed || !raw) return;
    this.pendingRaw += raw;
    // After a failure, absorb more semantic context before retrying to avoid continuous triggering of each minor ASR final.
    // Two model repairs; "stop" will bypass the threshold, and the original characters will be retained intact.
    const deferred = this.failed && this.pendingRaw.length < this.failureRetryAtChars;
    captureDictationExchange({
      event: 'machine.append',
      operation_id: this.options.operationId,
      base_revision: this.revision,
      raw,
      pending_raw: this.pendingRaw,
      deferred_by_failure: deferred,
      retry_at_chars: this.failureRetryAtChars,
    });
    if (deferred) return;
    this.failed = false;
    this.scheduleDrain();
  }

  /** Handle all pending tasks when stopping; raw_recovery is explicitly generated only if the model still fails, and it is not disguised as a completed version. */
  async flush(options: {
    readonly recoverRaw: boolean;
    readonly onWaitComplete?: (ms: number) => void;
  }): Promise<DraftRevisionSnapshot> {
    this.clearDebounce();
    this.failed = false;
    this.failureRetryAtChars = 0;
    // stop: Skip the final batch for limited context rounds. For full context rounds, skip the first jump to avoid upgrade delays. The final draft will provide a complete context for troubleshooting.
    this.flushing = true;
    // First return the old value, then invalidate the old wheel; do not guarantee immediate exit from the upstream, cannot wait for the old Promise.
    const superseded = this.active;
    if (superseded && !superseded.finalTail) {
      this.pendingRaw = superseded.raw + this.pendingRaw;
      this.active = null;
      this.draining = false;
      this.queue = Promise.resolve();
      superseded.controller.abort();
    }
    const waitStarted = performance.now();
    if (this.draining) await this.queue;
    options.onWaitComplete?.(performance.now() - waitStarted);
    while (this.draining || (this.pendingRaw && !this.failed)) {
      this.enqueuePending();
      const active = this.queue;
      await active;
    }
    // The `flush` operation must be reset, otherwise any subsequent calls for "continuing the narration after flush" will be affected.
    // Silently upgrade all subsequent batches to full context rounds. The current stop path will close after flushing, and is not affected.
    this.flushing = false;
    if (this.pendingRaw && options.recoverRaw) this.commitRawRecovery();
    return this.snapshot(this.lastQuality);
  }

  close(): void {
    this.closed = true;
    this.clearDebounce();
  }

  current(): DraftRevisionSnapshot {
    return this.snapshot(this.lastQuality);
  }

  pendingRawChars(): number {
    return this.pendingRaw.length;
  }

  private scheduleDrain(): void {
    this.clearDebounce();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.enqueuePending();
    }, this.options.debounceMs);
  }

  private enqueuePending(): void {
    // Only one batch submitted to the model is allowed; all final results during its execution remain intact.
    // Merged in pendingRaw to avoid waiting for small requests that are already queued one by one.
    if (this.closed || this.failed || this.draining || !this.pendingRaw) return;
    const newRaw = this.pendingRaw;
    this.pendingRaw = '';
    this.draining = true;
    const request = { raw: newRaw, controller: new AbortController(), finalTail: this.flushing };
    this.active = request;
    this.queue = this.queue.then(async () => {
      if (this.active !== request) return;
      const baseRevision = this.revision;
      const rawHistory = this.rawHistory;
      const formattedSnapshot = this.formattedText;
      try {
        const result = await this.options.format({
          baseRevision,
          rawHistory,
          formattedSnapshot,
          newRaw,
          tier: request.finalTail ? 'full' : 'bounded',
          finalTail: request.finalTail,
          signal: request.controller.signal,
          system: this.options.system,
          boundedSystem: this.options.boundedSystem,
        });
        if (this.active !== request) return;
        // Only valid requests can proceed to the snapshot.
        if (this.revision !== baseRevision) throw new Error('draft_revision_conflict');
        this.rawHistory += newRaw;
        this.formattedText = result.formattedText;
        this.revision += 1;
        this.failed = false;
        this.failureRetryGrowth = INITIAL_FAILURE_RETRY_GROWTH_CHARS;
        this.failureRetryAtChars = 0;
        this.lastQuality = 'formatted';
        this.options.onSnapshot(this.snapshot('formatted'), result.metrics);
      } catch (error) {
        if (this.active !== request) return;
        // The original order must be preserved: any failed delta values should be moved to the front of the queue, while new raw values that arrive during the process should be placed behind them.
        this.pendingRaw = `${newRaw}${this.pendingRaw}`;
        this.failed = true;
        this.failureRetryAtChars = this.pendingRaw.length + this.failureRetryGrowth;
        this.failureRetryGrowth = Math.min(
          MAX_FAILURE_RETRY_GROWTH_CHARS,
          this.failureRetryGrowth * 2,
        );
        captureDictationExchange({
          event: 'machine.format_failed',
          operation_id: this.options.operationId,
          base_revision: baseRevision,
          new_raw: newRaw,
          pending_raw: this.pendingRaw,
          retry_at_chars: this.failureRetryAtChars,
          rejection: (error as { code?: string }).code,
          rejection_message: error instanceof Error ? error.message : String(error),
        });
        this.options.onFormatFailure(error, this.pendingRaw.length);
      } finally {
        if (this.active === request) {
          this.active = null;
          this.draining = false;
          // The Raw accumulated during the current call has been naturally merged into one batch; direct relay is faster than re-debouncing.
          // Lower latency while still maintaining a single model request in progress globally.
          if (!this.closed && !this.flushing && !this.failed && this.pendingRaw) {
            this.clearDebounce();
            this.enqueuePending();
          }
        }
      }
    });
  }

  private commitRawRecovery(): void {
    const raw = this.pendingRaw;
    this.pendingRaw = '';
    this.rawHistory += raw;
    this.formattedText = this.rawHistory.trim();
    this.revision += 1;
    captureDictationExchange({
      event: 'machine.raw_recovery',
      operation_id: this.options.operationId,
      base_revision: this.revision - 1,
      raw,
      applied_text: this.formattedText,
    });
    this.failed = false;
    this.failureRetryGrowth = INITIAL_FAILURE_RETRY_GROWTH_CHARS;
    this.failureRetryAtChars = 0;
    this.lastQuality = 'raw_recovery';
    // No model metrics; the caller identifies through quality.
    this.options.onSnapshot(this.snapshot('raw_recovery'), {
      modelMs: 0,
      attempts: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
    });
  }

  private snapshot(quality: DraftSnapshotQuality): DraftRevisionSnapshot {
    return {
      revision: this.revision,
      rawHistory: this.rawHistory,
      formattedText: this.formattedText,
      acceptedRawChars: this.rawHistory.length,
      quality,
    };
  }

  private clearDebounce(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
  }
}
