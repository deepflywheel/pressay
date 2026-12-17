import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';

import {
  Alert,
  Button,
  Card,
  FieldError,
  Form,
  Input,
  InputOTP,
  Label,
  Link,
  REGEXP_ONLY_DIGITS,
  TextField,
} from '@heroui/react';

import { localizedWebUrl, type MessageKey } from '../../shared/i18n.js';
import { bridge } from './bridge.js';
import { AccountCleanupNotice } from './account-cleanup-notice.js';
import { PressayMark } from './brand.js';
import { useDesktopLocalization } from './i18n.js';

type Provider = 'google' | 'apple';
type Pending = Provider | 'send' | 'verify';

export function SignInForm({
  account,
  onNext,
}: {
  account?: { email: string } | null;
  onNext?: () => void;
}): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const [waiting, setWaiting] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [codeError, setCodeError] = useState(false);
  const [email, setEmail] = useState('');
  const [recipient, setRecipient] = useState('');
  const [code, setCode] = useState('');
  const codeId = useId();
  const action = useRef(0);
  const browserActive = useRef(false);
  const cancelBrowser = () => {
    if (!browserActive.current) return;
    browserActive.current = false;
    action.current++;
    void bridge().auth.cancelLogin();
    setWaiting(false);
    setPending(null);
    setError('auth.browser_failed');
  };

  useEffect(() => bridge().auth.onBrowserFailed(cancelBrowser), []);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(cancelBrowser, 600_000);
    return () => window.clearTimeout(timer);
  }, [waiting]);

  const openBrowser = async (provider: Provider) => {
    const current = ++action.current;
    browserActive.current = true;
    setError(null);
    setWaiting(true);
    setPending(provider);
    try {
      const result = await bridge().auth.startBrowserLogin(provider);
      if (current === action.current && !result.ok) cancelBrowser();
    } catch {
      if (current === action.current) cancelBrowser();
    } finally {
      if (current === action.current) setPending(null);
    }
  };

  const submitEmail = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const current = ++action.current;
    browserActive.current = false;
    const address = email.trim().toLowerCase();
    setError(null);
    setWaiting(false);
    setPending('send');
    try {
      const result = await bridge().auth.requestLoginCode(address);
      if (current !== action.current) return;
      if (result.ok) setRecipient(address);
      else setError(result.message.key as MessageKey);
    } catch {
      if (current === action.current) setError('auth.browser_failed');
    } finally {
      if (current === action.current) setPending(null);
    }
  };

  const changeEmail = () => {
    void bridge().auth.cancelLogin();
    setRecipient('');
    setCode('');
    setCodeError(false);
    setError(null);
  };

  const verifyCode = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setError(null);
    setCodeError(false);
    setPending('verify');
    try {
      const result = await bridge().auth.verifyLoginCode(code);
      if (result.ok) return;
      if (result.action === 'restart_flow') changeEmail();
      if (result.action === 'fix_input') {
        setCode('');
        setCodeError(true);
      }
      setError(result.message.key as MessageKey);
    } catch {
      setError('auth.browser_failed');
    } finally {
      setPending(null);
    }
  };

  if (account)
    return (
      <div>
        <div aria-hidden="true" className="flex justify-center items-center gap-5 text-accent mb-5">
          {[0, 1].map((side) => (
            <span
              key={side}
              className={side ? 'order-2 flex gap-1 items-center' : 'flex gap-1 items-center'}
            >
              {[4, 8, 14, 9, 19, 24, 12, 18, 7, 5].map((height) => (
                <i key={height} className="w-1 bg-accent rounded-full" style={{ height }} />
              ))}
            </span>
          ))}
          <PressayMark size={40} className="order-1" />
        </div>
        <h1 className="text-xl font-semibold tracking-tight text-foreground">已登录 Pressay</h1>
        <p data-user-content className="mt-1 text-sm text-muted">
          {account.email}
        </p>
        <Button className="mt-6" onPress={onNext}>
          继续设置
        </Button>
      </div>
    );

  const entry = (provider: Provider, icon: ReactNode, label: MessageKey, name: string) => (
    <Button
      data-testid={`sign-in-${provider}`}
      variant="tertiary"
      fullWidth
      aria-label={t(label)}
      isDisabled={pending === 'send'}
      isPending={pending === provider}
      onPress={() => void openBrowser(provider)}
    >
      {icon}
      {name}
    </Button>
  );
  const openLegal = (path: '/terms' | '/privacy') => () =>
    window.open(localizedWebUrl(locale, path));
  return (
    <Card className="sign-in-card mx-auto w-full max-w-sm gap-0 p-6 text-center">
      <div aria-hidden="true" className="flex justify-center items-center gap-5 text-accent mb-5">
        {[0, 1].map((side) => (
          <span
            key={side}
            className={side ? 'order-2 flex gap-1 items-center' : 'flex gap-1 items-center'}
          >
            {[4, 8, 14, 9, 19, 24, 12, 18, 7, 5].map((height) => (
              <i key={height} className="w-1 bg-accent rounded-full" style={{ height }} />
            ))}
          </span>
        ))}
        <PressayMark size={40} className="order-1" />
      </div>
      <h1 className="text-xl font-semibold tracking-tight text-foreground">
        {t(recipient ? 'auth.code_title' : 'auth.welcome')}
      </h1>
      <AccountCleanupNotice />
      {recipient ? (
        <>
          <p data-user-content className="mt-2 break-all text-sm">
            {t('auth.code_sent', { email: recipient })}
          </p>
          <Form
            className="mt-5 flex flex-col gap-3 text-left"
            onSubmit={(event) => void verifyCode(event)}
          >
            <Label className="sr-only" htmlFor={codeId}>
              {t('auth.code_title')}
            </Label>
            <InputOTP
              autoFocus
              autoComplete="one-time-code"
              id={codeId}
              inputMode="numeric"
              maxLength={6}
              minLength={6}
              required
              isInvalid={codeError}
              aria-describedby={codeError ? `${codeId}-error` : undefined}
              pattern={REGEXP_ONLY_DIGITS}
              pasteTransformer={(value) => value.replace(/\D/gu, '')}
              value={code}
              onChange={(value) => {
                setCode(value);
                setCodeError(false);
                setError(null);
              }}
              variant="secondary"
            >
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
            {codeError && error && (
              <p id={`${codeId}-error`} role="alert" className="text-sm text-danger">
                {t(error)}
              </p>
            )}
            <Button type="submit" fullWidth isPending={pending === 'verify'}>
              {t('auth.verify')}
            </Button>
          </Form>
          <Button
            variant="ghost"
            className="mt-2"
            isDisabled={pending === 'verify'}
            onPress={changeEmail}
          >
            {t('auth.change_email')}
          </Button>
        </>
      ) : (
        <>
          <Form
            className="mt-5 flex flex-col gap-3 text-left"
            onSubmit={(event) => void submitEmail(event)}
          >
            <TextField
              type="email"
              name="email"
              autoComplete="email"
              isRequired
              isDisabled={pending === 'send'}
              fullWidth
              value={email}
              onChange={setEmail}
              variant="secondary"
            >
              <Label className="after:hidden">{t('auth.email_address')}</Label>
              <Input placeholder="name@example.com" maxLength={320} />
              <FieldError />
            </TextField>
            <Button
              data-testid="sign-in-email"
              type="submit"
              fullWidth
              isPending={pending === 'send'}
            >
              {t('auth.send_code')}
            </Button>
          </Form>
          <div className="my-3 flex items-center gap-3 text-xs text-muted" aria-hidden="true">
            <span className="h-px flex-1 bg-separator" />
            {t('auth.or')}
            <span className="h-px flex-1 bg-separator" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            {entry('google', <GoogleMark />, 'auth.google', 'Google')}
            {entry(
              'apple',
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="20"
                height="20"
                fill="currentColor"
                aria-hidden="true"
                viewBox="0 0 16 16"
              >
                <path d="M11.182.008C11.148-.03 9.923.023 8.857 1.18c-1.066 1.156-.902 2.482-.878 2.516s1.52.087 2.475-1.258.762-2.391.728-2.43m3.314 11.733c-.048-.096-2.325-1.234-2.113-3.422s1.675-2.789 1.698-2.854-.597-.79-1.254-1.157a3.7 3.7 0 0 0-1.563-.434c-.108-.003-.483-.095-1.254.116-.508.139-1.653.589-1.968.607-.316.018-1.256-.522-2.267-.665-.647-.125-1.333.131-1.824.328-.49.196-1.422.754-2.074 2.237-.652 1.482-.311 3.83-.067 4.56s.625 1.924 1.273 2.796c.576.984 1.34 1.667 1.659 1.899s1.219.386 1.843.067c.502-.308 1.408-.485 1.766-.472.357.013 1.061.154 1.782.539.571.197 1.111.115 1.652-.105.541-.221 1.324-1.059 2.238-2.758q.52-1.185.473-1.282" />
                <path d="M11.182.008C11.148-.03 9.923.023 8.857 1.18c-1.066 1.156-.902 2.482-.878 2.516s1.52.087 2.475-1.258.762-2.391.728-2.43m3.314 11.733c-.048-.096-2.325-1.234-2.113-3.422s1.675-2.789 1.698-2.854-.597-.79-1.254-1.157a3.7 3.7 0 0 0-1.563-.434c-.108-.003-.483-.095-1.254.116-.508.139-1.653.589-1.968.607-.316.018-1.256-.522-2.267-.665-.647-.125-1.333.131-1.824.328-.49.196-1.422.754-2.074 2.237-.652 1.482-.311 3.83-.067 4.56s.625 1.924 1.273 2.796c.576.984 1.34 1.667 1.659 1.899s1.219.386 1.843.067c.502-.308 1.408-.485 1.766-.472.357.013 1.061.154 1.782.539.571.197 1.111.115 1.652-.105.541-.221 1.324-1.059 2.238-2.758q.52-1.185.473-1.282" />
              </svg>,
              'auth.apple',
              'Apple',
            )}
          </div>
          <p className="mt-5 text-xs leading-relaxed text-muted">
            {t('auth.consent')}{' '}
            <Link className="text-xs" onPress={openLegal('/terms')}>
              {t('legal.terms')}
            </Link>{' '}
            {t('auth.and')}{' '}
            <Link className="text-xs" onPress={openLegal('/privacy')}>
              {t('legal.privacy')}
            </Link>
          </p>
        </>
      )}
      {error && !codeError && (
        <Alert role="alert" status="danger" className="mt-4 text-left">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t(error)}</Alert.Title>
          </Alert.Content>
        </Alert>
      )}
    </Card>
  );
}

/**
 * Four-color G for Google login entrance: Gravity UI is not included. The official geometry and color scheme are adopted according to the brand specifications of the Google login button.
 * Same as the website login page and the mobile login first screen. Used only for the login card.
 */
export function GoogleMark({ size = 20 }: { size?: number }): ReactNode {
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} aria-hidden>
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
}
