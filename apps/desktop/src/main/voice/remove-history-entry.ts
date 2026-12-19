import { z } from 'zod';
import { recordingStore } from '../storage/recording-store.js';
import { fileRecovery } from './file-recovery.js';
import { historyStore } from '../storage/history-store.js';
import { ownerEpoch } from '../storage/local-data.js';

export async function removeHistoryEntry(id: string): Promise<void> {
  const entry = historyStore.find(id);
  const recordingId = entry?.recordingId ?? entry?.id;
  const guard = ownerEpoch.guard();
  if (recordingId && z.guid().safeParse(recordingId).success && recordingStore.get(recordingId)) {
    await fileRecovery.remove(recordingId);
    if (!guard.valid()) return;
  }
  historyStore.remove(id);
}
