import { Button } from '@heroui/react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { mountDesktopCompletion } from '../lib/desktop-completion';
import { ACCOUNT_BODY, ACCOUNT_TITLE, AccountCard } from './account-card';
import { Waiting } from './waiting';
import { controlView, textView, type ControlState } from './view-state';

export interface DesktopCompletionCopy {
  readonly title: string;
  readonly pending: string;
  readonly deletionHint?: string;
  readonly deletionError?: string;
  readonly ready: string;
  readonly hint: string;
  readonly open: string;
  readonly invalid: string;
  readonly failed: string;
  readonly cancelled: string;
}

const HIDDEN: ControlState = { hidden: true, disabled: false };

/**
 * Desktop Login Completion Page: Account page shared card (account-card.tsx); The process is in lib/desktop-completion.ts. This component only includes the title and description.
 * Open Pressay (HeroUI Button) receives state from React.
 */
export default function DesktopCompletion({
  copy,
  children,
}: {
  readonly copy: DesktopCompletionCopy;
  readonly children?: ReactNode;
}) {
  const [title, setTitle] = useState(copy.title);
  // Build Phase vs. Pre-Activation: No bounce ticket has been received yet. It's a page-level wait (with a short status message from Spinner). No mention of "Invalid".
  const [message, setMessage] = useState(copy.pending);
  const [open, setOpen] = useState(HIDDEN);
  const elements = useMemo(
    () => ({
      title: textView(setTitle),
      message: textView(setMessage),
      button: controlView(HIDDEN, setOpen),
    }),
    [],
  );
  useEffect(() => {
    const deletion = new URLSearchParams(location.search).get('deletion') === '1';
    mountDesktopCompletion({
      deletion,
      hash: location.hash,
      app: new URLSearchParams(location.search).get('app'),
      hostname: location.hostname,
      clear: () =>
        history.replaceState(history.state, '', `${location.pathname}${location.search}`),
      open: (url) => location.assign(url),
      ...elements,
      copy: deletion
        ? {
            ...copy,
            ready: copy.title,
            hint: copy.deletionHint ?? copy.open,
            failed: copy.title,
            cancelled: copy.title,
            invalid: copy.deletionError ?? copy.open,
          }
        : copy,
    });
  }, [copy, elements]);
  return (
    <AccountCard data-desktop-completion>
      <div className="flex justify-center">{children}</div>
      <h1 className={ACCOUNT_TITLE} data-completion-title>
        {title}
      </h1>
      {message === copy.pending ? (
        <Waiting className="mt-5" data-completion-message>
          {message}
        </Waiting>
      ) : (
        <p className={ACCOUNT_BODY} data-completion-message role="status">
          {message}
        </p>
      )}
      <Button
        data-completion-open
        hidden={open.hidden}
        onPress={elements.button.press}
        variant="primary"
        size="lg"
        fullWidth
        className="mt-6"
      >
        {copy.open}
      </Button>
    </AccountCard>
  );
}
