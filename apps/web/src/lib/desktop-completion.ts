import { desktopSchemeForHost } from './desktop-app-link';

interface CompletionCopy {
  ready: string;
  hint: string;
  invalid: string;
  failed: string;
  cancelled: string;
}
export function mountDesktopCompletion(input: {
  deletion?: boolean;
  hash: string;
  app: string | null;
  hostname: string;
  clear(): void;
  open(url: string): void;
  /** Only these properties are used: the React component is implemented with state in the browser (react/desktop-completion.tsx), and the DOM nodes are used directly in the tests. */
  title: { textContent: string | null };
  message: { textContent: string | null };
  button: { hidden: boolean; addEventListener(type: 'click', listener: () => void): void };
  copy: CompletionCopy;
}): void {
  const fragment = new URLSearchParams(input.hash.slice(1));
  input.clear();
  const flow = fragment.get('oauth_flow');
  const ticket = fragment.get('oauth_ticket');
  const error = fragment.get('oauth_error');
  const secret = /^[A-Za-z0-9_-]{43}$/u;
  const protocol = desktopSchemeForHost(input.hostname, input.app);
  const valid =
    protocol &&
    flow &&
    secret.test(flow) &&
    (ticket ? secret.test(ticket) && !error : error === 'cancelled' || error === 'failed') &&
    [...fragment.keys()].every((key) =>
      ['oauth_flow', 'oauth_ticket', 'oauth_error'].includes(key),
    ) &&
    [...new Set(fragment.keys())].length === [...fragment.keys()].length;
  if (!protocol) {
    input.message.textContent = input.copy.invalid;
    return;
  }
  const recoveryTarget = `${protocol}://auth/${input.deletion ? 'browser' : 'google'}`;
  let target = valid ? `${recoveryTarget}#${fragment}` : recoveryTarget;
  if (input.deletion && valid)
    target = recoveryTarget + '#flow=' + flow + (ticket ? '&ticket=' + ticket : '&error=' + error);
  input.button.hidden = false;
  const open = () => input.open(target);
  input.button.addEventListener('click', open);
  if (!valid) {
    input.message.textContent = input.copy.invalid;
    return;
  }
  input.title.textContent = error ? input.copy[error as 'cancelled' | 'failed'] : input.copy.ready;
  input.message.textContent = error ? input.copy.invalid : input.copy.hint;
  // Commit the browser document before asking the OS to open the external protocol.
  setTimeout(open, 250);
  setTimeout(() => {
    target = recoveryTarget;
    input.message.textContent = input.copy.invalid;
  }, 60_000);
}
