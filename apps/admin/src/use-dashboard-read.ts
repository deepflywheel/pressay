import { useEffect, useState } from 'react';
import { ApiError } from './api.js';
import type { MessageKey } from './i18n.js';

type Snapshot<T> =
  | { data: T; updated: Date; error: null }
  | { data: null; updated: null; error: MessageKey };

// Requests are owned by the panel that needs them. Leaving a panel cancels
// outstanding reads, including replies already waiting to be decoded.
export function useDashboardRead<T>(
  enabled: boolean,
  refreshKey: number,
  read: (signal: AbortSignal) => Promise<T>,
  onFailure: (reason: unknown) => void,
) {
  const [snapshot, setSnapshot] = useState<Snapshot<T> | null>(null);
  useEffect(() => {
    setSnapshot(null);
    if (!enabled) return;
    const controller = new AbortController();
    void read(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setSnapshot({ data, updated: new Date(), error: null });
      },
      (reason: unknown) => {
        if (controller.signal.aborted) return;
        onFailure(reason);
        setSnapshot({
          data: null,
          updated: null,
          error: reason instanceof ApiError ? reason.messageKey : 'error.load',
        });
      },
    );
    return () => controller.abort();
  }, [enabled, refreshKey, read, onFailure]);
  return {
    data: snapshot?.data ?? null,
    error: snapshot?.error ?? null,
    loading: enabled && snapshot === null,
    updated: snapshot?.updated ?? null,
    replace: (data: T) => setSnapshot({ data, updated: new Date(), error: null }),
  };
}
