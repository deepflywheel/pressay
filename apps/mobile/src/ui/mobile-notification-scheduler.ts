import { NotificationScheduler, type NotificationEntry } from '@pressay/notifications';

export interface MobileToastContent {
  message: string;
  description?: string;
}
export type MobileToastEntry = NotificationEntry<string, MobileToastContent>;

/** Exclusive to each host app host; the component library only displays the current item. */
export class MobileNotificationScheduler {
  private readonly listeners = new Set<() => void>();
  private readonly queue = new NotificationScheduler<string, MobileToastContent>(
    (id) => ({ fifo: true, priority: 0, durationMs: id === 'read' ? 4000 : 1400 }),
    'mobile-app',
    () => this.commit(),
    () => performance.now(),
  );
  private visible = false;

  constructor() {
    this.queue.setVisible(false);
  }
  current(): MobileToastEntry | null {
    return this.visible ? this.queue.current() : null;
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  post(message: string, description?: string): void {
    this.queue.post(description ? 'read' : 'brief', {
      message,
      ...(description ? { description } : {}),
    });
    this.commit();
  }
  dismiss(instanceId: string): void {
    if (this.current()?.instanceId !== instanceId) return;
    this.queue.remove(instanceId);
    this.commit();
  }
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.queue.setVisible(visible);
    this.commit();
  }
  clear(): void {
    this.queue.clear();
    this.commit();
  }
  private commit(): void {
    if (this.queue.reconcileTimer()) return;
    for (const listener of this.listeners) listener();
  }
}
