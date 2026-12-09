import { useCallback, useRef, useState, type Dispatch, type RefObject } from 'react';
import {
  resolveSpokenLanguages,
  selectVocabularyInjection,
  type HistoryRetention,
} from '@pressay/contracts';
import {
  compactHistoryLog,
  LOCAL_FILE,
  makeHistoryTombstone,
  mergeHistoryLogs,
  parseHistoryLog,
  protectHistoryContext,
  serializeHistoryLine,
  type createOwnerEpoch,
  type HistoryLogLine,
} from '@pressay/local-storage';
import {
  selectDisplayLocale,
  selectPreferences,
  selectStoredRetention,
  type HistoryEntry,
  type MobileAction,
  type MobileState,
} from '../../../domain/mobile-state';
import { canLandAccountAsync } from '../../../domain/owner-scope';
import { mobileRuntime, type PersistedStore } from '../../../native/mobile-runtime';
import { devlog } from '../../../services/devlog';
import { encryptContext } from '../../../services/encrypt-context';
import { refineFileTranscript } from '../../../services/refine-file-transcript';

interface HistoryLogs {
  ownerId: string;
  /** My log is based on memory: The appended lines are synchronously accumulated here, and there is no need to overwrite the disk when returning to the foreground. */
  app: string | null;
  keyboard: string | null;
  /**
   * Recorded row ID in the own log (Only added once for the same runId).
   * Load from disk at startup, synchronize accumulation during appending; allow superset after compressed lines are lost—runId is not reused.
   * Remembering too many IDs will only prevent the recognition of true duplicates.
   */
  appIds: Set<string>;
}

function appendLine(text: string | null, line: string): string {
  const base = text ?? '';
  return `${base}${base.length > 0 && !base.endsWith('\n') ? '\n' : ''}${line}\n`;
}

interface RetriedHistory {
  text: string;
  transcript: string;
  wordCount: number;
  detectedLanguage: string | null;
}

type HistoryRead = Pick<PersistedStore, 'historyApp' | 'historyKeyboard' | 'historyReadFailed'>;

function readHistoryLogs(ownerId: string, store: HistoryRead): HistoryLogs {
  return {
    ownerId,
    app: store.historyApp,
    keyboard: store.historyKeyboard,
    appIds: new Set(
      parseHistoryLog(store.historyApp).flatMap((line) =>
        line.kind === 'entry' ? [line.entry.id] : [],
      ),
    ),
  };
}

export function useAccountHistory({
  accountLoaded,
  dispatch,
  enqueueRequiredWrite,
  enqueueWrite,
  loadedOwner,
  offlineQaFixture,
  ownerEpoch,
  ownerId,
  ready,
  recordingByRun,
  retention,
  stateRef,
}: {
  accountLoaded: RefObject<boolean>;
  dispatch: Dispatch<MobileAction>;
  enqueueRequiredWrite(label: string, write: () => Promise<void>): Promise<void>;
  enqueueWrite(label: string, write: () => Promise<void>): Promise<void>;
  loadedOwner: RefObject<string | null>;
  offlineQaFixture: RefObject<boolean>;
  ownerEpoch: RefObject<ReturnType<typeof createOwnerEpoch>>;
  ownerId: string | null;
  ready: boolean;
  recordingByRun: RefObject<Map<string, string>>;
  retention: HistoryRetention | null;
  stateRef: RefObject<MobileState>;
}) {
  const [historyUnavailableOwner, setHistoryUnavailableOwner] = useState<string | null>(null);
  /** Two historical logs, the projection is recalculated based on changes in the retention period. */
  const historyLogs = useRef<HistoryLogs | null>(null);

  const loadHistory = useCallback(
    (owner: string, store: HistoryRead, storedRetention: HistoryRetention) => {
      historyLogs.current = store.historyReadFailed ? null : readHistoryLogs(owner, store);
      setHistoryUnavailableOwner(store.historyReadFailed ? owner : null);
      return store.historyReadFailed
        ? []
        : mergeHistoryLogs([store.historyApp, store.historyKeyboard], storedRetention);
    },
    [],
  );

  const refreshHistory = useCallback(
    (owner: string, store: HistoryRead) => {
      setHistoryUnavailableOwner(store.historyReadFailed ? owner : null);
      if (store.historyReadFailed) return;
      const logs = readHistoryLogs(owner, store);
      historyLogs.current = logs;
      const storedRetention = selectStoredRetention(stateRef.current) ?? 'forever';
      dispatch({
        type: 'history-replace',
        ownerId: owner,
        history: mergeHistoryLogs([logs.app, logs.keyboard], storedRetention),
      });
    },
    [dispatch, stateRef],
  );

  const resetHistory = useCallback(() => {
    historyLogs.current = null;
  }, []);

  // Compression retention period for serious reading only: `selectStoredRetention` will be set to null in case of missing or damaged account.
  // And `selectPreferences` will set the default value to 30 days—compression is destructive and irreversible.
  // "If the retention period cannot be read, it will be considered as a retention period of 30 days, and this will occur after the account.json is damaged and isolated."
  // The user who was chosen as an alternative to "permanent" actually deleted the history. Reading-only without deletion is a safe degradation, and there is no way back if the deletion is incorrect.
  const reconcileHistoryRetention = useCallback(() => {
    if (!ready || !ownerId || offlineQaFixture.current) return;
    if (retention === null || historyUnavailableOwner === ownerId || !accountLoaded.current) return;
    const logs = historyLogs.current;
    if (!logs || logs.ownerId !== ownerId) return;
    // Retention period changed: Projections are recalculated based on the new retention period; own logs are only rewritten when there are lines to delete (contract compactHistoryLog.changed).
    dispatch({
      type: 'history-replace',
      ownerId,
      history: mergeHistoryLogs([logs.app, logs.keyboard], retention),
    });
    // Compression is destructive and irreversible: capture the level at the time of enqueue, perform three conditional checks at the time of execution – only compare with the bare ownerId
    // Unable to prevent relogin with the same account, the closure will use the old retention period before logging out to delete the history for the new session.
    const guard = ownerEpoch.current.guard();
    void enqueueWrite(LOCAL_FILE.database, async () => {
      const store = await mobileRuntime.readStore(ownerId);
      if (
        store.historyReadFailed ||
        !canLandAccountAsync({
          guard,
          loadedOwner: loadedOwner.current,
          accountLoaded: accountLoaded.current,
        })
      )
        return;
      // The retention period is also being reclaimed from the current state at the moment of execution: The value captured during enqueue may be outdated.
      // If the text cannot be read, give up the compression altogether—better not to delete it at all, than to delete it incorrectly.
      const effectiveRetention = selectStoredRetention(stateRef.current);
      if (effectiveRetention === null) return;
      const compacted = compactHistoryLog(store.historyApp, effectiveRetention);
      // Expired keyboard rows count too: the native prune deletes them along with the app's own rows.
      const keyboardExpired = compactHistoryLog(store.historyKeyboard, effectiveRetention).changed;
      if (!compacted.changed && !keyboardExpired && effectiveRetention !== 'none') return;
      // The native transaction deletes the existing row on time, also covering records submitted after the read snapshot.
      await mobileRuntime.pruneHistory(ownerId, effectiveRetention);
      if (historyLogs.current?.ownerId !== ownerId) return;
      // Reread both logs: the prune also removed keyboard rows, which the in-memory copy still holds. Projecting
      // from it after a longer retention is chosen would bring deleted rows back.
      const pruned = await mobileRuntime.readStore(ownerId);
      if (historyLogs.current?.ownerId !== ownerId) return;
      historyLogs.current = pruned.historyReadFailed
        ? { ...historyLogs.current, app: compacted.text === '' ? null : compacted.text }
        : readHistoryLogs(ownerId, pruned);
    });
  }, [
    accountLoaded,
    dispatch,
    enqueueWrite,
    historyUnavailableOwner,
    loadedOwner,
    offlineQaFixture,
    ownerEpoch,
    ownerId,
    ready,
    retention,
    stateRef,
  ]);

  const appendHistoryLine = useCallback(
    async (owner: string, line: HistoryLogLine) => {
      const guard = ownerEpoch.current.guard();
      if (!offlineQaFixture.current && line.kind !== 'unreadable') {
        const payload = line.kind === 'entry' ? line.entry : line.tombstone;
        await enqueueRequiredWrite(LOCAL_FILE.database, async () => {
          if (guard.valid()) await mobileRuntime.appendHistory(owner, payload);
        });
      }
      if (!guard.valid()) return false;
      if (historyLogs.current?.ownerId === owner) {
        historyLogs.current = {
          ...historyLogs.current,
          app: appendLine(historyLogs.current.app, serializeHistoryLine(line)),
          appIds:
            line.kind === 'entry'
              ? new Set(historyLogs.current.appIds).add(line.entry.id)
              : historyLogs.current.appIds,
        };
      }
      return true;
    },
    [enqueueRequiredWrite, offlineQaFixture, ownerEpoch],
  );

  const addHistory = useCallback(
    async (entry: HistoryEntry) => {
      const recordingId = recordingByRun.current.get(entry.id);
      if (recordingId) {
        entry = { ...entry, recordingId, asrComplete: true };
        recordingByRun.current.delete(entry.id);
      }
      const owner = stateRef.current.ownerId;
      if (!owner) return;
      // Retention period: None, meaning no saving is performed: neither projection is carried out nor any lines are written.
      if (selectPreferences(stateRef.current).historyRetention === 'none') return;
      // The same runId is only added once: Replay for fallback. Duplicates are only recorded in Devlog.
      // No additional log entries, nor projections—the IDs of the desktop history-store are ignored in the corresponding elements on the mobile side.
      if (historyLogs.current?.ownerId === owner && historyLogs.current.appIds.has(entry.id)) {
        devlog('warn', 'history.append.duplicate', { id: entry.id });
        return;
      }
      entry = protectHistoryContext(entry, (plain) =>
        encryptContext(plain, stateRef.current.account?.encryptionPublicKey),
      );
      if (await appendHistoryLine(owner, { kind: 'entry', entry }))
        dispatch({ type: 'history-add', entry });
    },
    [appendHistoryLine, dispatch, recordingByRun, stateRef],
  );

  const deleteHistory = useCallback(
    async (id: string) => {
      const owner = stateRef.current.ownerId;
      if (!owner) return;
      if (
        await appendHistoryLine(owner, { kind: 'tombstone', tombstone: makeHistoryTombstone(id) })
      )
        dispatch({ type: 'history-delete', id });
    },
    [appendHistoryLine, dispatch, stateRef],
  );

  const saveRetriedHistory = useCallback(
    async (id: string, result: RetriedHistory, fallback?: HistoryEntry) => {
      const owner = stateRef.current.ownerId;
      const logs = historyLogs.current;
      const retention = selectPreferences(stateRef.current).historyRetention;
      const current = stateRef.current.history.find((entry) => entry.id === id) ?? fallback;
      if (
        !owner ||
        !result.text.trim() ||
        !logs ||
        logs.ownerId !== owner ||
        retention === 'none' ||
        !current ||
        current.id !== id
      )
        return;
      // The text is newly written; the oral original is a newly identified result. The language of the original line is not identified, so it is added here.
      const entry: HistoryEntry = {
        ...protectHistoryContext(current, (plain) =>
          encryptContext(plain, stateRef.current.account?.encryptionPublicKey),
        ),
        text: result.text,
        transcript: result.transcript,
        wordCount: result.wordCount,
        detectedLanguage: current.detectedLanguage ?? result.detectedLanguage,
      };
      const guard = ownerEpoch.current.guard();
      if (!offlineQaFixture.current)
        await enqueueRequiredWrite(LOCAL_FILE.database, async () => {
          if (guard.valid()) await mobileRuntime.replaceHistoryEntry(owner, JSON.stringify(entry));
        });
      const latest = historyLogs.current;
      if (!guard.valid() || latest?.ownerId !== owner) return;
      const kept = parseHistoryLog(latest.app).filter(
        (line) => !(line.kind === 'entry' && line.entry.id === id),
      );
      const app = `${[...kept, { kind: 'entry' as const, entry }].map(serializeHistoryLine).join('\n')}\n`;
      historyLogs.current = { ...latest, app, appIds: new Set(latest.appIds).add(id) };
      dispatch({
        type: 'history-replace',
        ownerId: owner,
        history: mergeHistoryLogs([app, latest.keyboard], retention),
      });
    },
    [dispatch, enqueueRequiredWrite, offlineQaFixture, ownerEpoch, stateRef],
  );

  const refineRecoveredText = useCallback(
    (fileTaskId: string, transcript: string, signal?: AbortSignal) => {
      const current = stateRef.current;
      if (!current.auth) return Promise.reject(new Error('请先登录'));
      const guard = ownerEpoch.current.guard();
      return refineFileTranscript({
        token: current.auth.session.accessToken,
        // Each active retry is a new file task: the idempotency key follows the task, and it is not replayed across tasks.
        requestId: `${fileTaskId}-text`,
        fileTaskId,
        fileTranscript: transcript,
        config: {
          mode: 'dictation',
          outputLanguage: 'auto',
          displayLocale: selectDisplayLocale(current),
          spokenLanguages: resolveSpokenLanguages(selectPreferences(current).spokenLanguages),
          vocabulary: selectVocabularyInjection(current.dictionary),
        },
        current: () => guard.valid(),
        ...(signal ? { signal } : {}),
      }).then((refined) => ({
        text: refined.refinedText,
        wordCount: refined.wordCount,
        detectedLanguage: refined.detectedLanguage,
      }));
    },
    [ownerEpoch, stateRef],
  );

  return {
    addHistory,
    deleteHistory,
    saveRetriedHistory,
    refineRecoveredText,
    historyUnavailable: ownerId !== null && historyUnavailableOwner === ownerId,
    loadHistory,
    refreshHistory,
    resetHistory,
    reconcileHistoryRetention,
  };
}
