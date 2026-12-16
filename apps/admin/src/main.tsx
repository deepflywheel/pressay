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
import chevronDownIcon from '@iconify-icons/gravity-ui/chevron-down';
import {
  Button,
  Meter,
  Card,
  Chip,
  Drawer,
  Dropdown,
  EmptyState,
  FieldError,
  Form,
  Input,
  InputOTP,
  Label,
  Link,
  REGEXP_ONLY_DIGITS,
  SearchField,
  Separator,
  Skeleton,
  Table,
  Tabs,
  TextField,
  Typography,
} from '@heroui/react';
import React, { Fragment, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  AdminAuditLog,
  AdminTimingSort,
  AdminTimingQuery,
  AdminSpeechProvider,
  AdminUser,
  ClientAction,
  GetAdminOverviewResponse,
  GetAdminSpeechProvidersResponse,
} from '@pressay/contracts';

import {
  adminApi,
  ApiError,
  ENTITLEMENT_SOURCE_LABELS,
  subscribeAdminSessionFailure,
} from './api.js';

import { installAdminColorScheme } from './color-scheme.js';
import { devError, devWarn } from './devlog.js';
import { FEEDBACK_AUDIO_STATE_LABELS, FeedbackPage } from './feedback.js';
import {
  LocaleProvider,
  normalizeAdminLocale,
  type AdminLocale,
  localeLabels,
  useI18n,
  type MessageKey,
} from './i18n.js';
import { EnterpriseInquiries } from './enterprise-inquiries.js';
import { TimingDetailSkeleton } from './timing-details.js';
import { TIMING_COLUMNS, type TimingSortDescriptor } from './timing-columns.js';
import { TimingTableControls } from './timing-table-controls.js';
import { TimingSampleBrowser } from './timing-sample-browser.js';
import {
  AdminDialog,
  ENTITLEMENT_CHIP_COLORS,
  ErrorAlert,
  formatTime,
  ListSkeleton,
  LoadingSkeleton,
  MenuIcon,
  MetricCard,
  MetricSkeletons,
  PendingButton,
  PROVIDER_STATUS_CHIP_COLORS,
  PressayMark,
  ReasonField,
  StatusChip,
  TableSkeleton,
  ToolDropdown,
} from './ui.js';
import './styles.css';

// The value of the dialog box status icon is moved to ui.tsx; the original export location is retained here.
export { DIALOG_ICON_CLASSES } from './ui.js';

installAdminColorScheme();

/**
 * The interface uses the local copy based on the error code.
 *
 * The server-side `message` is a diagnostic string in a fixed language. The annotations shown will create simplified Chinese text on the English and Traditional Chinese interfaces.
 * It does not drop any channels on the client side, nor does it enter the development console (see request in api.ts).
 */
function apiErrorText(t: (key: MessageKey) => string, error: ApiError): string {
  return t(error.messageKey);
}

/** Non-ApiError (network disconnection, response not conforming to schema) has no contractual actions and is handled as a client-side defect. */
function actionOf(reason: unknown): ClientAction {
  return reason instanceof ApiError ? reason.action : 'report_defect';
}

/** Audit action tag exhaustion mapping: When a new action is added to the contract, typecheck will display a red color here, and will no longer silently apply a default description. */
const AUDIT_ACTION_LABELS = {
  quota_override_set: 'audit.adjust',
  quota_override_revoked: 'audit.revoke',
  speech_policy_updated: 'audit.speech_policy',
  billing_operation: 'audit.billing_operation',
  feedback_audio_accessed: 'audit.feedback_audio',
  feedback_deleted: 'audit.feedback_deleted',
  feature_flag_updated: 'audit.feature_flag_updated',
} as const satisfies Record<AdminAuditLog['action'], MessageKey>;

/** Backup name when audit target lacks email: Similarly, exhaust all actions. New actions will not be silently applied to "Voice Service". */
const AUDIT_TARGET_FALLBACKS = {
  quota_override_set: 'audit.account_target',
  quota_override_revoked: 'audit.account_target',
  speech_policy_updated: 'audit.speech_target',
  billing_operation: 'audit.billing_target',
  feedback_audio_accessed: 'audit.feedback_target',
  feedback_deleted: 'audit.feedback_target',
  feature_flag_updated: 'audit.feature_flag_target',
} as const satisfies Record<AdminAuditLog['action'], MessageKey>;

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
/** The width of the permanent sidebar appears to complement the narrow-screen breakpoint in styles.css (sidebar collapses at 768px and below). */
const WIDE_LAYOUT_QUERY = '(min-width: 769px)';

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

function LocalePicker({
  className,
  showLabel = false,
}: {
  className: string;
  showLabel?: boolean;
}): React.JSX.Element {
  const { locale, followingSystem, setLocale, t } = useI18n();
  const options = [
    {
      id: 'system',
      label: t('language.followSystem', {
        value: localeLabels[normalizeAdminLocale(navigator.language)],
      }),
    },
    ...(Object.keys(localeLabels) as AdminLocale[]).map((value) => ({
      id: value,
      label: localeLabels[value],
    })),
  ];
  return (
    <Dropdown>
      <Button
        className={className}
        isIconOnly={!showLabel}
        size="sm"
        variant={showLabel ? 'ghost' : 'tertiary'}
        aria-label={t('language.label')}
      >
        {showLabel ? (
          <>
            {localeLabels[locale]}
            <IconifyIcon aria-hidden="true" icon={chevronDownIcon} width={14} height={14} />
          </>
        ) : (
          <IconifyIcon aria-hidden="true" icon={globeIcon} width={20} height={20} />
        )}
      </Button>
      <Dropdown.Popover placement="bottom start">
        <Dropdown.Menu
          aria-label={t('language.label')}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[followingSystem ? 'system' : locale]}
          onAction={(key) => {
            if (options.some((option) => option.id === key))
              setLocale(key as AdminLocale | 'system');
          }}
        >
          {options.map((option) => (
            <Dropdown.Item id={option.id} key={option.id} textValue={option.label}>
              <Dropdown.ItemIndicator />
              <Label>{option.label}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

export function App(): React.JSX.Element {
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
        onSignedIn={(next) => {
          localStorage.setItem(SESSION_KEY, JSON.stringify(next));
          setSession(next);
        }}
      />
    );
  return (
    <Dashboard
      key={session.token}
      session={session}
      onSignedOut={() => {
        if (readSession()?.token === session.token) localStorage.removeItem(SESSION_KEY);
        const next = readSession();
        setSession((current) => (current?.token === session.token ? next : current));
      }}
    />
  );
}

export function Login({
  onSignedIn,
}: {
  onSignedIn(session: StoredSession): void;
}): React.JSX.Element {
  const { locale, t } = useI18n();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [codeInvalid, setCodeInvalid] = useState(false);
  const codeInputId = useId();
  const deliveryId = useId();
  const [deliveryBefore, deliveryAfter] = t('auth.sent').split('{email}');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    // The pending submission button no longer responds to presses; entering a carriage in a single-field form still implicitly submits the form, and this also prevents duplicate requests.
    if (busy) return;
    setBusy(true);
    setError('');
    setCodeInvalid(false);
    try {
      if (!challenge) {
        const address = email.trim().toLowerCase();
        const result = await adminApi.requestCode(address, locale);
        setEmail(address);
        setChallenge(result.challengeToken);
      } else {
        const result = await adminApi.verifyCode(challenge, code);
        try {
          await adminApi.overview(result.session.accessToken);
        } catch (probeFailure) {
          // Grant of permissions after session issuance: Only a token is lost on the client when the permissions are insufficient (`give_up`, i.e., forbidden)
          // An unused session will be left on the server for non-Admin email addresses. First, try to revoke it, then proceed with the failed UI;
          // Revocation failed without blocking (token discarded, just waiting for the server to expire naturally).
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
      setError(reason instanceof ApiError ? apiErrorText(t, reason) : t('error.sign_in'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="admin-login">
      <Card className="admin-login-card">
        <Card.Header className="admin-login-header">
          <div className="admin-login-heading">
            {!challenge && (
              <div className="admin-login-mark" aria-hidden="true">
                {[false, true].map((after) => (
                  <span key={String(after)} className="flex items-center gap-1">
                    {[4, 8, 14, 9, 19, 24, 12, 18, 8, 5].map((height) => (
                      <i key={height} className="w-1 rounded-full bg-accent" style={{ height }} />
                    ))}
                  </span>
                ))}
                <PressayMark className="order-1" size={38} />
              </div>
            )}
            <Card.Title className="admin-login-title" render={(props) => <h1 {...props} />}>
              {t(challenge ? 'auth.code_title' : 'auth.title')}
            </Card.Title>
          </div>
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
        <Form className="admin-form" onSubmit={(event) => void submit(event)}>
          {challenge ? (
            // The six-digit verification code is provided by HeroUI InputOTP (official combination: three fields in a group, short hyphens between groups; retrieved from the card as secondary).
            // The outer TextField only provides required fields, indicating the actual input boxes associated with InputOTP through htmlFor.
            <TextField fullWidth isInvalid={codeInvalid} isRequired>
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
                    setError('');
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
          <PendingButton fullWidth isPending={busy} type="submit" variant="primary">
            {challenge ? t('auth.sign_in') : t('auth.send')}
          </PendingButton>
          {challenge ? (
            <Button
              fullWidth
              isDisabled={busy}
              onPress={() => {
                setChallenge(null);
                setCode('');
                setCodeInvalid(false);
                setError('');
              }}
              variant="ghost"
            >
              {t('auth.change_email')}
            </Button>
          ) : null}
        </Form>
      </Card>
      <LocalePicker className="admin-login-locale" showLabel />
    </main>
  );
}

function Dashboard({
  session,
  onSignedOut,
}: {
  session: StoredSession;
  onSignedOut(): void;
}): React.JSX.Element {
  const { t, setAccountLocale, registerAccountSync } = useI18n();
  const [view, setView] = useState<View>('overview');
  const [timingRefreshKey, setTimingRefreshKey] = useState(0);
  const [feedbackRefreshKey, setFeedbackRefreshKey] = useState(0);
  // In the “Feedback” section, the number of unprocessed comments is displayed as the value of openCount in the list response. If this value is not available, it will be represented as null, and no number will be displayed.
  const [feedbackOpenCount, setFeedbackOpenCount] = useState<number | null>(null);
  const [overview, setOverview] = useState<GetAdminOverviewResponse | null>(null);
  const [email, setEmail] = useState('');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [speech, setSpeech] = useState<GetAdminSpeechProvidersResponse | null>(null);
  const [logs, setLogs] = useState<AdminAuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [navOpen, setNavOpen] = useState(false);

  useEffect(
    () =>
      subscribeAdminSessionFailure(session.token, (action) => {
        if (action === 'reauth') {
          onSignedOut();
          return;
        }
        setAccessDenied(true);
        setError(t('error.forbidden'));
        setOverview(null);
        setUsers([]);
        setLogs([]);
        setSpeech(null);
      }),
    [session.token, t, onSignedOut],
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
    setLoading(true);
    setError('');
    setAccessDenied(false);
    try {
      const [me, nextOverview, nextUsers, nextLogs, nextSpeech, nextFeedback] = await Promise.all([
        adminApi.me(session.token),
        adminApi.overview(session.token),
        adminApi.users(session.token),
        adminApi.auditLogs(session.token),
        // Voice strategy reading failure does not affect other panels: fail closed is displayed as unavailable separately.
        adminApi.speechProviders(session.token).catch(() => null),
        // Only the number of unprocessed items is counted for the sidebar here; if the reading fails, it does not affect other panels. The feedback page counts its own items and reports errors separately.
        adminApi.feedbackList(session.token).catch(() => null),
      ]);
      setEmail(me.user.email);
      // The account locale is the second level of the parsing chain: it is used when the local machine is not explicitly selected, and users do not need to select it again when switching computers.
      setAccountLocale(me.preferences.locale);
      setOverview(nextOverview);
      setUsers(nextUsers.users);
      setLogs(nextLogs.logs);
      setSpeech(nextSpeech);
      setFeedbackOpenCount(nextFeedback?.openCount ?? null);
    } catch (reason) {
      // Only `reauth` can end the session; `give_up` (account removed from the allowlist) and other actions are displayed on the panel.
      // Operators can see the root cause instead of being silently kicked back to the login page.
      if (actionOf(reason) === 'reauth') {
        onSignedOut();
        return;
      }
      if (reason instanceof ApiError && reason.status === 403 && actionOf(reason) === 'give_up') {
        setAccessDenied(true);
        setOverview(null);
        setUsers([]);
        setLogs([]);
        setSpeech(null);
      }
      setError(reason instanceof ApiError ? apiErrorText(t, reason) : t('error.load'));
    } finally {
      setLoading(false);
    }
  }, [onSignedOut, session.token, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const signOut = async () => {
    // Local clearance does not depend on server results, but failure cannot be silent: The token will remain valid on the server until it expires.
    await adminApi.signOut(session.token).catch((reason: unknown) => {
      devWarn('登出未能吊销服务端会话', reason);
    });
    onSignedOut();
  };

  const sidebar = (onNavigated?: () => void) => (
    <SidebarContent
      email={email}
      feedbackOpenCount={feedbackOpenCount}
      loading={loading}
      onNavigate={(next) => {
        setView(next);
        onNavigated?.();
      }}
      onSignOut={() => void signOut()}
      view={view}
    />
  );

  return (
    <div className={collapsed ? 'admin-shell admin-collapsed' : 'admin-shell'}>
      <aside className="admin-sidebar">{sidebar()}</aside>
      <main className="admin-content" data-view={view}>
        <div className="admin-topbar">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label={t('policy.toggle')}
            aria-expanded={!collapsed}
            onPress={() => setCollapsed(!collapsed)}
          >
            <IconifyIcon icon={sidebarIcon} width={18} />
          </Button>
          <span className="text-muted">{t(groups[view])}</span>
          <span aria-hidden="true">/</span>
          {t(VIEW_TITLES[view])}
        </div>
        <header className="admin-header">
          <div className="admin-header-title">
            {/* Entry for narrow-screen sidebar collapse (Pro template mobile version): sm ghost icon button, hidden by style on wide-screen. */}
            <Button
              aria-label={t('nav.open')}
              className="admin-nav-toggle"
              isIconOnly
              onPress={() => setNavOpen(true)}
              size="sm"
              variant="ghost"
            >
              <MenuIcon />
            </Button>
            <div>
              <Typography.Heading className="admin-page-title" level={1}>
                {t(VIEW_TITLES[view])}
              </Typography.Heading>
              {view === 'policies' && (
                <Typography color="muted" type="body-sm" className="mt-1">
                  {t('policy.intro')}
                </Typography>
              )}
            </div>
          </div>
          <Button
            onPress={() =>
              view === 'timing' || view === 'enterprise' || view === 'policies'
                ? setTimingRefreshKey((key) => key + 1)
                : view === 'feedback'
                  ? setFeedbackRefreshKey((key) => key + 1)
                  : void load()
            }
            size="sm"
            variant="outline"
            className="shrink-0 bg-surface"
          >
            <IconifyIcon icon={refreshIcon} width={15} />
            {t('common.refresh')}
          </Button>
        </header>
        <div className="admin-page-body">
          {error ? (
            <ErrorAlert
              className="admin-banner grid grid-cols-[auto_minmax(0,1fr)] [&>button]:col-start-2 sm:flex"
              role="alert"
              action={
                accessDenied ? (
                  <Button onPress={() => void signOut()} variant="secondary">
                    {t('auth.admin_sign_in')}
                  </Button>
                ) : undefined
              }
            >
              {error}
              {accessDenied ? ` ${t('auth.admin_entry_help')}` : ''}
            </ErrorAlert>
          ) : null}
          {loading ? (
            <LoadingSkeleton label={t('loading.production')}>
              <ViewSkeleton view={view} />
            </LoadingSkeleton>
          ) : null}
          {!loading && !accessDenied && overview && view === 'overview' ? (
            <Overview data={overview} users={users} />
          ) : null}
          {!loading && !accessDenied && overview && view === 'timing' ? (
            <TimingPage
              users={users}
              token={session.token}
              refreshKey={timingRefreshKey}
              onSessionExpired={onSignedOut}
            />
          ) : null}
          {!loading && !accessDenied && view === 'users' ? <Users users={users} /> : null}
          {!loading && !accessDenied && view === 'policies' ? (
            <ClientPolicies token={session.token} refreshKey={timingRefreshKey} />
          ) : null}
          {!loading && !accessDenied && view === 'speech' ? (
            <Speech data={speech} token={session.token} onChanged={(next) => setSpeech(next)} />
          ) : null}
          {!loading && !accessDenied && view === 'enterprise' ? (
            <EnterpriseInquiries
              token={session.token}
              refreshKey={timingRefreshKey}
              onSessionExpired={onSignedOut}
            />
          ) : null}
          {!loading && !accessDenied && view === 'feedback' ? (
            <FeedbackPage
              onOpenCount={setFeedbackOpenCount}
              onSessionExpired={onSignedOut}
              openCount={feedbackOpenCount}
              refreshKey={feedbackRefreshKey}
              token={session.token}
            />
          ) : null}
          {!loading && !accessDenied && view === 'audit' ? <Audit logs={logs} /> : null}
        </div>
      </main>
      {/*
        Narrow-screen navigation drawer: HeroUI Drawer slides out from the left to form the same sidebar (Pro template's mobile-offcanvas sidebar, with a blur mask).
        Masking, Esc, and screen-reader exit gestures are disabled by React Aria; hide after selecting a navigation item.
      */}
      <Drawer.Backdrop isOpen={navOpen} onOpenChange={setNavOpen} variant="blur">
        <Drawer.Content placement="left">
          <Drawer.Dialog aria-label={t('nav.label')} className="gap-4 px-3 py-4">
            {sidebar(() => setNavOpen(false))}
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </div>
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
    <>
      <div className="flex items-center gap-2 px-2 py-1 text-xl font-bold">
        <PressayMark className="text-accent" size={36} />
        Pressay <span className="rounded-md bg-background px-2 py-1 text-xs text-muted">Admin</span>
      </div>
      <nav aria-label={t('nav.label')} className="admin-nav">
        {(['policy.work', 'policy.services', 'policy.contact'] as const).map((group) => (
          <div key={group} className="grid gap-1">
            <div className="px-4 pb-1 text-xs text-muted">{t(group)}</div>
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
      <div className="admin-sidebar-footer">
        <Separator />
        <div className="admin-identity">
          <div className="min-w-0">
            {email || !loading ? (
              <Typography className="admin-identity-email" truncate type="body-sm" weight="medium">
                {email}
              </Typography>
            ) : (
              <Skeleton className="my-0.5 h-4 w-36 rounded-lg" />
            )}
            <Typography color="muted" type="body-xs" weight="medium">
              Admin
            </Typography>
          </div>
        </div>
        <div className="admin-sidebar-actions">
          <Button className="admin-nav-item" onPress={onSignOut} variant="ghost">
            <NavigationIcon name="logout" />
            {t('common.sign_out')}
          </Button>
          <LocalePicker className="admin-sidebar-locale" />
        </div>
      </div>
    </>
  );
}

/** Spaces are allocated according to the current view during page loading: metrics cards, tables, or lists. */
function ViewSkeleton({ view }: { view: View }): React.JSX.Element {
  const { t } = useI18n();
  if (view === 'overview')
    return (
      <>
        <MetricSkeletons count={10} />
        <ListSkeleton rows={2} />
      </>
    );
  if (view === 'timing') return <MetricSkeletons count={19} />;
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
        <Chip className="admin-nav-count" size="sm" variant="soft">
          {formatted}
        </Chip>
      ) : null}
    </Button>
  );
}

/** The sidebar uses the default Gravity UI icon data of HeroUI, packaged locally. */
function MetricGroup({ title, cards }: { title: string; cards: Array<[string, string]> }) {
  return (
    <section className="metric-group">
      <Typography.Heading level={2}>{title}</Typography.Heading>
      <div className="metric-row">
        {cards.map(([label, value]) => (
          <MetricCard key={label} label={label} value={value} />
        ))}
      </div>
    </section>
  );
}
function UsageMeter({ used, limit }: { used: number; limit: number | null }) {
  const { t } = useI18n();
  if (limit === null || limit <= 0) return null;
  return (
    <Meter
      aria-label={t('users.quota')}
      className="usage-meter"
      size="sm"
      value={Math.min(100, (100 * used) / limit)}
    >
      <Meter.Track>
        <Meter.Fill />
      </Meter.Track>
    </Meter>
  );
}
function NavigationIcon({ name }: { name: View | 'logout' }) {
  const icons = {
    overview: houseIcon,
    timing: stopwatchIcon,
    users: personsIcon,
    policies: layersIcon,
    speech: microphoneIcon,
    feedback: feedbackIcon,
    audit: auditIcon,
    enterprise: enterpriseIcon,
    logout: logoutIcon,
  };
  return <IconifyIcon aria-hidden="true" className="size-4 flex-none" icon={icons[name]} />;
}

export function Overview({ data, users }: { data: GetAdminOverviewResponse; users: AdminUser[] }) {
  const { locale, t } = useI18n();
  const number = (value: number) => value.toLocaleString(locale);
  const cumulative = (value: number | undefined) => (value === undefined ? '—' : number(value));
  const observation = data.dictationObservation;
  const percent = (numerator: number, denominator: number) =>
    denominator === 0
      ? '—'
      : new Intl.NumberFormat(locale, {
          style: 'percent',
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        }).format(numerator / denominator);
  const cards: Array<[string, string]> = [
    [t('metric.users'), number(data.totalUsers)],
    [t('metric.beta_pro_grants'), number(data.betaProGrantCount)],
    [t('metric.monthly_pro_total'), cumulative(data.monthlyProUsersTotal)],
    [t('metric.yearly_pro_total'), cumulative(data.yearlyProUsersTotal)],
    [t('metric.active_7d'), number(data.activeUsersLast7Days)],
    [t('metric.direct_delivery'), number(data.directDeliverySuccesses)],
    [t('metric.weekly_words'), number(data.wordsThisPeriod)],
    [t('metric.quota_exhausted'), number(data.quotaExhaustedUsers)],
    [
      t('metric.dictation_zero_edit'),
      percent(observation.unmodified, observation.unmodified + observation.modified),
    ],
    [
      t('metric.dictation_observation_failure'),
      percent(observation.total - observation.unmodified - observation.modified, observation.total),
    ],
  ];
  const nearLimit = users.filter(
    (user) =>
      user.wordsLimitPerPeriod !== null &&
      user.wordsUsedThisPeriod / user.wordsLimitPerPeriod >= 0.8,
  );
  return (
    <>
      <div className="metrics metric-groups">
        <MetricGroup title={t('groups.cumulative')} cards={cards.slice(0, 4)} />
        <MetricGroup title={t('groups.recent')} cards={cards.slice(4, 6)} />
        <MetricGroup title={t('groups.week')} cards={cards.slice(6)} />
      </div>
      <Typography color="muted" type="body-sm">
        {t('metric.pro_total_help')}
      </Typography>
      <Card<'section'> className="rounded-2xl" render={(props) => <section {...props} />}>
        <Card.Header className="admin-panel-title">
          <Card.Title className="text-base" render={(props) => <h2 {...props} />}>
            {t('attention.title')}
          </Card.Title>
          <Card.Description>
            {number(data.runsThisPeriod)} {t('common.runs')}
          </Card.Description>
        </Card.Header>
        <Card.Content className="admin-attention">
          {nearLimit.map((user, index) => (
            <Fragment key={user.id}>
              {index > 0 ? <Separator /> : null}
              <div className="admin-attention-row">
                <Typography type="body-sm" weight="medium">
                  {user.email}
                </Typography>
                <Typography className="tabular-nums" color="muted" type="body-sm">
                  {number(user.wordsUsedThisPeriod)} /{' '}
                  {user.wordsLimitPerPeriod === null
                    ? t('common.unlimited')
                    : number(user.wordsLimitPerPeriod)}{' '}
                  {t('common.words')}
                </Typography>
                <UsageMeter used={user.wordsUsedThisPeriod} limit={user.wordsLimitPerPeriod} />
              </div>
            </Fragment>
          ))}
          {nearLimit.length === 0 ? <EmptyState>{t('attention.empty')}</EmptyState> : null}
        </Card.Content>
      </Card>
    </>
  );
}

export function TimingPage({
  token,
  refreshKey,
  onSessionExpired,
  users = [],
}: {
  token: string;
  refreshKey: number;
  onSessionExpired?: () => void;
  users?: readonly Pick<AdminUser, 'id' | 'email'>[];
}) {
  const { t } = useI18n();
  const [days, setDays] = useState(1);
  const [version, setVersion] = useState<string | null>(null);
  const [platform, setPlatform] = useState<'all' | 'macos' | 'windows' | 'ios' | 'android'>('all');
  const [userId, setUserId] = useState('all');
  const [productMode, setProductMode] =
    useState<NonNullable<AdminTimingQuery['timingMode']>>('dictation');
  const [outcome, setOutcome] = useState<NonNullable<AdminTimingQuery['timingOutcome']>>('all');
  const [sort, setSort] = useState<TimingSortDescriptor>({
    column: 'startedAt',
    direction: 'descending',
  });
  const [columns, setColumns] = useState<AdminTimingSort[]>([...TIMING_COLUMNS]);
  const [data, setData] = useState<GetAdminOverviewResponse | null>(null);
  const [availableVersions, setAvailableVersions] = useState<string[]>([]);
  const [availableUserIds, setAvailableUserIds] = useState<string[]>([]);
  const [retryKey, setRetryKey] = useState(0);
  const [activeTab, setActiveTab] = useState<'overview' | 'details'>('overview');
  const [error, setError] = useState('');
  // The version list is retrieved with the first response; the current value of the previous version dropdown is unknown.
  const [filtersLoaded, setFiltersLoaded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setData(null);
    setError('');
    void adminApi
      .overview(
        token,
        {
          timingDays: days,
          timingMode: productMode,
          ...(version === null ? {} : { timingVersion: version }),
          timingPlatform: platform,
          timingUserId: userId,
          timingOutcome: outcome,
          timingSort: sort.column,
          timingSortDirection: sort.direction === 'ascending' ? 'asc' : 'desc',
        },
        controller.signal,
      )
      .then((next) => {
        if (active) {
          setAvailableVersions(next.timingFilters?.versions ?? []);
          setAvailableUserIds(next.timingFilters?.userIds ?? []);
          setFiltersLoaded(true);
          setData(next);
        }
      })
      .catch((reason: unknown) => {
        if (!active) return;
        if (reason instanceof ApiError && actionOf(reason) === 'reauth') onSessionExpired?.();
        else setError(t('timing.filter_error'));
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    token,
    days,
    version,
    platform,
    userId,
    productMode,
    outcome,
    sort,
    refreshKey,
    retryKey,
    onSessionExpired,
    t,
  ]);
  const emailsByUserId = new Map(users.map((user) => [user.id, user.email]));
  const userOptions = availableUserIds.flatMap((id) => {
    const email = emailsByUserId.get(id);
    return email ? [{ id, label: email }] : [];
  });
  const selectedVersion =
    version ?? data?.timingFilters?.version ?? availableVersions[0] ?? 'unrecorded';
  const filters = (
    <section className="admin-toolbar-tools" aria-label={t('title.timing')}>
      {/*
      Sm tool dropdown on the right side of the Pro Dashboard tool: The filter name is a hidden tag, and the visible value is self-explanatory; switching will hide the old results.
    */}
      <ToolDropdown
        label={t('timing.mode')}
        onChange={(value) => {
          setData(null);
          setProductMode(value as typeof productMode);
          setVersion(null);
          setUserId('all');
          setAvailableVersions([]);
          setAvailableUserIds([]);
          setFiltersLoaded(false);
        }}
        options={(['dictation', 'translation', 'command'] as const).map((id) => ({
          id,
          label: t(`mode.${id}`),
        }))}
        value={productMode}
      />
      <ToolDropdown
        label={t('timing.range')}
        onChange={(value) => {
          setData(null);
          setDays(Number(value));
        }}
        options={([1, 2, 3, 7, 30, 365] as const).map((value) => ({
          id: String(value),
          label: t(`timing.day${value}`),
        }))}
        value={String(days)}
      />
      <ToolDropdown
        unknown={filtersLoaded ? undefined : error ? 'failed' : 'loading'}
        label={t('timing.version')}
        onChange={(value) => {
          setData(null);
          setVersion(value);
        }}
        options={availableVersions.map((value) => ({ id: value, label: value }))}
        value={selectedVersion}
      />
      <ToolDropdown
        label={t('timing.platform')}
        onChange={(value) => {
          setData(null);
          setPlatform(value as typeof platform);
        }}
        options={[
          { id: 'all', label: t('timing.all_platforms') },
          { id: 'macos', label: 'macOS' },
          { id: 'windows', label: 'Windows' },
          { id: 'ios', label: 'iOS' },
          { id: 'android', label: 'Android' },
        ]}
        value={platform}
      />
      <ToolDropdown
        label={t('timing.user_filter')}
        onChange={(value) => {
          setData(null);
          setUserId(value);
        }}
        options={[{ id: 'all', label: t('timing.all_users') }, ...userOptions]}
        value={userId}
      />
      <ToolDropdown
        label={t('timing.outcome')}
        onChange={(value) => {
          setData(null);
          setOutcome(value as typeof outcome);
        }}
        options={[
          { id: 'all', label: t('timing.all_results') },
          { id: 'delivered', label: t('timing.delivered') },
          { id: 'failed', label: t('timing.failed') },
          { id: 'cancelled', label: t('timing.cancelled') },
          { id: 'empty', label: t('timing.empty_outcome') },
        ]}
        value={outcome}
      />
    </section>
  );
  return (
    <Timing
      activeTab={activeTab}
      data={data}
      productMode={productMode}
      error={
        error ? (
          <ErrorAlert
            action={
              <Button
                onPress={() => {
                  setData(null);
                  setRetryKey((key) => key + 1);
                }}
                size="sm"
                variant="danger"
              >
                {t('timing.retry')}
              </Button>
            }
            role="alert"
          >
            {error}
          </ErrorAlert>
        ) : null
      }
      onSessionExpired={onSessionExpired}
      onTabChange={setActiveTab}
      token={token}
      toolbar={filters}
      columns={columns}
      sort={sort}
      onSortChange={(value) => {
        setData(null);
        setSort(value);
      }}
      tableToolbar={
        <TimingTableControls
          columns={columns}
          sort={sort.column}
          onColumnsChange={setColumns}
          onSortChange={(value) => {
            if (value !== sort.column) {
              setData(null);
              setSort({ column: value, direction: 'descending' });
            }
          }}
        />
      }
    />
  );
}

/**
 * Time-consuming View: Pro Dashboard tool row (left tab, right tool) + tab panel.
 *
 * The tab also often resides in the tool row during data retrieval; when `data` is empty, the panel generates a skeleton according to the shape of the tab. If it fails, a retry prompt bar is displayed.
 */
export function Timing({
  data,
  token,
  onSessionExpired,
  activeTab,
  onTabChange,
  toolbar,
  error,
  columns,
  tableToolbar,
  sort,
  onSortChange,
  productMode = 'dictation',
}: {
  data: GetAdminOverviewResponse | null;
  productMode?: NonNullable<AdminTimingQuery['timingMode']>;
  token: string;
  onSessionExpired?: () => void;
  activeTab?: 'overview' | 'details';
  onTabChange?: (tab: 'overview' | 'details') => void;
  /** Filter on the right side of the tool row. */
  toolbar?: React.ReactNode;
  tableToolbar?: React.ReactNode;
  columns?: readonly AdminTimingSort[];
  sort?: TimingSortDescriptor;
  onSortChange?(sort: TimingSortDescriptor): void;
  /** Prompt for data retrieval failure; when it occurs, the panel shows no skeleton. */
  error?: React.ReactNode;
}) {
  const { locale, t } = useI18n();
  const [localTab, setLocalTab] = useState<'overview' | 'details'>('overview');
  const currentTab = activeTab ?? localTab;
  const changeTab = onTabChange ?? setLocalTab;
  const duration = (value: number | null) =>
    value === null
      ? '—'
      : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  const timing = data?.stopKeyToDeliveryMs;
  const encodingFailedCount = new Set(
    (data?.deliverySamples ?? [])
      .filter((sample) => sample.outcome === 'failed' && sample.reason === 'audio_encoding_failed')
      .map((sample) => sample.clientEventId),
  ).size;
  const cards: Array<[string, string]> =
    data && timing
      ? [
          [
            productMode === 'dictation'
              ? t('latency.sample_count')
              : t('timing.mode_delivered', { mode: t(`mode.${productMode}`) }),
            timing.sampleCount.toLocaleString(locale),
          ],
          [
            productMode === 'dictation'
              ? t('failure_latency.sample_count')
              : t('timing.mode_failed', { mode: t(`mode.${productMode}`) }),
            data.stopKeyToFailedMs.sampleCount.toLocaleString(locale),
          ],
          [
            productMode === 'dictation'
              ? t('latency.dictation_cancelled_count')
              : t('timing.mode_cancelled', { mode: t(`mode.${productMode}`) }),
            data.dictationCancelledSampleCount?.toLocaleString(locale) ?? '—',
          ],
          [
            productMode === 'dictation'
              ? t('latency.dictation_empty_count')
              : t('timing.mode_empty', { mode: t(`mode.${productMode}`) }),
            data.dictationEmptySampleCount?.toLocaleString(locale) ?? '—',
          ],
          [t('latency.p50'), duration(data.stopKeyToTerminalMs?.p50Ms ?? null)],
          [t('latency.p95'), duration(data.stopKeyToTerminalMs?.p95Ms ?? null)],
          [t('latency.p99'), duration(data.stopKeyToTerminalMs?.p99Ms ?? null)],
          [t('latency.maximum'), duration(data.stopKeyToTerminalMs?.maxMs ?? null)],
          ...(['p50', 'p95', 'p99', 'max'] as const).map(
            (key) =>
              [
                t(`latency.stop_sent_${key}`),
                duration(data.stopKeyToStopSentMs?.[`${key}Ms`] ?? null),
              ] as [string, string],
          ),
          [
            t('latency.file_asr_count'),
            data.fileAsrEnabledSampleCount?.toLocaleString(locale) ?? '—',
          ],
          [
            t('latency.llm_failure_count'),
            productMode === 'command'
              ? '—'
              : data.llmFailedDeliverySampleCount.toLocaleString(locale),
          ],
          [
            t('latency.llm_timeout_count'),
            productMode === 'command'
              ? '—'
              : data.llmTimeoutDeliverySampleCount.toLocaleString(locale),
          ],
          [
            t('latency.llm_retry_count'),
            productMode === 'command'
              ? '—'
              : data.llmRetryDeliverySampleCount.toLocaleString(locale),
          ],
          [
            t('latency.delivery_over_100_count'),
            productMode === 'command'
              ? '—'
              : data.finalReceivedToDeliveryOver100MsSampleCount.toLocaleString(locale),
          ],
          [
            t('latency.network_transfer_over_400_count'),
            productMode === 'command'
              ? '—'
              : data.networkTransferOver400MsSampleCount.toLocaleString(locale),
          ],
          [
            productMode === 'dictation'
              ? t('timing.audio_encoding_failed_count')
              : t('timing.mode_encoding_failed', { mode: t(`mode.${productMode}`) }),
            encodingFailedCount.toLocaleString(locale),
          ],
        ]
      : [];
  const pending = (shape: React.ReactNode) =>
    error ?? <LoadingSkeleton label={t('timing.filter_loading')}>{shape}</LoadingSkeleton>;
  return (
    // HeroUI Tabs (react-aria) comes with arrow keys, Home, and End for switching focus; unselected panels are not mounted, so detailed requests are not sent in advance.
    <Tabs
      className="gap-4"
      onSelectionChange={(key) => changeTab(key === 'details' ? 'details' : 'overview')}
      selectedKey={currentTab}
    >
      <div className="admin-toolbar">
        <Tabs.ListContainer className="admin-tab-list">
          <Tabs.List aria-label={t('timing.tabs')}>
            <Tabs.Tab id="overview">
              {t('timing.tab_overview')}
              <Tabs.Indicator />
            </Tabs.Tab>
            <Tabs.Tab id="details">
              {t('timing.tab_details')}
              <Tabs.Indicator />
            </Tabs.Tab>
          </Tabs.List>
        </Tabs.ListContainer>
        {toolbar}
      </div>
      <Typography color="muted" type="body-sm">
        {t(productMode === 'command' ? 'timing.command_scope' : 'timing.mode_scope', {
          mode: t(`mode.${productMode}`),
        })}
      </Typography>
      <Tabs.Panel className="admin-tab-panel" id="overview">
        {data ? (
          <>
            <div className="metrics metric-groups">
              <MetricGroup title={t('groups.samples')} cards={cards.slice(0, 4)} />
              <MetricGroup title={t('groups.terminal')} cards={cards.slice(4, 8)} />
              <MetricGroup title={t('groups.stop')} cards={cards.slice(8, 12)} />
              <MetricGroup title={t('groups.diagnostics')} cards={cards.slice(12)} />
            </div>
            <div className="timing-definition">
              <Typography color="muted" type="body-sm">
                {t('timing.notes')}
              </Typography>
              <ol className="mt-1 list-decimal space-y-1 pl-4 text-muted">
                <li>{t('timing.sample_definition')}</li>
                <li>{t('timing.delivery_definition')}</li>
                <li>{t('timing.failure_definition')}</li>
                <li>{t('timing.percentile_definition')}</li>
              </ol>
            </div>
          </>
        ) : (
          pending(<MetricSkeletons count={19} />)
        )}
      </Tabs.Panel>
      <Tabs.Panel className="admin-tab-panel" id="details">
        {tableToolbar}
        {data ? (
          <TimingSampleBrowser
            sort={sort}
            onSortChange={onSortChange}
            columns={columns}
            samples={data.deliverySamples}
            token={token}
            onSessionExpired={onSessionExpired}
          />
        ) : (
          pending(<TimingDetailSkeleton columns={columns} />)
        )}
      </Tabs.Panel>
    </Tabs>
  );
}

function Users({ users }: { users: AdminUser[] }) {
  const { locale, t } = useI18n();
  const [query, setQuery] = useState('');
  const visible = useMemo(
    () => users.filter((user) => user.email.toLowerCase().includes(query.toLowerCase())),
    [query, users],
  );
  const number = (value: number) => value.toLocaleString(locale);
  return (
    <section className="admin-section">
      <div className="admin-section-title">
        <Typography.Heading className="admin-section-heading" level={2}>
          {t('users.count', { count: number(visible.length) })}
        </Typography.Heading>
        <SearchField
          aria-label={t('users.search')}
          className="admin-search"
          onChange={setQuery}
          value={query}
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder={t('users.search')} />
          </SearchField.Group>
        </SearchField>
      </div>
      <Table className="admin-table">
        <Table.ScrollContainer>
          <Table.Content aria-label={t('title.users')}>
            <Table.Header>
              <Table.Column isRowHeader>{t('users.user')}</Table.Column>
              <Table.Column>{t('users.weekly')}</Table.Column>
              <Table.Column>{t('users.total')}</Table.Column>
              <Table.Column>{t('users.quota')}</Table.Column>
              <Table.Column>{t('users.source')}</Table.Column>
              <Table.Column>{t('users.last_active')}</Table.Column>
            </Table.Header>
            <Table.Body>
              {visible.map((user) => (
                <Table.Row id={user.id} key={user.id}>
                  <Table.Cell>
                    <Typography type="body-sm" weight="medium">
                      {user.email}
                    </Typography>
                  </Table.Cell>
                  <Table.Cell>
                    <CellLines
                      primary={`${number(user.wordsUsedThisPeriod)} ${t('common.words')}`}
                      secondary={`${number(user.runsThisPeriod)} ${t('common.runs')}`}
                    />
                    <UsageMeter used={user.wordsUsedThisPeriod} limit={user.wordsLimitPerPeriod} />
                  </Table.Cell>
                  <Table.Cell>
                    <CellLines
                      primary={`${number(user.totalWords)} ${t('common.words')}`}
                      secondary={`${number(user.totalRuns)} ${t('common.runs')}`}
                    />
                  </Table.Cell>
                  <Table.Cell>
                    {user.wordsLimitPerPeriod === null
                      ? t('common.unlimited')
                      : number(user.wordsLimitPerPeriod)}
                  </Table.Cell>
                  <Table.Cell>
                    <StatusChip color={ENTITLEMENT_CHIP_COLORS[user.entitlementSource]}>
                      {t(ENTITLEMENT_SOURCE_LABELS[user.entitlementSource])}
                    </StatusChip>
                  </Table.Cell>
                  <Table.Cell>{formatTime(user.lastActiveAt, locale)}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
    </section>
  );
}

/** Primary and secondary rows in table cells: the primary row text, with the secondary row in muted font. */
function CellLines({
  primary,
  secondary,
}: {
  primary: React.ReactNode;
  secondary: React.ReactNode;
}): React.JSX.Element {
  return (
    <>
      <Typography type="body-sm">{primary}</Typography>
      <Typography color="muted" type="body-xs">
        {secondary}
      </Typography>
    </>
  );
}

export function Audit({ logs }: { logs: AdminAuditLog[] }) {
  const { locale, t } = useI18n();
  const actionLabel = (action: AdminAuditLog['action']) => t(AUDIT_ACTION_LABELS[action]);
  return (
    <Card<'section'> className="admin-audit rounded-2xl" render={(props) => <section {...props} />}>
      {logs.length ? (
        logs.map((log, index) => (
          <Fragment key={log.id}>
            {index > 0 ? <Separator /> : null}
            <article className="admin-audit-entry">
              <div className="admin-audit-target">
                <Typography type="body-sm" weight="medium">
                  {log.targetEmail ?? t(AUDIT_TARGET_FALLBACKS[log.action])}
                </Typography>
                <StatusChip color="default">{actionLabel(log.action)}</StatusChip>
              </div>
              {/* The reason for playing the recording is a fixed sentence written on the server side, which is synonymous with the action tag and does not change with the interface language, so it is not displayed repeatedly. */}
              {log.action === 'feedback_audio_accessed' ? null : (
                <Typography type="body-sm">{log.reason}</Typography>
              )}
              {/* The snapshot of the feedback audit only includes "which item, was there a recording at that time", without any text. */}
              {log.before && 'feedbackId' in log.before ? (
                <Typography color="muted" type="body-xs">
                  {t('audit.feedback_snapshot', {
                    id: log.before.feedbackId,
                    audio: t(FEEDBACK_AUDIO_STATE_LABELS[log.before.audioState]),
                  })}
                </Typography>
              ) : null}
              <Typography color="muted" type="body-xs">
                {log.actorEmail} · {formatTime(log.createdAt, locale)}
              </Typography>
            </article>
          </Fragment>
        ))
      ) : (
        <EmptyState>{t('audit.empty')}</EmptyState>
      )}
    </Card>
  );
}

function Speech({
  data,
  token,
  onChanged,
}: {
  data: GetAdminSpeechProvidersResponse | null;
  token: string;
  onChanged(next: GetAdminSpeechProvidersResponse): void;
}) {
  const { t } = useI18n();
  const [pending, setPending] = useState<AdminSpeechProvider | null>(null);
  if (!data) return <ErrorAlert role="alert">{t('error.load')}</ErrorAlert>;
  return (
    <>
      <section className="admin-section">
        <div className="admin-section-title">
          <Typography.Heading className="admin-section-heading" level={2}>
            {t('speech.revision', { revision: data.revision })}
          </Typography.Heading>
        </div>
        <Table className="admin-table">
          <Table.ScrollContainer>
            <Table.Content aria-label={t('title.speech')}>
              <Table.Header>
                <Table.Column isRowHeader>{t('speech.provider')}</Table.Column>
                <Table.Column>{t('speech.model')}</Table.Column>
                <Table.Column>{t('speech.region')}</Table.Column>
                <Table.Column>{t('speech.privacy')}</Table.Column>
                <Table.Column>{t('speech.runtimes')}</Table.Column>
                <Table.Column>{''}</Table.Column>
                <Table.Column className="admin-table-action">{''}</Table.Column>
              </Table.Header>
              <Table.Body>
                {data.providers.map((provider) => (
                  <Table.Row id={provider.id} key={provider.id}>
                    <Table.Cell>
                      <Typography type="body-sm" weight="medium">
                        {provider.displayName}
                      </Typography>
                      <Typography color="muted" type="body-xs">
                        {provider.id} ·{' '}
                        {provider.autoEligible
                          ? t('speech.auto_eligible')
                          : t('speech.manual_only')}
                      </Typography>
                    </Table.Cell>
                    <Table.Cell>
                      <Typography color="muted" type="body-xs">
                        {provider.model}
                      </Typography>
                    </Table.Cell>
                    <Table.Cell>{provider.processingRegion}</Table.Cell>
                    {/* Link: HeroUI Link. Default: link color (foreground color), underline only when hovered. */}
                    <Table.Cell>
                      <Link href={provider.privacyPolicyUrl} rel="noreferrer" target="_blank">
                        {t('speech.privacy')}
                      </Link>
                    </Table.Cell>
                    <Table.Cell>
                      <CellLines
                        primary={
                          provider.requiredCapabilities.length > 0
                            ? provider.requiredCapabilities.join(', ')
                            : t('speech.capabilities_none')
                        }
                        secondary={t('speech.selected_accounts', {
                          count: provider.selectedAccounts,
                        })}
                      />
                    </Table.Cell>
                    <Table.Cell>
                      <StatusChip
                        color={
                          PROVIDER_STATUS_CHIP_COLORS[provider.enabled ? 'enabled' : 'disabled']
                        }
                      >
                        {provider.enabled ? t('speech.enabled') : t('speech.disabled')}
                      </StatusChip>
                    </Table.Cell>
                    {/* Inline entry based on Pro order table: View and edit classes are set to tertiary, destructive entries (disabled) are set to danger-soft. */}
                    <Table.Cell className="admin-table-action">
                      <Button
                        onPress={() => setPending(provider)}
                        size="sm"
                        variant={provider.enabled ? 'danger-soft' : 'tertiary'}
                      >
                        {provider.enabled ? t('speech.disable') : t('speech.enable')}
                      </Button>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      </section>
      {pending ? (
        <SpeechDialog
          expectedRevision={data.revision}
          enabledProviderIds={data.providers
            .filter((provider) => provider.enabled)
            .map((provider) => provider.id)}
          provider={pending}
          token={token}
          onClose={() => setPending(null)}
          onRefreshed={onChanged}
          onSaved={(next) => {
            setPending(null);
            onChanged(next);
          }}
        />
      ) : null}
    </>
  );
}

function SpeechDialog({
  expectedRevision,
  enabledProviderIds,
  provider,
  token,
  onClose,
  onRefreshed,
  onSaved,
}: {
  expectedRevision: number;
  enabledProviderIds: readonly string[];
  provider: AdminSpeechProvider;
  token: string;
  onClose(): void;
  /** Concurrency conflict after rereading directory: Parent update revision and start-stop collection, dialog boxes remain in place allowing retries. */
  onRefreshed(next: GetAdminSpeechProvidersResponse): void;
  onSaved(next: GetAdminSpeechProvidersResponse): void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const enabling = !provider.enabled;
  const confirmText = enabling
    ? t('speech.confirm_enable', { name: provider.displayName })
    : t('speech.confirm_disable', {
        name: provider.displayName,
        count: provider.selectedAccounts,
        minutes: Math.ceil(provider.maxCredentialTtlSeconds / 60),
      });
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      // Strategy is the only verifiable fact: derive the target set from the current directory and replace the entire set.
      await adminApi.replaceSpeechPolicy(token, {
        enabledProviderIds: enabling
          ? [...enabledProviderIds, provider.id]
          : enabledProviderIds.filter((id) => id !== provider.id),
        reason,
        expectedRevision,
      });
      // Writing the response is just a snapshot of the strategy; re-reading the directory view (including selectedAccounts) once.
      onSaved(await adminApi.speechProviders(token));
    } catch (value) {
      setError(value instanceof ApiError ? apiErrorText(t, value) : t('error.save'));
      // `reread_then_retry`: The expectedRevision has expired. The directory will be re-pulled automatically to refresh the revision. Retrying is allowed only after the start/stop collection is completed.
      // If the re-lifting itself fails, the old snapshot will be retained, and the error message has prompted operations to manually refresh.
      if (actionOf(value) === 'reread_then_retry') {
        await adminApi
          .speechProviders(token)
          .then(onRefreshed)
          .catch(() => undefined);
      }
      setBusy(false);
    }
  };
  // Disabling is a destructive action: the wording, danger status icon, and button, along with the two-step process of "open dialog box → fill in reasons → confirm", collectively convey the intention to terminate.
  return (
    <AdminDialog
      action={
        <PendingButton
          isDisabled={reason.trim().length < 3}
          isPending={busy}
          onPress={() => void save()}
          variant={enabling ? 'primary' : 'danger'}
        >
          {enabling ? t('speech.enable') : t('speech.disable')}
        </PendingButton>
      }
      description={confirmText}
      heading={provider.displayName}
      onClose={onClose}
      status={enabling ? 'accent' : 'danger'}
    >
      <ReasonField
        hint={reason.trim().length < 3}
        onChange={setReason}
        placeholder={t('speech.reason_placeholder')}
        value={reason}
      />
      {error ? <ErrorAlert role="alert">{error}</ErrorAlert> : null}
    </AdminDialog>
  );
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
