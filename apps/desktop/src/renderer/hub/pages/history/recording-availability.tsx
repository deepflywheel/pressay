import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { PlayableRecording } from '../../../../shared/ipc-contract.js';
import { bridge } from '../../../shared/bridge.js';

const AvailabilityContext = createContext<readonly PlayableRecording[] | null>(null);
const isAvailable = (row: PlayableRecording): boolean =>
  row.expiresAt === null || Date.parse(row.expiresAt) > Date.now();

/**
 * One page per entry for the "Local Recording Still Available" status list: The history row determines whether to retry the entry based on this information, and the feedback window decides whether to record the audio based on this information.
 * Read-only identity and expiration time; no audio bytes are read. Deleted automatically at the expiration time. Late responses after switching accounts cannot restore recordings from the old account.
 */
export function RecordingAvailabilityProvider({ children }: { children: ReactNode }): ReactNode {
  const [available, setAvailable] = useState<PlayableRecording[]>([]);
  useEffect(() => {
    const api = bridge();
    let live = true;
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = (rows: PlayableRecording[]) => {
      const usable = rows.filter(isAvailable);
      setAvailable(usable);
      clearTimeout(timer);
      const deadlines = usable.flatMap((row) =>
        row.expiresAt === null ? [] : [Date.parse(row.expiresAt)],
      );
      if (deadlines.length > 0) {
        const deadline = Math.min(...deadlines);
        timer = setTimeout(
          () => {
            publish(usable);
            void refresh();
          },
          Math.min(2_147_483_647, Math.max(0, deadline - Date.now())),
        );
      }
    };
    const refresh = async () => {
      const request = ++revision;
      try {
        const rows = await api.recordings.listPlayable();
        if (live && request === revision) publish(rows);
      } catch {
        if (live && request === revision) publish([]);
      }
    };
    // The notification also covers exit/redo login with the same account; the list of old accounts cannot be used simply with the same recording ID.
    const offRecordings = api.recordings.onChanged(() => {
      publish([]);
      void refresh();
    });
    void refresh();
    return () => {
      live = false;
      ++revision;
      clearTimeout(timer);
      offRecordings();
    };
  }, []);
  return <AvailabilityContext.Provider value={available}>{children}</AvailabilityContext.Provider>;
}

export function useRecordingAvailable(id: string): boolean {
  return useContext(AvailabilityContext)?.some((row) => row.id === id) ?? false;
}
