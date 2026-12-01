import { randomUUID } from 'node:crypto';
import type { CreateClientEventBody } from '@pressay/contracts';
import type { OwnerGuard } from '@pressay/local-storage';
import type { ClientEventOutbox } from './schema.js';

type Entry = ClientEventOutbox['entries'][number];
export interface EventQueueDependencies {
  guard(): OwnerGuard;
  read(): ClientEventOutbox;
  write(value: ClientEventOutbox): void;
  token(): Promise<string | null>;
  send(token: string, body: CreateClientEventBody): Promise<{ ok: boolean }>;
  failed(): void;
}

/** Persist first, then send. Only removed after confirmation by the server. Check the account level on both sides of each await. */
export class ClientEventQueue {
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly deps: EventQueueDependencies) {}

  enqueue(body: CreateClientEventBody): Promise<void> {
    if (!('mode' in body)) throw new Error('Only run events can be queued');
    const guard = this.deps.guard();
    if (!guard.ownerId || !guard.valid()) return Promise.resolve();
    const pending = this.deps.read();
    const row: Entry = { id: randomUUID(), body };
    this.deps.write({ ...pending, entries: [...pending.entries, row] });
    return this.flush();
  }

  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.running) return this.running;
    this.running = this.drain()
      .catch(() => this.deps.failed())
      .finally(() => {
        this.running = null;
        // Fixed interval renewal; network recovery does not require relying on an online notification that may be lost at one time.
        if (this.deps.guard().ownerId) {
          this.timer = setTimeout(() => {
            void this.flush();
          }, 30_000);
          this.timer.unref?.();
        }
      });
    return this.running;
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async drain(): Promise<void> {
    const guard = this.deps.guard();
    if (!guard.ownerId || !guard.valid()) return;
    // One failure does not prevent other events; the same event will not be retried indefinitely within one round.
    for (const row of this.deps.read().entries) {
      const token = await this.deps.token();
      if (!token || !guard.valid()) return;
      const result = await this.deps.send(token, row.body).catch(() => ({ ok: false }));
      if (!guard.valid()) return;
      if (!result.ok) continue;
      const latest = this.deps.read();
      this.deps.write({
        ...latest,
        entries: latest.entries.filter((entry) => entry.id !== row.id),
      });
    }
  }
}
