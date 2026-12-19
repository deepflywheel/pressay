import { EventEmitter } from 'node:events';

import {
  DEFAULT_MY_PREFERENCES,
  MY_PREFERENCES_SCHEMA,
  type AuthUser,
  type MyPreferences,
} from '@pressay/contracts';
import { ACCOUNT_FILE_SCHEMA, LOCAL_FILE, type AccountFile } from '@pressay/local-storage';

import { localData, readJsonFile, writeJsonFileAtomic } from '../storage/local-data.js';

/**
 * Local cache of account identity and preferences `accounts/<userId>/account.json`.
 *
 * The cloud is the source of facts: The reading of Me resources and the PATCH preference are stored as is, and can be read offline.
 * Local modifications are cached and take effect immediately, then sent as PATCH requests to auth-store; modifications that have not been confirmed by the server remain in the file.
 * In the `pendingPatch` field (contract `ACCOUNT_FILE_SCHEMA`), the next startup or return to the foreground will be reissued by auth-store.
 * If only memory is considered, the patch made after offline modification will be lost after a restart. The promise of "writing to cache first" is precisely for such a situation.
 *
 * Cache carries ownerId: If the owner changes, the cache will be discarded, and the memory of the previous account will not be written to the new directory.
 * This system only deals with files and memory, not the network; the network is managed by auth-store.
 */
export type PreferencesPatch = Partial<MyPreferences>;

interface AccountCache {
  readonly ownerId: string;
  readonly file: AccountFile;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function withoutEmpty(patch: PreferencesPatch): PreferencesPatch | null {
  return Object.keys(patch).length > 0 ? patch : null;
}

class AccountStore extends EventEmitter<{ changed: [ownerId: string | null] }> {
  private cache: AccountCache | null = null;

  constructor() {
    super();
    localData.on('changed', (ownerId) => {
      this.cache = null;
      this.emit('changed', ownerId);
    });
  }

  private load(): AccountCache | null {
    const ownerId = localData.currentOwnerId;
    if (ownerId === null) return null;
    if (this.cache?.ownerId === ownerId) return this.cache;
    const filePath = localData.accountFilePath(LOCAL_FILE.account);
    if (filePath === null) return null;
    const read = readJsonFile(filePath, 'object', ACCOUNT_FILE_SCHEMA);
    if (read.kind !== 'ok') return null;
    this.cache = { ownerId, file: read.value };
    return this.cache;
  }

  private write(ownerId: string, file: AccountFile): void {
    if (localData.currentOwnerId !== ownerId) return;
    const filePath = localData.accountFilePath(LOCAL_FILE.account);
    if (filePath === null) return;
    this.cache = { ownerId, file };
    writeJsonFileAtomic(filePath, file, { pretty: true });
    this.emit('changed', ownerId);
  }

  /** Current account cache; null when not logged in or no cache file exists. */
  get(): AccountFile | null {
    return this.load()?.file ?? null;
  }

  user(): AuthUser | null {
    return this.load()?.file.user ?? null;
  }

  /** Preferred View: The default value for returning the contract is used when no login has been performed or there is no receipt. However, any unconfirmed local modifications will still take effect immediately. */
  preferences(): MyPreferences {
    const stored = this.storedPreferences();
    if (stored) return stored;
    const pending = this.pendingPatch();
    return pending
      ? MY_PREFERENCES_SCHEMA.parse({ ...DEFAULT_MY_PREFERENCES, ...pending })
      : DEFAULT_MY_PREFERENCES;
  }

  /**
   * Preferences read from cache; null when not logged in, file missing or damaged, or no server response has been received yet.
   *
   * Destructive operations (compressed by retention period) must ask this instead of `preferences()`: if the latter cannot be read, the default values in the contract are used.
   * And the default value is a specific setting—considering "no retention period" as that setting. Once the account.json is damaged, it will be replaced with…
   * Users with a longer retention period actually delete their history. It shows that they can go back to the default value, but deletion is not possible.
   */
  storedPreferences(): MyPreferences | null {
    return this.load()?.file.preferences ?? null;
  }

  /** Never use a display default to delete history, even while the first sync is pending. */
  historyRetention(): MyPreferences['historyRetention'] | null {
    const file = this.get();
    return file?.pendingPatch?.historyRetention ?? file?.preferences?.historyRetention ?? null;
  }

  /** Unconfirmed local modifications; still null. */
  pendingPatch(): PreferencesPatch | null {
    const cache = this.load();
    return cache ? withoutEmpty(cache.file.pendingPatch ?? {}) : null;
  }

  /**
   * Login receipt is delivered only to the identified user: Accounts with cached preferences will retain their settings (relogin offline will still use the previous preferences).
   * No-cached accounts (first login, or cache corrupted and isolated) only write identity profiles, `preferences` default
   * (storage account.json). By default, it indicates that there are no server responses yet; readers should handle it as null.
   * The default preferences are set as true values, so when compressing, the guessed `30d` alternative will be used to permanently delete user history.
   */
  seedIdentity(user: AuthUser): void {
    const existing = this.load();
    if (existing) {
      if (sameValue(existing.file.user, user)) return;
      this.write(existing.ownerId, { ...existing.file, user });
      return;
    }
    const ownerId = localData.currentOwnerId;
    if (ownerId === null) return;
    this.write(ownerId, { user, pendingPatch: {} });
  }

  /** Me Resource Acknowledgment: The entire document is covered; unconfirmed local patches are stacked on top until they are reissued and confirmed. */
  applyMe(user: AuthUser, preferences: MyPreferences, encryptionPublicKey?: string): void {
    const ownerId = localData.currentOwnerId;
    if (ownerId === null) return;
    const existing = this.load();
    const pendingPatch = existing?.file.pendingPatch ?? {};
    this.write(ownerId, {
      ...(existing?.file ?? {}),
      user,
      ...(encryptionPublicKey ? { encryptionPublicKey } : {}),
      preferences: { ...preferences, ...pendingPatch },
      pendingPatch,
    });
  }

  /** Local modification: Write the cache and apply it immediately. The patch will be added to pendingPatch and awaits PATCH. */
  applyLocalPatch(patch: PreferencesPatch): MyPreferences {
    const existing = this.load();
    if (!existing) return DEFAULT_MY_PREFERENCES;
    if (patch.translationLanguages !== undefined) {
      const last =
        patch.lastTranslationLanguage === undefined
          ? this.preferences().lastTranslationLanguage
          : patch.lastTranslationLanguage;
      if (!last || !patch.translationLanguages.includes(last)) {
        patch = { ...patch, lastTranslationLanguage: patch.translationLanguages[0] ?? null };
      }
    }
    const pendingPatch = { ...existing.file.pendingPatch, ...patch };
    // No server-side receipts available (default in preferences): The patch is only in pendingPatch, and the default value should not be entered.
    // preferences write back—this will convert the guessed value into a true value that can be compressed and thus deleted.
    if (existing.file.preferences === undefined) {
      this.write(existing.ownerId, { ...existing.file, pendingPatch });
      return MY_PREFERENCES_SCHEMA.parse({ ...DEFAULT_MY_PREFERENCES, ...pendingPatch });
    }
    const preferences = MY_PREFERENCES_SCHEMA.parse({ ...existing.file.preferences, ...patch });
    // Returning to the same value as the cache is also considered a modification: the server may not be aware of this value, so keeping it in the patch is the most stable approach.
    this.write(existing.ownerId, {
      ...existing.file,
      preferences,
      pendingPatch,
    });
    return preferences;
  }

  /**
   * PATCH Reply: The server indicates that the cache is overwritten; the keys in `sent` will only be updated if the modification does not have an updated value in the patch.
   * Only when confirmed, otherwise, it will be reserved for the next round.
   */
  applyPatchReceipt(sent: PreferencesPatch, preferences: MyPreferences): void {
    const existing = this.load();
    if (!existing) return;
    const remaining: Record<string, unknown> = { ...existing.file.pendingPatch };
    for (const [key, value] of Object.entries(sent)) {
      if (sameValue(remaining[key], value)) delete remaining[key];
    }
    const pendingPatch = remaining as PreferencesPatch;
    this.write(existing.ownerId, {
      ...existing.file,
      preferences: { ...preferences, ...pendingPatch },
      pendingPatch,
    });
  }

  /** The server rejected the patch (not a network or session issue): discarded the pending modifications, cached them back to the server view. */
  discardPendingPatch(): void {
    const existing = this.load();
    if (!existing || Object.keys(existing.file.pendingPatch ?? {}).length === 0) return;
    this.write(existing.ownerId, { ...existing.file, pendingPatch: {} });
  }
}

export const accountStore = new AccountStore();
