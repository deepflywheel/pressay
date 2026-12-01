import { pkceChallenge, randomSecret } from './pkce.js';

/** Host-independent controller; all credentials remain in the owning trusted runtime. */
export function createDesktopOAuth<T>(ports: {
  returnUrl: string;
  start(input: {
    returnUrl: string;
    codeChallenge: string;
    flowId: string;
  }): Promise<{ authorizationUrl: string }>;
  open(url: string): Promise<unknown>;
  complete(input: { ticket: string; codeVerifier: string }): Promise<T>;
  accept(session: T): void;
  discard(session: T): Promise<unknown>;
}) {
  let generation = 0;
  let pending: { generation: number; verifier: string; flowId: string; expires: number } | null =
    null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    generation++;
    pending = null;
    clearTimeout(timer);
  };
  return {
    cancel,
    async start() {
      cancel();
      const current = {
        generation,
        verifier: randomSecret(),
        flowId: randomSecret(),
        expires: Date.now() + 600_000,
      };
      pending = current;
      timer = setTimeout(cancel, 600_000);
      timer.unref?.();
      try {
        const codeChallenge = await pkceChallenge(current.verifier);
        if (generation !== current.generation) return;
        const result = await ports.start({
          returnUrl: ports.returnUrl,
          codeChallenge,
          flowId: current.flowId,
        });
        if (generation !== current.generation) return;
        const url = new URL(result.authorizationUrl);
        if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth')
          throw new Error('Invalid authorization URL');
        await ports.open(url.toString());
      } catch (error) {
        if (generation !== current.generation) return;
        cancel();
        throw error;
      }
    },
    async receive(raw: string): Promise<boolean> {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return false;
      }
      const expected = new URL(ports.returnUrl);
      if (
        url.protocol !== expected.protocol ||
        url.host !== expected.host ||
        url.pathname !== expected.pathname ||
        url.search ||
        url.username ||
        url.password
      )
        return false;
      const params = new URLSearchParams(url.hash.slice(1));
      const current = pending;
      if (!current || Date.now() >= current.expires || params.get('oauth_flow') !== current.flowId)
        return false;
      pending = null;
      if (params.has('oauth_error')) {
        cancel();
        throw new Error('OAuth cancelled or failed');
      }
      const ticket = params.get('oauth_ticket');
      if (!ticket || !/^[A-Za-z0-9_-]{43}$/u.test(ticket)) {
        cancel();
        throw new Error('Invalid OAuth ticket');
      }
      try {
        const session = await ports.complete({ ticket, codeVerifier: current.verifier });
        if (generation !== current.generation) {
          await ports.discard(session).catch(() => undefined);
          return true;
        }
        cancel();
        ports.accept(session);
        return true;
      } catch (error) {
        if (generation !== current.generation) return false;
        cancel();
        throw error;
      }
    },
  };
}
