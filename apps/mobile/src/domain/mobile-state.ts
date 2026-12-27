import {
  deleteDictionaryEntries,
  noteDictionaryUsage,
  pinDictionaryEntry,
  renameDictionaryEntry,
  upsertDictionaryWord,
  type AuthSession,
  type AuthUser,
  type DictionaryEntry,
  type DictionaryFile,
  type DictionarySource,
  type DisplayLocale,
  type HistoryRetention,
  type MyPreferences,
} from '@pressay/contracts';
import {
  DEFAULT_KEYBOARD_FILE,
  applyDictionaryLog,
  readDictionaryLogConsumed,
  type AccountFile,
  type AuthFile,
  type HistoryEntry,
  type KeyboardFile,
} from '@pressay/local-storage';
import { isTypingKeyboard, type KeyboardEntry } from './keyboard-catalog';
import { loginDefaultKeyboards } from './onboarding';
import {
  defaultDeviceState,
  preferencesOf,
  resolveDisplayLocale,
  resolveSystemDisplayLocale,
  type DeviceState,
} from './mobile-store';

export { preferencesOf, resolveDisplayLocale, resolveSystemDisplayLocale };
export type {
  AccountFile,
  AuthFile,
  DeviceState,
  DictionaryEntry,
  HistoryEntry,
  KeyboardEntry,
  KeyboardFile,
  MyPreferences,
};

/**
 * Memory status of the host app.
 *
 * It is a projection of several documents, not a single, independent entity:
 * - `device`: `device.json` (Device-level, written by the host app);
 * - `auth`: `auth.json` (Device-level, only for sessions and userId);
 * - `keyboard`: `keyboard.json` (Extended keyboard writing, host app read-only);
 * - `account` / `history` / `dictionary`: Account-level files under `accounts/<ownerId>/`.
 *   All files are under the `ownerId` account—if the owner changes, the entire directory will be discarded. Do not write the memory from the previous account into the new directory.
 * Persistence is performed in slices within AppProvider, and the reducer only deals with memory.
 */
export interface MobileState {
  device: DeviceState;
  auth: AuthFile | null;
  keyboard: KeyboardFile;
  /** Owner of account-level slicing; changes synchronously with `auth.userId`, not logged as null. */
  ownerId: string | null;
  /**
   * `account.json` Cache; between logging in and receiving a resource receipt on Me, there is only the identity of the logged-in response, `preferences` missing
   * (Log-in registration only requires the identity, missing indicates no server confirmation has been received yet, treated as null by the reader).
   */
  account: AccountFile | null;
  /**
   * `account.preferences` means it has actually been received (either by reading account.json or by receiving a receipt from the server).
   * Instead of using the default contract value that takes up a slot when logging in. The destructive operation only recognizes the preference that is set to true.
   * See `selectStoredRetention`.
   */
  preferencesKnown: boolean;
  history: HistoryEntry[];
  dictionary: DictionaryEntry[];
  /** The account dictionary serial number obtained from the last pull, saved with dictionary.json. */
  dictionaryRevision: number;
  /** The lines that have been merged in the keyboard learning log ID have been saved with dictionary.json; each line is merged only once. */
  dictionaryLogConsumed: string[];
}

export const DEFAULT_MOBILE_STATE: MobileState = {
  device: defaultDeviceState(),
  auth: null,
  keyboard: DEFAULT_KEYBOARD_FILE,
  ownerId: null,
  account: null,
  preferencesKnown: false,
  history: [],
  dictionary: [],
  dictionaryRevision: 0,
  dictionaryLogConsumed: [],
};

const EMPTY_ACCOUNT_SLICES: Pick<
  MobileState,
  | 'account'
  | 'preferencesKnown'
  | 'history'
  | 'dictionary'
  | 'dictionaryRevision'
  | 'dictionaryLogConsumed'
> = {
  account: null,
  preferencesKnown: false,
  history: [],
  dictionary: [],
  dictionaryRevision: 0,
  dictionaryLogConsumed: [],
};

export type MobileAction =
  | { type: 'replace'; state: MobileState }
  | { type: 'patch-device'; patch: Partial<DeviceState> }
  | { type: 'set-locale-override'; locale: DisplayLocale | null }
  | { type: 'keyboard-file'; keyboard: KeyboardFile }
  /** Login or change account: Only session and identity; preference and other Me resources receipt. */
  | { type: 'signed-in'; session: AuthSession; user: AuthUser }
  | { type: 'signed-out' }
  | { type: 'session-expired' }
  /** The owner's directory is read into the projection; `account` being null indicates that there is no cache on the disk, and the login identity is retained in memory. */
  | {
      type: 'account-loaded';
      ownerId: string;
      account: AccountFile | null;
      history: HistoryEntry[];
      dictionary: DictionaryFile;
    }
  /** Me Resource Receipt. */
  | { type: 'account-received'; ownerId: string; account: AccountFile }
  /** Prefer PATCH receipt, or modifications that take effect locally first. */
  | { type: 'preferences-patch'; ownerId: string; patch: Partial<MyPreferences> }
  | { type: 'preferences-received'; ownerId: string; preferences: MyPreferences }
  | { type: 'history-replace'; ownerId: string; history: HistoryEntry[] }
  | { type: 'history-add'; entry: HistoryEntry }
  | { type: 'history-delete'; id: string }
  | { type: 'dictionary-save'; id?: string; word: string; source?: DictionarySource }
  | { type: 'dictionary-pin'; id: string; pinned: boolean }
  | { type: 'dictionary-delete-many'; ownerId: string; ids: string[] }
  | { type: 'dictionary-delete'; id: string }
  | { type: 'dictionary-merged'; ownerId: string; file: DictionaryFile }
  /** Isomorphic merge of keyboard learning logs (storage dictionary.keyboard.jsonl); the owner must be included during log reading. */
  | { type: 'dictionary-apply-log'; ownerId: string; log: string | null }
  /** Statistics retrieval for delivery exports; driven by asynchronous run state, must include the owner from the temporary storage. */
  | { type: 'dictionary-note-usage'; ownerId: string; text: string }
  /** Login-based default keyboard; idempotent, returns the original state if no changes are needed. */
  | { type: 'login-default-keyboards'; systemLocale: string }
  | { type: 'keyboard-add'; entry: KeyboardEntry }
  | { type: 'keyboard-remove'; id: string }
  | { type: 'keyboard-reorder'; ids: string[] };

export function mobileStateReducer(state: MobileState, action: MobileAction): MobileState {
  switch (action.type) {
    case 'replace':
      return action.state;
    case 'patch-device':
      return { ...state, device: { ...state.device, ...action.patch } };
    case 'set-locale-override':
      return { ...state, device: { ...state.device, localeOverride: action.locale } };
    case 'keyboard-file':
      return { ...state, keyboard: action.keyboard };
    case 'signed-in': {
      // Switch account: The account-level projection is cleared entirely, and AppProvider will reload from the directory of this account later.
      // Retain projection when logging in to the same account again (log out only deletes auth.json, the directory remains).
      const sameOwner = state.ownerId === action.user.id;
      return {
        ...state,
        auth: { session: action.session, userId: action.user.id },
        ownerId: action.user.id,
        ...(sameOwner ? {} : EMPTY_ACCOUNT_SLICES),
        // Login registration only requires identity information: no placeholder default preference—use the guessed value as a placeholder.
        // Upon storage, it becomes a true value that can be used for data deletion; it displays the default value of `preferencesOf` for contract termination.
        account: sameOwner && state.account ? state.account : { user: action.user },
        preferencesKnown: sameOwner ? state.preferencesKnown : false,
      };
    }
    case 'login-default-keyboards': {
      if (!state.ownerId) return state;
      const added = loginDefaultKeyboards({
        enabled: state.device.keyboards,
        optedOut: state.device.keyboardsOptedOut,
        progress: state.device.onboardingStep,
        systemLocale: action.systemLocale,
      });
      if (added.length === 0) return state;
      return {
        ...state,
        device: { ...state.device, keyboards: [...state.device.keyboards, ...added] },
      };
    }
    case 'signed-out':
    case 'session-expired':
      // Logout and invalidation only unbind: Device preferences are retained as is, account directory remains on the disk, and projections are cleared.
      return { ...state, auth: null, ownerId: null, ...EMPTY_ACCOUNT_SLICES };
    case 'account-loaded':
      if (state.ownerId !== action.ownerId) return state;
      return {
        ...state,
        account: action.account ?? state.account,
        // When the file is missing or damaged, `account` is null: The identity is inherited from the login response, and the preferences are still considered "not read".
        // The file exists, but `preferences` is missing. Similarly, the login and registration only include the identity information, with no server-side confirmation yet.
        preferencesKnown: state.preferencesKnown || action.account?.preferences != null,
        history: action.history,
        dictionary: action.dictionary.entries,
        dictionaryRevision: action.dictionary.revision,
        dictionaryLogConsumed: readDictionaryLogConsumed(action.dictionary),
      };
    case 'account-received':
      if (state.ownerId !== action.ownerId) return state;
      return { ...state, account: action.account, preferencesKnown: true };
    case 'preferences-patch': {
      if (state.ownerId !== action.ownerId || !state.account) return state;
      // When the receipt fails to arrive (`preferences` is missing), use the default value of the contract: local modifications will be visible immediately.
      // When the disk is written, `preferencesKnown` remains false. The cache only stores the identity and pendingPatch.
      return {
        ...state,
        account: {
          ...state.account,
          preferences: { ...preferencesOf(state.account), ...action.patch },
        },
      };
    }
    case 'preferences-received':
      if (state.ownerId !== action.ownerId || !state.account) return state;
      return {
        ...state,
        account: { ...state.account, preferences: action.preferences },
        preferencesKnown: true,
      };
    case 'history-replace':
      return state.ownerId === action.ownerId ? { ...state, history: action.history } : state;
    case 'history-add':
      // The same runId is added only once: the projection side rejects duplicates, and the log side rejects duplicates in AppProvider.
      if (state.history.some((entry) => entry.id === action.entry.id)) return state;
      return { ...state, history: [action.entry, ...state.history] };
    case 'history-delete':
      return { ...state, history: state.history.filter((entry) => entry.id !== action.id) };
    case 'dictionary-apply-log': {
      if (state.ownerId !== action.ownerId) return state;
      const applied = applyDictionaryLog(state.dictionary, action.log, state.dictionaryLogConsumed);
      if (!applied.changed && !applied.consumedChanged) return state;
      return {
        ...state,
        dictionary: applied.changed ? applied.rows : state.dictionary,
        dictionaryLogConsumed: applied.consumed,
      };
    }
    case 'dictionary-save': {
      // Additions, word changes, duplication checking, resurrection, capacity trimming: All follow the same implementation outlined in the contract.
      // I have written this once to change the word form, so **there is no step of clearing up misheard forms**—those pronunciations belong to the old word form.
      // Keep the paired instructions pointing to another word, while the misheard form is not editable on the interface. Write a set of instructions on each end.
      // Will not report errors, but will cause the same dictionary to behave differently on both ends.
      if (action.id) {
        const renamed = renameDictionaryEntry(state.dictionary, action.id, action.word);
        return renamed.status === 'renamed' ? { ...state, dictionary: renamed.rows } : state;
      }
      const upsert = upsertDictionaryWord(state.dictionary, {
        word: action.word,
        source: action.source ?? 'manual',
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        nowIso: new Date().toISOString(),
      });
      return upsert.status === 'invalid' || upsert.status === 'exists'
        ? state
        : { ...state, dictionary: upsert.rows };
    }
    case 'dictionary-pin':
      return {
        ...state,
        dictionary: pinDictionaryEntry(state.dictionary, action.id, action.pinned),
      };
    case 'dictionary-delete-many':
      if (state.ownerId !== action.ownerId || !action.ids.length) return state;
      return { ...state, dictionary: deleteDictionaryEntries(state.dictionary, action.ids) };
    case 'dictionary-delete':
      // Soft delete, with the same semantics as desktop: Retaining lines is to allow deletion to propagate synchronously, not to permanently exclude the word.
      return { ...state, dictionary: deleteDictionaryEntries(state.dictionary, [action.id]) };
    case 'dictionary-merged':
      // Pull the fully merged local copy from the server at once, replace the entire copy, and update the cursor together.
      if (state.ownerId !== action.ownerId) return state;
      return {
        ...state,
        dictionary: action.file.entries,
        dictionaryRevision: action.file.revision,
      };
    case 'dictionary-note-usage': {
      // The number of uses and the last usage time are the fuel for injection sorting.
      // The owner guard, which is identical to dictionary-merged: the end state of run is asynchronous.
      // After switching accounts, late replies cannot use the text from the previous account as the dictionary for the current account.
      if (state.ownerId !== action.ownerId) return state;
      const next = noteDictionaryUsage(state.dictionary, action.text);
      return next ? { ...state, dictionary: next } : state;
    }
    case 'keyboard-add': {
      const keyboards = state.device.keyboards;
      if (keyboards.some((item) => item.id === action.entry.id)) return state;
      if (keyboards.length >= 12) return state;
      return {
        ...state,
        device: {
          ...state.device,
          keyboards: [...keyboards, action.entry],
          // Re-add to undo the "explicit removal"; otherwise, the automatic addition in the next version will be blocked by the blacklist.
          keyboardsOptedOut: state.device.keyboardsOptedOut.filter((id) => id !== action.entry.id),
        },
      };
    }
    case 'keyboard-remove': {
      const keyboards = state.device.keyboards;
      // The list must always contain at least one item: After deletion, there is no keyboard surface to present.
      if (keyboards.length <= 1) return state;
      if (!keyboards.some((item) => item.id === action.id)) return state;
      return {
        ...state,
        device: {
          ...state.device,
          keyboards: keyboards.filter((item) => item.id !== action.id),
          keyboardsOptedOut: [...new Set([action.id, ...state.device.keyboardsOptedOut])].slice(
            0,
            24,
          ),
        },
      };
    }
    case 'keyboard-reorder': {
      // Only rearrangements within the same set are allowed: if changes occur elsewhere during dragging cause the IDs to become outdated, the entire set will be discarded.
      // It's better to have this sorting ineffective than to produce a list with missing items or duplicates.
      const keyboards = state.device.keyboards;
      const current = new Set(keyboards.map((item) => item.id));
      if (action.ids.length !== current.size || action.ids.some((id) => !current.has(id)))
        return state;
      const byId = new Map(keyboards.map((item) => [item.id, item]));
      return {
        ...state,
        device: { ...state.device, keyboards: action.ids.map((id) => byId.get(id)!) },
      };
    }
  }
}

/** Currently effective account preferences; defaults to the contract value when not logged in or cache has not expired. */
export function selectPreferences(state: Pick<MobileState, 'account'>): MyPreferences {
  return preferencesOf(state.account);
}

/**
 * The retention period is null when the account cache is missing or damaged, or the receipt has not arrived (`preferences` field missing).
 *
 * The compression history must be used instead of `selectPreferences(...).historyRetention`: the latter is unreadable when the account is not recognized.
 * Return to the default value of the contract `30d`, and compression is destructive and irreversible—consider "no retention period" as "retention period is 30 days".
 * After the account.json is damaged and isolated, the "permanent" user history will be deleted as a substitute.
 * Allows for returning to default values, but deletion is not possible; if the text cannot be read, do not delete anything.
 */
export function selectStoredRetention(
  state: Pick<MobileState, 'account' | 'preferencesKnown'>,
): HistoryRetention | null {
  return state.preferencesKnown ? (state.account?.preferences?.historyRetention ?? null) : null;
}

/** Interface Language: `device.localeOverride ?? account.preferences.locale ?? systemLocale`. */
export function selectDisplayLocale(state: Pick<MobileState, 'device' | 'account'>): DisplayLocale {
  return resolveDisplayLocale(state.device, state.account);
}

/** Is there any typing surface in the list? If not, switch the bar to add an entry, and the typing will be handled by the bottom surface. */
export function hasTypingKeyboard(state: MobileState): boolean {
  return state.device.keyboards.some(isTypingKeyboard);
}

/**
 * A record is a string: the text that is ultimately delivered, plus non-body metadata.
 * New Record Writing Mode (storage History Lines); The host app only writes oral records, while command records are written on the keyboard.
 */
export function makeHistoryEntry(input: {
  runId: string;
  text: string;
  mode: 'dictation';
  status?: HistoryEntry['status'];
  durationMs: number;
  detectedLanguage: string | null;
  wordCount: number;
  appName?: string | null;
  createdAt?: string;
}): HistoryEntry {
  return {
    id: input.runId,
    status: input.status ?? 'inserted',
    text: input.text,
    mode: input.mode,
    appName: input.appName ?? null,
    detectedLanguage: input.detectedLanguage,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    wordCount: Math.max(0, Math.round(input.wordCount)),
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}
