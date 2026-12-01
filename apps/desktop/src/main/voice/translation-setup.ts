import { randomUUID } from 'node:crypto';
import { OUTPUT_LANGUAGE_SCHEMA } from '@pressay/contracts';
import type { OwnerGuard } from '@pressay/local-storage';
import type { TranslationSetupResult } from '../../shared/ipc-contract.js';
import { authStore } from '../account/auth-store.js';
import { saveTranslationPreferences } from './translation-preferences.js';
import { ownerEpoch } from '../storage/local-data.js';
import { nativeHelper } from '../system/native-helper.js';
import { deliveryBlockReason } from './focus-target.js';
import { windowManager } from '../windows/window-manager.js';

/** First translation retains only the request identity and target metadata; no audio or run is selected during the selection process. */
export class TranslationSetup {
  private pending: {
    requestId: string;
    guard: OwnerGuard;
    targetId: string | null;
    busy: boolean;
  } | null = null;
  constructor(private readonly startTranslation: () => void) {}

  get active(): boolean {
    if (this.pending && !this.pending.guard.valid()) this.cancel();
    return this.pending !== null;
  }
  snapshot(): { requestId: string } | null {
    return this.active && this.pending ? { requestId: this.pending.requestId } : null;
  }

  async open(): Promise<void> {
    if (this.active || !authStore.isSignedIn) return;
    const pending = {
      requestId: randomUUID(),
      guard: ownerEpoch.guard(),
      targetId: null as string | null,
      busy: false,
    };
    this.pending = pending;
    try {
      const focus = await nativeHelper.focusContext().catch(() => ({}) as Record<string, unknown>);
      if (this.pending !== pending || !pending.guard.valid()) return;
      if (!deliveryBlockReason(focus, process.pid) && typeof focus['focusTargetId'] === 'string') {
        pending.targetId = focus['focusTargetId'];
      }
      windowManager.openTranslationSetup(() => this.cancel(pending.requestId));
    } catch {
      this.cancel(pending.requestId);
    } finally {
      if (!pending.guard.valid() && this.pending === pending) this.cancel(pending.requestId);
    }
  }

  cancel(requestId?: string): void {
    if (!this.pending || (requestId !== undefined && requestId !== this.pending.requestId)) return;
    this.pending = null;
    windowManager.close('translation');
  }

  async select(requestId: string, language: unknown): Promise<TranslationSetupResult> {
    if (!this.active) return { ok: false, reason: 'expired' };
    const pending = this.pending;
    const parsed = OUTPUT_LANGUAGE_SCHEMA.safeParse(language);
    if (
      !pending ||
      pending.requestId !== requestId ||
      pending.busy ||
      !pending.guard.valid() ||
      !parsed.success ||
      parsed.data === 'auto'
    )
      return { ok: false, reason: 'expired' };
    pending.busy = true;
    try {
      // Retain the selection interface in case of synchronization failure; failure to save should not be considered as the translation has started.
      saveTranslationPreferences(parsed.data, true);
    } catch {
      pending.busy = false;
      return { ok: false, reason: 'save_failed' };
    }
    windowManager.hideTranslationSetup();
    try {
      const focus = await nativeHelper.focusContext();
      if (this.pending !== pending || !pending.guard.valid() || !authStore.isSignedIn) {
        return { ok: false, reason: 'expired' };
      }
      if (
        !pending.targetId ||
        focus['focusTargetId'] !== pending.targetId ||
        deliveryBlockReason(focus, process.pid)
      ) {
        pending.busy = false;
        windowManager.showTranslationSetup();
        return { ok: false, reason: 'focus_changed' };
      }
      this.cancel(requestId);
      this.startTranslation();
      return { ok: true };
    } catch {
      if (this.pending === pending && pending.guard.valid()) {
        pending.busy = false;
        windowManager.showTranslationSetup();
        return { ok: false, reason: 'focus_changed' };
      }
      return { ok: false, reason: 'expired' };
    } finally {
      if (this.pending === pending && !pending.guard.valid()) this.cancel(requestId);
    }
  }
}
