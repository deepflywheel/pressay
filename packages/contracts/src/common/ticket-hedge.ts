import { SPEECH_TICKET } from './run-phase.generated.js';

/** How one ticket attempt ended, as the hedge needs to know it. */
export type TicketAttemptVerdict =
  /** A usable answer, or a server judgement (rejection, quota, auth): settle the hedge with it. */
  | 'settle'
  /** The request never got an answer (network down, connect/read timeout): another attempt may still win. */
  | 'transport';

export interface TicketHedgeStats {
  readonly attempts: number;
  readonly elapsedMs: number;
}

export interface TicketHedgeOptions<R> {
  /** Classify one attempt's result. Only `transport` failures let the other attempts carry on. */
  readonly classify: (result: R) => TicketAttemptVerdict;
  /** The caller's own cancellation (run ended): aborts every attempt still in flight. */
  readonly signal?: AbortSignal;
  /**
   * Called once when the hedge settles: requests sent and the wait from the first send to the settled answer —
   * the client ASR diagnostics `realtimeGrantAttempts` / `realtimeGrantWaitMs`.
   */
  readonly onSettled?: (stats: TicketHedgeStats) => void;
  /** Overrides for tests; production uses the generated shared budget. */
  readonly timeoutMs?: number;
  readonly hedgeDelayMs?: number;
  readonly maxAttempts?: number;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

/**
 * Send the same ticket request up to `maxAttempts` times and take the first answer.
 *
 * Every attempt MUST carry the same `requestId`: the server joins a concurrent duplicate onto the issuance already in
 * flight (or replays the finished one), so a hedge never mints a second provider credential.
 *
 * - The next attempt starts when nothing has answered after `hedgeDelayMs`, or right away when an attempt fails
 *   without an answer from the server (transport failure) and the budget allows.
 * - All attempts share one budget of `timeoutMs` counted from the first send: attempt `i` is given whatever is left.
 * - A settled answer (success or server rejection) wins and aborts the rest. If every attempt fails in transport,
 *   the last failure is returned, so the caller still sees `timeout` vs `network`.
 *
 * `send` receives the attempt number (0-based), the milliseconds left in the budget (its own request timeout), and
 * an abort signal that fires when another attempt has won or the caller cancelled.
 */
export function hedgeTicketRequest<R>(
  send: (attempt: number, timeoutMs: number, signal: AbortSignal) => Promise<R>,
  options: TicketHedgeOptions<R>,
): Promise<R> {
  const timeoutMs = options.timeoutMs ?? SPEECH_TICKET.timeoutMs;
  const hedgeDelayMs = options.hedgeDelayMs ?? SPEECH_TICKET.hedgeDelayMs;
  const maxAttempts = Math.max(1, options.maxAttempts ?? SPEECH_TICKET.maxAttempts);
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const startedAt = now();

  return new Promise<R>((resolve, reject) => {
    const controllers: AbortController[] = [];
    let pending = 0;
    let settled = false;
    let hedgeTimer: unknown = null;
    let lastFailure: { value: R } | null = null;

    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      if (hedgeTimer !== null) clearTimer(hedgeTimer);
      hedgeTimer = null;
      options.signal?.removeEventListener('abort', onCallerAbort);
      for (const controller of controllers) controller.abort();
      options.onSettled?.({
        attempts: controllers.length,
        elapsedMs: Math.max(0, Math.round(now() - startedAt)),
      });
      outcome();
    };
    const onCallerAbort = () => {
      // Each attempt sees its signal abort and resolves as a transport failure; wait for those rather than
      // inventing a result here, so the caller keeps its own `cancelled` classification.
      for (const controller of controllers) controller.abort();
      if (hedgeTimer !== null) clearTimer(hedgeTimer);
      hedgeTimer = null;
    };

    const canLaunch = () =>
      !settled &&
      !options.signal?.aborted &&
      controllers.length < maxAttempts &&
      timeoutMs - (now() - startedAt) > 0;

    const armHedge = () => {
      if (hedgeTimer !== null) clearTimer(hedgeTimer);
      hedgeTimer = null;
      if (controllers.length >= maxAttempts) return;
      hedgeTimer = setTimer(() => {
        hedgeTimer = null;
        if (canLaunch()) launch();
      }, hedgeDelayMs);
    };

    const launch = () => {
      const attempt = controllers.length;
      const controller = new AbortController();
      controllers.push(controller);
      pending += 1;
      const remaining = Math.max(1, timeoutMs - (now() - startedAt));
      armHedge();
      let promise: Promise<R>;
      try {
        promise = send(attempt, remaining, controller.signal);
      } catch (error) {
        promise = Promise.reject(error);
      }
      promise.then(
        (result) => {
          pending -= 1;
          if (settled) return;
          if (options.classify(result) === 'settle') {
            finish(() => resolve(result));
            return;
          }
          lastFailure = { value: result };
          // Fail fast to the next attempt instead of waiting out the hedge delay.
          if (canLaunch()) launch();
          else if (pending === 0) finish(() => resolve(lastFailure!.value));
        },
        (error: unknown) => {
          pending -= 1;
          if (settled) return;
          // A thrown error is a programming fault in `send`, not a transport outcome: surface it unless another
          // attempt is still able to answer.
          if (pending === 0 && lastFailure === null) finish(() => reject(error));
          else if (pending === 0) finish(() => resolve(lastFailure!.value));
        },
      );
    };

    if (options.signal?.aborted) {
      // Still make one attempt so the caller gets its own cancellation result shape.
      launch();
      onCallerAbort();
      return;
    }
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });
    launch();
  });
}
