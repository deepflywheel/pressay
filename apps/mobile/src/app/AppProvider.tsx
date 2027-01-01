import { deletionAuthorizationUrl } from '@pressay/contracts';
import type { DeletionAuthResponse } from '@pressay/contracts';
import type { DeletionAuthBody } from '@pressay/contracts';
import { APP_LOGIN_SCHEME, ticketFromCallback } from '../services/browser-login';
import {
  SPEECH_TICKET,
  WIRE_CONTEXT_SCHEMA,
  TRANSLATION_LANGUAGE_SCHEMA,
  type DictationContext,
  type EncryptedContext,
} from '@pressay/contracts';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { mobilePolicy } from '../services/api-client';
import { AppState, Platform } from 'react-native';
import {
  API_ERROR_CODES,
  COMMAND_INSTRUCTION_MAX_LENGTH,
  DEFAULT_MY_PREFERENCES,
  DICTIONARY_FILE_SCHEMA,
  EMPTY_DICTIONARY_FILE,
  selectVocabularyInjection,
  type DictionaryFile,
  type DisplayLocale,
  type CommandRequestBody,
  type CommandResult,
  type GetMeResponse,
  type MyPreferences,
  type SpeechProvider,
} from '@pressay/contracts';
import {
  ACCOUNT_FILE_SCHEMA,
  AUTH_FILE_SCHEMA,
  DEFAULT_KEYBOARD_FILE,
  DEFAULT_MOBILE_DEVICE_FILE,
  DICTIONARY_LOG_CONSUMED_FIELD,
  KEYBOARD_FILE_SCHEMA,
  LOCAL_FILE,
  MOBILE_DEVICE_FILE_SCHEMA,
  applyDictionaryLog,
  readDictionaryLogConsumed,
  createOwnerEpoch,
  readLocalContainer,
  type AccountFile,
  type AuthFile,
  type KeyboardFile,
  type OwnerGuard,
} from '@pressay/local-storage';

import {
  DEFAULT_MOBILE_STATE,
  mobileStateReducer,
  selectDisplayLocale,
  selectPreferences,
  selectStoredRetention,
  type DeviceState,
  type HistoryEntry,
  type MobileAction,
  type MobileState,
} from '../domain/mobile-state';
import {
  parseDeviceFile,
  readPendingPatch,
  reconcileKeyboardsWithCatalog,
  withPendingPatch,
  systemLocaleTag,
} from '../domain/mobile-store';
import { consentGiven, recordConsent } from '../domain/consent';
import { ONBOARDING_STEP_COUNT } from '../domain/onboarding';
import { canLandAccountAsync } from '../domain/owner-scope';
import { settleCancelledKeyboardRequest } from '../domain/keyboard-run-settlement';
import { PreferencesPatchQueue } from '../domain/preferences-patch';
import {
  quotaNoticeAcknowledgmentFromCommand,
  startKeyboardQuotaEnhancement,
} from '../domain/quota-notice';
import {
  mobileRuntime,
  type KeyboardPracticeMode,
  type KeyboardVoiceEvent,
  type PersistedStore,
  type QuarantinableFile,
} from '../native/mobile-runtime';
import {
  deletionAuth,
  deleteAccount,
  deleteSession,
  createVoiceRun as apiCreateVoiceRun,
  prepareVoiceGrant,
  getAvatar,
  getMe,
  requestEmailOtp,
  resetPendingVoiceRunRequestId,
  updatePreferences as apiUpdatePreferences,
  executeCommand,
} from '../services/api-client';
import {
  reclaimPendingAccountDeletions,
  type LocalCleanupStatus,
} from '../services/account-reclaim';
import {
  AccountDeletedError,
  ApiError,
  clientActionOf,
  isSessionExpiredError,
  onSessionRejected,
  keyboardVoiceFailureMessage,
} from '../services/api-error';
import { devlog } from '../services/devlog';
import { commandInstructionOf, keyboardRunReportedPhase } from '../services/command-run';
import { RecordingSession } from '../services/file-recovery';
import { keyboardFailureReason, VoiceRunCancelledError } from '../services/voice-channel';
import { VoiceRun, type VoiceRunSnapshot } from '../services/voice-flow';
import { voiceTicketWarmSlot } from '../services/voice-ticket-warm-slot';
import { createTicketLifecycleQaProbe } from '../services/ticket-lifecycle-qa';
import { makeUuid } from '../services/uuid';
import { LocaleProvider, translate } from '../ui/i18n';
import { useDictionarySync } from './features/dictionary/useDictionarySync';
import { useAccountHistory } from './features/history/useAccountHistory';
import { storePurchases } from './features/purchases/store-purchases-runtime';
import { usePurchaseReconciliation } from './features/purchases/usePurchaseReconciliation';
import { offlineQaMe } from './offline-qa-me';
import { useKeyboardResultDelivery } from './useKeyboardResultDelivery';

interface AppContextValue {
  state: MobileState;
  ready: boolean;
  stats: GetMeResponse | null;
  /**
   * Has the `getMe` of this account already been concluded once (successful or failed): Based on this, distinguish between "First data retrieval in progress" (Skeleton) and
   * "Data retrieval failed" (placeholder and network instructions), see components "Waiting". Log out and invalidating the session will reset it.
   */
  avatarUri?: string;
  statsSettled: boolean;
  keyboardVoiceSession: KeyboardVoiceSession | null;
  dispatch: React.Dispatch<MobileAction>;
  /** Read the file written by his process back to the foreground (`keyboard.json`, keyboard history log); the files written by oneself are based on memory. */
  refreshFromDisk(): Promise<void>;
  historyUnavailable: boolean;
  /** Re-launch `getMe` (current account aggregation view); return the latest response for immediate retrieval by the caller `quota.periodEndsAt`, return null in case of failure. */
  refreshStats(): Promise<GetMeResponse | null>;
  /** History is the projection of two append-only logs: adding a line means appending a new entry, deleting a line means appending a tombstone. */
  addHistory(entry: HistoryEntry): Promise<void>;
  deleteHistory(id: string): Promise<void>;
  /**
   * User actively retries "recognition and reorganization" successfully, resulting in historical data: The text has been replaced with a new version, and the original spoken text has been replaced.
   * New identified results, meta-data for word count sorting results; existing historical rows remain with their original identity, time, and exit status, no new rows added.
   * The recording only, without historical records, is provided by `fallback` for the first line (identification and time taken from the recording). Subsequent lines are also replaced in the same manner.
   */
  saveRetriedHistory(
    id: string,
    result: {
      text: string;
      transcript: string;
      wordCount: number;
      detectedLanguage: string | null;
    },
    fallback?: HistoryEntry,
  ): Promise<void>;
  /**
   * Organize the text along the file text notes once, retrieve the final draft; configure the oral language, interface language, and vocabulary of the current account.
   * Oral mode, no translation. Account replacement terminates the process. If there is a failure or error, no local state is modified.
   */
  refineRecoveredText(
    fileTaskId: string,
    transcript: string,
    signal?: AbortSignal,
  ): Promise<{ text: string; wordCount: number; detectedLanguage: string | null }>;
  /**
   * Account Preferences: Write the local cache first and apply it immediately, then PATCH the account preferences; any failures will be recorded as pending re-patch patches.
   * Start and resend to the foreground. The returned promise will be resolved at the end of this PATCH operation. If the server rejects it, an error will be thrown (local rollback has been performed).
   */
  updatePreferences(patch: Partial<MyPreferences>): Promise<void>;
  /** Interface language: Explicit language written for local machine coverage and PATCH account; null means following the system, only clearing local machine coverage, without changing the account language. */
  setDisplayLocale(locale: DisplayLocale | null): Promise<void>;
  /** One-run state: count the delivered text's dictionary terms once per task ID and write the dictionary file once. */
  finishVoiceRun(text: string, taskId?: string): Promise<void>;
  /**
   * 401: The only way out of the arbitration is to clear the login state when the current session receives a reauth.
   * Non-session error: Logout status. Check if this error indicates that the current session has expired (reauth).
   * The `accessToken` used to send the request: It is no longer the current session credentials (switching numbers, relogging in with the same account).
   * A delayed 401 error indicates an old session, does not trigger a new session, and returns false.
   */
  adjudicateSessionError(error: unknown, accessToken?: string): boolean;
  signOut(): Promise<void>;
  /**
   * Second-level confirmation code: Reuse the login verification code and send the code to the current account's email.
   * The `challengeToken` is only stored in the memory of this Provider and is bound to the owner's level at the time of generation. The interface only obtains the resend countdown.
   */
  verifyDeletion(
    method: 'options' | 'apple' | 'google' | 'email_otp',
    code?: string,
  ): Promise<DeletionAuthResponse | null>;
  requestAccountDeletionCode(): Promise<{ resendAfterSeconds: number }>;
  /**
   * The verification code received via the account email confirms the deletion. The local data is cleaned only after a 2xx response from the server. No API is used during ongoing challenges that are currently bound to the account.
   * Throw otp_expired (restart flow) to return the interface to the code generation state; incorrect codes are retained for challenges, and challenges become invalid upon expiration.
   */
  removeAccount(emailOtpCode: string): Promise<void>;
  localCleanupStatus: LocalCleanupStatus;
  retryLocalCleanup(): Promise<void>;
  createVoiceRun(
    onSnapshot: (snapshot: VoiceRunSnapshot) => void,
    mode?: 'dictation' | 'command',
    context?: DictationContext | EncryptedContext,
    recordingId?: string,
  ): VoiceRun;
  /**
   * For command-mode rewrites, execute the instruction chosen by `commandInstructionOf` with the selection frozen at tap time as the source.
   * Only produce replacement text; write back after comparison with the caller.
   */
  rewriteSelection(
    selection: string,
    instruction: string,
    requestId: string,
    signal?: AbortSignal,
    context?: CommandRequestBody['context'],
  ): Promise<CommandResult & { delivery: 'replace' | 'insert' }>;
  /**
   * The voice recognition on the keyboard was successfully delivered: iOS passed the result to the keyboard in the host app.
   * When writing into the app's own input box using Android IME, only the mode is provided, without any text. The system will guide the user to practice accordingly.
   */
  onKeyboardRunSucceeded(listener: (mode: KeyboardPracticeMode) => void): () => void;
  /**
   * The temporary storage start point for the voice 'run' is when 'run' is created: at the moment of creation, the capture of the 'owner' level is called.
   * After reaching the final state, recheck using the returned closure; false means discarding the final state and all its derived states.
   * (No history, no dictionary statistics, no finishVoiceRun for account surface.)
   */
  captureRunOwnerStage(): () => boolean;
}

/**
 * Return status of this keyboard trip: `pending` Return not determined, only brand page shown;
 * `guide` The return journey failed, and the host app remains on the foreground, showing a slide back to the boot screen; `returned` The host app has been moved to the background (returned to the host or the user switched it off).
 * After manually returning to the host app, what is seen is the homepage (the same as Typeless).
 */
export type KeyboardHandoff = 'pending' | 'returned' | 'guide';

export interface KeyboardVoiceSession {
  requestId: string;
  phase: VoiceRunSnapshot['phase'];
  handoff: KeyboardHandoff;
  /** The keyboard is initiated within the host app's own input field: there is no way to return to the original app, and neither the brand page nor the slide-back guidance are available; the interface remains unchanged. */
  selfHosted?: boolean;
}

const AppContext = createContext<AppContextValue | null>(null);

/** Upper limit for waiting for return results on the brand page: Results will be available within about 2 seconds during a normal cold start (maximum additional waiting time for the return is 2 seconds for the PiP). */
const KEYBOARD_HANDOFF_SETTLE_LIMIT_MS = 5_000;

/** Device.json changes are written immediately, merged within 200 ms. */
const DEVICE_WRITE_DEBOUNCE_MS = 200;

function dictionaryFileJson(
  state: Pick<MobileState, 'dictionary' | 'dictionaryRevision' | 'dictionaryLogConsumed'>,
  extras: Record<string, unknown> = {},
): string {
  // The entire rewrite retains the unknown top-level fields that are read (passthrough); the declared fields are based on memory.
  return JSON.stringify({
    ...extras,
    revision: state.dictionaryRevision,
    entries: state.dictionary,
    [DICTIONARY_LOG_CONSUMED_FIELD]: state.dictionaryLogConsumed,
  });
}

function deviceFileJson(device: DeviceState): string {
  return JSON.stringify(device);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reader identity read `keyboard.json`: Damage is only reported, runs in default mode, without renaming or deletion (it is a keyboard file). */
function readKeyboardFile(text: string | null): KeyboardFile {
  const read = readLocalContainer(text, 'object', KEYBOARD_FILE_SCHEMA);
  if (read.kind === 'corrupt') devlog('warn', 'store.keyboard.corrupt', {});
  return read.kind === 'ok' ? read.value : DEFAULT_KEYBOARD_FILE;
}

export function AppProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [state, rawDispatch] = useReducer(mobileStateReducer, DEFAULT_MOBILE_STATE);
  const stateRef = useRef(state);
  /**
   * Owner level: auth is bound to each change—login, logout, session expiration.
   * Switching accounts or re-logging into the same account—both increase. The asynchronous path retrieves guard() during caching, and performs valid() recheck before execution.
   * It cannot prevent the same account from logging out and then logging in again, even if the ownerId is different.
   */
  const ownerEpoch = useRef(createOwnerEpoch());
  const offlineQaFixture = useRef(false);
  /**
   * Synchronous mirroring: The reducer is a pure function. Here, the action is first applied to the mirror and then passed to React.
   * Any subsequent `await`s reading stateRef will not retrieve the old values from the previous rendering.
   * The level also increments before the reducer: when the binding changes, the guard of the old level becomes ineffective.
   */
  const dispatch = useCallback<React.Dispatch<MobileAction>>((action) => {
    if (action.type === 'signed-in') ownerEpoch.current.bind(action.user.id);
    else if (action.type === 'signed-out' || action.type === 'session-expired')
      ownerEpoch.current.bind(null);
    else if (action.type === 'replace') ownerEpoch.current.bind(action.state.ownerId);
    stateRef.current = mobileStateReducer(stateRef.current, action);
    storePurchases.setOwner(
      offlineQaFixture.current ? null : (stateRef.current.auth?.session.accessToken ?? null),
    );
    rawDispatch(action);
  }, []);
  const [ready, setReady] = useState(false);
  const [stats, setStats] = useState<GetMeResponse | null>(null);
  const [statsSettled, setStatsSettled] = useState(false);
  const statsRef = useRef<GetMeResponse | null>(null);
  const [keyboardVoiceSession, setKeyboardVoiceSession] = useState<KeyboardVoiceSession | null>(
    null,
  );
  const activeKeyboardRun = useRef<{
    requestId: string;
    run: VoiceRun;
    commandAbort?: AbortController;
  } | null>(null);
  /**
   * In-transit run registration form
   * All runs created by createVoiceRun are listed here.
   * Upon unbinding, uniformly cancel—abort recording and provider channel, causing the result to become null; automatically exit the table after the final state.
   */
  const liveVoiceRuns = useRef(new Set<VoiceRun>());
  const recordingByRun = useRef(new Map<string, string>());
  const pendingKeyboardStops = useRef(new Set<string>());
  // The recording processing must wait for asynchronous steps such as re-reading the disk before creating a run; the cancellation of the keyboard operation occurs during this gap when the run does not yet exist.
  // Only recorded, abandoned by the recording before starting the audio.
  const cancelledBeforeKeyboardRun = useRef(new Set<string>());
  const pendingKeyboardConfirmations = useRef(
    new Map<string, { confirmedAtTicks: string | null; outputLanguage: string | null }>(),
  );
  /** Run in the frozen target language specified in `T_confirm`: The result metadata should be returned to the keyboard. */
  const keyboardRunOutputLanguages = useRef(new Map<string, string>());
  /**
   * Command runs confirmed on a rewrite range (held "Help me write" key): the range frozen at `T_confirm` arrives with
   * `commit` and replaces the selection from `start` as the material.
   */
  const keyboardRunRewriteMaterials = useRef(new Map<string, string>());
  const keyboardRunListeners = useRef(new Set<(mode: KeyboardPracticeMode) => void>());
  const ticketLifecycleQa = useRef<ReturnType<typeof createTicketLifecycleQaProbe>>(null);
  /**
   * In-transit deletion challenge: challengeToken is opaque, only resides in memory, and never is stored on disk.
   * The owner level at the time of code binding—logout, session expiration, account change, or relogin with the same account will void the binding.
   * The challenges from the previous binding application should not be left for the next binding to redeem.
   */
  const confirmedLocalDeletions = useRef(new Set<string>());
  const [localCleanupStatus, setLocalCleanupStatus] = useState<LocalCleanupStatus>('clear');
  const pendingDeletionChallenge = useRef<{
    proof?: string;
    challengeToken: string;
    guard: OwnerGuard;
  } | null>(null);
  /** Last time, it was done in slices for serialization; only write the corresponding file when there are changes. The two items at the account level have 'owner' prefixes, so switching accounts will result in non-equality. */
  const lastWritten = useRef({
    device: '',
    auth: '' as string | null,
    account: '',
    dictionary: '',
  });
  /** Account-level projection shows which owner is currently loaded; switching accounts means reloading. */
  const loadedOwner = useRef<string | null>(null);
  /** The directory of the owner has been read into the projection; the account-level files are read-only before reading. */
  const accountLoaded = useRef(false);
  /** Dictionary serialization after merging with the server last time; no more synchronization is triggered when projection equals it. */
  const lastSyncedDictionary = useRef('');
  /** Running: The usage statistics of the dictionary and the synchronization receipts are not yet recorded; the final state is written once. */
  const dictionaryWriteHold = useRef(false);
  /** Preferance patch not confirmed by the server (also located in `pendingPatch` of account.json); changes in owner will render it invalid. */
  const patchQueue = useRef(
    new PreferencesPatchQueue(
      (owner, patch) => {
        const auth = stateRef.current.auth;
        if (!auth || stateRef.current.ownerId !== owner) throw new Error('请先登录');
        return apiUpdatePreferences(auth.session.accessToken, patch);
      },
      (error) => {
        const action = clientActionOf(error);
        return action === null || action === 'retry_later' || action === 'reauth'
          ? 'retry'
          : 'drop';
      },
    ),
  );
  /** When the PATCH request is rejected by the server, pull back to local the /v1/me endpoint; the refreshStats function is defined later and has been referenced. */
  const refreshStatsRef = useRef<() => Promise<GetMeResponse | null>>(() => Promise.resolve(null));
  const persistQueue = useRef<Promise<void>>(Promise.resolve());

  const {
    attemptKeyboardResultDelivery,
    clearKeyboardResultDeliveries,
    clearKeyboardResultRetry,
    keyboardResultDeliveries,
  } = useKeyboardResultDelivery();

  /**
   * Unbinding means clearing the scene: after logging out, deregistering, or the session expires, the previous account is temporarily stored.
   * Keyboard delivery, retry timer, and dictionary commands must be discarded and not carried over to the next generation of replay—full replay back to the foreground.
   * Otherwise, text from the previous account would feed the new account's dictionary. Invalidate idempotency keys from in-flight prewarming for the same reason.
   */
  const clearOwnerScopedRuntime = useCallback(() => {
    voiceTicketWarmSlot.clear();
    // Cancel ongoing in-transit work: Abandon all currently running runs and their provider channels.
    // The run held on the screen side is also recorded in the registration table: cancel makes its result null with VoiceRunCancelledError.
    // Final state and all derived actions (history, dictionary statistics, finishVoiceRun) do not occur together.
    for (const run of liveVoiceRuns.current) void run.cancel().catch(() => undefined);
    liveVoiceRuns.current.clear();
    recordingByRun.current.clear();
    activeKeyboardRun.current?.commandAbort?.abort();
    activeKeyboardRun.current = null;
    pendingKeyboardStops.current.clear();
    pendingKeyboardConfirmations.current.clear();
    keyboardRunOutputLanguages.current.clear();
    clearKeyboardResultDeliveries();
    resetPendingVoiceRunRequestId();
    pendingDeletionChallenge.current = null;
  }, [clearKeyboardResultDeliveries]);

  const enqueueWrite = useCallback((label: string, write: () => Promise<void>) => {
    persistQueue.current = persistQueue.current.then(write).catch((error) => {
      devlog('error', 'store.persist.failed', { file: label, message: errorMessage(error) });
    });
    return persistQueue.current;
  }, []);

  /** Write transactions that require confirmation before the record is written back; the queue remains available, but the caller will be notified of this failure. */
  const enqueueRequiredWrite = useCallback((label: string, write: () => Promise<void>) => {
    const operation = persistQueue.current.then(write);
    persistQueue.current = operation.catch((error) => {
      devlog('error', 'store.persist.failed', { file: label, message: errorMessage(error) });
    });
    return operation;
  }, []);

  /**
   * Non-preachable account-level slicing write (shared between account and dictionary): First occupy the deduplication key before enqueueing.
   * If the write fails and the duplicate key still occupies the value, roll back and clear it, allowing the next attempt to be made in the same state.
   * Otherwise, the state will always be equal to the deduplication key, and this data will never be attempted to be written to disk during the process's lifetime.
   */
  const enqueueDedupedWrite = useCallback(
    (slice: 'account' | 'dictionary', label: string, key: string, write: () => Promise<void>) => {
      lastWritten.current[slice] = key;
      void enqueueWrite(label, async () => {
        try {
          await write();
        } catch (error) {
          if (lastWritten.current[slice] === key) lastWritten.current[slice] = '';
          throw error;
        }
      });
    },
    [enqueueWrite],
  );

  const quarantine = useCallback(async (name: QuarantinableFile, ownerId: string | null) => {
    // Only by the writer is isolated: These five files are all written by the host app. If the renaming fails, the original files will remain in place and will still start in an empty state.
    devlog('error', 'store.container.corrupt', { file: name });
    const renamed = await mobileRuntime.quarantineFile(name, ownerId).catch((error) => {
      devlog('warn', 'store.quarantine.failed', { file: name, message: errorMessage(error) });
      return false;
    });
    if (!renamed)
      devlog('warn', 'store.quarantine.failed', { file: name, message: 'rename refused' });
  }, []);

  /** Unknown top-level fields retained as is when the dictionary is rewritten; captured from disk during loading, reset when the owner changes. */
  const dictionaryFileExtras = useRef<Record<string, unknown>>({});

  const ownerId = state.ownerId;
  const {
    addHistory,
    deleteHistory,
    historyUnavailable,
    loadHistory,
    refreshHistory,
    resetHistory,
    reconcileHistoryRetention,
    refineRecoveredText,
    saveRetriedHistory,
  } = useAccountHistory({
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
    retention: selectStoredRetention(state),
    stateRef,
  });

  /** Read the account-level file of the owner; the corrupted file was isolated by the host app (writer) and entered in an empty state. */
  const loadAccountSlices = useCallback(
    async (store: PersistedStore, ownerId: string) => {
      const accountRead = readLocalContainer(store.account, 'object', ACCOUNT_FILE_SCHEMA);
      let account: AccountFile | null = null;
      if (accountRead.kind === 'ok') account = accountRead.value;
      else if (accountRead.kind === 'corrupt') await quarantine(LOCAL_FILE.account, ownerId);
      // `entries` Is not array or container-level corruption (contract DICTIONARY_FILE_SCHEMA): safeParse is
      // The readLocalContainer has been determined to be corrupt, so it is not discarded directly; it runs in an empty state after being isolated by the writer. The empty state only occupies the deduplication key.
      // Do not write back to disk immediately—only write the actual changes to disk next time. Never use an empty dictionary to overwrite a file that has just been damaged.
      const dictionaryRead = readLocalContainer(store.dictionary, 'object', DICTIONARY_FILE_SCHEMA);
      let dictionary: DictionaryFile = EMPTY_DICTIONARY_FILE;
      if (dictionaryRead.kind === 'ok') dictionary = dictionaryRead.value;
      else if (dictionaryRead.kind === 'corrupt') await quarantine(LOCAL_FILE.dictionary, ownerId);
      // Keyboard Learning Log: Idempotent Merged into Dictionary (storage dictionary.keyboard.jsonl): Only merged once per line.
      // The merged result, along with the consumption records, is stored and synchronized by the host app.
      const diskConsumed = readDictionaryLogConsumed(dictionary);
      const diskDictionary = {
        dictionary: dictionary.entries,
        dictionaryRevision: dictionary.revision,
        dictionaryLogConsumed: diskConsumed,
      };
      const learned = applyDictionaryLog(
        dictionary.entries,
        store.dictionaryKeyboard,
        diskConsumed,
      );
      dictionary = {
        ...dictionary,
        entries: learned.changed ? learned.rows : dictionary.entries,
        [DICTIONARY_LOG_CONSUMED_FIELD]: learned.consumed,
      };
      const {
        revision: _revision,
        entries: _entries,
        [DICTIONARY_LOG_CONSUMED_FIELD]: _consumed,
        ...dictionaryExtras
      } = dictionaryRead.kind === 'ok' ? dictionaryRead.value : EMPTY_DICTIONARY_FILE;
      dictionaryFileExtras.current = dictionaryExtras;
      // Projection filtering based on true reading retention period; if not readable (including `preferences` missing), no filtering (`forever`):
      // This determines what is visible. It's better to show more than just a 30-day retention period—
      // If the compressed path cannot be read, then do nothing.
      const retention = account?.preferences?.historyRetention ?? 'forever';
      const history = loadHistory(ownerId, store, retention);
      patchQueue.current.load(ownerId, readPendingPatch(account));
      lastWritten.current.account = account ? `${ownerId}:${JSON.stringify(account)}` : '';
      // Read whatever you read as if you have already written it: when new words appear in the log merge, record them as they are on the disk. The first round of merging should save the merged results and consumption records to the disk.
      // Only changes in consumption records (where all lines have been absorbed) are not written to disk separately—those lines are still considered absorbed even when reread.
      // Also, read the wrong file and use a blank dictionary to preemptively write it down.
      lastWritten.current.dictionary = `${ownerId}:${dictionaryFileJson(
        learned.changed
          ? diskDictionary
          : {
              dictionary: dictionary.entries,
              dictionaryRevision: dictionary.revision,
              dictionaryLogConsumed: learned.consumed,
            },
        dictionaryExtras,
      )}`;
      return { account, dictionary, history };
    },
    [loadHistory, quarantine],
  );

  const retryLocalCleanup = useCallback(async () => {
    await enqueueWrite('account-deletions', async () => {
      for (const ownerId of confirmedLocalDeletions.current) {
        if (ownerId === stateRef.current.ownerId) continue;
        await mobileRuntime.markAccountPendingDeletion(ownerId).catch(() => {
          devlog('warn', 'account.remove.mark_failed', {});
        });
      }
      setLocalCleanupStatus(
        await reclaimPendingAccountDeletions(
          mobileRuntime,
          () => stateRef.current.ownerId,
          confirmedLocalDeletions.current,
        ),
      );
    });
  }, [enqueueWrite]);

  /** Start reading disks: all files are read in at once; if the container is damaged, it is treated as the writer's identity. */
  const loadFromDisk = useCallback(async () => {
    const store = await mobileRuntime.readStore(null);
    const authRead = readLocalContainer(store.auth, 'object', AUTH_FILE_SCHEMA);
    let auth: AuthFile | null = null;
    if (authRead.kind === 'ok' && store.confirmedDeletion) {
      // Interrupted after registration but before exit. Disabling this credential, and the subsequent deletion will still be reviewed by the native layer according to the owner.
      confirmedLocalDeletions.current.add(authRead.value.userId);
    } else if (authRead.kind === 'ok') auth = authRead.value;
    else if (authRead.kind === 'corrupt') {
      // Secrets files are not isolated: If they cannot be read, they are simply deleted. Isolating copies only results in keeping one version of the token in plain text.
      devlog('error', 'store.auth.corrupt', {});
      await mobileRuntime.writeAuth(null).catch(() => undefined);
    }
    const deviceRead = readLocalContainer(store.device, 'object', MOBILE_DEVICE_FILE_SCHEMA);
    if (deviceRead.kind === 'corrupt') await quarantine(LOCAL_FILE.device, null);
    const { device: parsedDevice, rejectedKeyboardIds } = parseDeviceFile(
      deviceRead.kind === 'ok' ? deviceRead.value : DEFAULT_MOBILE_DEVICE_FILE,
    );
    if (rejectedKeyboardIds.length > 0) {
      // manage: Ignore elements with unknown IDs and record them. Do not clear the entire table, and do not revert to the default table.
      devlog('warn', 'keyboards.rows.rejected', { ids: rejectedKeyboardIds });
    }
    const device = reconcileKeyboardsWithCatalog(parsedDevice);
    const keyboard = readKeyboardFile(store.keyboard);
    // Read whatever you read as if you have already written it; only directory reconciliation and bad line cleaning will ensure that the device slicing is properly loaded in the first round.
    lastWritten.current.device = deviceRead.kind === 'ok' ? deviceFileJson(parsedDevice) : '';
    lastWritten.current.auth = auth ? JSON.stringify(auth) : '';
    const ownerId = auth?.userId ?? null;
    const slices = ownerId ? await loadAccountSlices(store, ownerId) : null;
    loadedOwner.current = ownerId;
    accountLoaded.current = ownerId !== null;
    const next: MobileState = {
      device,
      auth,
      keyboard,
      ownerId,
      account: slices?.account ?? null,
      // The start of this round of preferences can only come from account.json: the file cannot be read (missing or damaged), or the file contains
      // `preferences` The missing information (only identity is recorded in the login file, no server confirmation has been received) has not been processed.
      preferencesKnown: slices?.account?.preferences != null,
      history: slices?.history ?? [],
      dictionary: slices?.dictionary.entries ?? [],
      dictionaryRevision: slices?.dictionary.revision ?? 0,
      dictionaryLogConsumed: readDictionaryLogConsumed(slices?.dictionary),
    };
    dispatch({ type: 'replace', state: next });
    void retryLocalCleanup();
  }, [dispatch, loadAccountSlices, quarantine, retryLocalCleanup]);

  /** Return to the foreground and only reread the files written by his process: keyboard status and keyboard history logs; the files written by oneself are based on memory. */
  const refreshFromDisk = useCallback(async () => {
    const ownerId = stateRef.current.ownerId;
    const guard = ownerEpoch.current.guard();
    const store = await mobileRuntime.readStore(ownerId);
    if (!guard.valid()) return;
    dispatch({ type: 'keyboard-file', keyboard: readKeyboardFile(store.keyboard) });
    if (!ownerId || !accountLoaded.current || loadedOwner.current !== ownerId) return;
    dispatch({ type: 'dictionary-apply-log', ownerId, log: store.dictionaryKeyboard });
    refreshHistory(ownerId, store);
  }, [dispatch, refreshHistory]);

  useEffect(() => {
    void (async () => {
      // Resolve the offline boundary before loading any persisted fixture token.
      const info =
        Platform.OS === 'ios' ? await mobileRuntime.getPlatformInfo().catch(() => null) : null;
      offlineQaFixture.current = info?.offlineQaFixture === true;
      if (offlineQaFixture.current) storePurchases.setOwner(null);
      await loadFromDisk();
      if (Platform.OS === 'ios') {
        ticketLifecycleQa.current = offlineQaFixture.current
          ? createTicketLifecycleQaProbe(info?.ticketLifecycleQaUrl)
          : null;
        const onboardingStep = info?.offlineQaOnboardingStep;
        if (
          offlineQaFixture.current &&
          typeof onboardingStep === 'number' &&
          Number.isInteger(onboardingStep) &&
          onboardingStep >= 0 &&
          onboardingStep < ONBOARDING_STEP_COUNT
        ) {
          // Simulator fixture must remain deterministic after uninstall; never
          // depend on a real account or a login left behind by an earlier run.
          const fixtureState: MobileState = {
            ...stateRef.current,
            auth: {
              session: {
                accessToken: 'offline-qa-access-token-0000000000000000',
                expiresAt: '2099-01-01T00:00:00.000Z',
              },
              userId: 'offline-qa-user',
            },
            ownerId: 'offline-qa-user',
            account: {
              user: {
                id: 'offline-qa-user',
                email: 'qa@pressay.invalid',
                createdAt: '2026-01-01T00:00:00.000Z',
              },
              preferences: {
                ...DEFAULT_MY_PREFERENCES,
                displayName: 'Pressay QA',
                speechProvider: 'soniox',
                onboardingCompleted: false,
              },
            },
            // This preference is hardcoded in the fixture, not a placeholder default value.
            preferencesKnown: true,
            // Step 0 stops on the consent page; all subsequent steps are considered approved, leading directly to the next step.
            device: {
              ...stateRef.current.device,
              onboardingStep,
              onboardingOwnerId: 'offline-qa-user',
              ...(onboardingStep > 0
                ? recordConsent(stateRef.current.device, 'offline-qa-user')
                : {}),
            },
          };
          loadedOwner.current = 'offline-qa-user';
          accountLoaded.current = true;
          dispatch({ type: 'replace', state: fixtureState });
        }
      }
      setReady(true);
    })();
  }, [dispatch, loadFromDisk]);

  // MARK: Write to disk in slices (a change in one slice does not trigger comparison and writing of other slices)

  useEffect(() => {
    if (!ready) return;
    const device = state.device;
    const timer = setTimeout(() => {
      const json = deviceFileJson(device);
      void enqueueWrite(LOCAL_FILE.device, async () => {
        if (json === lastWritten.current.device) return;
        await mobileRuntime.writeDevice(json);
        lastWritten.current.device = json;
      });
    }, DEVICE_WRITE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [enqueueWrite, ready, state.device]);

  // Login with a default typing keyboard (including session-based cold start): No need to complete the boot process, nor to enable full access to type.
  useEffect(() => {
    if (!ready || !state.ownerId) return;
    dispatch({ type: 'login-default-keyboards', systemLocale: systemLocaleTag() });
  }, [dispatch, ready, state.ownerId]);

  // Compare only committed bytes, inside the queue. A failed login or logout is retried on activation.
  const persistAuth = useCallback(() => {
    if (!ready || offlineQaFixture.current) return;
    const auth = stateRef.current.auth;
    const json = auth ? JSON.stringify(auth) : null;
    const guard = ownerEpoch.current.guard();
    void enqueueWrite(LOCAL_FILE.auth, async () => {
      if (!guard.valid() || (json ?? '') === lastWritten.current.auth) return;
      try {
        await mobileRuntime.writeAuth(json);
        lastWritten.current.auth = json ?? '';
      } catch (error) {
        lastWritten.current.auth = null;
        throw error;
      }
    });
  }, [enqueueWrite, ready]);

  useEffect(() => {
    persistAuth();
  }, [persistAuth, state.auth]);

  /** Reply received before directory loading is completed: Record it and fill in the details immediately after loading (preferences should be read from account.json via keyboard). */
  const accountWriteDeferred = useRef<string | null>(null);
  const writeAccountCache = useCallback(
    (ownerId: string, file: AccountFile) => {
      if (offlineQaFixture.current) return;
      if (loadedOwner.current !== ownerId || !accountLoaded.current) {
        accountWriteDeferred.current = ownerId;
        return;
      }
      // Login and create account only with identity: Preferences are not known from the server (preferencesKnown is false)
      // Do not write the `preferences` field—missing indicates "no receipt available". Replace the default values in memory with the actual values on disk.
      // The retention period will be used as a basis for such deletion actions. Local modifications are handled by `pendingPatch`.
      let payload = file;
      if (!stateRef.current.preferencesKnown) {
        const { preferences: _placeholder, ...identity } = file;
        payload = identity;
      }
      const json = JSON.stringify(withPendingPatch(payload, patchQueue.current.peek(ownerId)));
      const key = `${ownerId}:${json}`;
      if (key === lastWritten.current.account) return;
      enqueueDedupedWrite('account', LOCAL_FILE.account, key, () =>
        mobileRuntime.writeAccount(ownerId, json),
      );
    },
    [enqueueDedupedWrite],
  );

  const persistDictionary = useCallback(
    (snapshot: MobileState) => {
      const ownerId = snapshot.ownerId;
      // Do not write account-level files before the account directory is fully loaded: The projection is cleared when switching accounts (including logging out and relogging in).
      // This operation is equivalent to overwriting the dictionary on the disk with an empty copy.
      if (
        !ownerId ||
        offlineQaFixture.current ||
        loadedOwner.current !== ownerId ||
        !accountLoaded.current
      )
        return;
      const file = dictionaryFileJson(snapshot, dictionaryFileExtras.current);
      const key = `${ownerId}:${file}`;
      if (key === lastWritten.current.dictionary) return;
      // Extended read-only derivative: Injection vocabulary is done well here (`{vocabulary}`, VOCABULARY_FILE_SCHEMA).
      const vocabulary = JSON.stringify({
        vocabulary: selectVocabularyInjection(snapshot.dictionary),
      });
      enqueueDedupedWrite('dictionary', LOCAL_FILE.dictionary, key, () =>
        mobileRuntime.writeDictionary(ownerId, file, vocabulary),
      );
    },
    [enqueueDedupedWrite],
  );

  useEffect(() => {
    if (!ready || dictionaryWriteHold.current) return;
    // Write changes only when they occur; changes during the run should be written once by finishVoiceRun.
    persistDictionary(stateRef.current);
  }, [
    persistDictionary,
    ready,
    state.dictionary,
    state.dictionaryRevision,
    state.dictionaryLogConsumed,
    state.ownerId,
  ]);

  // MARK: Account directory loading (reads from the owner's directory when switching accounts; no action taken for re-logging into the same account)

  useEffect(() => {
    if (!ready || offlineQaFixture.current) return;
    if (ownerId === null) {
      loadedOwner.current = null;
      accountLoaded.current = false;
      // The loading in-progress confirmation mark is invalidated with the binding: Keep it, log out, and then re-log in with the same account.
      // Obsolete markers may be misinterpreted as "return receipt received", and the login placeholder will overwrite the account.json file.
      accountWriteDeferred.current = null;
      lastSyncedDictionary.current = '';
      dictionaryFileExtras.current = {};
      resetHistory();
      patchQueue.current.reset();
      return;
    }
    if (loadedOwner.current === ownerId) return;
    loadedOwner.current = ownerId;
    accountLoaded.current = false;
    accountWriteDeferred.current = null;
    lastSyncedDictionary.current = '';
    // stricter cancellation than ownerId: logging out and relogging in to the same account will re-enter this step. The old version's in-transit loading
    // Do not re-implement accountLoaded, nor distribute outdated slices into projections.
    const guard = ownerEpoch.current.guard();
    void persistQueue.current
      .then(() => mobileRuntime.readStore(ownerId))
      .then(async (store) => {
        if (!guard.valid()) return;
        const slices = await loadAccountSlices(store, ownerId);
        if (!guard.valid()) return;
        accountLoaded.current = true;
        // Receipt obtained during loading: The memory is newer than the disk cache, and the cache does not overwrite it; instead, it is filled in accordingly.
        const receiptArrived = accountWriteDeferred.current === ownerId;
        dispatch({
          type: 'account-loaded',
          ownerId,
          account: receiptArrived ? null : slices.account,
          history: slices.history,
          dictionary: slices.dictionary,
        });
        if (receiptArrived) {
          accountWriteDeferred.current = null;
          const account = stateRef.current.account;
          if (account) writeAccountCache(ownerId, account);
        }
      })
      .catch((error) => {
        devlog('error', 'store.account.load_failed', { message: errorMessage(error) });
      });
  }, [dispatch, loadAccountSlices, ownerId, ready, resetHistory, writeAccountCache]);

  useEffect(() => {
    reconcileHistoryRetention();
  }, [reconcileHistoryRetention]);

  // MARK: Session

  // The authenticity of the conversation can only be determined by the server. The host app determines the expiration time according to the contract every time it starts and returns to the foreground. Only when the expiration time is reached will the action be triggered.
  // Renewal request and write back to auth.json: Renewal is only done by the host app, with the latest expiration time read from the keyboard; server explicitly returns 401.
  // Then clear the local login illusion. The network failure remains unchanged, and no false logouts will occur.

  /** The only local exit for session expiration: clear statistics, clear login state, void owner-level cache. */
  const expireSessionLocally = useCallback(() => {
    statsRef.current = null;
    setStats(null);
    setStatsSettled(false);
    dispatch({ type: 'session-expired' });
    clearOwnerScopedRuntime();
  }, [clearOwnerScopedRuntime, dispatch]);

  const finishConfirmedDeletion = useCallback(
    async (auth: AuthFile) => {
      const current = stateRef.current.auth;
      const clearsCurrentAccount = current?.userId === auth.userId;
      if (clearsCurrentAccount && current.session.accessToken !== auth.session.accessToken) return;
      if (clearsCurrentAccount) {
        statsRef.current = null;
        setStats(null);
        setStatsSettled(false);
        dispatch({ type: 'signed-out' });
        clearOwnerScopedRuntime();
      }
      if (offlineQaFixture.current) return;
      const signedOut = clearsCurrentAccount ? ownerEpoch.current.guard() : null;
      await enqueueWrite('account-deletions', async () => {
        confirmedLocalDeletions.current.add(auth.userId);
        // Register first, and the credentials or directory cleanup can be restored from the disk after the interruption.
        await mobileRuntime.markAccountPendingDeletion(auth.userId).catch(() => {
          devlog('warn', 'account.remove.mark_failed', {});
        });
        if (signedOut?.valid()) {
          try {
            await mobileRuntime.writeAuth(null);
            lastWritten.current.auth = '';
          } catch {
            lastWritten.current.auth = null;
            devlog('warn', 'account.remove.clear_auth_failed', {});
          }
        }
        if (signedOut?.valid()) {
          await mobileRuntime.clearTransient().catch(() => {
            devlog('warn', 'account.remove.clear_transient_failed', {});
          });
        }
        setLocalCleanupStatus(
          await reclaimPendingAccountDeletions(
            mobileRuntime,
            () => stateRef.current.ownerId,
            confirmedLocalDeletions.current,
          ),
        );
      });
    },
    [clearOwnerScopedRuntime, dispatch, enqueueWrite],
  );

  /** The server is responsible for sliding windows and expiration determination; a clear session is initiated upon reauth, and login status is retained in case of network errors. */
  const adjudicateSessionError = useCallback(
    (error: unknown, accessToken?: string): boolean => {
      if (!isSessionExpiredError(error)) return false;
      if (accessToken !== undefined && stateRef.current.auth?.session.accessToken !== accessToken)
        return false;
      const auth = stateRef.current.auth;
      if (error instanceof AccountDeletedError && auth) void finishConfirmedDeletion(auth);
      else expireSessionLocally();
      return true;
    },
    [expireSessionLocally, finishConfirmedDeletion],
  );

  useEffect(() => onSessionRejected(adjudicateSessionError), [adjudicateSessionError]);

  // MARK: Account Preferences (Local Preemption → PATCH → Reply Cover; Failure recorded for resending patch)

  /** Issuing a pending patch and returning the result to memory and cache; an error was thrown when the server refused (rolled back locally according to the receipt). */
  const flushPendingPatch = useCallback(async (): Promise<void> => {
    const owner = stateRef.current.ownerId;
    if (!owner || !stateRef.current.auth || offlineQaFixture.current) return;
    // Temporary storage of capture level at the moment: flush. Invalidation of return receipt when logging out/relogging—only compared to the bare ownerId.
    // Unable to prevent re-login with the same account, the old receipt will be updated with the preferences just loaded from the disk.
    const guard = ownerEpoch.current.guard();
    const outcome = await patchQueue.current.flush(owner);
    const latest = stateRef.current;
    if (outcome.status === 'idle' || !guard.valid() || !latest.account) return;
    if (outcome.status === 'sent') {
      // Fields that have been changed during transit will still be based on the local values until they are updated with their own PATCH requests.
      const preferences = { ...outcome.preferences, ...outcome.stillPending };
      dispatch({ type: 'preferences-received', ownerId: owner, preferences });
      writeAccountCache(owner, { ...latest.account, preferences });
      return;
    }
    if (outcome.disposition === 'retry') {
      // Network or session issue: Keep the patch for the next startup / re-send to the foreground; update the pendingPatch in the cache together.
      // (Leave it unchanged if it doesn't change; scenarios where the last write failed are rolled back by enqueueDedupedWrite to handle the deduplication key.)
      writeAccountCache(owner, latest.account);
      adjudicateSessionError(outcome.error);
    } else {
      // Server explicitly refused (unactivated provider, etc.): These fields will not be resent and will be rolled back according to the server's response.
      devlog('warn', 'preferences.patch.rejected', {
        fields: Object.keys(outcome.sent),
        action: clientActionOf(outcome.error) ?? 'unknown',
      });
      void refreshStatsRef.current();
    }
    throw outcome.error;
  }, [adjudicateSessionError, dispatch, writeAccountCache]);

  const updatePreferences = useCallback(
    async (patch: Partial<MyPreferences>) => {
      const current = stateRef.current;
      const owner = current.ownerId;
      if (!owner || !current.account) throw new Error('请先登录');
      // Local changes take effect and are written to the cache (preferences read from account.json via keyboard), then PATCH.
      dispatch({ type: 'preferences-patch', ownerId: owner, patch });
      patchQueue.current.apply(owner, patch);
      const account = stateRef.current.account;
      if (account) writeAccountCache(owner, account);
      await flushPendingPatch();
    },
    [dispatch, flushPendingPatch, writeAccountCache],
  );

  const setDisplayLocale = useCallback(
    async (locale: DisplayLocale | null) => {
      dispatch({ type: 'set-locale-override', locale });
      // The following system only clears the local coverage, does not write to the account. The account language serves as a fallback layer for other devices (the localization rules).
      if (locale !== null && stateRef.current.ownerId)
        await updatePreferences({ locale }).catch(() => undefined);
    },
    [dispatch, updatePreferences],
  );

  const refreshStats = useCallback(async (): Promise<GetMeResponse | null> => {
    const auth = stateRef.current.auth;
    const owner = stateRef.current.ownerId;
    if (!auth || !owner || offlineQaFixture.current) {
      const fixture =
        auth && owner && offlineQaFixture.current && stateRef.current.account
          ? offlineQaMe(stateRef.current.account)
          : null;
      statsRef.current = fixture;
      setStats(fixture);
      if (fixture) setStatsSettled(true);
      return fixture;
    }
    // Temporary storage of captured data at the moment: Recheck before storing in memory (stats, account projections and caching).
    // When logging out of the same account and logging in again, the in-progress receipts are invalidated—only a bare ownerId cannot prevent this situation.
    const guard = ownerEpoch.current.guard();
    const receiptRevision = patchQueue.current.receiptRevision;
    try {
      const me = await getMe(auth.session.accessToken);
      if (!guard.valid()) return null;
      const pending = patchQueue.current.peek(owner);
      const preferences =
        receiptRevision === patchQueue.current.receiptRevision
          ? me.preferences
          : (stateRef.current.account?.preferences ?? me.preferences);
      const response = { ...me, preferences: { ...preferences, ...pending } };
      statsRef.current = response;
      setStats(response);
      setStatsSettled(true);
      const account: AccountFile = {
        ...stateRef.current.account,
        user: response.user,
        ...(response.encryptionPublicKey
          ? { encryptionPublicKey: response.encryptionPublicKey }
          : {}),
        preferences: response.preferences,
      };
      dispatch({ type: 'account-received', ownerId: owner, account });
      writeAccountCache(owner, account);
      if (Object.keys(pending).length > 0) void flushPendingPatch().catch(() => undefined);
      return response;
    } catch (error) {
      // The homepage statistics is an enhanced information. Users who are already logged in should not be kicked even if the network connection is lost.
      // The failure of late old sessions does not clear the status of newly logged-in users.
      if (!guard.valid()) return null;
      setStatsSettled(true);
      const sessionExpired = adjudicateSessionError(error);
      // The pending patch does not assume a successful GET /v1/me response: Both requests are independent of each other.
      // /me fails, but it can still be reattempted—otherwise, the preferences modified offline will only be available on the server after a successful /me attempt.
      // Except for session expiration: Resend after relogging in.
      if (!sessionExpired) void flushPendingPatch().catch(() => undefined);
      return null;
    }
  }, [adjudicateSessionError, dispatch, flushPendingPatch, writeAccountCache]);
  refreshStatsRef.current = refreshStats;

  const { finishVoiceRun, syncDictionary } = useDictionarySync({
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
  });

  // MARK: Voice run

  const loadWarmVoiceTicket = useCallback(async (avoidProvider?: SpeechProvider) => {
    if (ticketLifecycleQa.current) return ticketLifecycleQa.current.loadTicket();
    if (offlineQaFixture.current) throw new Error('offline_qa_network_blocked');
    const { auth, device, ownerId } = stateRef.current;
    if (!auth || !consentGiven(device, ownerId)) throw new Error('voice_consent_required');
    return apiCreateVoiceRun(
      auth.session.accessToken,
      avoidProvider,
      true,
      undefined,
      false,
      false,
      selectPreferences(stateRef.current).speechProvider,
    );
  }, []);

  const speechProvider = selectPreferences(state).speechProvider;
  const quotaBackupEnabled = stats ? Boolean(stats.speechFileCapabilities?.enabled) : undefined;
  const lastPreparation = useRef<{ key: string; until: number } | null>(null);
  const prepareServerSlot = useCallback(() => {
    const current = stateRef.current;
    const account = statsRef.current;
    if (
      !ready ||
      !current.auth ||
      !current.ownerId ||
      !consentGiven(current.device, current.ownerId) ||
      offlineQaFixture.current ||
      ticketLifecycleQa.current ||
      liveVoiceRuns.current.size ||
      !account?.speechFileCapabilities?.enabled ||
      account.quota?.noticeLevel === 'exhausted'
    )
      return;
    const preference = selectPreferences(current).speechProvider;
    const key = `${current.auth.session.accessToken}:${preference}`;
    const now = Date.now();
    if (lastPreparation.current?.key === key && now < lastPreparation.current.until) return;
    lastPreparation.current = { key, until: now + SPEECH_TICKET.accountWarmMs };
    void prepareVoiceGrant(current.auth.session.accessToken, preference).catch(() => undefined);
  }, [ready]);
  const syncWarmVoiceSlot = useCallback(() => {
    if (AppState.currentState === 'active') prepareServerSlot();
    const current = stateRef.current;
    if (
      !ready ||
      !current.auth ||
      !current.ownerId ||
      (!ticketLifecycleQa.current &&
        (!consentGiven(current.device, current.ownerId) ||
          quotaBackupEnabled !== false ||
          offlineQaFixture.current))
    ) {
      voiceTicketWarmSlot.clear();
      return;
    }
    void voiceTicketWarmSlot
      .configure(
        `${current.auth.session.accessToken}:${selectPreferences(current).speechProvider}`,
        loadWarmVoiceTicket,
        AppState.currentState === 'active',
      )
      .then(() => ticketLifecycleQa.current?.recordWarmSync());
  }, [quotaBackupEnabled, loadWarmVoiceTicket, prepareServerSlot, ready]);

  const voiceConsentGiven = consentGiven(state.device, state.ownerId);
  useEffect(() => {
    syncWarmVoiceSlot();
  }, [
    syncWarmVoiceSlot,
    state.ownerId,
    state.auth?.session.accessToken,
    speechProvider,
    voiceConsentGiven,
  ]);

  useEffect(() => () => voiceTicketWarmSlot.clear(), []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      ticketLifecycleQa.current?.recordState(next);
      if (next !== 'active') {
        voiceTicketWarmSlot.pause();
        return;
      }
      // Back to the foreground for rereading: The historical lines added by the keyboard in the background only appear now; unconfirmed preference patches are re-sent at this opportunity.
      // The ordinary authentication request has been automatically renewed, and the session invalidation is ruled by the server as 401.
      if (lastWritten.current.auth === null) persistAuth();
      void persistQueue.current
        .then(refreshFromDisk)
        .then(() => {
          syncWarmVoiceSlot();
        })
        .then(() =>
          Promise.all([
            refreshStats(),
            syncDictionary(),
            flushPendingPatch().catch(() => undefined),
          ]),
        );
    });
    return () => subscription.remove();
  }, [
    flushPendingPatch,
    persistAuth,
    refreshFromDisk,
    refreshStats,
    syncDictionary,
    syncWarmVoiceSlot,
  ]);

  // iOS Standby Recording has no lease or recovery ceremony: The native layer is active every time it calls didBecomeActive.
  // Silent reconstruction of standby session (armStandbySession), no JS participation and no duplicate triggering.

  useEffect(() => {
    if (ready && state.auth) void refreshStats();
  }, [ready, refreshStats, state.auth?.session.accessToken]);

  usePurchaseReconciliation({
    accessToken: state.auth?.session.accessToken,
    adjudicateSessionError,
    offlineQaFixture,
    ownerEpoch,
    ready,
    refreshStats,
  });

  /**
   * The temporary storage start point for the voice 'run' is when 'run' is created: at the moment of creation, the capture of the 'owner' level is called.
   * After reaching the final state, use the returned closure to pass through the three conditions; if false, discard the entire process—no history is recorded, no statistics are collected.
   * Do not finishVoiceRun in the account surface. The generation is not considered a guard after the final state is reached.
   */
  const captureRunOwnerStage = useCallback((): (() => boolean) => {
    const guard = ownerEpoch.current.guard();
    return () =>
      canLandAccountAsync({
        guard,
        loadedOwner: loadedOwner.current,
        accountLoaded: accountLoaded.current,
      });
  }, []);

  const createVoiceRun = useCallback<AppContextValue['createVoiceRun']>(
    (onSnapshot, mode = 'dictation', context, recordingId) => {
      const current = stateRef.current;
      if (!current.auth) throw new Error('请先登录');
      if (!consentGiven(current.device, current.ownerId)) throw new Error('voice_consent_required');
      const guard = ownerEpoch.current.guard();
      const allowTransient = statsRef.current?.speechFileCapabilities?.enabled !== false;
      const recording = !offlineQaFixture.current
        ? new RecordingSession(
            {
              token: current.auth.session.accessToken,
              current: () => guard.valid(),
              hints: selectPreferences(current).spokenLanguages,
            },
            mode,
            recordingId,
            allowTransient,
          )
        : undefined;
      let lastPhase: VoiceRunSnapshot['phase'] = 'idle';
      const run = new VoiceRun({
        recording,
        inPlaceRetry: Platform.OS === 'ios' && Boolean(recordingId),
        fileRecoveryEnabled: statsRef.current?.speechFileCapabilities?.enabled === true,
        offlineQaFixture: offlineQaFixture.current,
        mode,
        ...(context ? { context, encryptionPublicKey: current.account?.encryptionPublicKey } : {}),
        auth: { session: current.auth.session },
        preferredProviderId: selectPreferences(current).speechProvider,
        cooldownOwner: current.ownerId,
        // Pass the saved value; VoiceRun parses the product default when creating an recognition task, without writing back to the account.
        spokenLanguages: selectPreferences(current).spokenLanguages,
        displayLocale: selectDisplayLocale(current),
        vocabulary: selectVocabularyInjection(current.dictionary),
        onSnapshot: (snapshot) => {
          if (Platform.OS === 'ios' && lastPhase === 'idle' && snapshot.phase !== 'idle')
            void mobilePolicy.check('auto');
          lastPhase = snapshot.phase;
          onSnapshot(snapshot);
        },
      });
      // Registered in-transit run: When the binding is released, clearOwnerScopedRuntime is unified and canceled; the final state (including failures and cancellations) is automatically removed from the table.
      liveVoiceRuns.current.add(run);
      void run.result.then(
        (result) => {
          liveVoiceRuns.current.delete(run);
          if (result.outcome === 'succeeded' && guard.valid() && run.recordingId)
            recordingByRun.current.set(result.runId, run.recordingId);
        },
        () => liveVoiceRuns.current.delete(run),
      );
      return run;
    },
    [],
  );

  const onKeyboardRunSucceeded = useCallback<AppContextValue['onKeyboardRunSucceeded']>(
    (listener) => {
      keyboardRunListeners.current.add(listener);
      return () => {
        keyboardRunListeners.current.delete(listener);
      };
    },
    [],
  );
  const announceKeyboardRun = useCallback((mode: KeyboardPracticeMode) => {
    for (const listener of [...keyboardRunListeners.current]) listener(mode);
  }, []);

  const rewriteSelection = useCallback<AppContextValue['rewriteSelection']>(
    async (selection, spokenInstruction, requestId, signal, context) => {
      // Writing semantics: The material can be empty—no selection is generated as required, or the material is modified based on a selection or written again using it; the instructions cannot be empty.
      const instruction = spokenInstruction.trim();
      // The empty instruction cannot be executed; the truncated beginning of the super-long instruction will discard the ending corrections and supplements, resulting in a clear failure. No speculation is allowed for execution.
      if (instruction.length === 0 || instruction.length > COMMAND_INSTRUCTION_MAX_LENGTH) {
        throw new ApiError(
          'command instruction unclear',
          0,
          API_ERROR_CODES.commandInstructionUnclear,
        );
      }
      const current = stateRef.current;
      const accessToken = current.auth?.session.accessToken;
      if (!accessToken) throw new Error('请先打开 Pressay 登录');
      if (!consentGiven(current.device, current.ownerId)) throw new Error('voice_consent_required');
      const result = await executeCommand(
        accessToken,
        {
          requestId,
          text: selection,
          ...(context ? { context } : {}),
          semantics: 'writing',
          displayLocale: selectDisplayLocale(current),
          instruction,
          vocabulary: selectVocabularyInjection(stateRef.current.dictionary),
        },
        signal,
      );
      if (!result.delivery || (!selection && result.delivery === 'replace')) {
        throw new ApiError(
          'incompatible writing delivery',
          503,
          API_ERROR_CODES.upstreamUnavailable,
        );
      }
      return { ...result, delivery: result.delivery };
    },
    [],
  );

  const handleKeyboardVoiceRequest = useCallback(
    async (event: KeyboardVoiceEvent) => {
      if (event.action === 'retry') {
        const active = activeKeyboardRun.current;
        if (active?.requestId === event.requestId && stateRef.current.ownerId === event.ownerId)
          await active.run.retryFile();
        return;
      }
      if (event.action === 'commit') {
        const current = stateRef.current;
        if (event.ownerId !== current.ownerId || !consentGiven(current.device, current.ownerId))
          return;
        // The software development notes are translated as follows: The account list was frozen at `T_confirm` by the keyboard (as per gestures "Mode"): Only shape verification is performed here; no veto is applied based on the current list.
        // The keyboard has been translated and recorded. If the host app runs orally, both sides will speak separately.
        const outputLanguage =
          TRANSLATION_LANGUAGE_SCHEMA.safeParse(event.outputLanguage).data ?? null;
        if (typeof event.selection === 'string' && event.selection.length > 0) {
          keyboardRunRewriteMaterials.current.set(event.requestId, event.selection);
        }
        if (outputLanguage) {
          keyboardRunOutputLanguages.current.set(event.requestId, outputLanguage);
          // Confirming means the account was last selected and synchronized to the cloud. The list has been updated and no longer contains it (another device has just been removed), so no action is needed.
          // Otherwise, the server will reject with error code 409. The failure will remain in the pending patch and will not affect this run.
          const preferences = selectPreferences(stateRef.current);
          if (
            preferences.translationLanguages.includes(outputLanguage) &&
            preferences.lastTranslationLanguage !== outputLanguage
          ) {
            void updatePreferences({ lastTranslationLanguage: outputLanguage }).catch(
              () => undefined,
            );
          }
        }
        if (activeKeyboardRun.current?.requestId === event.requestId) {
          await activeKeyboardRun.current.run.confirm(
            event.confirmedAtTicks ?? null,
            outputLanguage,
          );
        } else {
          pendingKeyboardConfirmations.current.set(event.requestId, {
            confirmedAtTicks: event.confirmedAtTicks ?? null,
            outputLanguage,
          });
        }
        return;
      }
      if (event.action === 'stop') {
        const current = stateRef.current;
        if (event.ownerId !== current.ownerId || !consentGiven(current.device, current.ownerId))
          return;
        setKeyboardVoiceSession((current) =>
          current?.requestId === event.requestId ? { ...current, phase: 'refining' } : current,
        );
        void mobileRuntime.updateKeyboardVoiceRequest(event.requestId, 'refining');
        // Confirmed to arrive, but still waiting to speak before falling on the run: Stopping directly now will be considered an unconfirmed candidate and canceled.
        // Leave the speaking process to be executed in the order of "confirmation → stop" (stop before the first PCM using the same stop process).
        if (
          activeKeyboardRun.current?.requestId === event.requestId &&
          !pendingKeyboardConfirmations.current.has(event.requestId)
        ) {
          await activeKeyboardRun.current.run.stop();
        } else {
          pendingKeyboardStops.current.add(event.requestId);
        }
        return;
      }
      if (event.action === 'cancel') {
        keyboardRunRewriteMaterials.current.delete(event.requestId);
        const active = activeKeyboardRun.current;
        if (active?.requestId === event.requestId) active.commandAbort?.abort();
        else cancelledBeforeKeyboardRun.current.add(event.requestId);
        setKeyboardVoiceSession((current) =>
          current?.requestId === event.requestId ? null : current,
        );
        void mobileRuntime.updateKeyboardVoiceRequest(event.requestId, 'idle');
        keyboardResultDeliveries.current.discard(event.requestId);
        clearKeyboardResultRetry(event.requestId);
        if (active?.requestId === event.requestId) {
          activeKeyboardRun.current = null;
          await active.run.cancel().catch(() => undefined);
        }
        // The keyboard cancel tombstone will cause the native completion to discard the text; system/Live Activity abort.
        // Then consume this empty final state, the key will immediately return to idle, without leaving a false "listening" status.
        await settleCancelledKeyboardRequest({
          requestId: event.requestId,
          updatePhase: (requestId, phase) =>
            mobileRuntime.updateKeyboardVoiceRequest(requestId, phase),
          complete: (requestId, text, terminalError) =>
            mobileRuntime.completeKeyboardVoiceRequest(requestId, text, terminalError),
        });
        return;
      }
      // The words learned from the keyboard must also be updated with the next run before merging into the host app: Read the keyboard learning log again before running.
      const requestOwnerGuard = ownerEpoch.current.guard();
      await refreshFromDisk();
      if (!requestOwnerGuard.valid()) return;
      const current = stateRef.current;
      if (
        !current.auth ||
        event.ownerId !== current.ownerId ||
        !consentGiven(current.device, current.ownerId)
      ) {
        pendingKeyboardConfirmations.current.delete(event.requestId);
        pendingKeyboardStops.current.delete(event.requestId);
        cancelledBeforeKeyboardRun.current.delete(event.requestId);
        await mobileRuntime.updateKeyboardVoiceRequest(event.requestId, 'failed');
        await mobileRuntime.completeKeyboardVoiceRequest(event.requestId, '', null);
        return;
      }
      const previousRun = activeKeyboardRun.current;
      if (previousRun) {
        previousRun.commandAbort?.abort();
        await previousRun.run.cancel().catch(() => undefined);
      }
      // Check before speaking: Cancel the runs that have already arrived during the waiting period and are being finalized. Canceled runs cannot be re-recorded.
      if (cancelledBeforeKeyboardRun.current.delete(event.requestId) || !requestOwnerGuard.valid())
        return;
      // Each run should obtain fresh data before processing; old statsRef data may come from another device before writing, or even from the previous cycle.
      // Only a snapshot of the first page can be drawn; it cannot prove that "this delivery has crossed the limit." If it fails, it does not claim to have crossed the limit.
      const runOwnerId = stateRef.current.ownerId;
      // Temporary storage starts with run creation, at the same time as runOwnerId: final state implementation and derived actions
      // (End of dictionary, synchronization) All are determined by this level; capturing the level only after reaching the final state does not count as guarding—run in progress
      // Log out and then log in with the same account again. The last captured generation is valid, and the text from that generation will be fed into the dictionary of the current account.
      const stageGuard = ownerEpoch.current.guard();
      const commandAbort = event.runMode === 'command' ? new AbortController() : undefined;
      const realtime = statsRef.current?.speechFileCapabilities?.enabled === true;
      const quotaBeforePromise = refreshStats().then((response) =>
        Boolean(response?.speechFileCapabilities?.enabled) === realtime
          ? (response?.quota ?? null)
          : null,
      );
      let voiceRun: VoiceRun | null = null;
      let rewriting = false;
      try {
        // The host is the host app itself (such as using the Pressay keyboard in the feedback input field): The keyboard can only appear in the foreground App.
        // So the host app is in the foreground without any jumps (unknown), also by itself. At this time, there is no page switching, and the current interface and input focus are retained as they were.
        const selfHosted =
          event.hostKind === 'self' ||
          (event.hostKind === 'unknown' && AppState.currentState === 'active');
        setKeyboardVoiceSession({
          requestId: event.requestId,
          phase: 'preparing',
          handoff: selfHosted ? 'returned' : 'pending',
          selfHosted,
        });
        const run = createVoiceRun(
          (snapshot) => {
            // A command run stays in processing until its writing request settles (completeKeyboardVoiceRequest).
            const phase = keyboardRunReportedPhase(event.runMode ?? 'dictation', snapshot.phase);
            setKeyboardVoiceSession((current) =>
              current?.requestId === event.requestId ? { ...current, phase } : current,
            );
            void mobileRuntime.updateKeyboardVoiceRequest(
              event.requestId,
              phase,
              snapshot.serverRunId ?? null,
            );
            if (snapshot.remainingMs !== undefined) {
              void mobileRuntime.updateKeyboardVoiceTiming(event.requestId, snapshot.remainingMs);
            }
            // v6 relay server complete draft snapshot and unprocessed Raw tail; keyboard color unified before final state.
            void mobileRuntime.updateKeyboardVoiceLive(event.requestId, {
              liveText: snapshot.liveText,
              partialText: snapshot.partialText,
              ...(snapshot.retryState
                ? {
                    retryState: snapshot.retryState,
                    transientAudio: selectStoredRetention(stateRef.current) === 'none',
                  }
                : {}),
              ...(snapshot.deliveryWait ? { deliveryWait: snapshot.deliveryWait } : {}),
              ...(snapshot.speechFallback ? { speechFallback: true } : {}),
              ...(snapshot.quotaBackup ? { quotaBackup: true } : {}),
            });
          },
          event.runMode ?? 'dictation',
          WIRE_CONTEXT_SCHEMA.safeParse(event.context).data,
          event.requestId,
        );
        voiceRun = run;
        activeKeyboardRun.current = { requestId: event.requestId, run, commandAbort };
        void mobileRuntime.updateKeyboardVoiceRequest(event.requestId, 'preparing');
        await run.prepare();
        if (pendingKeyboardConfirmations.current.has(event.requestId)) {
          const confirmation = pendingKeyboardConfirmations.current.get(event.requestId);
          pendingKeyboardConfirmations.current.delete(event.requestId);
          await run.confirm(
            confirmation?.confirmedAtTicks ?? null,
            confirmation?.outputLanguage ?? null,
          );
        }
        if (pendingKeyboardStops.current.delete(event.requestId)) await run.stop();
        const result = await run.result;
        if (commandAbort?.signal.aborted) return;
        // Frozen when the run settled; travels with the result so the keyboard's run-terminal event carries it.
        const asrDiagnostics = run.asrDiagnostics;
        if (result.outcome === 'no-speech') {
          await mobileRuntime.updateKeyboardVoiceRequest(event.requestId, 'idle');
          if (asrDiagnostics)
            await mobileRuntime.completeKeyboardVoiceRequest(event.requestId, '', null, {
              asrDiagnostics,
            });
          else await mobileRuntime.completeKeyboardVoiceRequest(event.requestId, '', null);
          setKeyboardVoiceSession((current) =>
            current?.requestId === event.requestId ? null : current,
          );
          return;
        }
        // Command mode: The command is a stable transcription of this run, without formal editing;
        // The material is the keyboard frozen in T_press, and the selected area is sent along with request.json (optional). The host app only produces results and delivers intentions.
        // Write-back determination keyboard. The instruction is not part of the main text: no entry into the host, no return receipt.
        // Submit the command details to the keyboard along with the result metadata and store them in this history.
        let deliveredText = result.refinedText;
        let deliveredWordCount = result.wordCount;
        let commandInstruction: string | null = null;
        let commandDelivery: 'replace' | 'insert' | null = null;
        if (event.runMode === 'command') {
          rewriting = true;
          commandInstruction = commandInstructionOf(result);
          // A rewrite range confirmed at `T_confirm` (commit) wins over the selection read at `T_press` (start).
          const range = keyboardRunRewriteMaterials.current.get(event.requestId);
          const material = range ?? event.selection ?? '';
          keyboardRunRewriteMaterials.current.delete(event.requestId);
          const rewritten = await rewriteSelection(
            material,
            commandInstruction,
            event.requestId,
            commandAbort?.signal,
            range === undefined ? event.writingContext : undefined,
          );
          if (commandAbort?.signal.aborted) return;
          rewriting = false;
          deliveredText = rewritten.text;
          deliveredWordCount = rewritten.wordCount;
          commandDelivery = rewritten.delivery;
        }
        const translatedTo =
          event.runMode === 'command'
            ? null
            : (keyboardRunOutputLanguages.current.get(event.requestId) ?? null);
        // Output and submission are two facts: before result.json fsync/rename is successful, the final draft remains in the retry queue within the process.
        // On failure, show a recoverable blocker and retry. Never overwrite the text with an empty failure result.
        // The stageGuard created by run captures the current moment: The retry queue will span logouts/relogins until it is replayed on the foreground.
        // The previous generation's main text shall not drive the current account's dictionary-note-usage and synchronization.
        keyboardResultDeliveries.current.stage({
          requestId: event.requestId,
          refinedText: deliveredText,
          persistExact: (refinedText) =>
            mobileRuntime.completeKeyboardVoiceRequest(event.requestId, refinedText, null, {
              durationMs: result.durationMs,
              detectedLanguage: result.detectedLanguage,
              wordCount: deliveredWordCount,
              ...(result.partialAsr
                ? {
                    truncation: translatedTo
                      ? ('check_translation' as const)
                      : result.rawRecovery
                        ? ('check_raw' as const)
                        : ('check_dictation' as const),
                  }
                : result.microphoneTruncated
                  ? { truncation: 'microphone_busy' as const }
                  : {}),
              ...(commandInstruction ? { instruction: commandInstruction } : {}),
              ...(commandDelivery ? { delivery: commandDelivery } : {}),
              ...(translatedTo ? { outputLanguage: translatedTo } : {}),
              ...(translatedTo && result.rawRecovery ? { quality: 'raw_recovery' as const } : {}),
              // The spoken text is transferred to the keyboard and written into the history line along with the result metadata; the command "run" stores the original recognition of the spoken command, not the model result.
              ...(result.transcript ? { transcript: result.transcript } : {}),
              ...(asrDiagnostics ? { asrDiagnostics } : {}),
            }),
          startPostDelivery: () => {
            // Start before/post `/me` enhancement after submission; even if the network is slow, keyboard input will not block the result reading.
            startKeyboardQuotaEnhancement({
              before: quotaBeforePromise,
              loadAfter: async () => {
                const response = await refreshStats();
                return Boolean(response?.speechFileCapabilities?.enabled) === realtime
                  ? (response?.quota ?? null)
                  : null;
              },
              realtime,
              ownerId: runOwnerId,
              acknowledgment: stateRef.current.device.quotaNoticeAcknowledgment,
              publish: async (quotaNotice) => {
                if (!runOwnerId || stateRef.current.ownerId !== runOwnerId) return;
                await mobileRuntime.presentKeyboardQuotaNotice({
                  action: 'present-quota-notice',
                  commandId: makeUuid(),
                  requestId: event.requestId,
                  ownerId: runOwnerId,
                  periodEndsAt: quotaNotice.periodEndsAt,
                  level: quotaNotice.level,
                  ...(quotaNotice.remaining !== undefined
                    ? { remaining: quotaNotice.remaining }
                    : {}),
                  createdAt: new Date().toISOString(),
                });
              },
            });
          },
          finishExact: async (refinedText) => {
            // Three-conditional gate not passed means skipping the entire process: The text has been delivered to the keyboard as is, and the dictionary ending does not cross generations.
            if (
              !canLandAccountAsync({
                guard: stageGuard,
                loadedOwner: loadedOwner.current,
                accountLoaded: accountLoaded.current,
              })
            )
              return;
            await finishVoiceRun(refinedText, event.requestId);
          },
          onBlocked: (error) => {
            devlog('error', 'keyboard.result.persist_retry', {
              requestId: event.requestId,
              message: errorMessage(error),
            });
            setKeyboardVoiceSession((current) =>
              current?.requestId === event.requestId ? { ...current, phase: 'failed' } : current,
            );
            // Failed phase is a recoverable blocker; no terminal result is written. Backend will continue exact retry next time when the frontend resumes operation.
            void mobileRuntime.updateKeyboardVoiceRequest(event.requestId, 'failed');
          },
          onCompleted: () => {
            // The keyboard run in iOS is executed by the host app: the final version is considered successfully delivered once it is handed over to the keyboard (for Android, it is notified by the native IME).
            // Oral translation practice should be treated separately from other types of practice. (onboarding “Practice” refers only to translation-related activities.)
            announceKeyboardRun(
              event.runMode === 'command'
                ? 'command'
                : keyboardRunOutputLanguages.current.has(event.requestId)
                  ? 'translation'
                  : 'dictation',
            );
            clearKeyboardResultRetry(event.requestId);
            setKeyboardVoiceSession((current) =>
              current?.requestId === event.requestId ? null : current,
            );
            pendingKeyboardStops.current.delete(event.requestId);
            pendingKeyboardConfirmations.current.delete(event.requestId);
            if (activeKeyboardRun.current?.requestId === event.requestId)
              activeKeyboardRun.current = null;
          },
        });
        await attemptKeyboardResultDelivery(event.requestId);
      } catch (error) {
        // The keyboard cancels the empty final state, and any responses received after the HTTP abort will not be delivered or will result in an error.
        if (commandAbort?.signal.aborted) return;
        if (error instanceof VoiceRunCancelledError) {
          const asrDiagnostics = voiceRun?.asrDiagnostics;
          await settleCancelledKeyboardRequest({
            requestId: event.requestId,
            updatePhase: (requestId, phase) =>
              mobileRuntime.updateKeyboardVoiceRequest(requestId, phase),
            // A system abort keeps the result: its run_cancelled event carries the diagnostics.
            complete: (requestId, text, terminalError) =>
              asrDiagnostics
                ? mobileRuntime.completeKeyboardVoiceRequest(requestId, text, terminalError, {
                    asrDiagnostics,
                  })
                : mobileRuntime.completeKeyboardVoiceRequest(requestId, text, terminalError),
          });
          setKeyboardVoiceSession((current) =>
            current?.requestId === event.requestId ? null : current,
          );
          return;
        }
        // Keyboard cannot log in or check limits on its own: Action should be converted from a contractual directive to an actionable guide, rather than a direct transmission to the server.
        // "Please log in again." reauth also clears the local login illusion of the host app, ensuring consistency on both ends;
        // The keyboard only displays brief status, and the processing entry is provided by structured metadata, without waiting for additional data retrieval.
        const locale = selectDisplayLocale(stateRef.current);
        // Rephrasing failed and prompted for failure: The transcription of the instructions is not a result, and the appropriate text should not be delivered.
        // The only part of the keyboard run that requires "input correction" is the rewriting of the command itself. It should act on the action branch specified in the contract, rather than based on the literal value of the error code.
        const message =
          clientActionOf(error) === 'fix_input'
            ? translate(locale, 'mobile.keyboard.command_instruction_unclear')
            : translate(locale, keyboardVoiceFailureMessage(error));
        // The 401 here comes from a real API call, and the server has given a clear response. There is no need for further questioning: execute the same clear exit immediately.
        // Ensure that the prompt "Please open Pressay to refresh login" appears simultaneously with the login state of the host app on the keyboard.
        if (isSessionExpiredError(error)) expireSessionLocally();
        // The final state of the keyboard is required to determine whether the local text has been recorded; the final destination is reported by the keyboard.
        await mobileRuntime.updateKeyboardVoiceRequest(event.requestId, 'failed');
        const action = clientActionOf(error);
        const asrDiagnostics = voiceRun?.asrDiagnostics;
        await mobileRuntime.completeKeyboardVoiceRequest(event.requestId, '', message, {
          ...(asrDiagnostics ? { asrDiagnostics } : {}),
          failureReason: keyboardFailureReason(error, rewriting),
          ...(action === 'wait_quota'
            ? { recoveryAction: 'upgrade_pro' as const }
            : ['reauth', 'restart_flow', 'update_client'].includes(action ?? '')
              ? { recoveryAction: 'open_app' as const }
              : {}),
        });
        setKeyboardVoiceSession((current) =>
          current?.requestId === event.requestId ? null : current,
        );
      } finally {
        cancelledBeforeKeyboardRun.current.delete(event.requestId);
        // Metadata has been taken away with the closure of persistExact; the retry queue no longer reads this table.
        keyboardRunOutputLanguages.current.delete(event.requestId);
        // The result has been produced, but the required write operation has temporarily failed. The complete run and control set must be reserved for exact retry.
        if (!keyboardResultDeliveries.current.has(event.requestId)) {
          pendingKeyboardStops.current.delete(event.requestId);
          pendingKeyboardConfirmations.current.delete(event.requestId);
          if (activeKeyboardRun.current?.requestId === event.requestId)
            activeKeyboardRun.current = null;
        }
      }
    },
    [
      announceKeyboardRun,
      attemptKeyboardResultDelivery,
      clearKeyboardResultRetry,
      createVoiceRun,
      dispatch,
      expireSessionLocally,
      finishVoiceRun,
      keyboardResultDeliveries,
      refreshFromDisk,
      refreshStats,
      rewriteSelection,
      updatePreferences,
    ],
  );

  useEffect(() => {
    // Once the host app goes to the background, the brand page and guidance are removed. Users will manually return to the homepage later, and the audio capture will not be affected (the same as with Typeless).
    const appState = AppState.addEventListener('change', (next) => {
      if (next !== 'background') return;
      setKeyboardVoiceSession((current) =>
        current && current.handoff !== 'returned' ? { ...current, handoff: 'returned' } : current,
      );
    });
    return () => appState.remove();
  }, []);

  const pendingHandoffRequestId =
    keyboardVoiceSession?.handoff === 'pending' ? keyboardVoiceSession.requestId : null;
  useEffect(() => {
    // There is a limit on the number of brand pages: If the return result is delayed, it will switch to a slide-back boot, preventing users from staying on an unexplained page.
    if (!pendingHandoffRequestId) return;
    const timer = setTimeout(() => {
      setKeyboardVoiceSession((current) =>
        current?.requestId === pendingHandoffRequestId && current.handoff === 'pending'
          ? { ...current, handoff: 'guide' }
          : current,
      );
    }, KEYBOARD_HANDOFF_SETTLE_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [pendingHandoffRequestId]);

  useEffect(() => {
    // When the cold start is initiated, log-in and settings are restored first, followed by replaying the persistent keyboard request at the native layer.
    // Otherwise, the request will be misjudged as unlogged before the state is restored.
    //
    // The native module replays the persisted requests only during the JS subscription start recording event and marks them as sent:
    // Therefore, it must wait until ready; the timing of other events during subscription does not affect it.
    if (!ready) return;
    const removeVoiceRequest = mobileRuntime.onKeyboardVoiceRequest((event) => {
      void handleKeyboardVoiceRequest(event);
    });
    const removeHandoff = mobileRuntime.onKeyboardHandoff((event) => {
      setKeyboardVoiceSession((current) =>
        current &&
        !current.selfHosted &&
        (event.requestId === undefined || event.requestId === current.requestId)
          ? // The failure result that only reaches the background indicates that the user has manually switched off and no guidance is displayed anymore.
            {
              ...current,
              handoff:
                event.returned || AppState.currentState === 'background' ? 'returned' : 'guide',
            }
          : current,
      );
    });
    return () => {
      removeVoiceRequest();
      removeHandoff();
    };
  }, [handleKeyboardVoiceRequest, ready]);

  useEffect(() => {
    if (ready && Platform.OS === 'ios') return mobileRuntime.onKeyboardPrepare(prepareServerSlot);
  }, [ready, prepareServerSlot]);
  // The ticket for the system lock screen is also listed after the recording request subscription (see above); there is no single slot configured before "ready", so there are no tickets that can be expired.
  useEffect(() => {
    if (!ready) return;
    return mobileRuntime.onVoiceTicketsInvalidated(() => {
      lastPreparation.current = null;
      voiceTicketWarmSlot.clear();
    });
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    return mobileRuntime.onKeyboardRunInserted(announceKeyboardRun);
  }, [announceKeyboardRun, ready]);

  useEffect(() => {
    // When the keyboard is used to dictate in the host app's own input box, the host app remains in the foreground and does not "return to the foreground" during this reread:
    // The keyboard notifies immediately after writing a history line. Here, the new record is reread on the spot, and it enters the history with the main text and context, rather than just a single recording.
    // A keyboard run also used words: on HarmonyOS the keyboard runs dictation itself, without the host app's voice
    // flow, so the home stats would otherwise stay stale until the next return to the foreground (QA F-11).
    if (!ready) return;
    return mobileRuntime.onKeyboardHistoryChanged(() => {
      if (AppState.currentState !== 'active') return;
      void persistQueue.current.then(refreshFromDisk).then(() => refreshStats());
    });
  }, [ready, refreshFromDisk, refreshStats]);

  useEffect(() => {
    if (!ready) return;
    return mobileRuntime.onKeyboardQuotaNoticeAck((event) => {
      void (async () => {
        const current = stateRef.current;
        const acknowledgment = quotaNoticeAcknowledgmentFromCommand(
          event,
          current.ownerId,
          current.device.quotaNoticeAcknowledgment,
        );
        // Commands that do not belong to the currently logged-in account are retained in the mailbox; replay after switching back to the corresponding owner.
        if (!acknowledgment) return;
        const unchanged =
          current.device.quotaNoticeAcknowledgment?.ownerId === acknowledgment.ownerId &&
          current.device.quotaNoticeAcknowledgment.periodEndsAt === acknowledgment.periodEndsAt &&
          current.device.quotaNoticeAcknowledgment.level === acknowledgment.level;
        if (!unchanged) {
          dispatch({ type: 'patch-device', patch: { quotaNoticeAcknowledgment: acknowledgment } });
          const json = deviceFileJson(stateRef.current.device);
          // First, occupy the automatic debounce to write the comparison value, then ensure that device.json is written successfully with a transaction write before deleting the command.
          lastWritten.current.device = json;
          try {
            await enqueueRequiredWrite(LOCAL_FILE.device, () => mobileRuntime.writeDevice(json));
          } catch {
            lastWritten.current.device = '';
            return;
          }
        }
        if (stateRef.current.ownerId === event.ownerId) {
          await mobileRuntime.completeKeyboardQuotaNoticeAck(event.commandId);
        }
      })();
    });
  }, [dispatch, enqueueRequiredWrite, ready]);

  // MARK: LOGOUT & DELETION

  const signOut = useCallback(async () => {
    const guard = ownerEpoch.current.guard();
    const token = stateRef.current.auth?.session.accessToken;
    // Local clearance does not depend on server results, but cancellation failures cannot be silent: The token remains valid on the server until it naturally expires.
    if (token) {
      await deleteSession(token).catch((error: unknown) => {
        devlog('warn', 'auth.sign_out.revoke_failed', { message: errorMessage(error) });
      });
    }
    if (!guard.valid() || token !== stateRef.current.auth?.session.accessToken) return;
    statsRef.current = null;
    setStats(null);
    setStatsSettled(false);
    // Log out to delete only sessions: Device preferences and account directory are retained, and the history and dictionary of the same account are still available.
    dispatch({ type: 'signed-out' });
    clearOwnerScopedRuntime();
    if (offlineQaFixture.current) return;
    await mobileRuntime.clearTransient().catch((error: unknown) => {
      devlog('warn', 'auth.sign_out.clear_transient_failed', { message: errorMessage(error) });
    });
  }, [clearOwnerScopedRuntime, dispatch]);

  const requestAccountDeletionCode = useCallback(async (): Promise<{
    resendAfterSeconds: number;
  }> => {
    const auth = stateRef.current.auth;
    const email = stateRef.current.account?.user.email;
    if (!auth || !email) throw new Error('请先登录');
    const guard = ownerEpoch.current.guard();
    let challenge: Awaited<ReturnType<typeof requestEmailOtp>>;
    try {
      // The purpose selects the email copy. Verification and final confirmation still require the current session.
      challenge = await requestEmailOtp(
        email,
        selectDisplayLocale(stateRef.current),
        'delete_account',
      );
    } catch (error) {
      // The response code is a public interface and does not carry Bearer credentials: its 401 (e.g., returned by the proxy) is unrelated to the current session.
      // Failure only occurs in the code generation step, without clearing the login state, and the interface does not display "Login invalid".
      // The subsequently protected DELETE /v1/me request will still be handled by removeAccount as a session expiration if the current credentials result in a 401 error.
      if (isSessionExpiredError(error)) {
        devlog('warn', 'account.deletion_challenge.unauthorized', {
          status: (error as ApiError).status,
        });
        throw new ApiError(
          'deletion challenge rejected',
          (error as ApiError).status,
          API_ERROR_CODES.emailUndeliverable,
        );
      }
      throw error;
    }
    // The binding changed while the code was in transit: This challenge belongs to the previous binding. Discard it and let the interface start over from the code generation stage.
    if (!guard.valid())
      throw new ApiError('deletion challenge outlived its owner', 0, API_ERROR_CODES.otpExpired);
    pendingDeletionChallenge.current = { challengeToken: challenge.challengeToken, guard };
    return { resendAfterSeconds: challenge.resendAfterSeconds };
  }, []);

  const verifyDeletion = useCallback(
    async (method: 'options' | 'apple' | 'google' | 'email_otp', code = '') => {
      const auth = stateRef.current.auth;
      const guard = ownerEpoch.current.guard();
      if (!auth) return null;
      const call = (body: DeletionAuthBody) => deletionAuth(auth.session.accessToken, body);
      try {
        let result: DeletionAuthResponse;
        if (method === 'options') return await call({ action: 'options' });
        if (method === 'email_otp') {
          const pending = pendingDeletionChallenge.current;
          if (!pending?.guard.valid()) return null;
          result = await call({
            action: 'email',
            emailOtpCode: code,
            challengeToken: pending.challengeToken,
          });
        } else {
          const { flowId, challenge, verifier } = await mobileRuntime.createOAuthSecrets();
          const start = await call({
            action: 'start',
            provider: method,
            locale: selectDisplayLocale(stateRef.current),
            flowId,
            codeChallenge: challenge,
          });
          if (!guard.valid() || start.kind !== 'start') return null;
          const callback = await mobileRuntime.openBrowserSignIn(
            deletionAuthorizationUrl(method, start.authorizationUrl),
            APP_LOGIN_SCHEME,
          );
          if (!callback || !guard.valid()) return null;
          const ticket = ticketFromCallback(callback, flowId);
          if (!ticket) return null;
          result = await call({ action: 'exchange', ticket, verifier });
        }
        if (!guard.valid()) return null;
        if (result.kind === 'verified')
          pendingDeletionChallenge.current = {
            guard,
            challengeToken: result.proof,
            proof: result.proof,
          };
        return result;
      } catch (error) {
        if (guard.valid() && isSessionExpiredError(error)) expireSessionLocally();
        throw error;
      }
    },
    [expireSessionLocally],
  );
  const removeAccount = useCallback(
    async (emailOtpCode: string) => {
      const auth = stateRef.current.auth;
      if (!auth) return;
      const pending = pendingDeletionChallenge.current;
      // No ongoing in-transit challenges (never rewarded, expired, logged out, or interrupted by account change) are bound. Please confirm:
      // Do not use API, start the interface from generating codes based on otp_expired. The message does not appear on the screen, and the interface retrieves the text based on the code.
      if (!pending || !pending.guard.valid()) {
        pendingDeletionChallenge.current = null;
        throw new ApiError('no pending deletion challenge', 0, API_ERROR_CODES.otpExpired);
      }
      // The API adapter accepts 204 or the explicit receipt for a previously completed deletion.
      try {
        if (pending.proof && pending.proof !== emailOtpCode)
          throw new ApiError('stale deletion', 0, API_ERROR_CODES.otpExpired);
        await deleteAccount(
          auth.session.accessToken,
          pending.challengeToken,
          pending.proof ? undefined : emailOtpCode,
        );
      } catch (error) {
        // When the challenge is still valid during fix_input, it allows the user to retype the input. If the challenge is invalid (restart_flow), the process is voided, and the interface returns to the code generation state.
        if (
          clientActionOf(error) === 'restart_flow' &&
          pendingDeletionChallenge.current === pending
        ) {
          pendingDeletionChallenge.current = null;
        }
        // An ordinary 401 locks this session without deleting account data.
        if (pending.guard.valid() && isSessionExpiredError(error)) expireSessionLocally();
        throw error;
      }
      if (pendingDeletionChallenge.current === pending) pendingDeletionChallenge.current = null;
      await finishConfirmedDeletion(auth);
    },
    [finishConfirmedDeletion, expireSessionLocally],
  );

  const displayLocale = selectDisplayLocale(state);

  const avatarVersion = state.account?.user.avatarVersion;
  const token = state.auth?.session.accessToken;
  const [avatar, setAvatar] = useState<{ version: string; uri: string; token: string } | null>(
    null,
  );
  useEffect(() => {
    if (!token || !avatarVersion) {
      setAvatar(null);
      return;
    }
    if (avatar?.token === token && avatar.version === avatarVersion) return;
    let active = true;
    void getAvatar(token)
      .then((uri) => {
        if (active) setAvatar({ version: avatarVersion, uri, token });
      })
      .catch((error) => {
        if (active) adjudicateSessionError(error, token);
      });
    return () => {
      active = false;
    };
  }, [token, avatarVersion, adjudicateSessionError, avatar, stats]);
  const avatarUri =
    avatar && avatar.token === token && avatar.version === avatarVersion ? avatar.uri : undefined;

  const value = useMemo<AppContextValue>(
    () => ({
      state,
      ready,
      stats,
      statsSettled,
      avatarUri,
      keyboardVoiceSession,
      dispatch,
      refreshFromDisk,
      historyUnavailable,
      refreshStats,
      addHistory,
      deleteHistory,
      saveRetriedHistory,
      refineRecoveredText,
      updatePreferences,
      setDisplayLocale,
      finishVoiceRun,
      adjudicateSessionError,
      signOut,
      verifyDeletion,
      requestAccountDeletionCode,
      removeAccount,
      localCleanupStatus,
      retryLocalCleanup,
      createVoiceRun,
      rewriteSelection,
      captureRunOwnerStage,
      onKeyboardRunSucceeded,
    }),
    [
      addHistory,
      saveRetriedHistory,
      refineRecoveredText,
      adjudicateSessionError,
      captureRunOwnerStage,
      createVoiceRun,
      deleteHistory,
      dispatch,
      finishVoiceRun,
      historyUnavailable,
      keyboardVoiceSession,
      localCleanupStatus,
      onKeyboardRunSucceeded,
      ready,
      refreshFromDisk,
      refreshStats,
      removeAccount,
      verifyDeletion,
      requestAccountDeletionCode,
      retryLocalCleanup,
      rewriteSelection,
      setDisplayLocale,
      signOut,
      state,
      stats,
      avatarUri,
      statsSettled,
      updatePreferences,
    ],
  );

  return (
    <AppContext.Provider value={value}>
      <LocaleProvider locale={displayLocale}>{children}</LocaleProvider>
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp 必须在 AppProvider 内使用');
  return value;
}
