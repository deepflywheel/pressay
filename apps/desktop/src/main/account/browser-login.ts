import { createHash, randomBytes } from 'node:crypto';
import type {
  CreateAuthSessionResponse,
  DesktopLoginMethod,
  DisplayLocale,
} from '@pressay/contracts';

export interface BrowserLoginPorts {
  open(url: string): Promise<unknown>;
  redeem(ticket: string, verifier: string): Promise<CreateAuthSessionResponse>;
  accept(data: CreateAuthSessionResponse): boolean;
  discard(data: CreateAuthSessionResponse): Promise<unknown>;
  now(): number;
}
/** One desktop-initiated login. Secrets and authorization are only stored in Main; all checks for the same object after await are performed. */
export function createBrowserLogin(ports: BrowserLoginPorts) {
  let pending: {
    flow: string;
    verifier: string;
    expires: number;
    protocol: string;
    busy: boolean;
  } | null = null;
  const cancel = () => {
    pending = null;
  };
  return {
    cancel,
    /** `method` is the entry point selected in the login window: the website directly leads to Google / Apple authorization or email procedures. */
    async start(
      origin: string,
      protocol: string,
      locale: DisplayLocale,
      method?: DesktopLoginMethod,
    ) {
      cancel();
      const verifier = randomBytes(32).toString('base64url');
      const flow = randomBytes(32).toString('base64url');
      const current = { verifier, flow, expires: ports.now() + 600_000, protocol, busy: false };
      pending = current;
      const prefix = { 'en-US': 'en', 'zh-CN': 'zh-hans', 'zh-TW': 'zh-hant' }[locale];
      const url = new URL(`/${prefix}/desktop-login/`, origin);
      url.hash = new URLSearchParams({
        flow,
        challenge: createHash('sha256').update(verifier).digest('base64url'),
        ...(method ? { method } : {}),
      }).toString();
      try {
        await ports.open(url.href);
      } catch (error) {
        if (pending === current) cancel();
        throw error;
      }
    },
    async receive(raw: string): Promise<boolean | 'ignored'> {
      const current = pending;
      if (!current || current.busy) return 'ignored';
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return 'ignored';
      }
      if (
        url.protocol !== `${current.protocol}:` ||
        url.host !== 'auth' ||
        url.pathname !== '/browser' ||
        url.search ||
        url.username ||
        url.password
      )
        return 'ignored';
      if (!url.hash) {
        cancel();
        return false;
      }
      const params = new URLSearchParams(url.hash.slice(1));
      const ticket = params.get('ticket');
      if (
        [...params.keys()].length !== 2 ||
        params.get('flow') !== current.flow ||
        !ticket ||
        !/^[A-Za-z0-9_-]{43}$/u.test(ticket)
      )
        return 'ignored';
      if (current.expires <= ports.now()) {
        cancel();
        return false;
      }
      current.busy = true;
      try {
        const data = await ports.redeem(ticket, current.verifier);
        if (pending !== current || current.expires <= ports.now()) {
          await ports.discard(data);
          return 'ignored';
        }
        pending = null;
        ports.accept(data);
        return true;
      } catch {
        if (pending !== current) return 'ignored';
        cancel();
        return false;
      } finally {
        current.busy = false;
      }
    },
  };
}
