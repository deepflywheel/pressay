import {
  API_ERROR_ACTION,
  DESKTOP_LOGIN_CONTEXT_SCHEMA,
  DISPLAY_LOCALE_SCHEMA,
  LEGAL_VERSION,
  PRIVACY_VERSION,
  WEBSITE_LOGIN_RECEIPT_HEADER,
  WEBSITE_LOGIN_RECEIPT_SCHEMA,
  type ApiErrorCode,
  type ClientAction,
  type LegalAcceptance,
} from '@pressay/contracts';

/**
 * Process rules for the website login page.
 * The page component is only responsible for rendering (react/login-flow.tsx); the target for backtracking, error actions, and request semantics are all handled here, and can be tested individually.
 */

/** Google / Apple: Key for temporarily storing the return target during the round-trip period, read and then deleted. */
export const LOGIN_NEXT_KEY = 'pressay.login-next';
export const DESKTOP_LOGIN_KEY = 'pressay.desktop-login';

/** Capture the tab's intended handoff before the request. Only the successful
 * session creation response can mark this exact flow for automatic return. */
export function captureDesktopLogin(): ((response: Response) => void) | undefined {
  try {
    const next = safeNext(sessionStorage.getItem(LOGIN_NEXT_KEY));
    if (!next?.endsWith('/desktop-login/')) return;
    const saved = sessionStorage.getItem(DESKTOP_LOGIN_KEY);
    if (!saved) return;
    const context = DESKTOP_LOGIN_CONTEXT_SCHEMA.parse(JSON.parse(saved));
    return (response) => {
      try {
        const receipt = WEBSITE_LOGIN_RECEIPT_SCHEMA.safeParse(
          response.headers.get(WEBSITE_LOGIN_RECEIPT_HEADER),
        );
        if (
          response.status !== 204 ||
          !receipt.success ||
          context.expires <= Date.now() ||
          sessionStorage.getItem(LOGIN_NEXT_KEY) !== next ||
          sessionStorage.getItem(DESKTOP_LOGIN_KEY) !== saved
        )
          return;
        sessionStorage.setItem(
          DESKTOP_LOGIN_KEY,
          JSON.stringify({ ...context, fresh: true, loginReceipt: receipt.data }),
        );
      } catch {
        // A browser without storage can still finish the website login.
      }
    };
  } catch {
    return;
  }
}

/** The bounce target only accepts path with a domain-specific language prefix to prevent open redirection. */
export function safeNext(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path =
    /^\/(zh-hans|en|zh-hant)\/(?:(?:pricing|download|claim-pro|desktop-login|subscribe|billing-subscription)\/)?$/u;
  const order =
    /^\/(zh-hans|en|zh-hant)\/billing\/return\/\?orderId=[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  return path.test(value) || order.test(value) ? value : null;
}

type SessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Record the return target brought by the query string (ignore if storage is unavailable). */
export function rememberNext(storage: SessionStore, next: string | null): void {
  if (!next) return;
  try {
    storage.setItem(LOGIN_NEXT_KEY, next);
  } catch {
    /* Ignored in privacy mode. */
  }
}

/** Location after successful login: Temporary storage return target → Query string return target → Current language homepage; Temporary storage value is read and then deleted. */
export function loginDestination(
  storage: SessionStore,
  nextFromQuery: string | null,
  homePath: string,
): string {
  let stored: string | null = null;
  try {
    stored = storage.getItem(LOGIN_NEXT_KEY);
    storage.removeItem(LOGIN_NEXT_KEY);
  } catch {
    /* Store back to the query string and homepage when unavailable. */
  }
  return safeNext(stored) || nextFromQuery || homePath;
}

/**
 * Two situations where the entrance should not be revealed when the login page is displayed:
 * `oauth-callback` indicates authorization from Google/Apple. `app-email` indicates that the email was selected as the default setting on the app’s first screen, and the user is directed directly to the email interface upon login.
 * When selecting Google or Apple for the app, authorization is initiated directly from the transfer page, without going through the login page. Only `method` with the return jump target being the transfer page is recognized. Regular links cannot serve as entry points for users.
 *
 * This function is self-contained: the inline script (LOGIN_ARRIVAL_RUNTIME_SOURCE) is injected into the same source code before the first frame is displayed. The entrance to the first frame is hidden, and no separate system for judgment is maintained.
 */
export function loginArrival(search: string, hash: string): 'oauth-callback' | 'app-email' | null {
  if (/oauth_(ticket|error)=/u.test(hash)) return 'oauth-callback';
  const params = new URLSearchParams(search);
  return /^\/(zh-hans|en|zh-hant)\/desktop-login\/$/u.test(params.get('next') ?? '') &&
    params.get('method') === 'email'
    ? 'app-email'
    : null;
}

/** The first frame was written to `<html>` using an inline script. The entry point was hidden during the initial phase, and will be displayed later. After React took over, the changes were undone accordingly. */
export const LOGIN_ARRIVAL_ATTRIBUTE = 'data-login-arrival';

export const LOGIN_ARRIVAL_RUNTIME_SOURCE = `const loginArrival = ${loginArrival.toString()};`;

/** Legal consent recorded at login initiation: The first screen of the website and the first screen of the App display the same version. */
export function legalAcceptance(locale: string): LegalAcceptance {
  return {
    termsVersion: LEGAL_VERSION,
    privacyVersion: PRIVACY_VERSION,
    locale: DISPLAY_LOCALE_SCHEMA.parse(locale),
  };
}

/** Before sending the email code, unify and convert it to lowercase. */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** The failed action is derived only from the contract package `API_ERROR_ACTION`; the copy of the text is localized according to the code, and the server diagnosis message does not appear on the screen. */
export class RequestFailure extends Error {
  constructor(
    readonly action: ClientAction,
    message: string,
  ) {
    super(message);
  }
}

export interface LoginErrorCopy {
  readonly failed: string;
  readonly byCode: Partial<Record<ApiErrorCode, string>>;
}

/** Same-origin JSON request: Failed with RequestFailure (unregistered code considered a client-side defect), 204 returned null. */
export async function loginRequest<T>(
  url: string,
  copy: LoginErrorCopy,
  options: RequestInit = {},
  onSuccess?: (response: Response) => void,
): Promise<T | null> {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const code =
      payload &&
      typeof payload === 'object' &&
      'code' in payload &&
      typeof payload.code === 'string'
        ? payload.code
        : '';
    throw new RequestFailure(
      API_ERROR_ACTION[code as ApiErrorCode] ?? 'report_defect',
      copy.byCode[code as ApiErrorCode] ?? copy.failed,
    );
  }
  onSuccess?.(response);
  if (response.status === 204) return null;
  return response.json() as Promise<T>;
}

/** When pasting the verification code, remove non-digit characters first (then extract the first six digits from the input box); when entering word by word, reject non-digit characters using the digit pattern in the input box. */
export function digitsOnly(text: string): string {
  return text.replace(/\D/gu, '');
}

/** Text displayed on button during cooling period: `{label}` original text, `{seconds}` seconds remaining. */
export function countdownLabel(template: string, label: string, seconds: number): string {
  return template.replace('{label}', label).replace('{seconds}', String(seconds));
}
