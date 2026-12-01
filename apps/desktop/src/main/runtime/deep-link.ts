/**
 * Deep Chain Analysis.
 *
 * `pressay://` Triggered from the web interface: verifying email, navigating from the help center to a specific setting.
 * In macOS, the same link has two delivery paths—the application is running under `open-url`.
 * During cold start, it is passed as a command line parameter to argv. The second instance also passes argv to the first one.
 * If only one of them is true, then the other statement is "Nothing happened after clicking the link".
 *
 * This section only provides parsing, without interacting with windows: Routing decisions depend on the login state and are the responsibility of the index.ts.
 */

export const DEEP_LINK_PROTOCOL = 'pressay:';

export type DeepLinkTarget =
  /** Account-related: Whether login or main interface is displayed depends on the current login state. */
  | { readonly kind: 'auth' }
  | { readonly kind: 'onboarding' }
  | { readonly kind: 'hub'; readonly route: string };

/** Pages in the Hub that can be directly accessed by deep links. Pages not in the table should be redirected to the homepage, rather than being inaccessible. */
const HUB_SECTIONS = new Set(['home', 'history', 'dictionary', 'settings']);

export function parseDeepLink(
  rawUrl: string,
  protocol: string = DEEP_LINK_PROTOCOL,
): DeepLinkTarget | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== protocol) return null;

  // `pressay://settings` settings are located on the host, `pressay:///settings` settings are located on the path.
  // Both the user and the backend can write the documentation, so we will use the first paragraph for consistency.
  const section = (
    url.hostname ||
    url.pathname.split('/').filter(Boolean)[0] ||
    'home'
  ).toLowerCase();

  if (section === 'auth') return { kind: 'auth' };
  if (section === 'onboarding') return { kind: 'onboarding' };
  return { kind: 'hub', route: HUB_SECTIONS.has(section) ? `/${section}` : '/home' };
}

/**
 * Extract deep links from argv.
 *
 * It cannot be assumed to be in a fixed position: Electron will insert switches like `--user-data-dir` into the argv.
 * The number of parameters also differs before and after packaging. Matching based on the protocol header is the only reliable approach.
 */
export function findDeepLinkInArgv(
  argv: readonly string[],
  protocol: string = DEEP_LINK_PROTOCOL,
): string | null {
  return argv.find((argument) => argument.startsWith(`${protocol}//`)) ?? null;
}

/**
 * The website triggers the deep chain of the ticket: handoff → `pressay://auth/handoff#ticket=<43-character base64url>`.
 *
 * Adhere to the same set of rules as Google: precisely compare protocol, host, and path item by item. Credentials are read only from the fragment.
 * Reject any query, username, password, or second fragment key—anything extra has no legitimate source.
 * Only parsing, no network interaction; ticket exchange and session splitting are handled by auth-store and index.ts.
 */
export function parseHandoffTicket(
  rawUrl: string,
  protocol: string = DEEP_LINK_PROTOCOL,
): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== protocol || url.host !== 'auth' || url.pathname !== '/handoff') return null;
  if (url.search || url.username || url.password) return null;
  const params = new URLSearchParams(url.hash.slice(1));
  const keys = [...params.keys()];
  if (keys.length !== 1 || keys[0] !== 'ticket') return null;
  const ticket = params.get('ticket');
  return ticket && /^[A-Za-z0-9_-]{43}$/u.test(ticket) ? ticket : null;
}
