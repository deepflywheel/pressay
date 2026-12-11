import { useCallback, useEffect, useRef, type Dispatch, type RefObject } from 'react';
import {
  applyDictionaryReceipt,
  DICTIONARY_SYNC_BATCH_LIMIT,
  mergeDictionaryPull,
  type DictionaryFile,
} from '@pressay/contracts';
import type { createOwnerEpoch } from '@pressay/local-storage';

import type { MobileAction, MobileState } from '../../../domain/mobile-state';
import { canLandAccountAsync } from '../../../domain/owner-scope';
import { listDictionaryEntries, mergeDictionaryEntries } from '../../../services/api-client';
import { devlog } from '../../../services/devlog';

/** Recent task IDs whose usage was already counted; bounded so a long session does not grow it forever. */
const NOTED_TASK_LIMIT = 512;

export function useDictionarySync({
  accountLoaded,
  adjudicateSessionError,
  dictionaryWriteHold,
  dispatch,
  lastSyncedDictionary,
  loadedOwner,
  offlineQaFixture,
  ownerEpoch,
  persistDictionary,
  ready,
  state,
  stateRef,
}: {
  accountLoaded: RefObject<boolean>;
  adjudicateSessionError(error: unknown): boolean;
  dictionaryWriteHold: RefObject<boolean>;
  dispatch: Dispatch<MobileAction>;
  lastSyncedDictionary: RefObject<string>;
  loadedOwner: RefObject<string | null>;
  offlineQaFixture: RefObject<boolean>;
  ownerEpoch: RefObject<ReturnType<typeof createOwnerEpoch>>;
  persistDictionary(snapshot: MobileState): void;
  ready: boolean;
  state: Pick<MobileState, 'dictionary' | 'ownerId'>;
  stateRef: RefObject<MobileState>;
}) {
  // Dictionary cross-device synchronization: Pull full data → Merge data → Push differences → Acknowledgment overwrite.
  // No hints, no blocking, no retrying; failure only prevents the incomplete synchronization this time. Keyboard extension is not involved, only read-derived objects.
  const dictionarySyncInFlight = useRef(false);
  const dictionarySyncDirty = useRef(false);
  const syncDictionary = useCallback(async (): Promise<void> => {
    const auth = stateRef.current.auth;
    const owner = stateRef.current.ownerId;
    if (!ready || !auth || !owner || offlineQaFixture.current) return;
    if (loadedOwner.current !== owner || !accountLoaded.current) return;
    if (dictionarySyncInFlight.current) {
      dictionarySyncDirty.current = true;
      return;
    }
    dictionarySyncInFlight.current = true;
    // Entry capture level: Only cannot prevent the same account from logging out and logging in again—in-transit synchronization will include the state before logging out.
    // Memory snapshot and revision cursor cover the just-loaded disk copy. All operations go through the three-condition gate before being returned to memory.
    const guard = ownerEpoch.current.guard();
    const commit = (file: DictionaryFile) => {
      if (
        !canLandAccountAsync({
          guard,
          loadedOwner: loadedOwner.current,
          accountLoaded: accountLoaded.current,
        })
      )
        return false;
      lastSyncedDictionary.current = JSON.stringify(file.entries);
      dispatch({ type: 'dictionary-merged', ownerId: owner, file });
      return true;
    };
    try {
      const pull = await listDictionaryEntries(
        auth.session.accessToken,
        stateRef.current.dictionaryRevision,
      );
      if (!guard.valid()) return;
      const current = stateRef.current;
      const merged = mergeDictionaryPull(
        { revision: current.dictionaryRevision, entries: current.dictionary },
        pull,
      );
      if (!commit(merged.file)) return;
      for (let index = 0; index < merged.push.length; index += DICTIONARY_SYNC_BATCH_LIMIT) {
        const batch = merged.push.slice(index, index + DICTIONARY_SYNC_BATCH_LIMIT);
        const receipt = await mergeDictionaryEntries(auth.session.accessToken, batch);
        const latest = stateRef.current;
        if (
          !commit({
            revision: latest.dictionaryRevision,
            entries: applyDictionaryReceipt(latest.dictionary, batch, receipt.entries),
          })
        )
          return;
      }
    } catch (error) {
      if (!guard.valid()) return;
      if (!adjudicateSessionError(error))
        devlog('warn', 'dictionary.sync.failed', {
          message: error instanceof Error ? error.message : String(error),
        });
    } finally {
      dictionarySyncInFlight.current = false;
      if (dictionarySyncDirty.current) {
        dictionarySyncDirty.current = false;
        void syncDictionary();
      }
    }
  }, [
    accountLoaded,
    adjudicateSessionError,
    dispatch,
    lastSyncedDictionary,
    loadedOwner,
    offlineQaFixture,
    ownerEpoch,
    ready,
    stateRef,
  ]);

  // When the local dictionary changes (including the completion of the account directory loading), it will perform sync. The projection written back by oneself is equal to lastSynced, and no further trigger is required.
  useEffect(() => {
    if (!ready || !state.ownerId || !accountLoaded.current) return;
    if (JSON.stringify(state.dictionary) === lastSyncedDictionary.current) return;
    const timer = setTimeout(() => {
      void syncDictionary();
    }, 2_000);
    return () => clearTimeout(timer);
  }, [accountLoaded, lastSyncedDictionary, ready, state.ownerId, state.dictionary, syncDictionary]);

  /**
   * Run final state: count the terms the delivered text used, at most once per task, and write the dictionary file once.
   * It does not sync directly: a hit changes the dictionary and the debounced effect above runs the one sync round;
   * no hit changes nothing, so the task triggers no dictionary request.
   */
  const notedTasks = useRef(new Set<string>());
  const finishVoiceRun = useCallback(
    async (text: string, taskId?: string) => {
      const owner = stateRef.current.ownerId;
      if (!owner) return;
      if (taskId !== undefined) {
        // A retried finish (for example after a failed file write) must not count the same task again.
        if (notedTasks.current.has(taskId)) return;
        notedTasks.current.add(taskId);
        if (notedTasks.current.size > NOTED_TASK_LIMIT) {
          const oldest = notedTasks.current.values().next().value;
          if (oldest !== undefined) notedTasks.current.delete(oldest);
        }
      }
      dictionaryWriteHold.current = true;
      try {
        dispatch({ type: 'dictionary-note-usage', ownerId: owner, text });
      } finally {
        dictionaryWriteHold.current = false;
        persistDictionary(stateRef.current);
      }
    },
    [dictionaryWriteHold, dispatch, persistDictionary, stateRef],
  );

  return { finishVoiceRun, syncDictionary };
}
