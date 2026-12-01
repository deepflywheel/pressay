import { DICTIONARY_SYNC_BATCH_LIMIT, type DictionaryEntry } from '@pressay/contracts';

import { apiClient } from '../api/api-client.js';
import { authStore } from '../account/auth-store.js';
import { ownerEpoch } from '../storage/local-data.js';
import { logger } from '../diagnostics/logger.js';
import { dictionaryStore, type DictionaryChangeOrigin } from './dictionary-store.js';

/**
 * Dictionary cross-device synchronization.
 *
 * Fixed process: Pull with sinceRevision → Local merge → Write locally → Push dirty lines → Push unchanged lines with a receipt.
 * Merge rules are in the contract package. This module is only responsible for integrating them into the network and storage systems. Synchronization does not prompt, does not block, and does not retry.
 * Failure only prevents synchronization this time; next time, start over from scratch.
 */

/** Localized debouncing after changes: One oral statement may be repeated several times in the dictionary, resulting in a single push. */
const LOCAL_CHANGE_DEBOUNCE_MS = 2_000;
/** Throttle of window focus acquisition: It's not necessary to contact the server every time the window is switched between. */
const FOCUS_THROTTLE_MS = 60_000;

class DictionarySync {
  private inFlight: Promise<void> | null = null;
  private dirty = false;
  private debounce: NodeJS.Timeout | null = null;
  private lastFocusSync = 0;
  private wired = false;

  /** Connection points: login/account switch, local changes, focus on the main window. All requests are meaningless when not connected (E2E Profile). */
  wire(): void {
    this.wired = true;
    let signedInAs: string | null = null;
    authStore.on('changed', (snapshot: { signedIn: boolean; user: { id: string } | null }) => {
      const id = snapshot.signedIn ? (snapshot.user?.id ?? null) : null;
      if (id === signedInAs) return;
      signedInAs = id;
      if (id) this.request();
    });
    dictionaryStore.on('changed', (origin: DictionaryChangeOrigin) => {
      if (origin !== 'local') return;
      if (this.debounce) clearTimeout(this.debounce);
      this.debounce = setTimeout(() => {
        this.debounce = null;
        this.request();
      }, LOCAL_CHANGE_DEBOUNCE_MS);
    });
  }

  onFocus(): void {
    const now = Date.now();
    if (now - this.lastFocusSync < FOCUS_THROTTLE_MS) return;
    this.lastFocusSync = now;
    this.request();
  }

  /** Synchronous request merging: Try again after the first attempt, only recording the dirty results, and then run another round after completion. */
  request(): Promise<void> {
    if (!this.wired) return Promise.resolve();
    if (this.inFlight) {
      this.dirty = true;
      return this.inFlight;
    }
    this.inFlight = this.run().finally(() => {
      this.inFlight = null;
      if (this.dirty) {
        this.dirty = false;
        void this.request();
      }
    });
    return this.inFlight;
  }

  private async run(): Promise<void> {
    // The owner identity is only obtained from the level of localData (accountStore is the second fact source, which is inevitably drifting);
    // The guard captures all levels together, and logging out and relogging in with the same account during the pull operation counts as changing the directory.
    const guard = ownerEpoch.guard();
    if (guard.ownerId === null) return;
    const token = await authStore.accessToken();
    if (!token || !guard.valid()) return;

    const pulled = await apiClient.listDictionaryEntries(token, dictionaryStore.revision());
    if (!pulled.ok) {
      logger.event('warn', {
        eventName: 'dictionary.sync.pull_failed',
        attrs: { action: pulled.action, status: pulled.status },
      });
      return;
    }
    // Account changed during pull: This remote copy does not belong to the current directory, discarded.
    if (!guard.valid()) return;

    const push = dictionaryStore.mergePull(pulled.data);
    for (let index = 0; index < push.length; index += DICTIONARY_SYNC_BATCH_LIMIT) {
      const batch: DictionaryEntry[] = push.slice(index, index + DICTIONARY_SYNC_BATCH_LIMIT);
      const receipt = await apiClient.mergeDictionaryEntries(token, batch);
      if (!receipt.ok) {
        logger.event('warn', {
          eventName: 'dictionary.sync.push_failed',
          attrs: { action: receipt.action, status: receipt.status, batch: batch.length },
        });
        return;
      }
      if (!guard.valid()) return;
      dictionaryStore.applyReceipt(batch, receipt.data.entries);
    }
  }
}

export const dictionarySync = new DictionarySync();
