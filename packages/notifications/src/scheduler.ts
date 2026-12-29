/** The scheduling kernel does not recognize the window, notification text, or business source; each exit has its own instance. */
interface NotificationPolicy {
  readonly fifo: boolean;
  readonly priority: number;
  readonly durationMs: number | null;
}

export interface NotificationEntry<Id extends string, Content> {
  readonly id: Id;
  readonly instanceId: string;
  readonly seq: number;
  readonly content: Content;
  remainingMs: number | null;
}

export class NotificationScheduler<Id extends string, Content> {
  private readonly fifo: NotificationEntry<Id, Content>[] = [];
  private readonly states = new Map<Id, NotificationEntry<Id, Content>>();
  private sequence = 0;
  private instance = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timedInstanceId: string | null = null;
  private startedAt = 0;
  private visible = true;

  constructor(
    private readonly policy: (id: Id) => NotificationPolicy,
    private readonly prefix: string,
    private readonly changed: () => void,
    private readonly now: () => number = () => Date.now(),
  ) {}

  create(
    id: Id,
    content: Content,
    previous?: NotificationEntry<Id, Content>,
  ): NotificationEntry<Id, Content> {
    return previous
      ? { ...previous, content, seq: ++this.sequence }
      : {
          id,
          content,
          instanceId: `${this.prefix}-${++this.instance}`,
          seq: ++this.sequence,
          remainingMs: this.policy(id).durationMs,
        };
  }

  post(id: Id, content: Content): NotificationEntry<Id, Content> {
    const entry = this.create(id, content);
    if (this.policy(id).fifo) this.fifo.push(entry);
    else this.states.set(id, entry);
    return entry;
  }

  entryForId(id: Id): NotificationEntry<Id, Content> | undefined {
    return this.states.get(id) ?? this.fifo.find((entry) => entry.id === id);
  }

  state(id: Id): NotificationEntry<Id, Content> | undefined {
    return this.states.get(id);
  }
  stateEntries(): IterableIterator<NotificationEntry<Id, Content>> {
    return this.states.values();
  }

  outranks(a: NotificationEntry<Id, Content>, b: NotificationEntry<Id, Content>): boolean {
    const difference = this.policy(a.id).priority - this.policy(b.id).priority;
    return difference !== 0 ? difference < 0 : a.seq > b.seq;
  }

  current(
    defer?: (entry: NotificationEntry<Id, Content>) => boolean,
    interrupts?: (entry: NotificationEntry<Id, Content>) => boolean,
  ): NotificationEntry<Id, Content> | null {
    const first = defer ? this.fifo.find((entry) => !defer(entry)) : this.fifo[0];
    if (first) return first;
    let best: NotificationEntry<Id, Content> | null = null;
    for (const entry of this.states.values()) {
      if (!best || this.outranks(entry, best)) best = entry;
    }
    return best && interrupts?.(best) ? best : (this.fifo[0] ?? best);
  }

  find(instanceId: string): NotificationEntry<Id, Content> | null {
    return (
      this.fifo.find((entry) => entry.instanceId === instanceId) ??
      [...this.states.values()].find((entry) => entry.instanceId === instanceId) ??
      null
    );
  }

  update(instanceId: string, content: Content): void {
    const index = this.fifo.findIndex((entry) => entry.instanceId === instanceId);
    if (index >= 0) {
      this.fifo[index] = { ...this.fifo[index]!, content };
      return;
    }
    for (const [id, entry] of this.states) {
      if (entry.instanceId === instanceId) {
        this.states.set(id, { ...entry, content });
        return;
      }
    }
  }

  removeWhere(predicate: (entry: NotificationEntry<Id, Content>) => boolean): boolean {
    let removed = false;
    for (let index = this.fifo.length - 1; index >= 0; index--) {
      if (predicate(this.fifo[index]!)) {
        this.fifo.splice(index, 1);
        removed = true;
      }
    }
    for (const [id, entry] of this.states) {
      if (predicate(entry)) {
        this.states.delete(id);
        removed = true;
      }
    }
    return removed;
  }

  remove(instanceId: string): boolean {
    return this.removeWhere((entry) => entry.instanceId === instanceId);
  }
  removeId(id: Id): boolean {
    return this.removeWhere((entry) => entry.id === id);
  }

  setVisible(visible: boolean): boolean {
    if (this.visible === visible) return false;
    this.visible = visible;
    return true;
  }

  /** The caller synchronizes the timing when submitting a presentation snapshot; the expiration callback requests another submission. */
  reconcileTimer(next: NotificationEntry<Id, Content> | null = this.current()): boolean {
    if (this.timer !== null && this.visible && next?.instanceId === this.timedInstanceId)
      return false;
    this.pause();
    if (!this.visible || !next || next.remainingMs === null) return false;
    if (next.remainingMs <= 0) {
      this.remove(next.instanceId);
      queueMicrotask(this.changed);
      return true;
    }
    const instanceId = next.instanceId;
    this.timedInstanceId = instanceId;
    this.startedAt = this.now();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timedInstanceId = null;
      this.startedAt = 0;
      if (this.remove(instanceId)) this.changed();
    }, next.remainingMs);
    return false;
  }

  pause(): void {
    if (this.timer === null || !this.timedInstanceId) return;
    clearTimeout(this.timer);
    const entry = this.find(this.timedInstanceId);
    if (entry && entry.remainingMs !== null) {
      entry.remainingMs = Math.max(0, entry.remainingMs - (this.now() - this.startedAt));
    }
    this.timer = null;
    this.timedInstanceId = null;
    this.startedAt = 0;
  }

  clear(): void {
    this.pause();
    this.fifo.length = 0;
    this.states.clear();
  }
}
