import React, { useEffect, useState } from 'react';
import { Button, Card, Skeleton, Tabs, Typography } from '@heroui/react';
import type { AdminTimingQuery, AdminUser, GetAdminOverviewResponse } from '@pressay/contracts';
import { useI18n } from './i18n.js';
import { adminApi, ApiError } from './api.js';
import { ErrorAlert, LoadingSkeleton, ToolDropdown } from './ui.js';
import { TimingDetailSkeleton } from './timing-details.js';
import {
  DEFAULT_TIMING_COLUMNS,
  type TimingColumn,
  defaultTimingSort,
  type TimingSortDescriptor,
} from './timing-columns.js';
import { TimingTableControls } from './timing-table-controls.js';
import { TimingSampleBrowser } from './timing-sample-browser.js';
import { Icon } from '@iconify/react';
import calendar from '@iconify-icons/gravity-ui/calendar';
import { TimingSummary, type TimingOutcome } from './timing-summary.js';
import './timing.css';

export function TimingPage({
  token,
  refreshKey,
  onSessionExpired,
  users = [],
  initialOutcome = 'all',
}: {
  token: string;
  refreshKey: number;
  onSessionExpired?: () => void;
  initialOutcome?: AdminTimingQuery['timingOutcome'];
  users?: readonly Pick<AdminUser, 'id' | 'email'>[];
}) {
  const { t } = useI18n();
  const [days, setDays] = useState(1);
  const [version, setVersion] = useState<string | null>(null);
  const [platform, setPlatform] = useState<NonNullable<AdminTimingQuery['timingPlatform']>>('all');
  const [userId, setUserId] = useState('all');
  const [productMode, setProductMode] =
    useState<NonNullable<AdminTimingQuery['timingMode']>>('dictation');
  const [outcome, setOutcome] =
    useState<NonNullable<AdminTimingQuery['timingOutcome']>>(initialOutcome);
  const [sort, setSort] = useState<TimingSortDescriptor>({
    column: 'startedAt',
    direction: 'descending',
  });
  const [columns, setColumns] = useState<TimingColumn[]>(DEFAULT_TIMING_COLUMNS);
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
        if (reason instanceof ApiError && reason.action === 'reauth') onSessionExpired?.();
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
  const changed =
    productMode !== 'dictation' ||
    days !== 1 ||
    version !== null ||
    userId !== 'all' ||
    platform !== 'all' ||
    outcome !== 'all';
  const reset = () => {
    setData(null);
    if (productMode !== 'dictation') {
      setAvailableVersions([]);
      setAvailableUserIds([]);
      setFiltersLoaded(false);
    }
    setProductMode('dictation');
    setDays(1);
    setVersion(null);
    setUserId('all');
    setPlatform('all');
    setOutcome('all');
    if (!changed) setRetryKey((key) => key + 1);
  };
  const filters = (
    <section className="lat-filters" aria-label={t('title.timing')}>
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
        icon={<Icon icon={calendar} aria-hidden="true" width={15} />}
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
          { id: 'harmony', label: 'HarmonyOS' },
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
      {changed && (
        <Button size="sm" variant="ghost" onPress={reset}>
          {t('timing.reset')}
        </Button>
      )}
    </section>
  );
  return (
    <Timing
      activeTab={activeTab}
      onReset={reset}
      onInspect={(value) => {
        if (outcome !== value) {
          setData(null);
          setOutcome(value);
        }
        setActiveTab('details');
      }}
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
              setSort(defaultTimingSort(value));
            }
          }}
        />
      }
    />
  );
}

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
  onInspect,
  onReset,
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
  columns?: readonly TimingColumn[];
  onInspect?(outcome: TimingOutcome): void;
  onReset?(): void;
  sort?: TimingSortDescriptor;
  onSortChange?(sort: TimingSortDescriptor): void;
  /** Prompt for data retrieval failure; when it occurs, the panel shows no skeleton. */
  error?: React.ReactNode;
}) {
  const { locale, t } = useI18n();
  const [localTab, setLocalTab] = useState<'overview' | 'details'>('overview');
  const currentTab = activeTab ?? localTab;
  const changeTab = onTabChange ?? setLocalTab;
  const pending = (shape: React.ReactNode) =>
    error ?? <LoadingSkeleton label={t('timing.filter_loading')}>{shape}</LoadingSkeleton>;
  return (
    // HeroUI Tabs (react-aria) comes with arrow keys, Home, and End for switching focus; unselected panels are not mounted, so detailed requests are not sent in advance.
    <Tabs
      className="lat-root"
      onSelectionChange={(key) => changeTab(key === 'details' ? 'details' : 'overview')}
      selectedKey={currentTab}
    >
      <div className="admin-toolbar between">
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
      <Tabs.Panel className="admin-tab-panel" id="overview">
        {data ? (
          data.stopKeyToDeliveryMs.sampleCount === 0 &&
          data.stopKeyToFailedMs.sampleCount === 0 &&
          data.dictationCancelledSampleCount === 0 &&
          data.dictationEmptySampleCount === 0 ? (
            <TimingEmpty onReset={onReset} />
          ) : (
            <TimingSummary data={data} mode={productMode} onInspect={onInspect} />
          )
        ) : (
          pending(
            <div className="stack">
              <Skeleton className="lat-skeleton" />
              <Skeleton className="lat-skeleton" />
            </div>,
          )
        )}
      </Tabs.Panel>
      <Tabs.Panel className="admin-tab-panel" id="details">
        {data ? (
          data.deliverySamples.length === 0 ? (
            <TimingEmpty onReset={onReset} />
          ) : (
            <Card className="panel data-view lat-detail">
              <div className="between">
                <div className="row">
                  <Typography.Heading level={2}>{t('timing.samples_title')}</Typography.Heading>
                  <span className="muted">
                    {data.deliverySamples.length.toLocaleString(locale)} · ms
                  </span>
                </div>
                {tableToolbar}
              </div>
              <TimingSampleBrowser
                sort={sort}
                onSortChange={onSortChange}
                columns={columns}
                samples={data.deliverySamples}
                token={token}
                onSessionExpired={onSessionExpired}
              />
            </Card>
          )
        ) : (
          pending(<TimingDetailSkeleton columns={columns} />)
        )}
      </Tabs.Panel>
    </Tabs>
  );
}

function TimingEmpty({ onReset }: { onReset?(): void }) {
  const { t } = useI18n();
  return (
    <Card className="panel lat-empty">
      <Typography.Heading level={2}>{t('timing.empty')}</Typography.Heading>
      <Typography type="body-sm" color="muted">
        {t('groups.adjust')}
      </Typography>
      {onReset && (
        <Button variant="secondary" onPress={onReset}>
          {t('timing.reset_filters')}
        </Button>
      )}
    </Card>
  );
}
