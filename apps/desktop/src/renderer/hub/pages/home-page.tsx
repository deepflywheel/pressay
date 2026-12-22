import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { Alert, Button, Spinner } from '@heroui/react';
import {
  GlobeIcon,
  CirclePlayIcon,
  ShieldCheckIcon,
  LocalHistoryIcon,
  DisplayPulseIcon,
  ArrowRightIcon,
  SparkleIcon,
  MicIcon,
  PencilIcon,
} from '../../shared/icons.js';
import {
  formatInsightCount,
  insightDurationParts,
  summarizeInsights,
  type InsightsSummary,
} from '@pressay/insights';

import { type PermissionState } from '../../../shared/desktop-status.js';

import type { AuthState, DesktopSettingsView } from '../../../shared/ipc-contract.js';
import { defaultSettingsView } from '../../shared/settings-view.js';
import { formatShortcutLabel } from '../../../shared/shortcut-label.js';
import { bridge, useBridgeState } from '../../shared/bridge.js';
import { HUB_PAGE_CLASS } from './page-layout.js';
import { ShortcutKeys } from '../../shared/shortcut-keys.js';
import { useDesktopLocalization } from '../../shared/i18n.js';
import { ShortcutRecorder } from '../../shared/shortcut-recorder.js';
import { Modal, ModalBody, ModalFooter } from '../../shared/modal.js';
import './home-page.css';

export function HomePage({ onOpenPrivacy }: { onOpenPrivacy?: () => void }): ReactNode {
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);
  const { locale, t } = useDesktopLocalization();
  const [recorderOpen, setRecorderOpen] = useState(false);
  const [shortcutField, setShortcutField] = useState<
    'voiceShortcut' | 'translationShortcut' | 'commandShortcut'
  >('voiceShortcut');
  const platform = bridge().app.getPlatform();
  const { device } = useBridgeState<DesktopSettingsView>(
    (api) => api.settings.get(),
    (api, listener) => api.settings.onChanged(listener),
    defaultSettingsView(platform),
  );
  const permissions = useBridgeState<PermissionState | null>(
    (api) => api.permissions.get(),
    (api, listener) => api.permissions.onChanged(listener),
    null,
  );
  const auth = useBridgeState<AuthState>(
    (api) => api.auth.getState(),
    (api, listener) => api.auth.onStateChanged(listener),
    { user: null, preferences: null, signedIn: false, quota: null, stats: null, entitlement: null },
  );

  const summary = useMemo(
    () => (online && auth.signedIn && auth.stats ? summarizeInsights(auth.stats) : null),
    [online, auth.signedIn, auth.stats],
  );

  const needsPermission = permissions && !permissionsReady(permissions);
  const [before, after] = t('home.tagline', { shortcut: '{shortcut}' }).split('{shortcut}');

  return (
    <div className="home-page">
      <div aria-hidden className="home-panorama pressay-ridge" />
      <div className={HUB_PAGE_CLASS}>
        <div className="home-copy">
          <div data-drag className="flex items-center justify-between gap-3">
            <LocalDate />
            <Button
              data-no-drag
              size="sm"
              variant="ghost"
              className="-mr-2.5 gap-1.5 text-[13px]"
              onPress={() => setPrivacyOpen(true)}
            >
              <ShieldCheckIcon size={15} />
              {t('home.privacy')}
            </Button>
          </div>
          <header data-testid="home-intro" data-drag>
            <h1 className="home-title text-balance text-foreground">
              {t(
                needsPermission
                  ? 'home.permission'
                  : !online
                    ? 'home.offline'
                    : auth.stats?.totalRuns === 0
                      ? 'home.first'
                      : 'home.title',
              )}
            </h1>
          </header>
          {needsPermission ? (
            <PermissionNotice permissions={permissions} />
          ) : !online ? (
            <p>{t('alert.offline_body')}</p>
          ) : (
            <p className="text-[15px] leading-8 text-pretty">
              {before}
              <span className="mx-1.5">
                <ShortcutKeys binding={device.voiceShortcut} />
              </span>
              {after}
            </p>
          )}
        </div>

        <section data-testid="home-insights" aria-label={t('home.insights')}>
          <div data-testid="home-insight-grid" className="home-values">
            <WordsCard summary={summary} />
            <TimeCard minutes={summary?.savedMinutes ?? null} label={t('home.time_saved')} />
            <SpeedCard summary={summary} />
            <TimeCard
              minutes={summary?.dictationMinutes ?? null}
              label={t('home.total_dictation_time')}
            />
          </div>
        </section>

        <section data-testid="home-mode-guide" className="home-modes">
          <header className="mb-2.5 flex items-center justify-between">
            <h2 className="text-lg font-semibold">{t('home.mode_title')}</h2>
            <Button
              size="sm"
              variant="ghost"
              className="-mr-2.5 gap-1.5 text-[13px]"
              onPress={() => void bridge().windows.openOnboarding()}
            >
              <CirclePlayIcon size={16} />
              {t('help.setup_guide')}
            </Button>
          </header>
          <div data-testid="home-mode-grid">
            {(['dictation', 'translation', 'command'] as const).map((mode) => {
              const Icon =
                mode === 'dictation' ? MicIcon : mode === 'translation' ? GlobeIcon : SparkleIcon;
              const field =
                mode === 'dictation'
                  ? 'voiceShortcut'
                  : mode === 'translation'
                    ? 'translationShortcut'
                    : 'commandShortcut';
              const binding = device[field];
              const shortcut = binding
                ? formatShortcutLabel(locale, binding, bridge().app.getPlatform())
                : t('modes.disabled');
              return (
                <div key={mode} data-testid={`home-mode-${mode}`} className="home-mode">
                  <section>
                    <h3 className="flex items-center gap-3 text-[15px] font-medium">
                      <Icon size={19} className="shrink-0" />
                      {t(`modes.${mode}`)}
                    </h3>
                    <p className="text-sm text-muted">{t(`modes.${mode}_description`)}</p>
                  </section>
                  <Button
                    data-testid={mode === 'dictation' ? 'home-shortcut-edit' : undefined}
                    size="sm"
                    variant="ghost"
                    className="h-auto min-h-9 max-w-[45%] gap-3 px-2 py-1.5"
                    aria-label={`${t(`modes.${mode}`)} · ${t('home.shortcut', { shortcut })}`}
                    onPress={() => {
                      setShortcutField(field);
                      setRecorderOpen(true);
                    }}
                  >
                    <span className="min-w-0">
                      {binding ? <ShortcutKeys binding={binding} /> : shortcut}
                    </span>
                    <PencilIcon size={14} className="size-3.5! shrink-0 text-muted" />
                  </Button>
                </div>
              );
            })}
          </div>
        </section>

        <Modal
          open={privacyOpen}
          title={t('home.privacy')}
          size="lg"
          onClose={() => setPrivacyOpen(false)}
          testId="home-privacy"
        >
          <ModalBody className="flex flex-col gap-4 text-sm leading-relaxed">
            <p>{t('onboarding.privacy_retention_body')}</p>
            <div className="flex items-center gap-3 rounded-2xl bg-background px-5 py-4 text-center text-xs">
              <span className="flex max-w-[32%] flex-col items-center gap-1.5">
                <LocalHistoryIcon size={24} />
                {t('home.device')}
              </span>
              <span className="h-px flex-1 bg-separator" />
              <MicIcon size={18} />
              <span className="h-px flex-1 bg-separator" />
              <span className="flex max-w-[32%] flex-col items-center gap-1.5">
                <DisplayPulseIcon size={24} />
                {t('home.provider')}
              </span>
            </div>
            <p className="text-muted">{t('home.text_privacy')}</p>
            <p className="text-muted">{t('settings.privacy.learning_body')}</p>
            <p className="text-muted">{t('settings.privacy.learning_providers')}</p>
            <p className="text-muted">{t('home.local_privacy')}</p>
          </ModalBody>
          {onOpenPrivacy ? (
            <ModalFooter>
              <Button
                variant="tertiary"
                onPress={() => {
                  setPrivacyOpen(false);
                  onOpenPrivacy();
                }}
              >
                {t('home.privacy_settings')}
                <ArrowRightIcon size={15} />
              </Button>
            </ModalFooter>
          ) : null}
        </Modal>
        <ShortcutRecorder
          open={recorderOpen}
          field={shortcutField}
          onClose={() => setRecorderOpen(false)}
          onCapture={async (binding) => {
            await bridge().settings.update({ device: { [shortcutField]: binding } });
          }}
        />
      </div>
    </div>
  );
}

function LocalDate(): ReactNode {
  const { locale } = useDesktopLocalization();
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setDate(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="text-[13px] text-muted">
      {date.toLocaleDateString(locale, { month: 'long', day: 'numeric', weekday: 'long' })}
    </span>
  );
}

function InsightCard({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <section>
      {children}
      <div className="mt-1.5 text-[13px] text-muted">{label}</div>
    </section>
  );
}

function BigNumber({ value, unit }: { value: string | null; unit: string }): ReactNode {
  return (
    <>
      <span className="home-number tabular-nums">{value ?? '—'}</span>
      {value !== null && <span className="text-[13px] text-muted">{unit}</span>}
    </>
  );
}

function SpeedCard({ summary }: { summary: InsightsSummary | null }): ReactNode {
  const { locale, t } = useDesktopLocalization();
  return (
    <InsightCard label={t('home.average_speed')}>
      <div className="flex items-baseline gap-1.5 whitespace-nowrap">
        <BigNumber
          value={
            summary && summary.wordsPerMinute > 0
              ? summary.wordsPerMinute.toLocaleString(locale, { maximumFractionDigits: 0 })
              : null
          }
          unit={t('home.wpm')}
        />
      </div>
    </InsightCard>
  );
}

function TimeCard({ minutes, label }: { minutes: number | null; label: string }): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const parts = minutes !== null ? insightDurationParts(minutes) : null;
  return (
    <InsightCard label={label}>
      <div className="flex items-baseline gap-1.5 whitespace-nowrap">
        {parts ? (
          parts.map((part, index) => (
            <span
              key={part.unit}
              className={`${index > 0 ? 'ml-1 ' : ''}inline-flex items-baseline gap-1.5`}
            >
              <BigNumber
                value={part.value.toLocaleString(locale)}
                unit={t(part.unit === 'hours' ? 'home.unit_hours' : 'home.unit_minutes')}
              />
            </span>
          ))
        ) : (
          <BigNumber value={null} unit={t('home.unit_minutes')} />
        )}
      </div>
    </InsightCard>
  );
}

function WordsCard({ summary }: { summary: InsightsSummary | null }): ReactNode {
  const { locale, t } = useDesktopLocalization();
  return (
    <InsightCard label={t('home.total_words')}>
      <div className="flex items-baseline gap-1.5 whitespace-nowrap">
        <BigNumber
          value={summary ? formatInsightCount(summary.words, locale) : null}
          unit={t('home.words')}
        />
      </div>
    </InsightCard>
  );
}

function permissionsReady(permissions: PermissionState): boolean {
  return (
    permissions.accessibility &&
    permissions.microphone === 'granted' &&
    permissions.keyMonitorRunning
  );
}

function PermissionNotice({ permissions }: { permissions: PermissionState }): ReactNode {
  const { t } = useDesktopLocalization();
  const monitorUnavailable = permissions.accessibility && !permissions.keyMonitorRunning;
  return (
    <Alert status="warning">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>
          {t(
            monitorUnavailable
              ? 'permission.monitor_title'
              : !permissions.accessibility
                ? 'permission.accessibility_required'
                : 'permission.microphone_required',
          )}
        </Alert.Title>
        <Alert.Description>
          {monitorUnavailable
            ? t('permission.monitor_reason')
            : t(
                !permissions.accessibility
                  ? 'permission.accessibility_reason'
                  : 'permission.microphone_reason',
              )}
        </Alert.Description>
        {/* The recovery action in the warning prompt bar is a weighted parallel sm tertiary (HeroUI Alert example; color "Status"). */}
        <div className="mt-3 flex gap-2">
          {!permissions.accessibility ? (
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => void bridge().permissions.requestAccessibility()}
            >
              {t('onboarding.request_accessibility')}
            </Button>
          ) : null}
          {permissions.microphone !== 'granted' ? (
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => void bridge().permissions.requestMicrophone()}
            >
              {t('onboarding.request_microphone')}
            </Button>
          ) : null}
          {monitorUnavailable ? (
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => void bridge().permissions.refreshAccessibility()}
            >
              {t('permission.monitor_retry')}
            </Button>
          ) : null}
        </div>
        {!permissions.accessibility ? <AccessibilityStuckHint /> : null}
      </Alert.Content>
    </Alert>
  );
}

function AccessibilityStuckHint(): ReactNode {
  const { t } = useDesktopLocalization();
  const [repairing, setRepairing] = useState(false);
  return (
    // The submit button comes with a pending circle.
    <Button
      variant="ghost"
      size="sm"
      isPending={repairing}
      onPress={() => {
        setRepairing(true);
        void bridge()
          .permissions.repairAccessibility()
          .finally(() => setRepairing(false));
      }}
      className="mt-2 -ml-3 text-xs text-muted"
    >
      {({ isPending }) => (
        <>
          {isPending ? <Spinner color="current" size="sm" /> : null}
          {t(isPending ? 'permission.repairing' : 'permission.repair_accessibility')}
        </>
      )}
    </Button>
  );
}
