import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { RequiredKeyboardResultDeliveryQueue } from '../domain/keyboard-result-delivery';

export function useKeyboardResultDelivery() {
  /** result.json required write: If the write fails, retain the exact final draft; retry serially after returning to the foreground or after a bounded exponential backoff. */
  const keyboardResultDeliveries = useRef(new RequiredKeyboardResultDeliveryQueue());
  const keyboardResultRetryTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const keyboardResultRetryCounts = useRef(new Map<string, number>());

  const attemptKeyboardResultDelivery = useCallback(async function attempt(
    requestId: string,
  ): Promise<boolean> {
    const completed = await keyboardResultDeliveries.current.flush(requestId);
    if (
      !completed &&
      keyboardResultDeliveries.current.has(requestId) &&
      !keyboardResultRetryTimers.current.has(requestId) &&
      AppState.currentState === 'active'
    ) {
      const attemptCount = keyboardResultRetryCounts.current.get(requestId) ?? 0;
      keyboardResultRetryCounts.current.set(requestId, attemptCount + 1);
      const delayMs = Math.min(1_000 * 2 ** Math.min(attemptCount, 5), 30_000);
      const timer = setTimeout(() => {
        keyboardResultRetryTimers.current.delete(requestId);
        if (AppState.currentState === 'active') void attempt(requestId);
      }, delayMs);
      keyboardResultRetryTimers.current.set(requestId, timer);
    }
    return completed;
  }, []);

  const clearKeyboardResultRetry = useCallback((requestId: string) => {
    const timer = keyboardResultRetryTimers.current.get(requestId);
    if (timer) clearTimeout(timer);
    keyboardResultRetryTimers.current.delete(requestId);
    keyboardResultRetryCounts.current.delete(requestId);
  }, []);

  const clearRetryTimers = useCallback(() => {
    for (const timer of keyboardResultRetryTimers.current.values()) clearTimeout(timer);
    keyboardResultRetryTimers.current.clear();
    keyboardResultRetryCounts.current.clear();
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      for (const requestId of keyboardResultDeliveries.current.requestIds()) {
        void attemptKeyboardResultDelivery(requestId);
      }
    });
    return () => {
      subscription.remove();
      clearRetryTimers();
    };
  }, [attemptKeyboardResultDelivery, clearRetryTimers]);

  const clearKeyboardResultDeliveries = useCallback(() => {
    clearRetryTimers();
    for (const requestId of keyboardResultDeliveries.current.requestIds()) {
      keyboardResultDeliveries.current.discard(requestId);
    }
  }, [clearRetryTimers]);

  return {
    attemptKeyboardResultDelivery,
    clearKeyboardResultDeliveries,
    clearKeyboardResultRetry,
    keyboardResultDeliveries,
  };
}
