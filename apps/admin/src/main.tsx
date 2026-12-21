import './styles.css';
import { Users } from './accounts.js';
import { Overview } from './overview.js';
import moon from '@iconify-icons/gravity-ui/moon';
import sun from '@iconify-icons/gravity-ui/sun';
export { Overview } from './overview.js';
import { Audit } from './audit.js';
import { TimingPage } from './timing-page.js';
import { Speech } from './speech.js';
export { Audit } from './audit.js';
export { Timing, TimingPage } from './timing-page.js';
import layersIcon from '@iconify-icons/gravity-ui/layers';
import refreshIcon from '@iconify-icons/gravity-ui/arrows-rotate-right';
import sidebarIcon from '@iconify-icons/gravity-ui/layout-side-content-left';
import { ClientPolicies } from './client-policies.js';
import { Icon as IconifyIcon } from '@iconify/react';
import houseIcon from '@iconify-icons/gravity-ui/house';
import stopwatchIcon from '@iconify-icons/gravity-ui/stopwatch';
import personsIcon from '@iconify-icons/gravity-ui/persons';
import microphoneIcon from '@iconify-icons/gravity-ui/microphone';
import auditIcon from '@iconify-icons/gravity-ui/list-check';
import enterpriseIcon from '@iconify-icons/gravity-ui/briefcase';
import feedbackIcon from '@iconify-icons/gravity-ui/comment';
import logoutIcon from '@iconify-icons/gravity-ui/arrow-right-from-square';
import globeIcon from '@iconify-icons/gravity-ui/globe';
import chevronUpIcon from '@iconify-icons/gravity-ui/chevron-up';
import chevronDownIcon from '@iconify-icons/gravity-ui/chevron-down';
import {
  Avatar,
  Button,
  Card,
  Chip,
  Drawer,
  Dropdown,
  FieldError,
  Form,
  Header,
  Input,
  InputOTP,
  Label,
  REGEXP_ONLY_DIGITS,
  Separator,
  Skeleton,
  TextField,
  Typography,
} from '@heroui/react';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  AdminAuditLog,
  AdminTimingQuery,
  AdminUser,
  ClientAction,
  GetAdminOverviewResponse,
  GetAdminSpeechProvidersResponse,
} from '@pressay/contracts';

import { adminApi, ApiError, subscribeAdminSessionFailure } from './api.js';

import { applyAdminColorScheme, installAdminColorScheme } from './color-scheme.js';
import { devError, devWarn } from './devlog.js';
import { FeedbackPage } from './feedback.js';
import {
  LocaleProvider,
  normalizeAdminLocale,
  type AdminLocale,
  localeLabels,
  useI18n,
  type MessageKey,
} from './i18n.js';
import { EnterpriseInquiries } from './enterprise-inquiries.js';
import {
  ErrorAlert,
  ListSkeleton,
  LoadingSkeleton,
  MenuIcon,
  MetricSkeletons,
  PendingButton,
  TableSkeleton,
} from './ui.js';

// The value of the dialog box status icon is moved to ui.tsx; the original export location is retained here.
export { DIALOG_ICON_CLASSES } from './ui.js';

installAdminColorScheme();

/** Non-ApiError (network disconnection, response not conforming to schema) has no contractual actions and is handled as a client-side defect. */
function actionOf(reason: unknown): ClientAction {
  return reason instanceof ApiError ? reason.action : 'report_defect';
}

const VIEW_TITLES = {
  overview: 'title.overview',
  timing: 'title.timing',
  users: 'title.users',
  policies: 'policy.title',
  speech: 'title.speech',
  feedback: 'title.feedback',
  audit: 'title.audit',
  enterprise: 'nav.enterprise',
} as const satisfies Record<View, MessageKey>;

const SESSION_KEY = 'pressay.admin.binding';

/** Only the public browser binding is shared across tabs. The secret stays in an HttpOnly cookie. */
export interface StoredSession {
  token: string;
}

type View =
  | 'policies'
  | 'enterprise'
  | 'overview'
  | 'timing'
  | 'users'
  | 'speech'
  | 'feedback'
  | 'audit';
/** The width of the permanent sidebar appears to complement the narrow-screen breakpoint in styles.css (sidebar collapses at 930px and below). */
const WIDE_LAYOUT_QUERY = '(min-width: 931px)';

function readSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    return typeof parsed.token === 'string' && parsed.token.startsWith('browser.')
      ? { token: parsed.token }
      : null;
  } catch {
    return null;
  }
}

function LanguageSection({ showHeading = false }: { showHeading?: boolean }) {
  const { locale, followingSystem, setLocale, t } = useI18n();
  const options = [
    {
      id: 'system' as const,
      label: t('language.followSystem', {
        value: localeLabels[normalizeAdminLocale(navigator.language)],
      }),
    },
    ...(Object.keys(localeLabels) as AdminLocale[]).map((id) => ({ id, label: localeLabels[id] })),
  ];
  return (
    <Dropdown.Section
      aria-label={t('language.label')}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[followingSystem ? 'system' : locale]}
    >
      {showHeading && (
        <Header className="account-language-heading">
          <IconifyIcon icon={globeIcon} aria-hidden="true" width={15} />
          {t('language.label')}
        </Header>
      )}
      {options.map(({ id, label }) => (
        <Dropdown.Item key={id} id={id} textValue={label} onAction={() => setLocale(id)}>
          <Dropdown.ItemIndicator />
          <Label>{label}</Label>
        </Dropdown.Item>
      ))}
    </Dropdown.Section>
  );
}

function AccountMenu({
  email,
  loading,
  onSignOut,
}: {
  email: string;
  loading: boolean;
  onSignOut(): void;
}) {
  const { t } = useI18n();
  const label = t('shell.accountMenu');
  const avatar = (
    <Avatar size="sm" className="account-avatar" aria-hidden="true">
      <Avatar.Fallback>{(email[0] ?? 'A').toUpperCase()}</Avatar.Fallback>
    </Avatar>
  );
  return (
    <div className="sidebottom">
      <Dropdown>
        <Button
          className="admin-identity"
          variant="ghost"
          aria-label={email ? `${label}, ${email}` : label}
        >
          {avatar}
          {loading && !email ? (
            <Skeleton className="h-4 min-w-0 flex-1 rounded-lg" />
          ) : (
            <span className="truncate">{email || 'Admin'}</span>
          )}
          <IconifyIcon aria-hidden="true" icon={chevronUpIcon} width={14} />
        </Button>
        <Dropdown.Popover placement="top start" offset={8} className="account-popover">
          <div className="account-summary">
            {avatar}
            <div className="flex min-w-0 flex-col items-start gap-1">
              {email && <span className="wrap-anywhere">{email}</span>}
              <span className="admin-tag">Admin</span>
            </div>
          </div>
          <Separator />
          <Dropdown.Menu aria-label={label}>
            <LanguageSection showHeading />
            <Separator />
            <Dropdown.Item id="sign-out" textValue={t('common.sign_out')} onAction={onSignOut}>
              <IconifyIcon icon={logoutIcon} aria-hidden="true" width={16} />
              <Label>{t('common.sign_out')}</Label>
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </div>
  );
}

function Appearance() {
  const { t } = useI18n();
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setDark(document.documentElement.classList.contains('dark')),
    );
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  const label = t(dark ? 'shell.light' : 'shell.dark');
  return (
    <Button
      isIconOnly
      aria-label={label}
      onPress={() => applyAdminColorScheme(!dark)}
      size="sm"
      className="rounded-xl"
      variant="ghost"
    >
      <IconifyIcon width={17} icon={dark ? sun : moon} />
    </Button>
  );
}
function LoginTools() {
  const { locale, t } = useI18n();
  return (
    <div className="login-tools row">
      <Dropdown>
        <Button className="rounded-xl" size="sm" variant="ghost" aria-label={t('language.label')}>
          {localeLabels[locale]}
          <IconifyIcon aria-hidden="true" icon={chevronDownIcon} width={14} height={14} />
        </Button>
        <Dropdown.Popover placement="bottom start">
          <Dropdown.Menu aria-label={t('language.label')}>
            <LanguageSection />
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
      <Appearance />
    </div>
  );
}

export function App(): React.JSX.Element {
  const [expired, setExpired] = useState(false);
  const [session, setSession] = useState<StoredSession | null>(readSession);
  useEffect(() => {
    sessionStorage.removeItem('pressay.admin.session');
    const sync = () => {
      const next = readSession();
      setSession((current) => (current?.token === next?.token ? current : next));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === SESSION_KEY || event.key === null) sync();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', sync);
    sync();
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', sync);
    };
  }, []);
  if (!session)
    return (
      <Login
        expired={expired}
        onSignedIn={(next) => {
          localStorage.setItem(SESSION_KEY, JSON.stringify(next));
          setExpired(false);
          setSession(next);
        }}
      />
    );
  return (
    <Dashboard
      key={session.token}
      session={session}
      onSignedOut={(expired = false) => {
        setExpired(expired);
        if (readSession()?.token === session.token) localStorage.removeItem(SESSION_KEY);
        const next = readSession();
        setSession((current) => (current?.token === session.token ? next : current));
      }}
    />
  );
}

export function Login({
  onSignedIn,
  expired = false,
}: {
  expired?: boolean;
  onSignedIn(session: StoredSession): void;
}): React.JSX.Element {
  const { locale, t } = useI18n();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const error = errorKey ? t(errorKey) : null;
  const [codeInvalid, setCodeInvalid] = useState(false);
  const codeInputId = useId();
  const deliveryId = useId();
  const [deliveryBefore, deliveryAfter] = t('auth.sent').split('{email}');

  const [seconds, setSeconds] = useState(0);
  const [resending, setResending] = useState(false);
  useEffect(() => {
    if (!challenge || !seconds) return;
    const timer = window.setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [challenge, seconds]);
  useEffect(() => {
    document.title = t('auth.title') + ' · Pressay';
  }, [t]);

  const submit = async (resend = false) => {
    // The pending submission button no longer responds to presses; entering a carriage in a single-field form still implicitly submits the form, and this also prevents duplicate requests.
    if (busy) return;
    setBusy(true);
    setResending(resend);
    setErrorKey(null);
    setCodeInvalid(false);
    try {
      if (!challenge || resend) {
        const address = email.trim().toLowerCase();
        const result = await adminApi.requestCode(address, locale);
        setEmail(address);
        setChallenge(result.challengeToken);
        setCode('');
        setSeconds(result.resendAfterSeconds);
      } else {
        const result = await adminApi.verifyCode(challenge, code);
        try {
          await adminApi.overview(result.session.accessToken);
        } catch (probeFailure) {
          // Revoke a newly issued session if the admin permission check failed.
          if (actionOf(probeFailure) === 'give_up') {
            await adminApi.signOut(result.session.accessToken).catch((reason: unknown) => {
              devWarn('探权失败后未能吊销已签发的会话', reason);
            });
          }
          throw probeFailure;
        }
        onSignedIn({ token: result.session.accessToken });
      }
    } catch (reason) {
      // Action branches: If the verification code expires or the challenge becomes invalid, return to the email step; if an input error occurs, remain in the verification code step.
      // `give_up` (not in the allowlist) The other actions only display their respective descriptions and remain on the login page.
      const action = actionOf(reason);
      if (action === 'restart_flow' || action === 'reauth') {
        setChallenge(null);
        setCode('');
      } else if (action === 'fix_input') {
        setCode('');
        setCodeInvalid(challenge !== null);
      }
      setErrorKey(reason instanceof ApiError ? reason.messageKey : 'error.sign_in');
    } finally {
      setBusy(false);
      setResending(false);
    }
  };

  return (
    <main className="scene">
      <Card className="login-card">
        <Card.Header className="signHeading">
          {!challenge && <div role="img" aria-label="Pressay" className="admin-login-mark" />}
          <Card.Title render={(props) => <h1 {...props} />}>
            {t(challenge ? 'auth.code_title' : 'auth.title')}
          </Card.Title>
          {challenge && (
            <Card.Description data-user-content id={deliveryId}>
              {deliveryBefore}
              <span className="font-semibold" dir="auto">
                {email}
              </span>
              {deliveryAfter}
            </Card.Description>
          )}
        </Card.Header>
        <Form
          className="sign-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {challenge ? (
            // The six-digit verification code is provided by HeroUI InputOTP (official combination: three fields in a group, short hyphens between groups; retrieved from the card as secondary).
            // The outer TextField only provides required fields, indicating the actual input boxes associated with InputOTP through htmlFor.
            <TextField key="code" fullWidth isInvalid={codeInvalid} isRequired>
              <Label className="sr-only" htmlFor={codeInputId}>
                {t('auth.code')}
              </Label>
              <InputOTP
                aria-describedby={codeInvalid ? `${deliveryId} ${codeInputId}-error` : deliveryId}
                aria-invalid={codeInvalid || undefined}
                autoComplete="one-time-code"
                autoFocus
                id={codeInputId}
                inputMode="numeric"
                maxLength={6}
                isInvalid={codeInvalid}
                onChange={(value) => {
                  setCode(value.replace(/\D/g, '').slice(0, 6));
                  if (codeInvalid) {
                    setCodeInvalid(false);
                    setErrorKey(null);
                  }
                }}
                pattern={REGEXP_ONLY_DIGITS}
                required
                value={code}
                variant="secondary"
              >
                <InputOTP.Group>
                  {[0, 1, 2].map((index) => (
                    <InputOTP.Slot index={index} key={index} />
                  ))}
                </InputOTP.Group>
                <InputOTP.Separator />
                <InputOTP.Group>
                  {[3, 4, 5].map((index) => (
                    <InputOTP.Slot index={index} key={index} />
                  ))}
                </InputOTP.Group>
              </InputOTP>
              {codeInvalid && <FieldError id={`${codeInputId}-error`}>{error}</FieldError>}
            </TextField>
          ) : (
            <TextField
              key="email"
              autoComplete="email"
              autoFocus
              fullWidth
              inputMode="email"
              isRequired
              isDisabled={busy}
              maxLength={320}
              onChange={setEmail}
              type="email"
              value={email}
              variant="secondary"
            >
              <Label className="after:hidden">{t('auth.email')}</Label>
              <Input placeholder="name@company.com" />
            </TextField>
          )}
          {error && !codeInvalid ? <ErrorAlert role="alert">{error}</ErrorAlert> : null}
          <PendingButton
            fullWidth
            isPending={busy && !resending}
            isDisabled={resending}
            type="submit"
            variant="primary"
          >
            {challenge ? t('auth.sign_in') : t('auth.send')}
          </PendingButton>
          {challenge ? (
            <div className="sign-buttons">
              <Button
                size="sm"
                type="button"
                isDisabled={busy}
                onPress={() => {
                  setChallenge(null);
                  setCode('');
                  setCodeInvalid(false);
                  setErrorKey(null);
                }}
                variant="ghost"
              >
                {t('auth.change_email')}
              </Button>
              <PendingButton
                type="button"
                size="sm"
                variant="ghost"
                onPress={() => void submit(true)}
                isPending={resending}
                isDisabled={seconds > 0 || (busy && !resending)}
              >
                {seconds > 0 ? t('auth.countdown', { seconds }) : t('auth.resend')}
              </PendingButton>
            </div>
          ) : null}
        </Form>
        {!challenge && (
          <div className="sign-note">{t(expired ? 'auth.expired' : 'auth.restricted')}</div>
        )}
      </Card>
      <LoginTools />
    </main>
  );
}

function Dashboard({
  session,
  onSignedOut,
}: {
  session: StoredSession;
  onSignedOut(expired?: boolean): void;
}): React.JSX.Element {
  const { t, locale, setAccountLocale, registerAccountSync } = useI18n();
  const onSessionExpired = useCallback(() => onSignedOut(true), [onSignedOut]);
  const [view, setView] = useState<View>('overview');
  const [initialOutcome, setInitialOutcome] =
    useState<NonNullable<AdminTimingQuery['timingOutcome']>>('all');
  const [watch, setWatch] = useState(false);
  const [updated, setUpdated] = useState<Date | null>(null);
  const requestId = useRef(0);
  const [pageRefreshKey, setPageRefreshKey] = useState(0);

  // In the “Feedback” section, the number of unprocessed comments is displayed as the value of openCount in the list response. If this value is not available, it will be represented as null, and no number will be displayed.
  const [feedbackOpenCount, setFeedbackOpenCount] = useState<number | null>(null);
  const [overview, setOverview] = useState<GetAdminOverviewResponse | null>(null);
  const [email, setEmail] = useState('');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [speech, setSpeech] = useState<GetAdminSpeechProvidersResponse | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<MessageKey | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [navOpen, setNavOpen] = useState(false);

  useEffect(
    () =>
      subscribeAdminSessionFailure(session.token, (action) => {
        if (action === 'reauth') {
          onSignedOut(true);
          return;
        }
        requestId.current++;
        setAccessDenied(true);
        setEmail('');
        setFeedbackOpenCount(null);
        setOverview(null);
        setUsers([]);

        setSpeech(null);
      }),
    [session.token, onSignedOut],
  );

  // The drawer is only suitable for narrow screens: the window folds back when a permanent sidebar appears, preventing the same navigation from opening in two places at the same time.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const wide = window.matchMedia(WIDE_LAYOUT_QUERY);
    const close = () => {
      if (wide.matches) setNavOpen(false);
    };
    wide.addEventListener('change', close);
    return () => wide.removeEventListener('change', close);
  }, []);

  // Explicitly choose to write back to the account; "Follow the system" writes null, allowing the account side to return to the unselected state.
  useEffect(
    () =>
      registerAccountSync((next) => {
        void adminApi.setLocale(session.token, next).catch((reason: unknown) => {
          devError('界面语言未能写回账户', reason);
        });
      }),
    [registerAccountSync, session.token],
  );

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const [me, nextOverview, nextUsers, nextSpeech, nextFeedback] = await Promise.all([
        adminApi.me(session.token),
        adminApi.overview(session.token),
        adminApi.users(session.token),

        // Voice strategy reading failure does not affect other panels: fail closed is displayed as unavailable separately.
        adminApi.speechProviders(session.token).catch(() => null),
        // Only the number of unprocessed items is counted for the sidebar here; if the reading fails, it does not affect other panels. The feedback page counts its own items and reports errors separately.
        adminApi.feedbackList(session.token).catch(() => null),
      ]);
      if (id !== requestId.current) return;
      setEmail(me.user.email);
      // The account locale is the second level of the parsing chain: it is used when the local machine is not explicitly selected, and users do not need to select it again when switching computers.
      setAccountLocale(me.preferences.locale);
      setOverview(nextOverview);
      setUsers(nextUsers.users);
      setUpdated(new Date());
      setSpeech(nextSpeech);
      setFeedbackOpenCount(nextFeedback?.openCount ?? null);
    } catch (reason) {
      if (id !== requestId.current) return;
      // Only `reauth` can end the session; `give_up` (account removed from the allowlist) and other actions are displayed on the panel.
      // Operators can see the root cause instead of being silently kicked back to the login page.
      if (actionOf(reason) === 'reauth') {
        onSignedOut(true);
        return;
      }
      if (reason instanceof ApiError && reason.status === 403 && actionOf(reason) === 'give_up') {
        setAccessDenied(true);
        setOverview(null);
        setUsers([]);

        setSpeech(null);
      }
      setError(reason instanceof ApiError ? reason.messageKey : 'error.load');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [onSignedOut, session.token, setAccountLocale]);

  useEffect(() => {
    void load();
    return () => {
      requestId.current++;
    };
  }, [load]);
  useEffect(() => {
    document.title = t(accessDenied ? 'auth.title' : VIEW_TITLES[view]) + ' · Pressay Admin';
  }, [view, accessDenied, t]);
  useEffect(() => {
    document.documentElement.scrollTop = 0;
  }, [view]);

  const signOut = async () => {
    // Local clearance does not depend on server results, but failure cannot be silent: The token will remain valid on the server until it expires.
    await adminApi.signOut(session.token).catch((reason: unknown) => {
      devWarn('登出未能吊销服务端会话', reason);
    });
    onSignedOut();
  };

  if (accessDenied)
    return (
      <main className="scene">
        <Card className="login-card">
          <div className="signHeading">
            <div role="img" aria-label="Pressay" className="admin-login-mark" />
            <Typography.Heading level={1}>{t('error.forbidden')}</Typography.Heading>
            <span role="alert" className="muted">
              {t('auth.admin_entry_help')}
            </span>
          </div>
          <Button onPress={() => void signOut()}>{t('auth.admin_sign_in')}</Button>
        </Card>
        <LoginTools />
      </main>
    );
  const sidebar = (onNavigated?: () => void) => (
    <SidebarContent
      email={email}
      feedbackOpenCount={feedbackOpenCount}
      loading={loading}
      onNavigate={(next) => {
        setWatch(false);
        setInitialOutcome('all');
        setView(next);
        onNavigated?.();
      }}
      onSignOut={() => void signOut()}
      view={view}
    />
  );

  return (
    <div className={collapsed ? 'shell admin-collapsed' : 'shell'}>
      <aside className="side">{sidebar()}</aside>
      <main className="canvas" data-view={view}>
        <header className="top">
          <div className="row">
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              className="navwide"
              aria-label={t('policy.toggle')}
              aria-expanded={!collapsed}
              onPress={() => setCollapsed(!collapsed)}
            >
              <IconifyIcon icon={sidebarIcon} width={18} />
            </Button>
            <Button
              aria-label={t('nav.open')}
              className="navmobile"
              isIconOnly
              onPress={() => setNavOpen(true)}
              size="sm"
              variant="ghost"
            >
              <MenuIcon />
            </Button>
            <Typography.Heading level={1}>{t(VIEW_TITLES[view])}</Typography.Heading>
          </div>
          <div className="top-tools row">
            {updated && !loading && ['overview', 'users'].includes(view) && (
              <span className="asof">
                {t('shell.updated', {
                  time: updated.toLocaleTimeString(locale, {
                    hourCycle: 'h23',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  }),
                })}
              </span>
            )}
            <Appearance />
            <Button
              isDisabled={loading}
              aria-label={t('common.refresh')}
              onPress={() =>
                !error &&
                overview &&
                (view === 'audit' ||
                  view === 'timing' ||
                  view === 'enterprise' ||
                  view === 'policies' ||
                  view === 'feedback')
                  ? setPageRefreshKey((key) => key + 1)
                  : void load()
              }
              size="sm"
              variant="outline"
              className="top-button"
            >
              <IconifyIcon icon={refreshIcon} width={15} />
              <span className="refresh-label">{t('common.refresh')}</span>
            </Button>
          </div>
        </header>
        <div className="admin-page-body">
          {error && (
            <ErrorAlert className="mb-4" role="alert">
              {t(error)}
            </ErrorAlert>
          )}
          {loading ? (
            <LoadingSkeleton label={t('loading.production')}>
              <ViewSkeleton view={view} />
            </LoadingSkeleton>
          ) : null}
          {!loading && overview && view === 'overview' ? (
            <Overview
              data={overview}
              users={users}
              onTiming={(outcome) => {
                setInitialOutcome(outcome);
                setView('timing');
              }}
              onWatch={() => {
                setWatch(true);
                setView('users');
              }}
            />
          ) : null}
          {!loading && overview && view === 'timing' ? (
            <TimingPage
              initialOutcome={initialOutcome}
              users={users}
              token={session.token}
              refreshKey={pageRefreshKey}
              onSessionExpired={onSessionExpired}
            />
          ) : null}
          {!loading && overview && view === 'users' ? (
            <Users users={users} initial={watch ? 'watch' : 'all'} />
          ) : null}
          {!loading && overview && view === 'policies' ? (
            <ClientPolicies token={session.token} refreshKey={pageRefreshKey} />
          ) : null}
          {!loading && overview && view === 'speech' ? (
            <Speech data={speech} token={session.token} onChanged={(next) => setSpeech(next)} />
          ) : null}
          {!loading && overview && view === 'enterprise' ? (
            <EnterpriseInquiries
              token={session.token}
              refreshKey={pageRefreshKey}
              onSessionExpired={onSessionExpired}
            />
          ) : null}
          {!loading && overview && view === 'feedback' ? (
            <FeedbackPage
              onOpenCount={setFeedbackOpenCount}
              onSessionExpired={onSessionExpired}
              openCount={feedbackOpenCount}
              refreshKey={pageRefreshKey}
              token={session.token}
            />
          ) : null}
          {!loading && overview && view === 'audit' ? (
            <AuditPage token={session.token} key={pageRefreshKey} />
          ) : null}
        </div>
      </main>
      {/*
        Narrow-screen navigation drawer: HeroUI Drawer slides out from the left to form the same sidebar (Pro template's mobile-offcanvas sidebar, with a blur mask).
        Masking, Esc, and screen-reader exit gestures are disabled by React Aria; hide after selecting a navigation item.
      */}
      <Drawer.Backdrop isOpen={navOpen} onOpenChange={setNavOpen} variant="blur">
        <Drawer.Content placement="left">
          <Drawer.Dialog aria-label={t('nav.label')} className="side-sheet">
            {sidebar(() => setNavOpen(false))}
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </div>
  );
}

// Read a new audit snapshot on entry so recent mutations appear immediately.
function AuditPage({ token }: { token: string }) {
  const { t } = useI18n();
  const [logs, setLogs] = useState<AdminAuditLog[] | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  useEffect(() => {
    let active = true;
    void adminApi.auditLogs(token).then(
      (result) => {
        if (active) setLogs(result.logs);
      },
      (reason: unknown) => {
        if (active) setError(reason instanceof ApiError ? reason.messageKey : 'error.load');
      },
    );
    return () => {
      active = false;
    };
  }, [token]);
  if (error) return <ErrorAlert role="alert">{t(error)}</ErrorAlert>;
  return logs ? (
    <Audit logs={logs} />
  ) : (
    <LoadingSkeleton label={t('loading.production')}>
      <ListSkeleton rows={4} />
    </LoadingSkeleton>
  );
}

const NAV_ITEMS = [
  ['overview', 'nav.overview'],
  ['timing', 'nav.timing'],
  ['users', 'nav.users'],
  ['speech', 'nav.speech'],
  ['policies', 'policy.title'],
  ['feedback', 'nav.feedback'],
  ['audit', 'nav.audit'],
  ['enterprise', 'nav.enterprise'],
] as const satisfies ReadonlyArray<readonly [View, MessageKey]>;

const groups = {
  overview: 'policy.work',
  timing: 'policy.work',
  users: 'policy.work',
  speech: 'policy.services',
  policies: 'policy.services',
  audit: 'policy.contact',
  feedback: 'policy.contact',
  enterprise: 'policy.contact',
} as const satisfies Record<View, MessageKey>;

function SidebarContent({
  email,
  feedbackOpenCount,
  loading,
  view,
  onNavigate,
  onSignOut,
}: {
  email: string;
  /** Number of unprocessed feedback items; null indicates no acquisition yet, which is the same as 0 and does not display the number. */
  feedbackOpenCount: number | null;
  loading: boolean;
  view: View;
  onNavigate(view: View): void;
  onSignOut(): void;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="rail">
      <div className="word">
        <span role="img" aria-label="Pressay" className="admin-wordmark" />
        <span className="admin-tag">Admin</span>
      </div>
      <nav aria-label={t('nav.label')} className="admin-nav">
        {(['policy.work', 'policy.services', 'policy.contact'] as const).map((group) => (
          <div key={group} className="nav-list">
            <div className="grouptitle">{t(group)}</div>
            {NAV_ITEMS.filter(([id]) => groups[id] === group).map(([id, label]) => (
              <Nav
                active={view === id}
                count={id === 'feedback' ? (feedbackOpenCount ?? 0) : 0}
                countLabel="nav.feedback_open"
                icon={id}
                key={id}
                label={t(label)}
                onClick={() => onNavigate(id)}
              />
            ))}
          </div>
        ))}
      </nav>
      <AccountMenu email={email} loading={loading} onSignOut={onSignOut} />
    </div>
  );
}

/** Spaces are allocated according to the current view during page loading: metrics cards, tables, or lists. */
function ViewSkeleton({ view }: { view: View }): React.JSX.Element {
  const { t } = useI18n();
  if (view === 'overview')
    return (
      <>
        <MetricSkeletons count={4} />
        <div className="pair mt-4">
          <ListSkeleton rows={5} />
          <ListSkeleton rows={5} />
        </div>
      </>
    );
  if (view === 'timing') return <MetricSkeletons count={4} />;
  if (view === 'audit') return <ListSkeleton rows={3} />;
  if (view === 'feedback')
    return <TableSkeleton columns={9} label={t('loading.production')} rows={5} />;
  return (
    <TableSkeleton
      columns={view === 'users' ? 6 : 7}
      label={t('loading.production')}
      rows={view === 'users' ? 5 : 2}
    />
  );
}

/** Sidebar item: The HeroUI ghost button is set to 16px rounded corners for Pro sidebar menu items; the "Current Location" is set to the default font size with a font weight of 500 characters). */
function Nav({
  active,
  icon,
  label,
  count,
  countLabel,
  onClick,
}: {
  active: boolean;
  icon: View;
  label: string;
  /** Pending items: If the number is greater than 0, a neutral SM logo will appear at the end of the menu item (count of Pro sidebar menu items). If the number is 0, it will not be displayed. */
  count: number;
  /** Accessible name string with strip count, interpolation `{count}`. */
  countLabel: MessageKey;
  onClick(): void;
}) {
  const { locale, t } = useI18n();
  const formatted = count.toLocaleString(locale);
  return (
    <Button
      aria-current={active ? 'page' : undefined}
      aria-label={count > 0 ? t(countLabel, { count: formatted }) : undefined}
      className="admin-nav-item"
      fullWidth
      onPress={onClick}
      variant="ghost"
    >
      <NavigationIcon name={icon} />
      {label}
      {count > 0 ? (
        <Chip className="admin-nav-count num" size="sm" variant="soft">
          {formatted}
        </Chip>
      ) : null}
    </Button>
  );
}

function NavigationIcon({ name }: { name: View }) {
  const icons = {
    overview: houseIcon,
    timing: stopwatchIcon,
    users: personsIcon,
    policies: layersIcon,
    speech: microphoneIcon,
    feedback: feedbackIcon,
    audit: auditIcon,
    enterprise: enterpriseIcon,
  };
  return <IconifyIcon aria-hidden="true" className="size-4 flex-none" icon={icons[name]} />;
}

const rootElement = document.getElementById('root');
if (rootElement)
  createRoot(rootElement).render(
    <React.StrictMode>
      <LocaleProvider>
        <App />
      </LocaleProvider>
    </React.StrictMode>,
  );
