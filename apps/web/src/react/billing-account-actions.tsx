import { deletionAuthorizationUrl } from '@pressay/contracts';
import { GoogleMark, APPLE_PATH } from './login-flow';
import { pkceChallenge, randomSecret } from '@deepflywheel/oauth/client';
import {
  deletionCopy,
  deletionChoices,
  type DeletionAuthResponse,
  type DeletionMethod,
} from '@pressay/contracts';
import { AlertDialog, Button, Input, Label, TextField } from '@heroui/react';
import { useEffect, useState } from 'react';
import type { BillingCopy } from '../content/billing';
import { billingApi, BillingError } from '../lib/billing';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import type { BillingSession } from './billing-session';
import { PendingLabel } from './waiting';

/** Verification and final confirmation use the same Cookie session, without a login grant. */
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
  const ui = deletionCopy(locale);
  const [options, setOptions] = useState<Extract<DeletionAuthResponse, { kind: 'options' }> | null>(
    null,
  );
  const [other, setOther] = useState(false);
  const [proof, setProof] = useState('');
  const { visible, canSwitch } = options
    ? deletionChoices(options, other)
    : { visible: [], canSwitch: false };
  const key = 'pressay.deletion';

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
  useEffect(() => {
    if (!proof) return;
    const timer = setTimeout(() => {
      setProof('');
      setChallenge(null);
      setError(ui.expired);
    }, 300000);
    return () => clearTimeout(timer);
  }, [proof, ui.expired]);
  useEffect(() => {
    if (action !== 'delete') return;
    let live = true;
    void billingApi
      .deletionAuth({ action: 'options' }, session.signal)
      .then((r) => {
        if (live && r.kind === 'options') setOptions(r);
      })
      .catch((err) => {
        if (live && !session.signal.aborted) {
          if (err instanceof BillingError && err.action === 'reauth') fail(err);
          else setError(ui.failed);
        }
      });
    return () => {
      live = false;
    };
  }, [action, session.signal, ui.failed, fail]);
  useEffect(() => {
    const params = new URLSearchParams(location.hash.slice(1));
    const flow = params.get('oauth_flow');
    if (!flow) return;
    history.replaceState(history.state, '', location.pathname + location.search);
    let saved: { flow: string; id: string; verifier: string; expires: number } | null;
    try {
      saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
      if (saved?.flow !== flow || saved.id !== session.id) return;
      sessionStorage.removeItem(key);
    } catch {
      setAction('delete');
      setError(ui.failed);
      return;
    }
    setAction('delete');
    const ticket = params.get('oauth_ticket');
    if (!ticket || saved.expires < Date.now()) {
      setError(ui.failed);
      return;
    }
    setBusy(true);
    void billingApi
      .deletionAuth({ action: 'exchange', ticket, verifier: saved.verifier }, session.signal)
      .then((r) => {
        if (session.signal.aborted) return;
        if (r.kind === 'verified') setProof(r.proof);
        else setError(ui.mismatch);
      })
      .catch((err) => {
        if (!session.signal.aborted) {
          if (err instanceof BillingError && err.action === 'reauth') fail(err);
          else setError(ui.failed);
        }
      })
      .finally(() => {
        if (!session.signal.aborted) setBusy(false);
      });
  }, [session, ui.failed, ui.mismatch, fail]);
  const start = async (m: DeletionMethod) => {
    if (m === 'email_otp') return run('send');
    if (session.signal.aborted || busy) return;
    setBusy(true);
    setError('');
    try {
      const verifier = randomSecret(),
        flow = randomSecret();
      const r = await billingApi.deletionAuth(
        {
          action: 'start',
          provider: m,
          locale,
          codeChallenge: await pkceChallenge(verifier),
          flowId: flow,
        },
        session.signal,
      );
      if (session.signal.aborted || r.kind !== 'start') return;
      sessionStorage.setItem(
        key,
        JSON.stringify({ flow, verifier, id: session.id, expires: Date.now() + 600000 }),
      );
      location.assign(deletionAuthorizationUrl(m, r.authorizationUrl));
    } catch (err) {
      if (!session.signal.aborted) {
        setBusy(false);
        if (err instanceof BillingError && err.action === 'reauth') fail(err);
        else setError(ui.failed);
      }
    }
  };

  const remaining = Math.max(0, Math.ceil((retryAt - now) / 1000));
  const close = () => {
    if (!busy) {
      setAction(null);
      setProof('');
      setOptions(null);
      setOther(false);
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
  const run = async (kind: 'verify' | 'send' | 'delete' | 'signOut') => {
    if (session.signal.aborted) return;
    setBusy(true);
    setError('');
    try {
      if (kind === 'verify') {
        const r = await billingApi.deletionAuth(
          { action: 'email', challengeToken: challenge!, emailOtpCode: code },
          session.signal,
        );
        if (!session.signal.aborted && r.kind === 'verified') {
          setProof(r.proof);
          setCode('');
          setChallenge(null);
        }
      } else if (kind === 'send') {
        const result = await billingApi.challenge(session.email, locale, session.signal);
        if (!session.signal.aborted) {
          setChallenge(result.challengeToken);
          setCode('');
          setNow(Date.now());
          setRetryAt(Date.now() + result.resendAfterSeconds * 1000);
        }
      } else {
        if (kind === 'delete') await billingApi.deleteAccount({ proof }, session.signal);
        else await billingApi.signOut(session.signal);
        if (!session.signal.aborted) finished();
      }
    } catch (failure) {
      if (session.signal.aborted) return;
      if (failure instanceof BillingError && failure.action === 'reauth') {
        if (kind === 'signOut') finished();
        else fail(failure);
      } else if (failure instanceof BillingError && failure.action === 'restart_flow') {
        setProof('');
        setChallenge(null);
        setError(ui.expired);
      } else if (kind === 'verify') {
        setError(ui.failed);
        setCode('');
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
              <AlertDialog.Icon status={proof ? 'danger' : 'accent'} />
              <AlertDialog.Heading>
                {action === 'delete' ? (proof ? ui.confirm : ui.title) : copy.signOut}
              </AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body className="space-y-4">
              <p>
                {action === 'delete'
                  ? proof
                    ? ui.confirmed
                    : challenge
                      ? copy.codeSent
                      : visible.length === 1 && visible[0] === 'email_otp'
                        ? ui.email
                        : ui.intro
                  : copy.signOutHelp}
              </p>
              {action === 'delete' ? (
                <>
                  <p data-user-content className="break-all font-medium">
                    {session.email}
                  </p>
                  {proof ? (
                    <p>{copy.deleteHelp}</p>
                  ) : (
                    <>
                      {visible
                        .filter((m) => !challenge || m === 'email_otp')
                        .map((m) => (
                          <Button
                            key={m}
                            fullWidth
                            variant={challenge ? 'secondary' : 'primary'}
                            isDisabled={
                              busy || session.signal.aborted || (m === 'email_otp' && remaining > 0)
                            }
                            onPress={() => void start(m)}
                          >
                            {m === 'apple' ? (
                              <svg
                                width="18"
                                height="18"
                                fill="currentColor"
                                aria-hidden="true"
                                viewBox="0 0 16 16"
                              >
                                <path d={APPLE_PATH} />
                              </svg>
                            ) : m === 'google' ? (
                              <GoogleMark />
                            ) : null}
                            {m === 'email_otp' ? copy.sendCode : ui.label(m)}
                            {m === 'email_otp' && remaining > 0 ? ' (' + remaining + ')' : ''}
                          </Button>
                        ))}
                      {canSwitch || challenge ? (
                        <Button
                          variant="ghost"
                          fullWidth
                          isDisabled={busy}
                          onPress={() => {
                            if (!challenge) setOther(!other);
                            setChallenge(null);
                            setCode('');
                            setError('');
                          }}
                        >
                          {challenge || other ? ui.back : ui.other}
                        </Button>
                      ) : null}
                    </>
                  )}
                  {challenge ? (
                    <>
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
              {action === 'signOut' || proof || challenge ? (
                <Button
                  variant={proof ? 'danger' : 'primary'}
                  isPending={busy}
                  isDisabled={
                    session.signal.aborted || busy || (!!challenge && !/^\d{6}$/u.test(code))
                  }
                  onPress={() =>
                    void run(action === 'signOut' ? 'signOut' : proof ? 'delete' : 'verify')
                  }
                >
                  {({ isPending }) => (
                    <PendingLabel isPending={isPending}>
                      {action === 'signOut' ? copy.signOut : proof ? ui.remove : ui.verify}
                    </PendingLabel>
                  )}
                </Button>
              ) : null}
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </>
  );
}
