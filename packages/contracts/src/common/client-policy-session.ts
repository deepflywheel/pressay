import { z } from 'zod';
import {
  CLIENT_POLICY_LINE_RESPONSE_SCHEMA,
  CLIENT_POLICY_SCHEMA,
  type ClientPolicy,
} from './client-policy.js';

export const CLIENT_POLICY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const CLIENT_POLICY_SNAPSHOT_SCHEMA = z.object({
  policy: CLIENT_POLICY_SCHEMA.nullable(),
  blocked: z.boolean(),
  dismissedAt: z.number().finite().nonnegative().nullable(),
});
export type ClientPolicySnapshot = z.infer<typeof CLIENT_POLICY_SNAPSHOT_SCHEMA>;

/** Latest rulings and closure times for each installation shared; account credentials and history are not involved in version limits. */
export class ClientPolicySession {
  private state: ClientPolicySnapshot;
  private pending: Promise<ClientPolicy | null> | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(
    cached: unknown,
    private readonly save: (snapshot: ClientPolicySnapshot) => void,
    private readonly read: () => Promise<ClientPolicy>,
  ) {
    const restored = CLIENT_POLICY_SNAPSHOT_SCHEMA.safeParse(cached);
    this.state = restored.success
      ? restored.data
      : { policy: null, blocked: false, dismissedAt: null };
  }

  snapshot = (): ClientPolicySnapshot => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(next: ClientPolicySnapshot): void {
    this.state = next;
    this.save(next);
    for (const listener of this.listeners) listener();
  }

  dismiss(): void {
    if (!this.state.blocked && this.state.policy?.status === 'deprecated') {
      this.publish({ ...this.state, dismissedAt: Date.now() });
    }
  }

  businessRejected(): Promise<ClientPolicy | null> {
    if (!this.state.blocked) this.publish({ ...this.state, blocked: true });
    // A previously issued strategy request cannot override a newly received business decision, regardless of the delay.
    this.pending = undefined;
    return this.check('manual');
  }

  check(reason: 'auto' | 'manual'): Promise<ClientPolicy | null> {
    const { blocked, dismissedAt } = this.state;
    if (
      reason === 'auto' &&
      !blocked &&
      dismissedAt !== null &&
      Date.now() - dismissedAt < CLIENT_POLICY_COOLDOWN_MS
    ) {
      return Promise.resolve(null);
    }
    if (this.pending) return this.pending;
    const job = this.read()
      .then((policy) => {
        if (this.pending !== job) return null;
        const confirmed = CLIENT_POLICY_SCHEMA.parse(policy);
        CLIENT_POLICY_LINE_RESPONSE_SCHEMA.parse(confirmed);
        const dismissedAt = this.state.dismissedAt;
        this.publish({
          policy: confirmed,
          blocked: confirmed.status === 'unsupported',
          dismissedAt:
            confirmed.status === 'unsupported' ||
            (dismissedAt !== null && Date.now() - dismissedAt >= CLIENT_POLICY_COOLDOWN_MS)
              ? null
              : dismissedAt,
        });
        return confirmed;
      })
      .catch(() => null)
      .finally(() => {
        if (this.pending === job) this.pending = undefined;
      });
    this.pending = job;
    return job;
  }
}
