import { useMemo, useState, type ReactNode } from 'react';

import { Alert, Button, Card, Spinner } from '@heroui/react';
import {
  DictionaryIcon,
  HistoryIcon,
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
import './home-page.css';

/** Account earnings and core usage are separated, both sharing the current account and shortcut snapshot. */
export function HomePage(): ReactNode {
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
    () => (auth.signedIn && auth.stats ? summarizeInsights(auth.stats) : null),
    [auth.signedIn, auth.stats],
  );

  return (
    <div className="home-page">
      <div className={HUB_PAGE_CLASS}>
        {/* The homepage slogan uses the display size of 48/56, 600, with the main area width increased to 52/60; the blank space and zoning together express the hierarchy. */}
        <header
          data-testid="home-intro"
          data-drag
          className="flex shrink-0 items-center pt-5 pb-2 [@media(max-height:680px)]:pt-1"
        >
          <h1 className="home-title text-balance break-keep text-foreground">{t('home.title')}</h1>
        </header>

        {permissions && !permissionsReady(permissions) ? (
          <PermissionNotice permissions={permissions} />
        ) : null}

        <section data-testid="home-insights" className="@container flex flex-col gap-3">
          {/* The partition title is set to 20/28, 600, and muted. It is shifted one level to the left in terms of character scale and neutral gray. */}
          <header data-drag>
            <h2 className="text-xl font-semibold tracking-tight text-muted">
              {t('home.insights')}
            </h2>
          </header>

          {/* According to Pro statistics, one line can accommodate four items in the main area (≥704px). The minimum window size requires two lines and two columns. */}
          <div
            data-testid="home-insight-grid"
            className="grid grid-cols-2 gap-3 @min-[704px]:grid-cols-4"
          >
            <WordsCard summary={summary} />
            <TimeCard minutes={summary?.savedMinutes ?? null} label={t('home.time_saved')} />
            <SpeedCard summary={summary} />
            <TimeCard
              minutes={summary?.dictationMinutes ?? null}
              label={t('home.total_dictation_time')}
            />
          </div>
        </section>

        <section
          data-testid="home-mode-guide"
          className="@container flex flex-col gap-3 pt-4 [@media(max-height:680px)]:pt-2"
        >
          <h2 className="text-xl font-semibold tracking-tight text-muted">{t('modes.title')}</h2>
          <div data-testid="home-mode-grid" className="grid grid-cols-3 gap-3">
            {(['dictation', 'translation', 'command'] as const).map((mode) => {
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
                <Card key={mode} className="min-w-0 gap-0 p-0">
                  <div
                    data-testid={`home-mode-${mode}`}
                    className="flex flex-1 flex-col items-start justify-between gap-4 p-4"
                  >
                    <ModeGuide mode={mode} />
                    <div className="mt-auto flex max-w-full shrink-0 items-center gap-2">
                      <Button
                        data-testid={mode === 'dictation' ? 'home-shortcut-edit' : undefined}
                        size="sm"
                        variant="tertiary"
                        className="h-auto min-h-9 max-w-full py-1.5"
                        aria-label={`${t(`modes.${mode}`)} · ${t('home.shortcut', { shortcut })}`}
                        onPress={() => {
                          setShortcutField(field);
                          setRecorderOpen(true);
                        }}
                      >
                        <span className="min-w-0">
                          {binding ? <ShortcutKeys binding={binding} variant="light" /> : shortcut}
                        </span>
                        <PencilIcon size={14} className="size-3.5! shrink-0 text-muted" />
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        </section>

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

/**
 * Metric Card: Uniformly using the same default rounded corners, borders, and projections as the Voice Mode Card with HeroUI.
 * Value on top, label below.
 */
function InsightCard({ label, children }: { label: string; children: ReactNode }): ReactNode {
  const { t } = useDesktopLocalization();
  const Icon =
    label === t('home.time_saved')
      ? HistoryIcon
      : label === t('home.total_dictation_time')
        ? MicIcon
        : label === t('home.total_words')
          ? DictionaryIcon
          : SparkleIcon;
  return (
    <Card
      className="min-w-0 gap-2 px-4 py-5 [@media(max-height:680px)]:py-4"
      render={(props) => <section {...props} />}
    >
      {children}
      <Icon size={20} className="text-accent mb-2 order-first" />
      <div className="text-sm text-muted">{label}</div>
    </Card>
  );
}

function BigNumber({ value, unit }: { value: string; unit: string }): ReactNode {
  return (
    <>
      <span className="text-3xl leading-9 font-semibold tracking-tight text-foreground tabular-nums">
        {value}
      </span>
      <span className="text-xs font-medium text-foreground">{unit}</span>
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
              : '—'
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
          <BigNumber value="—" unit={t('home.unit_minutes')} />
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
          value={summary ? formatInsightCount(summary.words, locale) : '—'}
          unit={t('home.words')}
        />
      </div>
    </InsightCard>
  );
}

/**
 * The homepage only prompts for three uses; the complete case is carried by the guide.
 * Name and description follow the style of HeroUI card titles and descriptions: 14/500, with the foreground color on top and 14px `muted` below, belonging to the 20/600 section title.
 */
function ModeGuide({ mode }: { mode: 'dictation' | 'translation' | 'command' }): ReactNode {
  const { t } = useDesktopLocalization();
  return (
    <section className="min-w-0">
      <h3 className="text-sm font-medium text-foreground">{t(`modes.${mode}`)}</h3>
      <p className="mt-1 whitespace-pre-line text-sm text-muted">
        {t(`modes.${mode}_description`)}
      </p>
    </section>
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
