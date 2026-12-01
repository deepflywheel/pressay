import { ALERT_DURATION_MS, type AlertLevel, type AlertMessage } from '../../../shared/alerts.js';
import { NotificationScheduler, type NotificationEntry } from '@pressay/notifications';

export interface InAppNotificationContent {
  readonly title: AlertMessage;
  readonly description?: AlertMessage;
  readonly level: AlertLevel;
}
export type InAppNotification = NotificationEntry<string, InAppNotificationContent>;

/** Exclusive instance of Hub documentation; no migration of existing pages this round, no addition of new business messages. */
export class InAppNotificationScheduler {
  private readonly listeners = new Set<() => void>();
  private readonly queue = new NotificationScheduler<string, InAppNotificationContent>(
    () => ({ fifo: true, priority: 0, durationMs: ALERT_DURATION_MS.read }),
    'in-app',
    () => this.commit(),
  );
  private snapshot: InAppNotification | null = null;

  readonly current = (): InAppNotification | null => this.snapshot;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  post(id: string, content: InAppNotificationContent): string {
    const previous = this.queue.entryForId(id);
    if (previous && JSON.stringify(previous.content) === JSON.stringify(content))
      return previous.instanceId;
    this.queue.removeId(id);
    const entry = this.queue.post(id, content);
    this.commit();
    return entry.instanceId;
  }

  dismiss(instanceId: string): void {
    if (this.queue.remove(instanceId)) this.commit();
  }

  setVisible(visible: boolean): void {
    if (this.queue.setVisible(visible)) this.commit();
  }

  /** Only timing is displayed when the adaptation is mounted; clearing does not destroy the instances that React StrictMode re-mounts and should continue to be used. */
  pause(): void {
    this.queue.pause();
  }

  clear(): void {
    this.queue.clear();
    this.commit();
  }

  private commit(): void {
    if (this.queue.reconcileTimer()) return;
    this.snapshot = this.queue.current();
    for (const listener of this.listeners) listener();
  }
}
