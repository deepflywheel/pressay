/**
 * Client version governance for HarmonyOS (Android `PressayVersionPolicy`): the main app and the input method
 * share one ruling. They run in separate processes here, so the snapshot lives in the shared group directory
 * (`client-policy.json`) instead of in-process preferences, and each side re-reads it when it needs it.
 *
 * Snapshot: `{blocked, policy, dismissedAt}`, the same shape as JS `CLIENT_POLICY_SNAPSHOT_SCHEMA`.
 * - `GET /api/client-policy` with `X-DF-Client: pressay-harmony/<version>` refreshes it;
 * - a 403 `client_unsupported` from any Pressay API marks it blocked at once ("rejected") and re-checks;
 * - "Remind me later" on a recommended update silences it for 24 hours.
 */
import bundleManager from '@ohos.bundle.bundleManager';
import http from '@ohos.net.http';
import util from '@ohos.util';
import { PressayStore } from './PressayStore';

export const CLIENT_KIND = 'pressay-harmony';
/** Contract `CLIENT_DOWNLOAD_URLS['pressay-harmony']`: a policy pointing anywhere else is not ours. */
export const CLIENT_DOWNLOAD_URL = 'https://pressay.ai/en/download/';
const FILE_CLIENT_POLICY = 'client-policy.json';
const DISMISS_MS = 86_400_000;
const VERSION_NUMBER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

const bundle = bundleManager.getBundleInfoForSelfSync(
  bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION,
);
export const CLIENT_VERSION = bundle.versionName.replace(/-(dev|qa)$/, '');
export const CLIENT_HEADER = `${CLIENT_KIND}/${CLIENT_VERSION}`;
/** Same base as the rest of the app: a debug HAP talks to the development server through `hdc rport 10040`. */
const API_BASE_URL =
  bundle.appInfo?.debug === true ? 'http://127.0.0.1:10040' : 'https://api.pressay.ai';

export interface ClientPolicySnapshot {
  blocked: boolean;
  policy: Record<string, unknown> | null;
  dismissedAt: number | null;
}

export type PolicyReason = 'auto' | 'manual' | 'rejected';

function empty(): ClientPolicySnapshot {
  return { blocked: false, policy: null, dismissedAt: null };
}

/** minimumVersion <= recommendedVersion, both x.y.z (contract `client-policy.version-lines`). */
export function validLines(policy: Record<string, unknown>): boolean {
  const minimum = String(policy.minimumVersion ?? '');
  const recommended = String(policy.recommendedVersion ?? '');
  if (!VERSION_NUMBER.test(minimum) || !VERSION_NUMBER.test(recommended)) return false;
  const upper = recommended.split('.');
  const lower = minimum.split('.');
  for (let index = 0; index < lower.length; index++) {
    if (lower[index].length !== upper[index].length)
      return lower[index].length < upper[index].length;
    if (lower[index] !== upper[index]) return lower[index] < upper[index];
  }
  return true;
}

export class ClientPolicy {
  /** In-flight request of this process; concurrent checks share its result. */
  private static current: Promise<Record<string, unknown> | null> | null = null;

  constructor(private readonly store: PressayStore) {}

  private get file(): string {
    return `${this.store.root}/${FILE_CLIENT_POLICY}`;
  }

  /** The persisted snapshot. A policy for another download channel is not trusted, but a known block stays. */
  cached(): ClientPolicySnapshot {
    // A failed rejection write must not make the previous supported snapshot authoritative.
    if (this.store.statePending(this.file)) return { ...empty(), blocked: true };
    const raw = this.store.readText(this.file);
    if (!raw) return empty();
    try {
      const value = JSON.parse(raw) as Record<string, unknown>;
      const blocked = value.blocked === true;
      const policy =
        value.policy && typeof value.policy === 'object'
          ? (value.policy as Record<string, unknown>)
          : null;
      if (policy && policy.downloadUrl !== CLIENT_DOWNLOAD_URL) return { ...empty(), blocked };
      const dismissedAt = typeof value.dismissedAt === 'number' ? value.dismissedAt : null;
      return { blocked, policy, dismissedAt };
    } catch {
      return empty();
    }
  }

  cachedJson(): string {
    return JSON.stringify(this.cached());
  }

  blocked(): boolean {
    return this.cached().blocked;
  }

  /** Recommended update shown and not silenced (Android `reflectVersionPolicy`). */
  recommended(): boolean {
    const snapshot = this.cached();
    return (
      !snapshot.blocked && snapshot.dismissedAt === null && snapshot.policy?.status === 'deprecated'
    );
  }

  private save(next: ClientPolicySnapshot): boolean {
    const json = JSON.stringify(next);
    if (!next.blocked && !this.store.statePending(this.file))
      return this.store.writeAtomic(this.file, json);
    try {
      this.store.writeState(this.file, json);
      return true;
    } catch {
      return false;
    }
  }

  /** "Remind me later": only a recommended update can be silenced, never a block. */
  dismiss(): ClientPolicySnapshot {
    try {
      return this.store.withLock('client-policy.lock', () => {
        const snapshot = this.cached();
        if (!snapshot.blocked && snapshot.policy?.status === 'deprecated') {
          snapshot.dismissedAt = Date.now();
          if (!this.save(snapshot)) return this.cached();
        }
        return snapshot;
      });
    } catch {
      return this.cached();
    }
  }

  /**
   * Refresh from the server. "auto" within 24 h of a dismissal does nothing; "rejected" (the server refused
   * this build) marks it blocked before asking. Resolves to the accepted policy, or null.
   */
  check(reason: PolicyReason): Promise<Record<string, unknown> | null> {
    const snapshot = this.cached();
    if (
      reason === 'auto' &&
      !snapshot.blocked &&
      snapshot.dismissedAt !== null &&
      Date.now() - snapshot.dismissedAt < DISMISS_MS
    ) {
      return Promise.resolve(null);
    }
    if (reason !== 'rejected' && ClientPolicy.current) return ClientPolicy.current;
    // Another process can start a newer check even when this process has no new request.
    // Persist the turn before fetching, including when a rejection merely reasserts an existing block.
    const turnFile = `${this.file}.turn`;
    const turn = util.generateRandomUUID(false);
    const request: Promise<Record<string, unknown> | null> = this.store
      .withPolicyLock(() => {
        // Publication and rejection are one critical section across the app and the IME.
        const published = this.store.writeAtomic(turnFile, turn);
        if (reason === 'rejected') {
          this.save({ ...this.cached(), blocked: true, dismissedAt: null });
          if (!published) this.store.remove(turnFile);
        }
        return published;
      })
      .then(async (published) => {
        if (!published) return null;
        const candidate = await this.fetch();
        return this.store.withPolicyLock(() => {
          if (ClientPolicy.current !== request || this.store.readText(turnFile) !== turn)
            return null;
          return this.finish(candidate);
        });
      })
      .catch(() => null);
    ClientPolicy.current = request;
    void request.finally(() => {
      if (ClientPolicy.current === request) ClientPolicy.current = null;
    });
    return request;
  }

  private fetch(): Promise<Record<string, unknown> | null> {
    const client = http.createHttp();
    return client
      .request(`${API_BASE_URL}/api/client-policy`, {
        method: http.RequestMethod.GET,
        header: { 'X-DF-Client': CLIENT_HEADER },
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 15_000,
        readTimeout: 15_000,
      })
      .then(
        (response) => {
          client.destroy();
          if (response.responseCode < 200 || response.responseCode >= 300) return null;
          try {
            return JSON.parse(String(response.result)) as Record<string, unknown>;
          } catch {
            return null;
          }
        },
        () => {
          client.destroy();
          return null;
        },
      );
  }

  private finish(candidate: Record<string, unknown> | null): Record<string, unknown> | null {
    const policy =
      candidate &&
      candidate.downloadUrl === CLIENT_DOWNLOAD_URL &&
      validLines(candidate) &&
      ['supported', 'deprecated', 'unsupported'].includes(String(candidate.status))
        ? candidate
        : null;
    if (policy) {
      const next = this.cached();
      next.policy = policy;
      next.blocked = policy.status === 'unsupported';
      if (
        next.blocked ||
        (next.dismissedAt !== null && Date.now() - next.dismissedAt >= DISMISS_MS)
      )
        next.dismissedAt = null;
      if (!this.save(next)) return null;
    }
    return policy;
  }
}

/** A Pressay API answer that means "this build is no longer allowed". */
export function isClientUnsupported(status: number, body: string): boolean {
  if (status !== 403) return false;
  try {
    return (JSON.parse(body) as { code?: unknown }).code === 'client_unsupported';
  } catch {
    return false;
  }
}
