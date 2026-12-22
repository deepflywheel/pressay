import {
  AUTH_USER_SCHEMA,
  DESKTOP_LOGIN_CONTEXT_SCHEMA,
  type DesktopLoginContext,
  CREATE_HANDOFF_TICKET_ENDPOINT,
  GET_WEBSITE_SESSION_ENDPOINT,
  WEBSITE_LOGIN_RECEIPT_HEADER,
  DELETE_WEBSITE_SESSION_ENDPOINT,
} from '@pressay/contracts';
import { desktopSchemeForHost } from './desktop-app-link';
import { startOAuthLogin } from './google-login';
import { DESKTOP_LOGIN_KEY as KEY, legalAcceptance, rememberNext } from './login-flow';

const SECRET = /^[A-Za-z0-9_-]{43}$/u;
/**
 * App (desktop and mobile) transition context. fragment refers to the method selected for flow, challenge, and login homepage.
 * The old version of the desktop does not include a method. The page path follows /desktop-login/, and the published desktop relies on it.
 */
export function readDesktopLogin(
  hash: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  now: number,
): DesktopLoginContext | null {
  try {
    const params = new URLSearchParams(hash.slice(1));
    if (hash) {
      const flow = params.get('flow');
      const challenge = params.get('challenge');
      const method = params.get('method');
      if (
        [...params.keys()].length !== (method === null ? 2 : 3) ||
        !flow ||
        !challenge ||
        !SECRET.test(flow) ||
        !SECRET.test(challenge) ||
        (method !== null && method !== 'google' && method !== 'apple' && method !== 'email')
      ) {
        storage.removeItem(KEY);
        return null;
      }
      const context: DesktopLoginContext = {
        flow,
        challenge,
        expires: now + 600_000,
        ...(method ? { method } : {}),
      };
      storage.setItem(KEY, JSON.stringify(context));
      return context;
    }
    const saved = DESKTOP_LOGIN_CONTEXT_SCHEMA.parse(JSON.parse(storage.getItem(KEY) ?? 'null'));
    if (
      saved &&
      SECRET.test(saved.flow) &&
      SECRET.test(saved.challenge) &&
      Number.isFinite(saved.expires) &&
      saved.expires > now &&
      saved.expires <= now + 600_000
    )
      return saved;
    storage.removeItem(KEY);
  } catch {
    try {
      storage.removeItem(KEY);
    } catch {
      /* storage unavailable */
    }
  }
  return null;
}

/** `pending` Marked as a pending request initiated by this control and still in progress: The page is indicated with a pending circle provided by the HeroUI button, while another control is only disabled. */
type Control = {
  hidden: boolean;
  disabled: boolean;
  pending?: boolean;
  addEventListener(type: 'click', listener: () => void): void;
};

/**
 * Several sections of the handover page that have been rewritten by the process, along with three paragraphs of text. Only describe the attributes used in the process: implemented in state by React components in the browser.
 * (react/desktop-login.tsx), directly using DOM nodes in testing.
 */
export interface DesktopLoginView {
  readonly loginHref: string;
  /** Page language (display language), legal consent should be recorded along with the authorization initiated directly. */
  readonly locale: string;
  /** Waiting text when directly requesting Google / Apple authorization, with `{provider}` placeholder. */
  readonly redirectTemplate: string;
  readonly accountTemplate: string;
  readonly failedText: string;
  readonly status: { textContent: string | null };
  readonly open: Control;
  readonly change: Control;
  readonly back: { hidden: boolean; href: string };
}

export async function mountDesktopLogin(view: DesktopLoginView): Promise<void> {
  const { status, open, change, back } = view;
  const hash = location.hash;
  history.replaceState(null, '', location.pathname);
  const context = readDesktopLogin(hash, sessionStorage, Date.now());
  const scheme = desktopSchemeForHost(location.hostname);
  if (scheme) back.href = `${scheme}://auth/browser`;
  const fail = () => {
    status.textContent = view.failedText;
    back.hidden = !scheme;
  };
  if (!context || !scheme) {
    fail();
    return;
  }
  // A restored page or a late response must not resume an older handoff in this tab.
  const isCurrent = () => {
    const saved = readDesktopLogin('', sessionStorage, Date.now());
    return (
      saved?.flow === context.flow &&
      saved.challenge === context.challenge &&
      saved.expires === context.expires
    );
  };
  // Consume the one-shot receipt before waiting for the browser session.
  // A redirect to sign in alone is never evidence that this tab signed in.
  const saveForManualHandoff = () => {
    try {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({
          flow: context.flow,
          challenge: context.challenge,
          expires: context.expires,
        }),
      );
      return true;
    } catch {
      return false;
    }
  };
  const autoReceipt = context.fresh && saveForManualHandoff() ? context.loginReceipt : undefined;
  const login = async (method?: DesktopLoginContext['method']) => {
    if (!isCurrent()) return fail();
    saveForManualHandoff();
    if (method === 'google' || method === 'apple') {
      // The first screen of the app is the entry point for clicks: this page directly initiates authorization, without showing a login page first. After authorization, the user is redirected back to the login page (the server recognizes it only as a login page).
      // Return to this tab page by temporarily jumping back to the target. If the initiation fails, return to the login page, and the user can choose an entrance by themselves.
      status.textContent = view.redirectTemplate.replace(
        '{provider}',
        method === 'google' ? 'Google' : 'Apple',
      );
      rememberNext(sessionStorage, location.pathname);
      try {
        await startOAuthLogin(method, legalAcceptance(view.locale), undefined, view.loginHref);
        return;
      } catch {
        if (!isCurrent()) return fail();
      }
    }
    location.replace(
      `${view.loginHref}?${new URLSearchParams({ next: location.pathname, ...(method === 'email' ? { method } : {}) })}`,
    );
  };
  const session = await fetch(`/api${GET_WEBSITE_SESSION_ENDPOINT.path}`, {
    credentials: 'same-origin',
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (session?.status === 401) {
    await login(context.method);
    return;
  }
  if (!session?.ok) {
    fail();
    return;
  }
  const body = await session.json().catch(() => null);
  const user = AUTH_USER_SCHEMA.safeParse(body?.user);
  if (!user.success || !isCurrent()) {
    fail();
    return;
  }
  status.textContent = view.accountTemplate.replace('{email}', body.user.email);
  open.hidden = false;
  change.hidden = false;
  change.addEventListener('click', async () => {
    if (!isCurrent()) return fail();
    change.disabled = open.disabled = true;
    change.pending = true;
    try {
      const result = await fetch(`/api${DELETE_WEBSITE_SESSION_ENDPOINT.path}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(10000),
      });
      if (!result.ok && result.status !== 401) throw new Error();
      window.dispatchEvent(new Event('pressay:auth-changed'));
      // Number switching follows the same method selected on the app's first screen: users who select Google will directly go to Google after switching numbers, without returning to the selection page.
      await login(context.method);
    } catch {
      fail();
      change.disabled = open.disabled = false;
      change.pending = false;
    }
  });
  const handoff = async () => {
    open.disabled = change.disabled = true;
    open.pending = true;
    try {
      if (!isCurrent()) return fail();
      const response = await fetch(`/api${CREATE_HANDOFF_TICKET_ENDPOINT.path}`, {
        method: 'POST',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(10000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ codeChallenge: context.challenge, expectedUserId: user.data.id }),
      });
      if (response.status === 401) {
        await login();
        return;
      }
      const issued = await response.json();
      if (!response.ok || !SECRET.test(issued.ticket) || !isCurrent()) throw new Error();
      location.assign(`${scheme}://auth/browser#flow=${context.flow}&ticket=${issued.ticket}`);
    } catch {
      fail();
    } finally {
      open.disabled = change.disabled = false;
      open.pending = false;
    }
  };
  open.addEventListener('click', () => void handoff());
  // Session created in this process: The account is the one the user just logged in to, and the ticket is directly sent back to the App. Only this one ticket is signed, and after reloading, return to click to confirm.
  // "Open Pressay" is still visible: automatically triggers when blocked by the browser (external protocol jump without a gesture) and allows the user to click to proceed.
  if (autoReceipt && session.headers.get(WEBSITE_LOGIN_RECEIPT_HEADER) === autoReceipt) {
    await handoff();
  }
}
