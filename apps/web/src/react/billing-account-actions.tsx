import { AlertDialog, Button, Input, Label, TextField } from '@heroui/react';
import { useEffect, useState } from 'react';
import type { BillingCopy } from '../content/billing';
import { billingApi, BillingError } from '../lib/billing';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import type { BillingSession } from './billing-session';
import { PendingLabel } from './waiting';

/** Website reuse account email challenge; Captcha not converted to Bearer, deletion still binds the current Cookie identity. */
export function BillingAccountActions({
  session,
  locale,
  copy,
  fail,
}: {
  session: BillingSession;
  locale: SiteLocale;
  copy: BillingCopy;
  fail(error: unknown): void;
}) {
  const [action, setAction] = useState<'signOut' | 'delete' | null>(null);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The focus return will cancel the previous round of requests; retrying after re-verification with the same identity is allowed, and the old busy state cannot be permanently retained.
  useEffect(() => {
    setBusy(false);
  }, [session.signal]);
  useEffect(() => {
    if (retryAt <= Date.now()) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(1000, retryAt - Date.now()));
    return () => clearTimeout(timer);
  }, [retryAt, now]);
  const matches = email.trim().toLowerCase() === session.email.trim().toLowerCase();
  const remaining = Math.max(0, Math.ceil((retryAt - now) / 1000));
  const close = () => {
    if (!busy) {
      setAction(null);
      setEmail('');
      setCode('');
      setChallenge(null);
      setError('');
    }
  };
  const finished = () => {
    window.dispatchEvent(new Event('pressay:auth-changed'));
    const channel =
      typeof BroadcastChannel === 'function' ? new BroadcastChannel('pressay.website-auth') : null;
    channel?.postMessage('changed');
    channel?.close();
    window.location.replace(localizedPath('/', locale));
  };
  const run = async (kind: 'send' | 'delete' | 'signOut') => {
    if (session.signal.aborted) return;
    setBusy(true);
    setError('');
    try {
      if (kind === 'send') {
        const result = await billingApi.challenge(session.email, locale, session.signal);
        if (!session.signal.aborted) {
          setChallenge(result.challengeToken);
          setCode('');
          setNow(Date.now());
          setRetryAt(Date.now() + result.resendAfterSeconds * 1000);
        }
      } else {
        if (kind === 'delete')
          await billingApi.deleteAccount(
            { challengeToken: challenge!, emailOtpCode: code },
            session.signal,
          );
        else await billingApi.signOut(session.signal);
        if (!session.signal.aborted) finished();
      }
    } catch (failure) {
      if (session.signal.aborted) return;
      if (failure instanceof BillingError && failure.action === 'reauth') {
        if (kind === 'signOut') finished();
        else fail(failure);
      } else setError(kind === 'delete' ? copy.deleteFailed : copy.failed);
    } finally {
      if (!session.signal.aborted) setBusy(false);
    }
  };
  return (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="tertiary" size="sm" onPress={() => setAction('signOut')}>
          {copy.signOut}
        </Button>
        <Button variant="danger-soft" size="sm" onPress={() => setAction('delete')}>
          {copy.deleteAccount}
        </Button>
      </div>
      <AlertDialog.Backdrop
        isOpen={action !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        isDismissable={!busy}
        isKeyboardDismissDisabled={busy}
      >
        <AlertDialog.Container>
          <AlertDialog.Dialog data-account-dialog className="sm:max-w-[440px]">
            <AlertDialog.Header>
              <AlertDialog.Icon status={action === 'delete' ? 'danger' : 'accent'} />
              <AlertDialog.Heading>
                {action === 'delete' ? copy.deleteAccount : copy.signOut}
              </AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body className="space-y-4">
              <p>{action === 'delete' ? copy.deleteHelp : copy.signOutHelp}</p>
              {action === 'delete' ? (
                <>
                  <p data-user-content className="break-all font-medium">
                    {session.email}
                  </p>
                  <TextField
                    value={email}
                    onChange={setEmail}
                    isDisabled={session.signal.aborted || busy || challenge !== null}
                  >
                    <Label>{copy.confirmEmail}</Label>
                    <Input type="email" autoComplete="off" />
                  </TextField>
                  <Button
                    variant="secondary"
                    size="sm"
                    isDisabled={!matches || busy || remaining > 0}
                    onPress={() => void run('send')}
                  >
                    {copy.sendCode}
                    {remaining > 0 ? ` (${remaining})` : ''}
                  </Button>
                  {challenge ? (
                    <>
                      <p className="text-sm text-foreground">{copy.codeSent}</p>
                      <TextField value={code} onChange={setCode} isDisabled={busy}>
                        <Label>{copy.code}</Label>
                        <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} />
                      </TextField>
                    </>
                  ) : null}
                </>
              ) : null}
              {error ? <p role="alert">{error}</p> : null}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button variant="tertiary" isDisabled={busy} onPress={close}>
                {copy.dismiss}
              </Button>
              <Button
                variant={action === 'delete' ? 'danger' : 'primary'}
                isPending={busy}
                isDisabled={
                  session.signal.aborted ||
                  busy ||
                  (action === 'delete' && (!matches || !challenge || !/^\d{6}$/u.test(code)))
                }
                onPress={() => void run(action === 'delete' ? 'delete' : 'signOut')}
              >
                {({ isPending }) => (
                  <PendingLabel isPending={isPending}>
                    {action === 'delete' ? copy.deleteAccount : copy.signOut}
                  </PendingLabel>
                )}
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </>
  );
}
