import { SPEECH_FLOW_CONNECT_TIMEOUT_MS, SPEECH_TICKET } from '@pressay/contracts';

/** Reserve part of the existing connection budget for the alternate provider. */
export function awaitPrimarySpeechReady<T>(
  ready: Promise<T>,
  remainingMs: number,
  provider?: string,
): Promise<T> {
  const halfBudgetMs = Math.max(0, Math.min(SPEECH_FLOW_CONNECT_TIMEOUT_MS, remainingMs) / 2);
  const timeoutMs =
    provider === 'soniox'
      ? Math.min(halfBudgetMs, SPEECH_TICKET.sonioxPrimaryConnectTimeoutMs)
      : halfBudgetMs;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('ASR handshake timed out'), { name: 'TimeoutError' })),
      timeoutMs,
    );
  });
  return Promise.race([ready, timeout]).finally(() => clearTimeout(timer));
}
