import { removeHistoryEntry } from '../voice/remove-history-entry.js';
import { EventEmitter } from 'node:events';

import { DesktopNotificationScheduler } from './desktop-notification-scheduler.js';
import type {
  ActiveAlert,
  AlertContent,
  QuotaAcknowledgment,
} from './desktop-notification-types.js';

import { type UsageQuota } from '@pressay/contracts';
import { type ShortcutBinding } from '../../shared/shortcuts.js';
import {
  ALERT_DURATION_MS,
  ALERT_IDS,
  RUN_FAILURE_COPY,
  alertSpec,
  type AlertAction,
  type AlertId,
  type FloatingBarAlert,
} from '../../shared/alerts.js';
import { NOTICE_COPIED_DWELL_MS } from '../../shared/surface-motion.js';
import type { VoiceForcedStopReason } from '../../shared/ipc-contract.js';
import { net } from 'electron';

import { windowManager } from '../windows/window-manager.js';

import { accountStore } from '../account/account-store.js';
import { authStore } from '../account/auth-store.js';
import { deviceStore } from '../storage/device-store.js';
import { historyStore } from '../storage/history-store.js';
import { recordingStore } from '../storage/recording-store.js';
import { hostGateway } from '../system/host-gateway.js';
import { nativeHelper } from '../system/native-helper.js';
import { permissionMonitor } from '../system/permission-monitor.js';
import { resolveInterfaceLocale, settingsEvents } from '../settings/settings-view.js';
import { localizedBillingUrl } from '../../shared/billing-url.js';
import { updateService, type UpdateState } from '../updates/update-service.js';
import type { MessageKey } from '../../shared/i18n.js';

/**
 * Passive prompt for the window that pops up upon a single click on the screen: Permissions, network disconnection, quota
 * These persistent states do not occupy the screen when in standby mode. They only appear when they block the user's current click. They appear along with the feedback for that click.
 * Start on the screen, then return to the tray and Hub. The window length is taken as one reading, which is in the same file as the receipt.
 */
const PASSIVE_ALERT_ATTEMPT_WINDOW_MS = ALERT_DURATION_MS.read;

export function pasteShortcutForPlatform(platform: NodeJS.Platform): string {
  return platform === 'darwin' ? '⌘V' : 'Ctrl+V';
}

/** The system settings URI must be consistent with the current desktop platform; the macOS URI will not have any effect on Windows. */
export function networkSettingsUriForPlatform(platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? 'ms-settings:network-status'
    : 'x-apple.systempreferences:com.apple.Network-Settings.extension';
}

/**
 * Desktop business notification sources: fact monitoring, typed content construction, visibility eligibility, and action processing.
 *
 * Queuing, instance identity, and timing are managed by DesktopNotificationScheduler and its shared kernel.
 */
export class DesktopNotifications extends EventEmitter {
  private readonly scheduler = new DesktopNotificationScheduler(
    (presentation, current) => this.publish(presentation, current),
    (entry) => this.alertOnScreen(entry),
  );
  private networkTimer: NodeJS.Timeout | null = null;
  private networkDemand = false;
  private offlineAnnounced = false;
  /** The current run has entered recording or preparation mode: Offline mode should display "Reconnecting" instead of "No Start". Reset with networkDemand. */
  private runInProgress = false;
  /** Online status of the recording process report; null means returning to `net.isOnline()` polling. */
  private reportedOnline: boolean | null = null;
  private updateReminderDismissed = false;
  private announcedUpdateVersion: string | null = null;
  private voiceIdle = true;
  /** The deadline for the pop-up window that was last opened upon clicking; after the deadline, the passive prompt returns to the tray and Hub. */
  private passiveAttemptWindowUntil = 0;
  private passiveAttemptWindowTimer: NodeJS.Timeout | null = null;
  private watching = false;
  /** 429 Proven capabilities are limited by quotas; only subsequent fresh /me actions can remove or replenish them. */
  private quotaCapabilityBlocked = false;
  private finishingAnnounced = false;
  private truncationReason: VoiceForcedStopReason | null = null;
  private translationRisk = false;

  notePartialDelivery(translation: boolean): void {
    this.speechGap = true;
    this.translationRisk = translation;
  }

  private speechGap = false;
  private get deliveryMayBeIncomplete(): boolean {
    return this.truncationReason !== null || this.speechGap;
  }

  /** The blocking state set by the user only affects the next attempt at capability; the facts themselves still come from the state snapshot. */
  private readonly userDismissed = new Set<AlertId>();
  private readonly teardown: Array<() => void> = [];

  current(): FloatingBarAlert | null {
    return this.scheduler.current();
  }
  currentPassiveStatus(): FloatingBarAlert | null {
    return this.scheduler.currentPassiveStatus();
  }
  private selectedEntry(): ActiveAlert | null {
    return this.scheduler.selectedEntry();
  }
  private post(id: AlertId, content: AlertContent): string | null {
    return this.scheduler.post(id, content);
  }
  private ensure(id: AlertId, content: AlertContent): void {
    this.scheduler.ensure(id, content);
  }

  dismiss(id: AlertId): void {
    this.userDismissed.delete(id);
    this.scheduler.dismiss(id);
  }

  dismissInstance(instanceId: string): void {
    this.scheduler.dismissInstance(instanceId);
  }

  dismissByUser(id: AlertId, instanceId: string): void {
    const current = this.selectedEntry();
    if (current?.id !== id || current.instanceId !== instanceId) return;
    if (id === ALERT_IDS.retrySpeech) this.speechAction?.(false);
    if (id === ALERT_IDS.updateReady) {
      this.updateReminderDismissed = true;
      updateService.emit('reminder-dismissed');
    }
    const tier = alertSpec(id).tier;
    if (tier === 'blocking') this.userDismissed.add(id);
    if (tier === 'blocking' || tier === 'ambient') this.scheduler.park(current);
    this.acknowledgeQuota(current);
    if (this.scheduler.removeInstance(instanceId)) this.broadcast();
  }

  private rememberPassiveState(id: AlertId, content: AlertContent): void {
    this.scheduler.rememberPassiveState(id, content);
  }

  noteDictateAttempt(): void {
    this.userDismissed.clear();
    this.openPassiveAttemptWindow();
    this.syncPermissionAlerts();
    this.syncAuthAlert();
    this.syncQuotaAlerts(undefined, true);
    this.broadcast();
  }

  /**
   * This click opens the passive prompt on the upper screen; broadcast again when the window closes.
   * Let the still-on passive prompt leave the screen according to the new ruling (its facts remain unchanged, only it no longer occupies the screen).
   */
  private openPassiveAttemptWindow(): void {
    this.passiveAttemptWindowUntil = Date.now() + PASSIVE_ALERT_ATTEMPT_WINDOW_MS;
    if (this.passiveAttemptWindowTimer) clearTimeout(this.passiveAttemptWindowTimer);
    this.passiveAttemptWindowTimer = setTimeout(() => {
      this.passiveAttemptWindowTimer = null;
      this.broadcast();
    }, PASSIVE_ALERT_ATTEMPT_WINDOW_MS);
  }

  /**
   * Does this prompt allow screen occupation at this moment?
   *
   * Reply and teaching are responses to the actions the user just took, visible at any time; blocking and environmental status are passive facts.
   * During standby, it only resides in the tray and Hub. It appears on the screen only when it is running or in the window that was last clicked.
   */
  private alertOnScreen(entry: ActiveAlert): boolean {
    // Updated to be independent of voice activity and capsule visibility, not applying the idle hiding rule for passive states.
    if (
      entry.id === ALERT_IDS.updateReady ||
      (entry.id === ALERT_IDS.quotaLow && entry.content.description?.key === 'alert.quota_low_slow')
    )
      return true;
    const tier = alertSpec(entry.id).tier;
    if (tier === 'receipt' || tier === 'teaching') return true;
    return !this.voiceIdle || Date.now() < this.passiveAttemptWindowUntil;
  }

  clearRunScoped(): void {
    this.finishingAnnounced = false;
    this.speechFallbackAnnounced = false;
    this.truncationReason = null;
    this.speechGap = false;
    this.translationRisk = false;
    const { changed, dismissed } = this.scheduler.clearRunScoped();
    for (const id of dismissed) this.userDismissed.delete(id);
    if (changed) this.broadcast();
  }

  noteSurfaceVisible(visible: boolean): void {
    const entry = this.selectedEntry();
    if (
      visible &&
      entry?.id === ALERT_IDS.quotaLow &&
      entry.content.quotaAcknowledgment &&
      !this.quotaWasAcknowledged(entry.content.quotaAcknowledgment)
    )
      this.acknowledgeQuota(entry);
    this.scheduler.noteSurfaceVisible(visible);
  }

  private broadcast(): void {
    this.scheduler.broadcast();
  }

  private publish(presentation: FloatingBarAlert | null, current: ActiveAlert | null): void {
    windowManager.broadcast('alerts:changed', presentation);
    windowManager.setAlertPresentation(presentation, current ? this.alertOnScreen(current) : false);
    this.emit('changed', presentation);
  }

  private relocalize(): void {
    // Only the key is reproduced here; actual localization always occurs in the renderer's current locale.
    this.broadcast();
  }

  /* ----------------------------- Environment Monitoring ----------------------------- */

  startWatching(): void {
    if (this.watching) return;
    this.watching = true;
    this.listen(permissionMonitor, 'changed', () => this.syncPermissionAlerts());
    this.listen(authStore, 'changed', () => {
      this.syncAuthAlert();
      this.syncQuotaAlerts();
      this.syncPermissionAlerts();
    });
    this.listen(authStore, 'quota-refreshed', (quota: UsageQuota | null) => {
      this.noteQuotaRefreshed(quota);
    });
    this.listen(settingsEvents, 'changed', () => {
      this.relocalize();
      this.syncPermissionAlerts();
    });
    this.listen(accountStore, 'changed', () => this.syncPermissionAlerts());
    this.listen(updateService, 'reminder-eligible', (state: UpdateState) => {
      if (this.updateReminderDismissed) this.announcedUpdateVersion = null;
      this.updateReminderDismissed = false;
      this.syncUpdateAlert(state);
    });
    this.listen(updateService, 'changed', (state: UpdateState) => this.syncUpdateAlert(state));

    this.syncPermissionAlerts();
    this.syncAuthAlert();
    this.syncQuotaAlerts();
    this.syncUpdateAlert(updateService.current());
    this.networkTimer = setInterval(() => this.syncNetworkAlert(), 10_000);
    this.syncNetworkAlert();
    // stopWatching will save a limited hint balance; even if the above facts remain unchanged, it is necessary
    // To rearm the remaining timer for the same instance, it is necessary to broadcast it once again.
    this.broadcast();
  }

  stopWatching(): void {
    if (this.networkTimer) clearInterval(this.networkTimer);
    this.networkTimer = null;
    if (this.passiveAttemptWindowTimer) clearTimeout(this.passiveAttemptWindowTimer);
    this.passiveAttemptWindowTimer = null;
    this.scheduler.pause();
    for (const off of this.teardown.splice(0)) off();
    this.watching = false;
  }

  private listen(source: EventEmitter, event: string, handler: (...args: never[]) => void): void {
    source.on(event, handler as (...args: unknown[]) => void);
    this.teardown.push(() => source.off(event, handler as (...args: unknown[]) => void));
  }

  private syncPermissionAlerts(): void {
    if (!authStore.isSignedIn || !accountStore.preferences().onboardingCompleted) {
      this.dismiss(ALERT_IDS.accessibilityRequired);
      this.dismiss(ALERT_IDS.microphoneRequired);
      return;
    }

    const state = permissionMonitor.current();
    if (state.accessibility) {
      this.userDismissed.delete(ALERT_IDS.accessibilityRequired);
      this.dismiss(ALERT_IDS.accessibilityRequired);
    } else if (!this.userDismissed.has(ALERT_IDS.accessibilityRequired)) {
      this.ensure(ALERT_IDS.accessibilityRequired, {
        title: { key: 'alert.accessibility_title' },
        description: { key: 'alert.accessibility_body' },
        action: {
          labelKey: 'action.open_system_settings',
          action: 'open-accessibility-settings',
        },
      });
    }

    if (state.microphone === 'granted') {
      this.userDismissed.delete(ALERT_IDS.microphoneRequired);
      this.dismiss(ALERT_IDS.microphoneRequired);
    } else if (!this.userDismissed.has(ALERT_IDS.microphoneRequired)) {
      this.ensure(ALERT_IDS.microphoneRequired, {
        title: { key: 'alert.microphone_title' },
        description: { key: 'alert.microphone_body' },
        action: { labelKey: 'action.open_system_settings', action: 'open-microphone-settings' },
      });
    }
  }

  private syncAuthAlert(): void {
    if (authStore.isSignedIn) {
      this.userDismissed.delete(ALERT_IDS.signedOut);
      this.dismiss(ALERT_IDS.signedOut);
      return;
    }
    // The quota is a fact of the account domain; it cannot be carried over to the next account after exiting or the session expires.
    this.quotaCapabilityBlocked = false;
    if (authStore.signOutReason !== 'invalidated') {
      this.dismiss(ALERT_IDS.signedOut);
      return;
    }
    if (this.userDismissed.has(ALERT_IDS.signedOut)) return;
    this.ensure(ALERT_IDS.signedOut, {
      title: { key: 'alert.signed_out_title' },
      description: { key: 'alert.signed_out_body' },
      action: { labelKey: 'action.sign_in', action: 'sign-in' },
    });
  }

  private syncQuotaAlerts(
    quota: UsageQuota | null = authStore.snapshot().quota,
    capabilityAttempt = false,
  ): void {
    // In-transit or failed /me cannot be overwritten with the old snapshot, 429, this updated server fact.
    if (this.quotaCapabilityBlocked) {
      if (capabilityAttempt) {
        this.userDismissed.delete(ALERT_IDS.quotaExhausted);
        this.ensure(ALERT_IDS.quotaExhausted, this.quotaCapabilityBlockedContent());
      }
      return;
    }

    if (authStore.snapshot().quotaBackupEnabled) {
      this.userDismissed.delete(ALERT_IDS.quotaExhausted);
      this.dismiss(ALERT_IDS.quotaExhausted);
      const pending = this.scheduler.instanceForId(ALERT_IDS.quotaLow)?.content;
      if (
        quota?.noticeLevel !== 'low' ||
        pending?.description?.key !== 'alert.quota_low_slow' ||
        pending.quotaAcknowledgment?.periodEndsAt !== quota.periodEndsAt ||
        pending.quotaAcknowledgment.ownerId !== authStore.snapshot().user?.id
      )
        this.dismiss(ALERT_IDS.quotaLow);
      return;
    }
    if (!quota || quota.noticeLevel === 'none') {
      this.userDismissed.delete(ALERT_IDS.quotaExhausted);
      this.dismiss(ALERT_IDS.quotaExhausted);
      this.dismiss(ALERT_IDS.quotaLow);
      return;
    }

    const ownerId = authStore.snapshot().user?.id;
    // Limit is an account fact; when there is no owner, neither a read key can be generated, nor can the limit of the previous account be retained.
    if (!ownerId) {
      this.dismiss(ALERT_IDS.quotaExhausted);
      this.dismiss(ALERT_IDS.quotaLow);
      return;
    }
    const acknowledgment: QuotaAcknowledgment = {
      ownerId,
      periodEndsAt: quota.periodEndsAt,
      level: quota.noticeLevel,
    };
    const acknowledged = this.quotaWasAcknowledged(acknowledgment);
    if (quota.noticeLevel === 'exhausted') {
      this.dismiss(ALERT_IDS.quotaLow);
      const content: AlertContent = {
        title: { key: 'alert.quota_exhausted_title' },
        description: {
          key: 'alert.quota_exhausted_reset_body',
          values: { time: { kind: 'date-time', value: quota.periodEndsAt } },
        },
        action: this.quotaUpgradeAction(),
        quotaAcknowledgment: acknowledgment,
      };
      // The device has read responsibility for suppressing the same cycle; during cross-cycles, the memory state of the previous cycle cannot continue to block new facts.
      if (!acknowledged) this.userDismissed.delete(ALERT_IDS.quotaExhausted);
      if (
        (!capabilityAttempt && acknowledged) ||
        this.userDismissed.has(ALERT_IDS.quotaExhausted)
      ) {
        this.rememberPassiveState(ALERT_IDS.quotaExhausted, content);
        return;
      }
      this.ensure(ALERT_IDS.quotaExhausted, content);
      return;
    }

    this.userDismissed.delete(ALERT_IDS.quotaExhausted);
    this.dismiss(ALERT_IDS.quotaExhausted);
    const limit = quota.wordsLimitPerPeriod;
    if (limit === null) {
      this.dismiss(ALERT_IDS.quotaLow);
      return;
    }
    const content: AlertContent = {
      title: {
        key:
          Math.max(0, limit - quota.wordsUsedThisPeriod) === 1
            ? 'alert.quota_low_title_one'
            : 'alert.quota_low_title',
        values: { remaining: Math.max(0, limit - quota.wordsUsedThisPeriod) },
      },
      description: {
        key: 'alert.quota_resets_at',
        values: { time: { kind: 'date-time', value: quota.periodEndsAt } },
      },
      action: this.quotaUpgradeAction(),
      quotaAcknowledgment: acknowledgment,
    };
    const existing = this.scheduler.instanceForId(ALERT_IDS.quotaLow);
    const samePeriod =
      existing?.content.quotaAcknowledgment?.ownerId === ownerId &&
      existing.content.quotaAcknowledgment.periodEndsAt === quota.periodEndsAt;
    if (existing && !samePeriod) this.dismiss(ALERT_IDS.quotaLow);
    if (samePeriod && existing) {
      // No instance replacement for quantity refresh; no re-timing. Even if a reminder is recorded after the screen is displayed, the current remaining time must be read completely.
      this.scheduler.updateContent(existing.instanceId, content);
    } else if (!acknowledged) this.ensure(ALERT_IDS.quotaLow, content);
    // After the limited prompts disappear, the tray query remains; the mirror itself does not have the qualification to display actively.
    this.scheduler.rememberPassiveState(ALERT_IDS.quotaLow, content, false);
  }

  private quotaUpgradeAction(): AlertContent['action'] {
    return localizedBillingUrl(resolveInterfaceLocale(), 'pricing')
      ? { labelKey: 'quota.upgrade_pro', action: 'open-pro-pricing' }
      : { labelKey: 'action.open_account', action: 'open-account' };
  }

  noteRealtimeQuotaAfterDelivery(before: UsageQuota, after: UsageQuota, ownerId: string): void {
    if (
      ownerId !== authStore.snapshot().user?.id ||
      before.periodEndsAt !== after.periodEndsAt ||
      before.noticeLevel !== 'none' ||
      after.noticeLevel !== 'low' ||
      after.wordsLimitPerPeriod === null
    )
      return;
    const acknowledgment = { ownerId, periodEndsAt: after.periodEndsAt, level: 'low' } as const;
    if (this.quotaWasAcknowledged(acknowledgment)) return;
    const remaining = after.wordsLimitPerPeriod - after.wordsUsedThisPeriod;
    if (remaining <= 0) return;
    this.ensure(ALERT_IDS.quotaLow, {
      title: {
        key: remaining === 1 ? 'alert.quota_week_low_one' : 'alert.quota_week_low',
        values: { remaining },
      },
      description: { key: 'alert.quota_low_slow' },
      action: this.quotaUpgradeAction(),
      quotaAcknowledgment: acknowledgment,
    });
  }

  private quotaWasAcknowledged(candidate: QuotaAcknowledgment): boolean {
    const stored = deviceStore.get().quotaNoticeAcknowledgment;
    if (
      !stored ||
      stored.ownerId !== candidate.ownerId ||
      stored.periodEndsAt !== candidate.periodEndsAt
    ) {
      return false;
    }
    if (stored.level === 'exhausted') return true;
    return candidate.level === 'low';
  }

  private acknowledgeQuota(entry: ActiveAlert): void {
    if (!entry.content.quotaAcknowledgment) return;
    deviceStore.update({ quotaNoticeAcknowledgment: entry.content.quotaAcknowledgment });
  }

  noteQuota(quota: UsageQuota | null): void {
    this.syncQuotaAlerts(quota);
  }

  /**
   * `429 wait_quota` is the authoritative fact that the current capability is blocked. First display the general block.
   * Write a sentence about something that might expire at the current time without using the old snapshot.
   */
  noteQuotaCapabilityBlocked(): void {
    this.quotaCapabilityBlocked = true;
    this.userDismissed.delete(ALERT_IDS.quotaExhausted);
    this.dismiss(ALERT_IDS.quotaLow);
    this.ensure(ALERT_IDS.quotaExhausted, this.quotaCapabilityBlockedContent());
  }

  /** Called only after the fresh /me command is successfully completed by AuthStore; no such event occurred in cases of failure. */
  noteQuotaRefreshed(quota: UsageQuota | null): void {
    const resolvedCapabilityBlock = this.quotaCapabilityBlocked;
    this.quotaCapabilityBlocked = false;
    this.syncQuotaAlerts(quota, resolvedCapabilityBlock);
  }

  private quotaCapabilityBlockedContent(): AlertContent {
    return {
      title: { key: 'alert.quota_exhausted_title' },
      description: { key: 'alert.quota_exhausted_body' },
      action: this.quotaUpgradeAction(),
    };
  }

  /**
   * Offline communication is only used for runs that require network connectivity. Which statement is spoken offline at the same time depends on where the run is at that moment:
   * Before even starting the recording, say "This oral narration has not begun yet"; if the recording or preparation is already in progress, say "Reconnecting now", it means the process is continuing.
   * Neither the threshold value nor the network recovery can be revoked; it is only withdrawn after the connection is terminated, truncated, or the process ends.
   */
  private syncNetworkAlert(): void {
    const online = this.reportedOnline ?? net.isOnline();
    if (online) {
      this.offlineAnnounced = false;
      this.dismiss(ALERT_IDS.offline);
      return;
    }
    if (!this.networkDemand) {
      this.dismiss(ALERT_IDS.offline);
      return;
    }
    if (this.offlineAnnounced) return;
    this.offlineAnnounced = true;
    if (this.runInProgress) {
      this.showSpeechReconnecting();
      return;
    }
    this.post(ALERT_IDS.offline, {
      title: { key: 'alert.offline_title' },
      description: { key: 'alert.offline_body' },
      action: { labelKey: 'action.open_network_settings', action: 'open-network-settings' },
    });
  }

  noteNetworkDemand(active: boolean): void {
    if (active === this.networkDemand) return;
    this.networkDemand = active;
    this.speechFallbackAnnounced = false;
    this.offlineAnnounced = false;
    if (!active) {
      this.runInProgress = false;
      this.dismiss(ALERT_IDS.speechFallback);
      this.reportedOnline = null;
      this.dismiss(ALERT_IDS.offline);
    } else this.syncNetworkAlert();
  }

  /** Run has already entered recording or processing mode: From now on, the reconnection will be indicated as "reconnecting" instead of "not started". */
  noteRunInProgress(): void {
    this.runInProgress = true;
  }

  /** System online status of the audio capture process report: It polls every 10 seconds compared to the main process, and it will be used as the reference during the run. */
  noteNetworkChanged(online: boolean): void {
    this.reportedOnline = online;
    this.syncNetworkAlert();
  }

  /* ----------------------------- Specific Scenario ----------------------------- */

  showIdleTip(binding: ShortcutBinding): void {
    this.post(ALERT_IDS.idleTip, {
      title: {
        key: 'alert.idle_shortcut',
        values: { shortcut: { kind: 'shortcut', keys: [...binding] } },
      },
      description: { key: 'alert.idle_tip_body' },
    });
  }

  /**
   * Without accessibility permissions, it is impossible to determine whether the input box is a password field, resulting in no recording starting.
   * The rejection of the secure input field itself is silent: the password field is visible to the user, and there is no feedback from it.
   */
  showVoiceInputUnverified(): void {
    this.post(ALERT_IDS.voiceBlocked, {
      title: { key: 'alert.input_unverified_title' },
      description: { key: 'alert.input_unverified_body' },
      action: { labelKey: 'action.check_permission', action: 'open-accessibility-settings' },
    });
  }

  showMicrophoneBusy(): void {
    this.post(ALERT_IDS.microphoneBusy, {
      title: { key: 'alert.mic_busy_title' },
      description: { key: 'alert.mic_busy_body' },
      action: { labelKey: 'action.choose_microphone', action: 'choose-microphone' },
    });
  }

  showFinishing(): void {
    if (this.finishingAnnounced) return;
    this.finishingAnnounced = true;
    this.post(ALERT_IDS.finishing, { title: { key: 'alert.finishing_title' } });
  }

  /** Long-press prompt: Teaching registration form not in working state. */
  showHoldHint(): void {
    this.post(ALERT_IDS.holdHint, { title: { key: 'alert.hold_hint_title' } });
  }

  /** The binding key is lifted and the action is canceled in advance, without even reading the entire text. */
  dismissHoldHint(): void {
    this.dismiss(ALERT_IDS.holdHint);
  }

  dismissFinishing(): void {
    this.finishingAnnounced = false;
    this.dismiss(ALERT_IDS.finishing);
  }

  showRunKeptInHistory(historyId: string | null): void {
    if (!historyId) return;
    this.clearProgressNotices();
    this.post(ALERT_IDS.keptInHistory, {
      title: { key: 'alert.kept_in_history_title' },
      ...(historyId
        ? {
            action: {
              labelKey: 'action.delete_this',
              action: 'delete-run' as const,
              payload: { historyId },
            },
          }
        : {}),
    });
  }

  /**
   * Truncation: The run is organized and delivered as usual. The receipt only indicates where the oral delivery was interrupted.
   * The interruption of the recording stream and the failure to complete after stopping are two different issues: the former means the user is still speaking, while the latter indicates that the ending might not be complete.
   */
  showRunTruncated(reason: VoiceForcedStopReason): void {
    this.truncationReason = reason;
    this.dismissSpeechReconnecting();
    this.dismiss(ALERT_IDS.speechResumed);
    this.dismiss(ALERT_IDS.truncated);
    this.post(
      ALERT_IDS.truncated,
      reason === 'speech_stream_lost'
        ? {
            title: { key: 'alert.run_truncated_title' },
            description: { key: 'alert.run_truncated_body' },
          }
        : {
            title: { key: 'alert.run_tail_lost_title' },
            description: { key: 'alert.run_tail_lost_body' },
          },
    );
  }

  /** The same task should be prompted only once; no re-release is required for switching between identification branches. */
  private speechFallbackAnnounced = false;

  noteSpeechFallback(quotaBackup = false): void {
    if (this.speechFallbackAnnounced) return;
    this.speechFallbackAnnounced = true;
    this.dismissSpeechReconnecting();
    const upgrade = quotaBackup && localizedBillingUrl(resolveInterfaceLocale(), 'pricing');
    this.post(ALERT_IDS.speechFallback, {
      title: { key: quotaBackup ? 'alert.quota_backup_title' : 'alert.speech_fallback_title' },
      ...(quotaBackup ? { description: { key: 'alert.speech_fallback_title' } } : {}),
      ...(upgrade ? { action: { labelKey: 'quota.upgrade_pro', action: 'open-pro-pricing' } } : {}),
    });
  }

  showSpeechReconnecting(): void {
    if (this.speechFallbackAnnounced) return;
    this.post(ALERT_IDS.speechReconnecting, {
      title: { key: 'alert.speech_reconnecting_title' },
      description: { key: 'alert.speech_reconnecting_body' },
    });
  }

  dismissSpeechReconnecting(): void {
    this.dismiss(ALERT_IDS.speechReconnecting);
  }

  /** Provider flow continuation successful: The words that were disconnected at that moment were lost with the old flow, allowing the user to make up the missing words on the spot. */
  showSpeechResumed(): void {
    this.speechGap = true;
    this.post(ALERT_IDS.speechResumed, {
      title: { key: 'alert.speech_resumed_title' },
      description: { key: 'alert.speech_resumed_body' },
    });
  }

  /** Website activation completed with account privileges as Pro: Activate a receipt, read without taking any actions. */
  showProActivated(): void {
    this.post(ALERT_IDS.proActivated, {
      title: { key: 'alert.pro_activated_title' },
      description: { key: 'alert.pro_activated_body' },
    });
  }

  /** Ticket does not exist, has expired, or has been exchanged: The local login state remains unchanged, and the user is only informed to focus on the website. */
  showHandoffExpired(): void {
    this.post(ALERT_IDS.handoffExpired, {
      title: { key: 'alert.handoff_expired_title' },
      description: { key: 'alert.handoff_expired_body' },
    });
  }

  /** `raw_recovery` Final draft has been entered: The text is in the target, and the receipt only indicates that it has not been formatted. */
  private clearProgressNotices(): void {
    this.dismiss(ALERT_IDS.speechFallback);
    this.dismissFinishing();
    this.dismissSpeechReconnecting();
    this.dismiss(ALERT_IDS.speechResumed);
    this.dismiss(ALERT_IDS.truncated);
  }

  /** Automatically written confirmation; only provided for final instructions when quality degrades. */
  showInsertedDelivery(rawRecovery = false): void {
    this.clearProgressNotices();
    if (!rawRecovery && !this.deliveryMayBeIncomplete) return;
    this.post(rawRecovery ? ALERT_IDS.rawDelivered : ALERT_IDS.truncated, {
      title: { key: rawRecovery ? 'alert.raw_delivered_title' : 'alert.truncated_inserted_title' },
      description: {
        key: this.deliveryMayBeIncomplete
          ? rawRecovery
            ? 'alert.raw_truncated_inserted_body'
            : this.translationRisk
              ? 'alert.translation_check'
              : 'alert.truncated_inserted_body'
          : 'alert.raw_delivered_body',
      },
    });
  }

  showRawDelivered(): void {
    this.showInsertedDelivery(true);
  }

  private speechAction?: (retry: boolean) => void;

  showSpeechRetry(running: boolean, transient: boolean, action: (retry: boolean) => void): void {
    this.clearProgressNotices();
    this.clearSpeechRetry();
    this.speechAction = action;
    this.post(ALERT_IDS.retrySpeech, {
      title: { key: running ? 'alert.retrying_speech' : 'alert.failure_unavailable_title' },
      ...(!running && transient ? { description: { key: 'alert.discard_speech' as const } } : {}),
      action: running
        ? { labelKey: 'action.cancel_speech', action: 'cancel-speech' }
        : { labelKey: 'action.retry_speech', action: 'retry-speech' },
    });
  }

  clearSpeechRetry(): void {
    this.speechAction = undefined;
    this.dismiss(ALERT_IDS.retrySpeech);
  }

  showRunFailed(messageKey: MessageKey, retryable: boolean, recordingId?: string): void {
    this.clearProgressNotices();
    if (messageKey === 'error.no_speech') return;
    const recoverable = recordingId !== undefined && recordingStore.canRecover(recordingId);
    const copy = RUN_FAILURE_COPY[messageKey as keyof typeof RUN_FAILURE_COPY];
    // Offline prompt already states "no start": failure receipts from the same cause are no longer stacked together.
    if (
      messageKey === 'error.network' &&
      this.scheduler.hasState(ALERT_IDS.offline) &&
      !recoverable
    )
      return;
    if (recoverable) this.dismiss(ALERT_IDS.offline);
    this.post(ALERT_IDS.failed, {
      title: { key: recoverable ? 'alert.failure_unavailable_title' : (copy?.title ?? messageKey) },
      ...(recoverable
        ? {
            description: { key: 'alert.recording_saved_body' as const },
            action: {
              labelKey: 'action.view_recording' as const,
              action: 'view-recording' as const,
              payload: { recordingId: recordingId! },
            },
          }
        : copy
          ? { description: { key: copy.description } }
          : retryable
            ? { description: { key: 'alert.failed_retry_body' as const } }
            : {}),
    });
  }

  showDeliveryCopied(text: string, historyId?: string, rawRecovery = false): string | null {
    this.clearProgressNotices();
    return this.post(ALERT_IDS.injectFallback, {
      // The clipboard can be cleared at any time: It is indeed saved in history, and the second place where it can be retrieved is mentioned in the title.
      // Without a historyId, indicating a decline in history (with a retention period of "never", practice, or account switch), this cannot be stated.
      title: {
        key: historyId ? 'alert.delivery_copied_saved_title' : 'alert.delivery_copied_title',
      },
      description: {
        key: this.deliveryMayBeIncomplete
          ? rawRecovery
            ? 'alert.raw_truncated_copied_body'
            : 'alert.truncated_copied_body'
          : rawRecovery
            ? 'alert.raw_copied_body'
            : 'alert.manual_paste',
        values: { shortcut: pasteShortcutForPlatform(process.platform) },
      },
      // When it isn't written in, the user needs to see this text before deciding where to stick it.
      body: text,
      action: {
        labelKey: 'action.copy_again',
        action: 'copy-again',
        payload: { text, ...(historyId ? { historyId } : {}) },
      },
    });
  }

  showDeliveryBlocked(text: string, historyId?: string, rawRecovery = false): string | null {
    this.clearProgressNotices();
    return this.post(ALERT_IDS.deliveryBlocked, {
      title: { key: 'alert.delivery_blocked_title' },
      description: {
        key: this.deliveryMayBeIncomplete
          ? rawRecovery
            ? 'alert.raw_truncated_blocked_body'
            : 'alert.truncated_blocked_body'
          : rawRecovery
            ? 'alert.raw_blocked_body'
            : 'alert.delivery_blocked_body',
      },
      body: text,
      action: {
        labelKey: 'action.copy_to_clipboard',
        action: 'copy-to-clipboard',
        payload: { text, ...(historyId ? { historyId } : {}) },
      },
    });
  }

  /**
   * Command mode cannot be written back:
   * Two-level actions and oral narration are of the same type, with the main text also fully displayed; they carry different meanings—the result is something the user has never seen before, and the main text contains all the information.
   */
  showCommandModeResultCopied(text: string, historyId?: string): string | null {
    this.clearProgressNotices();
    return this.post(ALERT_IDS.injectFallback, {
      // Result notification has no title text. The title serves as a name for accessibility purposes. On the interface, there are markers, body text, and a "Copy" button.
      title: { key: 'alert.command_mode_result_label' },
      body: text,
      presentation: 'result',
      ...(this.deliveryMayBeIncomplete
        ? { description: { key: 'alert.command_truncated_body' as const } }
        : {}),
      action: {
        labelKey: 'action.copy',
        action: 'copy-again',
        payload: { text, ...(historyId ? { historyId } : {}) },
      },
    });
  }

  showCommandModeResultBlocked(text: string, historyId?: string): string | null {
    this.clearProgressNotices();
    return this.post(ALERT_IDS.deliveryBlocked, {
      title: { key: 'alert.command_mode_result_label' },
      body: text,
      presentation: 'result',
      ...(this.deliveryMayBeIncomplete
        ? { description: { key: 'alert.command_truncated_body' as const } }
        : {}),
      action: {
        labelKey: 'action.copy',
        action: 'copy-to-clipboard',
        payload: { text, ...(historyId ? { historyId } : {}) },
      },
    });
  }

  noteVoiceActivity(idle: boolean): void {
    if (idle === this.voiceIdle) return;
    this.voiceIdle = idle;
    // The start and end of the run should be changed to account for the passive prompt display (see alertOnScreen). This must be re-evaluated.
    this.broadcast();
  }

  private syncUpdateAlert(state: UpdateState): void {
    if (state.status !== 'downloaded') {
      this.clearUpdateAnnouncement();
      return;
    }

    const version = state.latestVersion ?? '—';
    if (this.announcedUpdateVersion === version) return;
    // The ready facts have been updated to a new version. The old reminders are no longer valid, and the new version immediately grants the reminder qualification once again.
    if (this.announcedUpdateVersion !== null) this.dismiss(ALERT_IDS.updateReady);
    this.announcedUpdateVersion = version;
    this.showUpdateReady(version);
  }

  private clearUpdateAnnouncement(): void {
    this.announcedUpdateVersion = null;
    this.dismiss(ALERT_IDS.updateReady);
  }

  showUpdateReady(_version: string): void {
    this.post(ALERT_IDS.updateReady, {
      title: { key: 'alert.update_ready' },
      description: { key: 'alert.update_ready_body' },
      action: { labelKey: 'action.restart_update', action: 'install-update' },
    });
  }

  /* ----------------------------- Action Execution ----------------------------- */

  clearLearning(): void {
    this.dismiss(ALERT_IDS.learning);
  }
  holdLearning(id: string, held: boolean): void {
    this.scheduler.holdLearning(id, held);
  }
  showLearning(changes: { word: string; reading?: string }[], undo: () => boolean): void {
    const short = (word: string) => {
      const chars = Array.from(word);
      return chars.length > 14 ? chars.slice(0, 7).join('') + '…' + chars.slice(-7).join('') : word;
    };
    const first = changes[0];
    if (!first) return;
    const many = changes.length > 1;
    const title: AlertContent['title'] = many
      ? {
          key: changes.some((c) => c.reading) ? 'alert.learn_changes' : 'alert.learn_many',
          values: { count: changes.length },
        }
      : {
          key: first.reading ? 'alert.learn_reading' : 'alert.learn_one',
          values: { word: short(first.word) },
        };
    const description: AlertContent['description'] = many
      ? {
          key: 'alert.learn_list',
          values: {
            words: {
              kind: 'list',
              items: changes.map((c) =>
                c.reading ? short(c.reading) + ' → ' + short(c.word) : short(c.word),
              ),
            },
          },
        }
      : first.reading
        ? {
            key: 'alert.learn_pair',
            values: { reading: short(first.reading), word: short(first.word) },
          }
        : undefined;
    this.post(ALERT_IDS.learning, {
      title,
      description,
      action: {
        action: 'undo-learning',
        labelKey: many ? 'action.learn_all' : 'action.learn_undo',
        payload: { undo },
      },
    });
  }

  async runAction(action: AlertAction, alertId: AlertId, instanceId: string): Promise<void> {
    const entry = this.selectedEntry();
    const binding = entry?.content.action;
    if (
      !entry ||
      entry.id !== alertId ||
      entry.instanceId !== instanceId ||
      !binding ||
      binding.action !== action
    )
      return;

    try {
      switch (binding.action) {
        case 'open-accessibility-settings':
          await permissionMonitor.openSettings('accessibility');
          return;
        case 'open-microphone-settings':
          await nativeHelper.openPrivacySettings('microphone');
          return;
        case 'open-network-settings':
          await hostGateway.openExternal(networkSettingsUriForPlatform(process.platform));
          return;
        case 'choose-microphone':
          windowManager.openHub('/settings');
          if (this.scheduler.removeInstance(instanceId)) this.broadcast();
          return;
        case 'open-pro-pricing': {
          const url = localizedBillingUrl(resolveInterfaceLocale(), 'pricing');
          if (url && authStore.snapshot().entitlement?.source === 'free')
            await hostGateway.openExternal(url);
          return;
        }
        case 'open-account':
          windowManager.openHub('/settings/account');
          this.acknowledgeQuota(entry);
          if (this.scheduler.removeInstance(instanceId)) this.broadcast();
          return;
        case 'sign-in':
          windowManager.openLogin();
          if (this.scheduler.removeInstance(instanceId)) this.broadcast();
          return;
        case 'install-update':
          // Once the action is accepted, "waiting for installation" is no longer true; the installer does not exit until the installation is complete.
          this.clearUpdateAnnouncement();
          await updateService.install();
          return;
        case 'copy-again':
        case 'copy-to-clipboard':
          try {
            hostGateway.writeClipboard(binding.payload.text);
          } catch {
            this.scheduler.markCopyFailed(instanceId);
            this.broadcast();
            return;
          }
          if (binding.payload.historyId) historyStore.markCopied(binding.payload.historyId);
          // The copy class action has only one outcome: a "copy" notification for the result, or a delivery failure.
          // Both "Replicate" and "Copy to Clipboard" only turn the button into a "Copied" status with a checkmark, without sending a new notification or performing a level-up.
          // The notification will be removed automatically after floating in and staying for one beat. The main text will be covered by historical records. Users have already received the text; leaving it will only cause a hang.
          this.scheduler.markCopied(instanceId);
          this.broadcast();
          setTimeout(() => {
            if (this.scheduler.removeInstance(instanceId)) this.broadcast();
          }, NOTICE_COPIED_DWELL_MS);
          return;
        case 'retry-speech':
        case 'cancel-speech':
          this.speechAction?.(binding.action === 'retry-speech');
          return;
        case 'view-recording':
          if (!recordingStore.canRecover(binding.payload.recordingId)) {
            this.scheduler.updateContent(instanceId, { ...entry.content, description: undefined });
            this.scheduler.markActionFailed(instanceId, {
              key: 'alert.recording_unavailable_body',
            });
            return;
          }
          windowManager.openHub(
            `/history?recording=${encodeURIComponent(binding.payload.recordingId)}`,
          );
          if (this.scheduler.removeInstance(instanceId)) this.broadcast();
          return;
        case 'undo-learning': {
          const ok = binding.payload.undo();
          this.scheduler.finishLearning(instanceId, ok);
          return;
        }
        case 'delete-run':
          await removeHistoryEntry(binding.payload.historyId);
          if (this.scheduler.removeInstance(instanceId)) this.broadcast();
          return;
        default: {
          const exhaustive: never = binding;
          return exhaustive;
        }
      }
    } catch {
      if (binding.action === 'undo-learning') {
        this.scheduler.finishLearning(instanceId, false);
        return;
      }
      this.scheduler.markActionFailed(instanceId, {
        key: binding.action === 'delete-run' ? 'alert.delete_failed' : 'alert.action_failed',
      });
    }
  }

  get voiceShortcut(): ShortcutBinding {
    return deviceStore.get().voiceShortcut;
  }
}

export const desktopNotifications = new DesktopNotifications();
