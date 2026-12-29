import {
  ALERT_IDS,
  alertDurationMs,
  alertSpec,
  ALERT_TIER_ORDER,
  type AlertId,
  type AlertMessage,
  type FloatingBarAlert,
} from '../../shared/alerts.js';
import { NotificationScheduler } from '@pressay/notifications';
import type { ActiveAlert, AlertContent, AlertTextSpec } from './desktop-notification-types.js';

/** Desktop strategy and wire projection; does not monitor accounts, permissions, or updates, and does not execute user actions. */
export class DesktopNotificationScheduler {
  private readonly queue: NotificationScheduler<AlertId, AlertContent>;
  private readonly dismissedPassiveStates = new Map<AlertId, ActiveAlert>();

  constructor(
    private readonly publish: (
      presentation: FloatingBarAlert | null,
      entry: ActiveAlert | null,
    ) => void,
    private readonly eligible: (entry: ActiveAlert) => boolean = () => true,
  ) {
    this.queue = new NotificationScheduler(
      (id) => ({
        fifo: alertSpec(id).tier === 'receipt',
        priority: ALERT_TIER_ORDER[alertSpec(id).tier],
        durationMs: alertDurationMs(id),
      }),
      'alert',
      () => this.broadcast(),
    );
  }

  private held: string | null = null;
  holdLearning(id: string, held: boolean): void {
    const entry = this.selectedEntry();
    if (entry?.id !== ALERT_IDS.learning || entry.instanceId !== id || !entry.content.action)
      return;
    this.held = held ? id : null;
    this.queue.reconcileTimer(held ? null : entry);
  }
  finishLearning(id: string, ok: boolean): void {
    this.queue.pause();
    this.held = null;
    this.queue.update(id, { title: { key: ok ? 'alert.learn_done' : 'alert.learn_conflict' } });
    const entry = this.queue.find(id);
    if (entry) entry.remainingMs = ok ? 2400 : 5000;
    this.broadcast();
  }
  broadcast(): void {
    const current = this.selectedEntry();
    if (current?.instanceId !== this.held) this.held = null;
    if (this.queue.reconcileTimer(this.held ? null : current)) return;
    this.publish(current ? this.render(current) : null, current);
  }

  noteSurfaceVisible(visible: boolean): void {
    if (this.queue.setVisible(visible)) this.broadcast();
  }

  pause(): void {
    this.queue.pause();
  }
  instanceForId(id: AlertId): ActiveAlert | undefined {
    return this.queue.entryForId(id);
  }
  updateContent(instanceId: string, content: AlertContent): void {
    this.queue.update(instanceId, content);
    this.broadcast();
  }
  markActionFailed(instanceId: string, error: AlertTextSpec): void {
    const entry = this.queue.find(instanceId);
    if (!entry) return;
    this.queue.pause();
    this.queue.update(instanceId, {
      ...entry.content,
      actionError: error,
      ...(entry.content.action?.action === 'delete-run'
        ? { action: { ...entry.content.action, labelKey: 'action.retry_delete' as const } }
        : {}),
    });
    // update: Retain the original timing value of the item; failure feedback should be changed to pending processing.
    const updated = this.queue.find(instanceId);
    if (updated) updated.remainingMs = null;
    this.broadcast();
  }
  hasState(id: AlertId): boolean {
    return this.queue.state(id) !== undefined;
  }
  removeInstance(instanceId: string): boolean {
    return this.queue.remove(instanceId);
  }

  current(): FloatingBarAlert | null {
    const entry = this.selectedEntry();
    return entry ? this.render(entry) : null;
  }

  /** The tray only mirrors the blocking/ambient, never copies the run receipt to the third exit. */

  currentPassiveStatus(): FloatingBarAlert | null {
    let best: ActiveAlert | null = null;
    const consider = (entry: ActiveAlert): void => {
      const tier = alertSpec(entry.id).tier;
      if (tier !== 'blocking' && tier !== 'ambient') return;
      if (best === null || this.queue.outranks(entry, best)) best = entry;
    };
    for (const entry of this.queue.stateEntries()) consider(entry);
    for (const entry of this.dismissedPassiveStates.values()) consider(entry);
    return best ? this.render(best) : null;
  }

  selectedEntry(): ActiveAlert | null {
    return this.queue.current(
      (entry) => entry.id === ALERT_IDS.learning,
      (entry) => alertSpec(entry.id).tier === 'blocking' && this.eligible(entry),
    );
  }

  post(id: AlertId, content: AlertContent): string | null {
    // Teaching is only possible when there are available seats at that time; otherwise, there is no value in queuing.
    const tier = alertSpec(id).tier;
    if (tier === 'teaching' && this.selectedEntry() !== null) return null;
    if (tier !== 'teaching') {
      this.queue.removeWhere((entry) => alertSpec(entry.id).tier === 'teaching');
    }

    const entry = this.queue.post(id, content);
    if (tier !== 'receipt') this.dismissedPassiveStates.delete(id);
    this.broadcast();
    return entry.instanceId;
  }

  ensure(id: AlertId, content: AlertContent): void {
    const existing = this.queue.state(id);
    if (existing && JSON.stringify(existing.content) === JSON.stringify(content)) return;
    this.post(id, content);
  }

  /** State: Owner usage: Clear all instances by id. */

  dismiss(id: AlertId): void {
    const activeChanged = this.queue.removeId(id);
    const dismissedChanged = this.dismissedPassiveStates.delete(id);
    if (activeChanged || dismissedChanged) this.broadcast();
  }

  dismissInstance(instanceId: string): void {
    if (this.queue.remove(instanceId)) this.broadcast();
  }

  park(entry: ActiveAlert): void {
    this.dismissedPassiveStates.set(entry.id, entry);
  }

  markCopied(instanceId: string): void {
    const entry = this.queue.find(instanceId);
    if (entry) this.queue.update(instanceId, { ...entry.content, copied: true, copyFailed: false });
  }

  markCopyFailed(instanceId: string): void {
    const entry = this.queue.find(instanceId);
    if (entry) this.queue.update(instanceId, { ...entry.content, copyFailed: true });
  }

  rememberPassiveState(id: AlertId, content: AlertContent, removeActive = true): void {
    const existing = this.queue.state(id) ?? this.dismissedPassiveStates.get(id);
    const entry = this.queue.create(id, content, existing);
    if (!existing) entry.remainingMs = null;
    const removedActive = removeActive && this.queue.removeId(id);
    this.dismissedPassiveStates.set(id, entry);
    if (removedActive) this.broadcast();
  }

  clearRunScoped(): { changed: boolean; dismissed: AlertId[] } {
    let changed = this.queue.removeWhere((entry) => alertSpec(entry.id).scope === 'run');
    const dismissed: AlertId[] = [];
    for (const [id] of this.dismissedPassiveStates) {
      if (alertSpec(id).scope === 'run') {
        this.dismissedPassiveStates.delete(id);
        dismissed.push(id);
        changed = true;
      }
    }
    return { changed, dismissed };
  }

  private render(entry: ActiveAlert): FloatingBarAlert {
    return {
      instanceId: entry.instanceId,
      id: entry.id,
      title: this.message(entry.content.title),
      ...(entry.content.description
        ? { description: this.message(entry.content.description) }
        : {}),
      ...(entry.content.body ? { body: entry.content.body } : {}),
      ...(entry.content.presentation ? { presentation: entry.content.presentation } : {}),
      ...(entry.content.copied ? { copied: true } : {}),
      ...(entry.content.copyFailed ? { copyFailed: true } : {}),
      ...(entry.content.actionError
        ? { actionError: this.message(entry.content.actionError) }
        : {}),
      actions: entry.content.action
        ? [{ labelKey: entry.content.action.labelKey, action: entry.content.action.action }]
        : [],
    };
  }

  private message(spec: AlertTextSpec): AlertMessage {
    return { key: spec.key, ...(spec.values ? { values: spec.values } : {}) };
  }
}
