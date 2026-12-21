import {
  Button,
  FieldError,
  Form,
  Input,
  InputOTP,
  Label,
  REGEXP_ONLY_DIGITS,
  TextField,
  fieldErrorVariants,
} from '@heroui/react';
import {
  EMAIL_OTP_PURPOSE_HEADER,
  type ApiErrorCode,
  type EmailOtpPurpose,
  type LegalAcceptance,
} from '@pressay/contracts';
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from 'react';

import { finishGoogleLogin, startGoogleLogin, startOAuthLogin } from '../lib/google-login';
import {
  LOGIN_ARRIVAL_ATTRIBUTE,
  RequestFailure,
  captureDesktopLogin,
  countdownLabel,
  digitsOnly,
  legalAcceptance,
  loginArrival,
  loginDestination,
  loginRequest,
  normalizeEmail,
  rememberNext,
  safeNext,
  type LoginErrorCopy,
} from '../lib/login-flow';
import { InlineLink } from './links';
import { PendingLabel, PendingSpinner, Waiting } from './waiting';

export interface LoginFlowCopy {
  readonly google: string;
  readonly apple: string;
  readonly heading: string;
  readonly or: string;
  readonly googleFailed: string;
  readonly appleFailed: string;
  readonly consent: string;
  readonly terms: string;
  readonly and: string;
  readonly privacy: string;
  readonly back: string;
  readonly emailLabel: string;
  readonly send: string;
  readonly codeTitle: string;
  readonly codeLabel: string;
  readonly verify: string;
  readonly change: string;
  readonly resend: string;
  readonly sent: string;
  readonly expiry: string;
  readonly failed: string;
  readonly signingIn: string;
  readonly countdown: string;
  readonly errors: Partial<Record<ApiErrorCode, string>>;
}

export interface LoginFlowProps {
  readonly locale: string;
  readonly homePath: string;
  readonly termsHref: string;
  readonly privacyHref: string;
  readonly challengeEndpoint: string;
  readonly websiteSessionEndpoint: string;
  readonly sessionStatusEndpoint: string;
  readonly copy: LoginFlowCopy;
}

type Step = 'methods' | 'email' | 'code';
type CooldownKey = 'send' | 'verify' | 'resend';
type FocusTarget = 'email' | 'code';

export const GoogleMark = () => (
  <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

export const APPLE_PATH =
  'M11.182.008C11.148-.03 9.923.023 8.857 1.18c-1.066 1.156-.902 2.482-.878 2.516s1.52.087 2.475-1.258.762-2.391.728-2.43m3.314 11.733c-.048-.096-2.325-1.234-2.113-3.422s1.675-2.789 1.698-2.854-.597-.79-1.254-1.157a3.7 3.7 0 0 0-1.563-.434c-.108-.003-.483-.095-1.254.116-.508.139-1.653.589-1.968.607-.316.018-1.256-.522-2.267-.665-.647-.125-1.333.131-1.824.328-.49.196-1.422.754-2.074 2.237-.652 1.482-.311 3.83-.067 4.56s.625 1.924 1.273 2.796c.576.984 1.34 1.667 1.659 1.899s1.219.386 1.843.067c.502-.308 1.408-.485 1.766-.472.357.013 1.061.154 1.782.539.571.197 1.111.115 1.652-.105.541-.221 1.324-1.059 2.238-2.758q.52-1.185.473-1.282';

/** When sessionStorage is unavailable, it is considered as no caching. */
function stored(key: string): boolean {
  try {
    return sessionStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}
function forget(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* No cleanup required when storage is unavailable. */
  }
}
/** Remove arrival markers before the first frame (lib/login-flow.ts `loginArrival`): The entrance becomes visible again, waiting to be hidden. */
function endArrival(): void {
  document.documentElement.removeAttribute(LOGIN_ARRIVAL_ATTRIBUTE);
}

/** The website uses the same form to receive emails; email transfers for the old version of the app can still be conducted directly. */
export default function LoginFlow({
  locale,
  homePath,
  termsHref,
  privacyHref,
  challengeEndpoint,
  websiteSessionEndpoint,
  sessionStatusEndpoint,
  copy,
}: LoginFlowProps) {
  const [step, setStep] = useState<Step>('methods');
  const [ready, setReady] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [appleBusy, setAppleBusy] = useState(false);
  const [email, setEmail] = useState('');
  const [recipient, setRecipient] = useState('');
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  /** Verification code field error: Only `fix_input` is carried (incorrect code). It will be displayed below the verification code according to the HeroUI field error. Entering the correct code will clear the error. */
  const [codeError, setCodeError] = useState('');
  const [cooldown, setCooldown] = useState<Record<CooldownKey, number>>({
    send: 0,
    verify: 0,
    resend: 0,
  });
  /** The pending status of the in-transit submission is indicated by the button that initiated it, and the status bar no longer displays "Verifying". */
  const [submitting, setSubmitting] = useState<CooldownKey | null>(null);
  const [focus, setFocus] = useState<{ target: FocusTarget } | null>(null);

  const stepRef = useRef<Step>('methods');
  /**
   * Whether the user has interacted with this component (pressed the pointer or keys). The session check may return later than the user's first action.
   * At that time, choosing another login method for the user or moving the focus back to Google would overwrite the choices he had already made. Once the focus is moved away, clicking the enter key would initiate another login process.
   */
  const touchedRef = useRef(false);
  const touch = () => {
    touchedRef.current = true;
  };
  /** The user has not yet taken action, and the focus is still at the initial page position, so it's time for the session check to make arrangements for him. */
  const untouched = () =>
    !touchedRef.current &&
    (document.activeElement === null || document.activeElement === document.body);
  const legalRef = useRef<LegalAcceptance | undefined>(undefined);
  const tokenRef = useRef('');
  const resendAfterRef = useRef(0);
  const appEmailRef = useRef(false);
  const nextRef = useRef<string | null>(null);
  const timers = useRef(new Map<CooldownKey, number>());
  const refs = {
    email: useRef<HTMLInputElement>(null),
    code: useRef<HTMLInputElement>(null),
  };
  const errorCopy: LoginErrorCopy = { failed: copy.failed, byCode: copy.errors };

  const goTo = useCallback((next: Step, target?: FocusTarget) => {
    stepRef.current = next;
    setStep(next);
    if (target) setFocus({ target });
  }, []);
  useEffect(() => {
    if (focus) refs[focus.target].current?.focus();
    // The ref is a stable object, and its focus changes only with requests.
  }, [focus]);

  /** During cooling, the button is disabled and displays the remaining seconds. After the cooling is completed, the original state is restored. If the same button is activated again, the latest setting will take effect. */
  const startCooldown = useCallback((key: CooldownKey, seconds: number) => {
    window.clearInterval(timers.current.get(key));
    timers.current.delete(key);
    const total = Math.max(0, Math.ceil(seconds));
    setCooldown((current) => ({ ...current, [key]: total }));
    if (total === 0) return;
    let remaining = total;
    timers.current.set(
      key,
      window.setInterval(() => {
        remaining -= 1;
        setCooldown((current) => ({ ...current, [key]: remaining }));
        if (remaining <= 0) {
          window.clearInterval(timers.current.get(key));
          timers.current.delete(key);
        }
      }, 1000),
    );
  }, []);
  useEffect(
    () => () => {
      for (const timer of timers.current.values()) window.clearInterval(timer);
    },
    [],
  );

  const destination = () => loginDestination(sessionStorage, nextRef.current, homePath);
  const legal = (): LegalAcceptance => legalAcceptance(locale);

  const googleFailure = () => {
    endArrival();
    if (stepRef.current === 'methods') setMessage(copy.googleFailed);
    setGoogleBusy(false);
  };
  const appleFailure = () => {
    endArrival();
    if (stepRef.current === 'methods') setMessage(copy.appleFailed);
    setAppleBusy(false);
  };
  const startGoogle = async () => {
    setGoogleBusy(true);
    try {
      await startGoogleLogin(legal());
    } catch {
      googleFailure();
    }
  };
  const startApple = async () => {
    setAppleBusy(true);
    try {
      await startOAuthLogin('apple', legal());
    } catch {
      appleFailure();
    }
  };
  const chooseEmail = () => {
    appEmailRef.current = true;
    forget('pressay.google');
    forget('pressay.apple');
    setGoogleBusy(false);
    setAppleBusy(false);
    setMessage('');
    endArrival();
    goTo('email', 'email');
  };
  const backToMethods = () => {
    legalRef.current = undefined;
    appEmailRef.current = false;
    goTo('methods', 'email');
  };
  const showEmailStep = () => {
    tokenRef.current = '';
    setCode('');
    setCodeError('');
    goTo(appEmailRef.current ? 'email' : 'methods', 'email');
  };

  /** Act according to the contract branch; the cooldown button for `retry_later` is specified by the caller (send/retransmit/log in, each disabling itself). */
  const handleFailure = (error: unknown, retry: CooldownKey) => {
    const action = error instanceof RequestFailure ? error.action : 'report_defect';
    const text = error instanceof Error && error.message ? error.message : copy.failed;
    // Field error: Highlight the verification code as shown in the HeroUI InputOTP verification example, and explain it below, without showing it in the page status bar.
    if (action === 'fix_input') {
      setMessage('');
      setCodeError(text);
      setCode('');
      setFocus({ target: 'code' });
      return;
    }
    setMessage(text);
    if (action === 'restart_flow') {
      showEmailStep();
      return;
    }
    if (action === 'retry_later') startCooldown(retry, resendAfterRef.current);
    // report_defect / give_up / remaining actions: general failure message, no changes to steps.
  };

  const send = async () => {
    const address = normalizeEmail(email);
    const result = await loginRequest<{ challengeToken: string; resendAfterSeconds: number }>(
      challengeEndpoint,
      errorCopy,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [EMAIL_OTP_PURPOSE_HEADER]: 'login' satisfies EmailOtpPurpose,
        },
        body: JSON.stringify({ email: address, locale }),
      },
    );
    setRecipient(address);
    tokenRef.current = result!.challengeToken;
    resendAfterRef.current = result!.resendAfterSeconds;
    setCodeError('');
    goTo('code', 'code');
    // Same successful re-send during the cooldown period (no new email sent); the button has a cooldown of resendAfterSeconds, synchronized with the server's email frequency control.
    startCooldown('resend', resendAfterRef.current);
  };
  const submitEmail = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ready || submitting || googleBusy || appleBusy || cooldown.send > 0) return;
    legalRef.current = legal();
    setMessage('');
    setSubmitting('send');
    try {
      await send();
    } catch (error) {
      handleFailure(error, 'send');
    } finally {
      setSubmitting(null);
    }
  };
  const resend = async () => {
    setMessage('');
    setSubmitting('resend');
    try {
      await send();
    } catch (error) {
      handleFailure(error, 'resend');
    } finally {
      setSubmitting(null);
    }
  };
  const submitCode = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setMessage('');
    setSubmitting('verify');
    try {
      // The locale of the challenge only determines the language for verifying emails, without creating a profile; the website does not write the interface language into the account.
      await loginRequest(
        websiteSessionEndpoint,
        errorCopy,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            grantType: 'email_otp',
            challengeToken: tokenRef.current,
            emailOtpCode: code,
            legalAcceptance: legalRef.current,
          }),
        },
        captureDesktopLogin(),
      );
      window.dispatchEvent(new Event('pressay:auth-changed'));
      window.location.replace(destination());
    } catch (error) {
      handleFailure(error, 'verify');
      setSubmitting(null);
    }
  };

  useEffect(() => {
    const nextFromQuery = safeNext(new URLSearchParams(window.location.search).get('next'));
    nextRef.current = nextFromQuery;
    rememberNext(sessionStorage, nextFromQuery);
    setReady(true);
    const returningApple = stored('pressay.apple');
    // The callback processing will immediately clear the ticket from the address: first record the hash when it arrives, then determine whether it is a callback.
    // Otherwise, after clearing the previous judgment and assuming it is not a callback, the system will check the session again. Both processes will jump to different locations and compete for the same temporary return target. As a result, the app flow will end on the homepage.
    const hash = window.location.hash;
    const arrival = loginArrival(window.location.search, hash);
    void finishGoogleLogin(hash)
      .then((done) => {
        if (done) window.location.replace(destination());
      })
      .catch(returningApple ? appleFailure : googleFailure);
    if (arrival === 'oauth-callback') return;
    // The app’s first screen automatically selects the email option. It has been confirmed during the handover process that the user is not logged in; therefore, no session verification is required. The app directly proceeds to the email interface.
    if (arrival === 'app-email') chooseEmail();
    // Go directly back to the existing session; otherwise, focus the input on the email field.
    loginRequest(sessionStatusEndpoint, errorCopy)
      .then(() => window.location.replace(destination()))
      .catch(() => {
        if (untouched() && stepRef.current === 'methods') setFocus({ target: 'email' });
      });
    // Run only once during mounting: Backtracking, OAuth callback, and session check only see the address up to that moment.
  }, []);

  const label = (key: CooldownKey, text: string) =>
    cooldown[key] > 0 ? countdownLabel(copy.countdown, text, cooldown[key]) : text;

  // In environments without PointerEvent, mousedown is returned, consistent with the default handling in React Aria for mouse presses.
  return (
    <div
      className="text-left"
      onPointerDownCapture={touch}
      onMouseDownCapture={touch}
      onKeyDownCapture={touch}
    >
      {/* Authorization backtracking and the first frame upon App arrival only shows waiting, without revealing the entrance; display and hide are controlled by the arrival marker on `<html>`. */}
      <Waiting data-arrival-waiting className="py-6">
        {copy.signingIn}
      </Waiting>
      <h1 data-login-heading className="text-center">
        {step === 'code' ? copy.codeTitle : copy.heading}
      </h1>
      <div data-methods hidden={step === 'code'}>
        <Form data-email-form onSubmit={(event) => void submitEmail(event)}>
          <TextField
            name="email"
            type="email"
            isRequired
            isDisabled={!ready || submitting === 'send' || googleBusy || appleBusy}
            autoComplete="email"
            value={email}
            onChange={setEmail}
            variant="secondary"
            fullWidth
            className="mt-8 gap-2"
          >
            <Label className="after:hidden">{copy.emailLabel}</Label>
            <div className="login-address">
              <svg
                aria-hidden="true"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="2" y="4" width="20" height="16" rx="3.5" />
                <path d="m3 6 7.5 6a2.4 2.4 0 0 0 3 0L21 6" />
              </svg>
              <Input
                className="h-12 text-base"
                ref={refs.email}
                data-email
                placeholder="name@example.com"
              />
            </div>
            <FieldError />
          </TextField>
          <Button
            type="submit"
            data-send
            isDisabled={!ready || cooldown.send > 0 || googleBusy || appleBusy}
            isPending={submitting === 'send'}
            variant="primary"
            size="lg"
            fullWidth
            className="mt-3"
          >
            {({ isPending }) => (
              <PendingLabel isPending={isPending}>{label('send', copy.send)}</PendingLabel>
            )}
          </Button>
        </Form>
        {step === 'email' ? (
          <Button
            data-method-back
            onPress={backToMethods}
            variant="ghost"
            fullWidth
            className="mt-2"
          >
            {copy.back}
          </Button>
        ) : (
          <>
            <div className="my-5 flex items-center gap-4 text-sm text-muted" aria-hidden="true">
              <span className="h-px flex-1 bg-separator" />
              {copy.or}
              <span className="h-px flex-1 bg-separator" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Button
                data-google
                aria-label={copy.google}
                isDisabled={!ready || submitting !== null || appleBusy}
                isPending={googleBusy}
                onPress={() => void startGoogle()}
                variant="outline"
                size="lg"
                fullWidth
              >
                {({ isPending }) => <>{isPending ? <PendingSpinner /> : <GoogleMark />}Google</>}
              </Button>
              <Button
                data-apple
                aria-label={copy.apple}
                isDisabled={!ready || submitting !== null || googleBusy}
                isPending={appleBusy}
                onPress={() => void startApple()}
                variant="outline"
                size="lg"
                fullWidth
              >
                {({ isPending }) => (
                  <>
                    {isPending ? (
                      <PendingSpinner />
                    ) : (
                      <svg
                        width="18"
                        height="18"
                        fill="currentColor"
                        aria-hidden="true"
                        viewBox="0 0 16 16"
                      >
                        <path d={APPLE_PATH} />
                      </svg>
                    )}
                    Apple
                  </>
                )}
              </Button>
            </div>
          </>
        )}
        <p className="mt-6 text-center text-sm leading-relaxed text-balance text-muted">
          {copy.consent} <InlineLink href={termsHref}>{copy.terms}</InlineLink> {copy.and}{' '}
          <InlineLink href={privacyHref}>{copy.privacy}</InlineLink>
        </p>
      </div>

      <Form data-code-form hidden={step !== 'code'} onSubmit={(event) => void submitCode(event)}>
        <p className="mt-4 text-center text-sm wrap-anywhere" data-delivery>
          {copy.sent.split('{email}')[0]}
          <strong dir="auto">{recipient}</strong>
          {copy.sent.split('{email}')[1]}
        </p>
        <p className="mt-1 text-center text-sm text-muted">{copy.expiry}</p>
        <div className="mt-7 flex flex-col items-center gap-2">
          <Label htmlFor="login-code">{copy.codeLabel}</Label>
          {/*
            Only digits, up to six characters: Non-digits are rejected during word input, and non-digits are filtered before extraction during paste (used in input-otp's pasteTransformer).
            When input-otp is mounted, the font size is determined by the height of the input box. Mounting in a hidden form will result in a font size of 0. Chrome does not receive key presses until the next frame.
            So, every time you enter the verification code step, it re-mounts itself to a visible height, allowing for input as soon as the form appears.
          */}
          <InputOTP
            key={step === 'code' ? 'shown' : 'hidden'}
            ref={refs.code}
            id="login-code"
            data-code
            name="code"
            required
            minLength={6}
            maxLength={6}
            pattern={REGEXP_ONLY_DIGITS}
            pasteTransformer={digitsOnly}
            autoComplete="one-time-code"
            inputMode="numeric"
            value={code}
            onChange={(value) => {
              setCode(value);
              setCodeError('');
            }}
            isInvalid={codeError !== ''}
            aria-describedby={codeError ? 'login-code-error' : undefined}
            variant="secondary"
          >
            {/* Default documentation layout for HeroUI: three columns in a row, with a short horizontal line between groups. */}
            <InputOTP.Group>
              {[0, 1, 2].map((index) => (
                <InputOTP.Slot key={index} index={index} />
              ))}
            </InputOTP.Group>
            <InputOTP.Separator />
            <InputOTP.Group>
              {[3, 4, 5].map((index) => (
                <InputOTP.Slot key={index} index={index} />
              ))}
            </InputOTP.Group>
          </InputOTP>
          {/* Field error in HeroUI InputOTP verification example: The danger label is too close to the verification code, and it only expands when there is an error. */}
          <span
            className={fieldErrorVariants()}
            id="login-code-error"
            data-code-error
            data-visible={codeError !== '' || undefined}
          >
            {codeError}
          </span>
        </div>
        <Button
          type="submit"
          data-verify
          isDisabled={cooldown.verify > 0}
          isPending={submitting === 'verify'}
          variant="primary"
          size="lg"
          fullWidth
          className="mt-4"
        >
          {({ isPending }) => (
            <PendingLabel isPending={isPending}>{label('verify', copy.verify)}</PendingLabel>
          )}
        </Button>
        {/* The secondary action photo below the verification code is an example of HeroUI InputOTP. The foreground color is set to Link. Only the "Resend" button during the cooling period is disabled, making them easily distinguishable. */}
        <div className="mt-2 flex w-full justify-between gap-4">
          <Button
            data-change
            onPress={() => {
              showEmailStep();
              setMessage('');
            }}
            variant="ghost"
            size="sm"
          >
            {copy.change}
          </Button>
          <Button
            data-resend
            isDisabled={cooldown.resend > 0}
            isPending={submitting === 'resend'}
            onPress={() => void resend()}
            variant="ghost"
            size="sm"
          >
            {({ isPending }) => (
              <PendingLabel isPending={isPending}>{label('resend', copy.resend)}</PendingLabel>
            )}
          </Button>
        </div>
      </Form>

      {/* The status line only indicates non-field failures; the ongoing process is marked with a pending circle by the button that initiated the submission. */}
      <p
        className="mt-4 empty:mt-0 text-center text-sm text-foreground"
        role="status"
        aria-live="polite"
        data-message
      >
        {message}
      </p>
    </div>
  );
}
