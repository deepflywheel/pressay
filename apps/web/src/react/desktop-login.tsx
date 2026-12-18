import { Button } from '@heroui/react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { mountDesktopLogin } from '../lib/desktop-login';
import { ACCOUNT_BODY, ACCOUNT_TITLE, AccountCard } from './account-card';
import { LinkButton } from './links';
import { PendingLabel, Waiting } from './waiting';
import { controlView, textView, type ControlState } from './view-state';

export interface DesktopLoginProps {
  readonly loginHref: string;
  readonly locale: string;
  readonly title: string;
  readonly body: string;
  readonly pending: string;
  /** Waiting text when directly requesting Google / Apple authorization, with `{provider}` placeholder. */
  readonly redirect: string;
  readonly accountTemplate: string;
  readonly open: string;
  readonly change: string;
  readonly failed: string;
  /** Pressay symbol, rendered by Astro's Brand component and passed in. */
  readonly children?: ReactNode;
}

const HIDDEN: ControlState = { hidden: true, disabled: false };

/**
 * App-initiated login handover page: Account page shared card (account-card.tsx), process located in lib/desktop-login.ts
 * This component only links the status text, "Open Pressay", "Change Account" (HeroUI Button), and the link back to the App to the React state.
 */
export default function DesktopLogin(props: DesktopLoginProps) {
  const [status, setStatus] = useState(props.pending);
  const [open, setOpen] = useState(HIDDEN);
  const [change, setChange] = useState(HIDDEN);
  const [back, setBack] = useState<ControlState & { href?: string }>(HIDDEN);
  const view = useMemo(
    () => ({
      status: textView(setStatus),
      open: controlView(HIDDEN, setOpen),
      change: controlView(HIDDEN, setChange),
      back: controlView(HIDDEN, setBack),
    }),
    [],
  );
  useEffect(() => {
    void mountDesktopLogin({
      loginHref: props.loginHref,
      locale: props.locale,
      redirectTemplate: props.redirect,
      accountTemplate: props.accountTemplate,
      failedText: props.failed,
      ...view,
    });
  }, [props.loginHref, props.locale, props.redirect, props.accountTemplate, props.failed, view]);
  // Confirm that both the account and authorization pages are at the page-level waiting state; then either change the account or a failure occurs in the same line.
  const waiting =
    status === props.pending ||
    ['Google', 'Apple'].some(
      (provider) => status === props.redirect.replace('{provider}', provider),
    );
  return (
    <AccountCard data-desktop-login>
      <div className="flex justify-center">{props.children}</div>
      <h1 className={ACCOUNT_TITLE}>{props.title}</h1>
      <p className={ACCOUNT_BODY}>{props.body}</p>
      {/* Page-level wait: HeroUI Spinner with a short status message; then the same line describes the account or failure. */}
      {waiting ? (
        <Waiting className="mt-5" data-status>
          {status}
        </Waiting>
      ) : (
        <p className="mt-5 text-sm break-all text-foreground" data-status role="status">
          {status}
        </p>
      )}
      <Button
        data-open
        hidden={open.hidden}
        isDisabled={open.disabled && !open.pending}
        isPending={open.pending}
        onPress={view.open.press}
        variant="primary"
        size="lg"
        fullWidth
        className="mt-5"
      >
        {({ isPending }) => <PendingLabel isPending={isPending}>{props.open}</PendingLabel>}
      </Button>
      <Button
        data-change-account
        hidden={change.hidden}
        isDisabled={change.disabled && !change.pending}
        isPending={change.pending}
        onPress={view.change.press}
        variant="outline"
        size="lg"
        fullWidth
        className="mt-3"
      >
        {({ isPending }) => <PendingLabel isPending={isPending}>{props.change}</PendingLabel>}
      </Button>
      {/* The address to return the App is determined by the page host (desktop-app-link.ts). There is no address before mounting; links without an address cannot be clicked. */}
      <LinkButton
        data-return
        hidden={back.hidden}
        href={back.href || undefined}
        variant="outline"
        size="lg"
        fullWidth
        className="mt-5"
      >
        {props.open}
      </LinkButton>
    </AccountCard>
  );
}
