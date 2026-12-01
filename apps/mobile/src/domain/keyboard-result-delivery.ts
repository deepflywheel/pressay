import { SerialCommandQueue } from './durable-command';

export interface RequiredKeyboardResultDelivery {
  requestId: string;
  /** The final precise version has been produced; retrying will only reuse it, never to be overwritten with an empty state. */
  refinedText: string;
  persistExact(refinedText: string): Promise<void>;
  startPostDelivery(): void;
  finishExact(refinedText: string): Promise<void>;
  onBlocked(error: unknown): void;
  onCompleted(): void;
}

interface PendingDelivery {
  task: RequiredKeyboardResultDelivery;
  resultProduced: true;
  resultPersisted: boolean;
  postDeliveryStarted: boolean;
  finished: boolean;
  cancelled: boolean;
  inFlight: Promise<boolean> | null;
}

/**
 * In-process precise retry queue for the keyboard text state.
 *
 * The fsync+rename of the native result.json is the delivery commit point. Until it is successful, the complete final draft and subsequent actions remain.
 * This queue; failures can be retried in the same process or replayed in the foreground. Capacity enhancement and dictionary finalization are initiated only once after submission.
 */
export class RequiredKeyboardResultDeliveryQueue {
  private readonly entries = new Map<string, PendingDelivery>();
  private readonly serial = new SerialCommandQueue();

  stage(task: RequiredKeyboardResultDelivery): void {
    const current = this.entries.get(task.requestId);
    if (current) {
      // There can only be one factual source for the same request. Duplicate events will retain the earliest precise final draft.
      if (current.task.refinedText !== task.refinedText) {
        current.task.onBlocked(new Error('keyboard_result_changed_after_production'));
      }
      return;
    }
    this.entries.set(task.requestId, {
      task,
      resultProduced: true,
      resultPersisted: false,
      postDeliveryStarted: false,
      finished: false,
      cancelled: false,
      inFlight: null,
    });
  }

  has(requestId: string): boolean {
    return this.entries.has(requestId);
  }

  requestIds(): string[] {
    return [...this.entries.keys()];
  }

  /** The user/system cancellation is only reversible for results that have not been submitted yet; this check will also be performed when the in-transit persistence returns. */
  discard(requestId: string): void {
    const entry = this.entries.get(requestId);
    if (!entry) return;
    entry.cancelled = true;
    this.entries.delete(requestId);
  }

  flush(requestId: string): Promise<boolean> {
    const entry = this.entries.get(requestId);
    if (!entry) return Promise.resolve(true);
    if (entry.inFlight) return entry.inFlight;
    const operation = this.serial.run(() => this.attempt(entry));
    entry.inFlight = operation;
    void operation.finally(() => {
      if (entry.inFlight === operation) entry.inFlight = null;
    });
    return operation;
  }

  private async attempt(entry: PendingDelivery): Promise<boolean> {
    if (entry.cancelled || this.entries.get(entry.task.requestId) !== entry) return false;
    if (entry.resultProduced && !entry.resultPersisted) {
      try {
        await entry.task.persistExact(entry.task.refinedText);
      } catch (error) {
        if (!entry.cancelled) entry.task.onBlocked(error);
        return false;
      }
      if (entry.cancelled || this.entries.get(entry.task.requestId) !== entry) return false;
      entry.resultPersisted = true;
    }
    if (!entry.postDeliveryStarted) {
      entry.postDeliveryStarted = true;
      // The renewal of the quota is a form of enhanced best-effort processing; it must never result in the re-failure of already submitted text.
      try {
        entry.task.startPostDelivery();
      } catch {
        /* detached enhancement */
      }
    }
    if (!entry.finished) {
      try {
        await entry.task.finishExact(entry.task.refinedText);
      } catch (error) {
        entry.task.onBlocked(error);
        return false;
      }
      entry.finished = true;
    }
    if (this.entries.get(entry.task.requestId) !== entry) return false;
    this.entries.delete(entry.task.requestId);
    entry.task.onCompleted();
    return true;
  }
}
