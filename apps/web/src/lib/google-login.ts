import { pkceChallenge, randomSecret } from '@deepflywheel/oauth/client';
import { captureDesktopLogin } from './login-flow';
import {
  GOOGLE_START_ENDPOINT,
  APPLE_START_ENDPOINT,
  CREATE_WEBSITE_SESSION_ENDPOINT,
  type GoogleStartBody,
  type LegalAcceptance,
} from '@pressay/contracts';
type Provider = 'google' | 'apple';
const keyFor = (provider: Provider) => `pressay.${provider}`;
async function jsonRequest(
  url: string,
  body: unknown,
  onSuccess?: (response: Response) => void,
): Promise<{ authorizationUrl: string }> {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('OAuth login failed');
  onSuccess?.(response);
  return response.status === 204 ? { authorizationUrl: '' } : response.json();
}
export async function startOAuthLogin(
  provider: Provider,
  legalAcceptance: LegalAcceptance,
  ports = {
    request: (body: GoogleStartBody) =>
      jsonRequest(
        `/api${(provider === 'apple' ? APPLE_START_ENDPOINT : GOOGLE_START_ENDPOINT).path}`,
        body,
      ),
    navigate: (url: string) => window.location.assign(url),
  },
  returnPath: string = window.location.pathname,
): Promise<void> {
  const KEY = keyFor(provider);
  sessionStorage.removeItem(keyFor(provider === 'apple' ? 'google' : 'apple'));
  const verifier = randomSecret();
  const flowId = randomSecret();
  sessionStorage.setItem(KEY, JSON.stringify({ verifier, flowId, expires: Date.now() + 600_000 }));
  try {
    // The backjump only lands on the login page (the server only recognizes /login/); the handover page directly initiates the process by explicitly passing the path to the login page.
    const returnUrl =
      window.location.origin + (returnPath.endsWith('/') ? returnPath : `${returnPath}/`);
    const result = await ports.request({
      client: 'web',
      returnUrl,
      codeChallenge: await pkceChallenge(verifier),
      flowId,
      legalAcceptance,
    });
    const url = new URL(result.authorizationUrl);
    if (
      url.origin !==
        (provider === 'apple' ? 'https://appleid.apple.com' : 'https://accounts.google.com') ||
      url.pathname !== (provider === 'apple' ? '/auth/authorize' : '/o/oauth2/v2/auth')
    )
      throw new Error('Invalid authorization URL');
    if (JSON.parse(sessionStorage.getItem(KEY) ?? 'null')?.flowId !== flowId) return;
    ports.navigate(result.authorizationUrl);
  } catch (error) {
    if (JSON.parse(sessionStorage.getItem(KEY) ?? 'null')?.flowId !== flowId) return;
    sessionStorage.removeItem(KEY);
    throw error;
  }
}
export async function finishOAuthLogin(
  hash: string,
  ports = {
    clear: () => history.replaceState(null, '', window.location.pathname),
    complete: (body: {
      grantType: 'google_oauth' | 'apple_oauth';
      ticket: string;
      codeVerifier: string;
    }) => jsonRequest(`/api${CREATE_WEBSITE_SESSION_ENDPOINT.path}`, body, captureDesktopLogin()),
  },
): Promise<boolean> {
  const params = new URLSearchParams(hash.slice(1));
  if (!params.has('oauth_ticket') && !params.has('oauth_error')) return false;
  ports.clear();
  // First associate the backtrack with the process, then decide which proof to consume: the previous round of late backtracks or repeated backtracks do not match the flow of the current proof.
  // Do not exchange or delete the current verifier; the correct backtrack reached later in the new process can still be exchanged. Proofs that are not understandable cannot be exchanged, so they are simply cleared away.
  const flow = params.get('oauth_flow');
  type Saved = { verifier: string; flowId: string; expires: number };
  const savedFor = (provider: Provider): Saved | null => {
    const raw = sessionStorage.getItem(keyFor(provider));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<Saved> | null;
      if (
        parsed &&
        typeof parsed.flowId === 'string' &&
        typeof parsed.verifier === 'string' &&
        typeof parsed.expires === 'number'
      )
        return parsed as Saved;
    } catch {
      /* Handle as unreadable below. */
    }
    sessionStorage.removeItem(keyFor(provider));
    return null;
  };
  const candidates = (['apple', 'google'] as const).map((provider) => ({
    provider,
    saved: savedFor(provider),
  }));
  const match = candidates.find(
    (candidate): candidate is { provider: Provider; saved: Saved } =>
      flow !== null && candidate.saved?.flowId === flow,
  );
  if (!match) throw new Error('Invalid OAuth callback');
  const { provider, saved } = match;
  sessionStorage.removeItem(keyFor(provider));
  const ticket = params.get('oauth_ticket');
  if (
    saved.expires <= Date.now() ||
    params.has('oauth_error') ||
    !ticket ||
    !/^[A-Za-z0-9_-]{43}$/.test(ticket)
  )
    throw new Error('Invalid OAuth callback');
  await ports.complete({
    grantType: provider === 'apple' ? 'apple_oauth' : 'google_oauth',
    ticket,
    codeVerifier: saved.verifier,
  });
  window.dispatchEvent(new Event('pressay:auth-changed'));
  return true;
}

export function startGoogleLogin(
  legal: LegalAcceptance,
  ports?: Parameters<typeof startOAuthLogin>[2],
): Promise<void> {
  return startOAuthLogin('google', legal, ports);
}
export const finishGoogleLogin = finishOAuthLogin;
