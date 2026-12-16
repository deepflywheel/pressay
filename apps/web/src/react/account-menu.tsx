import { Avatar, AlertDialog, Button, Dropdown, Header } from '@heroui/react';
import { useEffect, useRef, useState } from 'react';

import { PendingLabel } from './waiting';

export interface AccountMenuProps {
  readonly accountLabel: string;
  readonly billingLabel?: string;
  readonly billingHref?: string;
  readonly signOutLabel: string;
  readonly signOutTitle: string;
  readonly signOutBody: string;
  readonly signOutConfirm: string;
  readonly cancelLabel: string;
  readonly avatarEndpoint: string;
  readonly sessionEndpoint: string;
  readonly deleteEndpoint: string;
  readonly deleteMethod: string;
}

/** The mouse will briefly cross the boundary when moving from the profile to the menu: there is a slight delay before retracting, allowing for this brief gap. */
export const HOVER_CLOSE_DELAY_MS = 150;

/**
 * Page header account entry. Login state is determined only by the same-origin Cookie session:
 * When logged in, the page header downloads, replacing the CTA with a user icon. The menu expands when hovered, and the avatar and menu area retracts. Inside, there are an email option and a "Log Out" button.
 * Log out after confirmation via HeroUI AlertDialog. After confirmation, delete the session according to the contract. Stay on the current page and only refresh the login status.
 * When the session is unavailable or not logged in, nothing is rendered, and the page header remains in its public state.
 */
export default function AccountMenu(props: AccountMenuProps) {
  const [avatar, setAvatar] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const closeTimer = useRef(0);

  useEffect(() => {
    let generation = 0;
    const refresh = async () => {
      const current = ++generation;
      setAvatar(null);
      const response = await fetch(props.sessionEndpoint, { credentials: 'same-origin' }).catch(
        () => null,
      );
      const payload = response?.ok ? await response.json().catch(() => null) : null;
      if (current !== generation) return;
      const user = payload?.user;
      const download = document.querySelector<HTMLElement>('header [data-mac-download]');
      if (download) download.hidden = Boolean(response?.ok);
      setEmail(response?.ok ? (typeof user?.email === 'string' ? user.email : '') : null);
      if (user?.avatarVersion)
        setAvatar(props.avatarEndpoint + '?v=' + encodeURIComponent(user.avatarVersion));
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      generation++;
      window.removeEventListener('focus', refresh);
      window.clearTimeout(closeTimer.current);
    };
  }, [props.sessionEndpoint, props.avatarEndpoint]);

  if (email === null) return null;

  const hoverOpen = () => {
    window.clearTimeout(closeTimer.current);
    setMenuOpen(true);
  };
  const hoverClose = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setMenuOpen(false), HOVER_CLOSE_DELAY_MS);
  };
  const signOut = async () => {
    setBusy(true);
    try {
      const response = await fetch(props.deleteEndpoint, {
        method: props.deleteMethod,
        credentials: 'same-origin',
      });
      // 401: Indicates that the session does not exist; the goal of exiting has been achieved. Stay on the current page and refresh to return to the logged-out state.
      if (response.ok || response.status === 401) {
        setAvatar(null);
        setEmail(null);
        window.dispatchEvent(new Event('pressay:auth-changed'));
        window.location.reload();
        return;
      }
    } catch {
      /* Network failure: Retain login state, allow re-click. */
    }
    setBusy(false);
  };

  return (
    <div data-session-menu onMouseEnter={hoverOpen} onMouseLeave={hoverClose}>
      <Dropdown isOpen={menuOpen} onOpenChange={setMenuOpen}>
        {/* The language icon is also a page header sm tertiary icon button. */}
        <Button isIconOnly variant="tertiary" size="sm" aria-label={props.accountLabel}>
          <Avatar className="size-5" key={avatar}>
            {avatar ? <Avatar.Image src={avatar} alt="" /> : null}
            <Avatar.Fallback>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <circle cx="10" cy="7" r="3.4" stroke="currentColor" strokeWidth="1.5" />
                <path
                  d="M3.8 17c.9-3 3.2-4.6 6.2-4.6s5.3 1.6 6.2 4.6"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </Avatar.Fallback>
          </Avatar>
        </Button>
        {/* Modal: No full-screen overlay, allowing the pointer to move continuously between the avatar and the menu; retracts when the cursor leaves the hover area. */}
        <Dropdown.Popover
          placement="bottom end"
          isNonModal
          onMouseEnter={hoverOpen}
          onMouseLeave={hoverClose}
        >
          <Dropdown.Menu
            aria-label={props.accountLabel}
            onAction={(key) => {
              setMenuOpen(false);
              if (key === 'sign-out') setConfirming(true);
            }}
          >
            <Dropdown.Section>
              <Header data-session-email data-user-content className="max-w-[260px] truncate">
                {email}
              </Header>
              {props.billingHref && props.billingLabel ? (
                <Dropdown.Item id="billing" href={props.billingHref} textValue={props.billingLabel}>
                  {props.billingLabel}
                </Dropdown.Item>
              ) : null}
              <Dropdown.Item id="sign-out" textValue={props.signOutLabel} data-sign-out>
                {props.signOutLabel}
              </Dropdown.Item>
            </Dropdown.Section>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
      <AlertDialog isOpen={confirming} onOpenChange={setConfirming}>
        <AlertDialog.Backdrop isDismissable isKeyboardDismissDisabled={false}>
          <AlertDialog.Container>
            {/*
              Refer to the Sign out example in HeroUI AlertDialog's "Statuses" section: width 400, close button in the top right.
              Accent status icon, title, text; cancel on the left, primary log out on the right; cancel by clicking the mask or Esc; the log out button turns around during submission.
            */}
            <AlertDialog.Dialog className="sm:max-w-[400px]" data-sign-out-dialog>
              <AlertDialog.CloseTrigger />
              <AlertDialog.Header>
                <AlertDialog.Icon status="accent" />
                <AlertDialog.Heading>{props.signOutTitle}</AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <p>{props.signOutBody}</p>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button slot="close" variant="tertiary" data-sign-out-cancel>
                  {props.cancelLabel}
                </Button>
                <Button
                  variant="primary"
                  isPending={busy}
                  onPress={() => void signOut()}
                  data-sign-out-confirm
                >
                  {({ isPending }) => (
                    <PendingLabel isPending={isPending}>{props.signOutConfirm}</PendingLabel>
                  )}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
    </div>
  );
}
