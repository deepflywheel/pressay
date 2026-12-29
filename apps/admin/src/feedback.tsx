import { DiagnosticPanel } from './run-diagnostics.js';
import { Icon } from '@iconify/react';
import chevron from '@iconify-icons/gravity-ui/chevron-down';
import next from '@iconify-icons/gravity-ui/chevron-right';
import playIcon from '@iconify-icons/gravity-ui/play';
import removeIcon from '@iconify-icons/gravity-ui/trash-bin';
import check from '@iconify-icons/gravity-ui/check';
import reopen from '@iconify-icons/gravity-ui/arrow-rotate-left';
import clock from '@iconify-icons/gravity-ui/clock';
import filter from '@iconify-icons/gravity-ui/funnel';
import desktop from '@iconify-icons/gravity-ui/display';
import phone from '@iconify-icons/gravity-ui/smartphone';
import record from '@iconify-icons/gravity-ui/file-text';
import contextIcon from '@iconify-icons/gravity-ui/layout-side-content';
import handlingIcon from '@iconify-icons/gravity-ui/list-check';
import microphone from '@iconify-icons/gravity-ui/microphone';
import volume from '@iconify-icons/gravity-ui/volume';
import './feedback.css';
import {
  Accordion,
  Button,
  Card,
  Drawer,
  EmptyState,
  Skeleton,
  Table,
  Tabs,
  Typography,
} from '@heroui/react';
import type {
  AdminFeedback,
  AdminFeedbackQuery,
  AdminFeedbackSummary,
  FeedbackAudioState,
  FeedbackContext,
  FeedbackStatus,
} from '@pressay/contracts';
import React, { useEffect, useRef, useState } from 'react';

import { adminApi, ApiError } from './api.js';
import { useI18n, type MessageKey } from './i18n.js';
import {
  AdminDialog,
  ErrorAlert,
  LoadingSkeleton,
  PendingButton,
  ReasonField,
  StatusChip,
  TableSkeleton,
  ToolDropdown,
} from './ui.js';

/**
 * Feedback Page.
 *
 * Feedback is the only user text and recording visible to the Admin. Here are three rules of conduct:
 * The user text is rendered as React text nodes (not HTML), with line breaks retained and marked with `translate="no"` to prevent the browser from translating and rewriting the original text.
 * The audio playback address is requested from the server only when the operation point performs "playback audio" (audit should be specified for each issuance). It remains only in the component state and is not stored or logged in any system.
 * Write operation failed, visible error is displayed locally and the entry is retained, never optimistic to proceed.
 */

type StatusFilter = AdminFeedbackQuery['status'];
type Platform = NonNullable<AdminFeedbackQuery['platform']>;
type PlatformFilter = 'all' | Platform;

const PLATFORM_LABELS = {
  macos: 'macOS',
  windows: 'Windows',
  ios: 'iOS',
  android: 'Android',
  web: 'Web',
} as const satisfies Record<Platform, string>;

/** Filter to include only four client platforms; Web does not have oral history and does not generate feedback. */
const PLATFORM_OPTIONS = [
  'macos',
  'windows',
  'ios',
  'android',
] as const satisfies readonly Platform[];

const STATUS_FILTER_LABELS = {
  open: 'feedback.status_open',
  resolved: 'feedback.status_resolved',
  all: 'feedback.status_all',
} as const satisfies Record<StatusFilter, MessageKey>;

const STATUS_LABELS = {
  open: 'feedback.status_open',
  resolved: 'feedback.status_resolved',
} as const satisfies Record<FeedbackStatus, MessageKey>;

/** Unprocessed states require operational attention, denoted as warning soft; processed states are denoted as success soft. */
const STATUS_CHIP_COLORS = {
  open: 'warning',
  resolved: 'success',
} as const satisfies Record<FeedbackStatus, 'warning' | 'success'>;

const MODE_LABELS = {
  dictation: 'mode.dictation',
  translation: 'mode.translation',
  command: 'mode.command',
} as const satisfies Record<NonNullable<AdminFeedbackSummary['mode']>, MessageKey>;

const ENTRY_STATUS_LABELS = {
  inserted: 'feedback.entry_inserted',
  copied: 'feedback.entry_copied',
  closed: 'feedback.entry_closed',
  failed: 'feedback.entry_failed',
} as const satisfies Record<NonNullable<AdminFeedbackSummary['entryStatus']>, MessageKey>;

/** Recording status description; shared when the audit page displays feedback snapshot. */
export const FEEDBACK_AUDIO_STATE_LABELS = {
  none: 'feedback.audio_none',
  pending: 'feedback.audio_pending',
  attached: 'feedback.audio_attached',
} as const satisfies Record<FeedbackAudioState, MessageKey>;

const DASH = '—';
const dateTime = (value: string | null) =>
  value ? new Date(value).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : DASH;

interface FeedbackList {
  readonly items: readonly AdminFeedbackSummary[];
  readonly nextBefore: string | null;
}

const errorKey = (reason: unknown, fallback: MessageKey): MessageKey =>
  reason instanceof ApiError ? reason.messageKey : fallback;
const needsReauth = (reason: unknown): boolean =>
  reason instanceof ApiError && reason.action === 'reauth';

export function FeedbackPage({
  token,
  refreshKey,
  openCount,
  onOpenCount,
  onSessionExpired,
}: {
  token: string;
  /** Top bar "Refresh" increases it: Go back to the first page to retrieve data again and close the details. */
  refreshKey: number;
  /** Unprocessed items (not affected by filtering); null indicates not obtained yet. */
  openCount: number | null;
  /** Return the increase or decrease of openCount in the list response to the sidebar after the write operation. */
  onOpenCount: React.Dispatch<React.SetStateAction<number | null>>;
  onSessionExpired?: () => void;
}): React.JSX.Element {
  const { locale, t } = useI18n();
  const [status, setStatus] = useState<StatusFilter>('open');
  const [platform, setPlatform] = useState<PlatformFilter>('all');
  const [retryKey, setRetryKey] = useState(0);
  const [list, setList] = useState<FeedbackList | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [more, setMore] = useState<{ busy: boolean; error: MessageKey | null }>({
    busy: false,
    error: null,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Filtering, refreshing, and uninstalling are all replacements; the late response to "load more" is discarded and not reinserted into a list of new conditions.
  const generation = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    generation.current += 1;
    setList(null);
    setError(null);
    setMore({ busy: false, error: null });
    setSelectedId(null);
    void adminApi
      .feedbackList(
        token,
        { status, ...(platform === 'all' ? {} : { platform }) },
        controller.signal,
      )
      .then((next) => {
        if (controller.signal.aborted) return;
        setList({ items: next.items, nextBefore: next.nextBefore });
        onOpenCount(next.openCount);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        if (needsReauth(reason)) onSessionExpired?.();
        else setError(errorKey(reason, 'feedback.load_error'));
      });
    return () => {
      controller.abort();
      generation.current += 1;
    };
  }, [token, status, platform, refreshKey, retryKey, onOpenCount, onSessionExpired]);

  const loadMore = async () => {
    if (!list?.nextBefore || more.busy) return;
    const current = generation.current;
    setMore({ busy: true, error: null });
    try {
      const next = await adminApi.feedbackList(token, {
        status,
        ...(platform === 'all' ? {} : { platform }),
        before: list.nextBefore,
      });
      if (generation.current !== current) return;
      // No duplicate will be generated even if new feedback is submitted between two requests: the cursor will move back to earlier submission times, and here it will be re-duplicated by id for final confirmation.
      setList(
        (previous) =>
          previous && {
            items: [
              ...previous.items,
              ...next.items.filter((item) => !previous.items.some((known) => known.id === item.id)),
            ],
            nextBefore: next.nextBefore,
          },
      );
      onOpenCount(next.openCount);
      setMore({ busy: false, error: null });
    } catch (reason) {
      if (generation.current !== current) return;
      if (needsReauth(reason)) onSessionExpired?.();
      setMore({ busy: false, error: errorKey(reason, 'feedback.load_more_error') });
    }
  };

  const selected = selectedId ? (list?.items.find((item) => item.id === selectedId) ?? null) : null;

  const statusChanged = (id: string, next: FeedbackStatus) => {
    const before = list?.items.find((item) => item.id === id);
    if (!before || before.status === next) return;
    // Rows remain in place, only the status is changed: The default filter "Untreated" does not immediately remove the just marked rows, allowing operations to be "reopened" on the spot.
    setList(
      (previous) =>
        previous && {
          ...previous,
          items: previous.items.map((item) => (item.id === id ? { ...item, status: next } : item)),
        },
    );
    onOpenCount((count) =>
      count === null ? null : Math.max(0, count + (next === 'open' ? 1 : -1)),
    );
  };

  const deleted = (id: string) => {
    const before = list?.items.find((item) => item.id === id);
    setSelectedId(null);
    setList(
      (previous) =>
        previous && { ...previous, items: previous.items.filter((item) => item.id !== id) },
    );
    if (before?.status === 'open')
      onOpenCount((count) => (count === null ? null : Math.max(0, count - 1)));
  };

  return (
    <Card className="panel data-view pfb-inbox">
      <Tabs
        className="pfb-tabs"
        selectedKey={status}
        onSelectionChange={(key) => setStatus(key as StatusFilter)}
      >
        <div className="between">
          <Tabs.ListContainer>
            <Tabs.List aria-label={t('feedback.status')}>
              {(['open', 'resolved', 'all'] as const).map((id) => (
                <Tabs.Tab
                  id={id}
                  key={id}
                  aria-label={
                    id === 'open' && openCount !== null
                      ? t('feedback.open_count', { count: openCount.toLocaleString(locale) })
                      : undefined
                  }
                >
                  {t(STATUS_FILTER_LABELS[id])}
                  {id === 'open' && openCount !== null && (
                    <span className="pfb-count">{openCount.toLocaleString(locale)}</span>
                  )}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
          <ToolDropdown
            label={t('feedback.platform')}
            icon={<Icon icon={filter} aria-hidden="true" width={15} />}
            onChange={(value) => setPlatform(value as PlatformFilter)}
            options={[
              { id: 'all', label: t('timing.all_platforms') },
              ...PLATFORM_OPTIONS.map((id) => ({ id, label: PLATFORM_LABELS[id] })),
            ]}
            value={platform}
          />
        </div>
        <Tabs.Panel id={status} key={status} className="pfb-list">
          {error ? (
            <ErrorAlert
              action={
                <Button onPress={() => setRetryKey((key) => key + 1)} size="sm" variant="danger">
                  {t('timing.retry')}
                </Button>
              }
              role="alert"
            >
              {t(error)}
            </ErrorAlert>
          ) : !list ? (
            <LoadingSkeleton label={t('feedback.loading')}>
              <TableSkeleton columns={7} label={t('feedback.table')} rows={5} />
            </LoadingSkeleton>
          ) : list.items.length === 0 ? (
            <EmptyState>{t('feedback.empty')}</EmptyState>
          ) : (
            <>
              <FeedbackTable items={list.items} onInspect={setSelectedId} />
              {more.error ? (
                <ErrorAlert className="mt-4" role="alert">
                  {t(more.error)}
                </ErrorAlert>
              ) : null}
              <footer className="between pfb-foot">
                <span className="muted">
                  {t('feedback.shown', { count: list.items.length.toLocaleString(locale) })}
                </span>
                {list.nextBefore ? (
                  <PendingButton
                    isPending={more.busy}
                    onPress={() => void loadMore()}
                    size="sm"
                    variant="tertiary"
                  >
                    {t('feedback.load_more')}
                    <Icon icon={chevron} width={14} aria-hidden="true" />
                  </PendingButton>
                ) : null}
              </footer>
            </>
          )}
        </Tabs.Panel>
      </Tabs>
      <Drawer.Backdrop
        isOpen={!!selected}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
      >
        <Drawer.Content placement="right">
          <Drawer.Dialog className="pfb-drawer">
            <Drawer.CloseTrigger aria-label={t('common.close')} />
            <Drawer.Header className="sheetHead">
              <div className="row">
                <Drawer.Heading>{t('feedback.detail_title')}</Drawer.Heading>
                {selected && (
                  <StatusChip color={STATUS_CHIP_COLORS[selected.status]}>
                    {t(STATUS_LABELS[selected.status])}
                  </StatusChip>
                )}
              </div>
              {selected && (
                <div className="pfb-meta">
                  <span translate="no">{selected.email}</span>
                  <span>{dateTime(selected.createdAt)}</span>
                </div>
              )}
            </Drawer.Header>
            {selected ? (
              <FeedbackDetail
                key={selected.id}
                onDeleted={deleted}
                onSessionExpired={onSessionExpired}
                onStatusChanged={statusChanged}
                summary={selected}
                token={token}
              />
            ) : null}
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </Card>
  );
}

function platformAndVersion(
  item: Pick<AdminFeedbackSummary, 'platform' | 'clientVersion'>,
): string {
  return `${PLATFORM_LABELS[item.platform]} ${item.clientVersion}`;
}

function FeedbackTable({
  items,
  onInspect,
}: {
  items: readonly AdminFeedbackSummary[];
  onInspect(id: string): void;
}): React.JSX.Element {
  const { locale, t } = useI18n();
  return (
    <Table variant="secondary" className="pfb-data">
      <Table.ScrollContainer>
        <Table.Content
          aria-label={t('feedback.table')}
          onRowAction={(key) => onInspect(String(key))}
        >
          <Table.Header>
            <Table.Column className="pfb-summary" isRowHeader>
              {t('feedback.subject')}
            </Table.Column>
            <Table.Column className="pfb-extra">{t('feedback.col_time')} · UTC</Table.Column>
            <Table.Column className="pfb-extra">{t('feedback.client')}</Table.Column>
            <Table.Column className="pfb-extra">{t('feedback.outcome')}</Table.Column>
            <Table.Column className="pfb-extra">{t('feedback.col_audio')}</Table.Column>
            <Table.Column>{t('feedback.status')}</Table.Column>
            <Table.Column className="pfb-view" aria-label={t('timing.actions')}>
              {''}
            </Table.Column>
          </Table.Header>
          <Table.Body>
            {items.map((item, index) => {
              const time = dateTime(item.createdAt);
              const mode = item.mode ? t(MODE_LABELS[item.mode]) : DASH;
              const outcome = item.entryStatus ? t(ENTRY_STATUS_LABELS[item.entryStatus]) : DASH;
              const audio =
                item.audioState === 'none' ? (
                  <span className="pfb-note" aria-label={t('feedback.audio_none')}>
                    {DASH}
                  </span>
                ) : item.audioState === 'attached' ? (
                  <span className="pfb-inline pfb-audio-link">
                    <Icon icon={volume} width={16} aria-hidden="true" />
                    {t('feedback.audio_attached')}
                  </span>
                ) : (
                  <span className="pfb-inline pfb-note">
                    <Icon icon={clock} width={14} aria-hidden="true" />
                    {t('feedback.pending')}
                  </span>
                );
              return (
                <Table.Row id={item.id} key={item.id}>
                  <Table.Cell className="pfb-summary">
                    <div translate="no" dir="auto" className="pfb-subject truncate">
                      {item.message}
                    </div>
                    <div translate="no" className="pfb-note">
                      {item.email}
                    </div>
                    <div className="pfb-compact pfb-note">
                      {time.slice(5)} · {platformAndVersion(item)}
                    </div>
                    <div className="pfb-compact pfb-note">
                      {mode} · {outcome}
                    </div>
                  </Table.Cell>
                  <Table.Cell className="pfb-extra">
                    {time.slice(11, 16)}
                    <div className="pfb-note">{time.slice(0, 10)}</div>
                  </Table.Cell>
                  <Table.Cell className="pfb-extra">
                    <div className="pfb-inline">
                      <Icon
                        icon={
                          item.platform === 'ios' || item.platform === 'android' ? phone : desktop
                        }
                        width={16}
                        className="pfb-dim"
                        aria-hidden="true"
                      />
                      <div>
                        {PLATFORM_LABELS[item.platform]}
                        <div className="pfb-note">{item.clientVersion}</div>
                      </div>
                    </div>
                  </Table.Cell>
                  <Table.Cell className="pfb-extra">
                    {mode}
                    <div
                      className={item.entryStatus === 'failed' ? 'pfb-note pfb-failed' : 'pfb-note'}
                    >
                      {outcome}
                    </div>
                  </Table.Cell>
                  <Table.Cell className="pfb-extra">{audio}</Table.Cell>
                  <Table.Cell>
                    <StatusChip color={STATUS_CHIP_COLORS[item.status]}>
                      {t(STATUS_LABELS[item.status])}
                    </StatusChip>
                    <div className="pfb-compact">{audio}</div>
                  </Table.Cell>
                  <Table.Cell className="pfb-view">
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      aria-label={t('feedback.inspect', {
                        position: (index + 1).toLocaleString(locale),
                      })}
                      onPress={() => onInspect(item.id)}
                    >
                      <Icon icon={next} width={16} aria-hidden="true" />
                    </Button>
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
    </Table>
  );
}

/**
 * Details: First, use a list line to placeholder the feedback text, account, platform, and status, which are immediately readable. Then, use the details interface to complete the attached records, environment, and processing information.
 * Parent-level adds key based on feedback ID: Each new feedback will have a completely new mount. Details, playback addresses, and errors from the previous feedback will not be carried over to the new one.
 */
function FeedbackDetail({
  summary,
  token,
  onStatusChanged,
  onDeleted,
  onSessionExpired,
}: {
  summary: AdminFeedbackSummary;
  token: string;
  onStatusChanged(id: string, status: FeedbackStatus): void;
  onDeleted(id: string): void;
  onSessionExpired?: () => void;
}): React.JSX.Element {
  const { locale, t } = useI18n();
  const [detail, setDetail] = useState<AdminFeedback | null>(null);
  const [loadError, setLoadError] = useState<MessageKey | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState<MessageKey | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(null);
    void adminApi
      .feedback(token, summary.id, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setDetail(next);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        if (needsReauth(reason)) onSessionExpired?.();
        else setLoadError(errorKey(reason, 'feedback.detail_error'));
      });
    return () => controller.abort();
  }, [token, summary.id, reloadKey, onSessionExpired]);

  const nextStatus: FeedbackStatus = summary.status === 'open' ? 'resolved' : 'open';
  const changeStatus = async () => {
    setStatusBusy(true);
    setStatusError(null);
    try {
      await adminApi.setFeedbackStatus(token, summary.id, nextStatus);
      onStatusChanged(summary.id, nextStatus);
      // The processing person and time are recorded by the server: the details of rereading are retrieved, not specified on the client side.
      setReloadKey((key) => key + 1);
    } catch (reason) {
      if (needsReauth(reason)) onSessionExpired?.();
      else setStatusError(errorKey(reason, 'feedback.status_error'));
    } finally {
      setStatusBusy(false);
    }
  };

  const yesNo = (value: boolean | null | undefined) =>
    value == null ? DASH : t(value ? 'timing.yes' : 'timing.no');
  const text = (value: string | null | undefined) => (value == null || value === '' ? DASH : value);
  // While the status has just been updated and the details have not been reread yet, the handler and time in the old details are no longer reliable. Display a dash first.
  const handling = detail && detail.status === summary.status ? detail : null;
  const entry = detail?.entry;
  const environment = detail?.environment;
  const isCommand = entry
    ? entry.mode === 'command' ||
      entry.inputMode === 'command' ||
      entry.original !== null ||
      entry.instruction !== null
    : false;

  return (
    <>
      <Drawer.Body>
        <div className="pfb-detail">
          <section>
            <div className="pfb-note">{t('feedback.col_message')}</div>
            <div
              className="pfb-comment pfb-text"
              role="group"
              aria-label={t('feedback.col_message')}
              tabIndex={0}
              translate="no"
              dir="auto"
            >
              {summary.message}
            </div>
            <div className="pfb-note">
              {platformAndVersion(summary)}
              {summary.mode && <> · {t(MODE_LABELS[summary.mode])}</>}
              {summary.entryStatus && <> · {t(ENTRY_STATUS_LABELS[summary.entryStatus])}</>}
            </div>
          </section>
          <section aria-label={t('feedback.col_audio')}>
            <div className="pfb-audio-heading">
              <Typography.Heading level={3}>{t('feedback.col_audio')}</Typography.Heading>
              {detail?.audioBytes != null && (
                <dl className="pfb-note">
                  <div className="pfb-inline">
                    <dt>{t('feedback.audio_bytes')}</dt>
                    <dd>{formatBytes(detail.audioBytes, locale)}</dd>
                  </div>
                </dl>
              )}
            </div>
            <FeedbackAudio
              audioState={summary.audioState}
              feedbackId={summary.id}
              onSessionExpired={onSessionExpired}
              token={token}
            />
          </section>
          {loadError ? (
            <ErrorAlert
              action={
                <Button onPress={() => setReloadKey((key) => key + 1)} size="sm" variant="danger">
                  {t('timing.retry')}
                </Button>
              }
              role="alert"
            >
              {t(loadError)}
            </ErrorAlert>
          ) : null}
          {!detail && !loadError ? (
            <LoadingSkeleton label={t('feedback.detail_loading')}>
              <div className="pfb-compare">
                <Skeleton className="h-24 rounded-2xl" />
                <Skeleton className="h-24 rounded-2xl" />
              </div>
            </LoadingSkeleton>
          ) : null}

          {entry ? (
            <section className="pfb-compare" aria-label={t('feedback.compare')}>
              <TextBlock
                empty={t('feedback.transcript_missing')}
                label={t('feedback.transcript')}
                value={entry.transcript}
              />
              <TextBlock label={t('feedback.result')} value={entry.text} />
              {isCommand && (
                <>
                  <TextBlock label={t('feedback.original')} value={entry.original} />
                  <TextBlock label={t('feedback.instruction')} value={entry.instruction} />
                </>
              )}
            </section>
          ) : null}

          <DiagnosticPanel
            key={detail?.id}
            local={entry?.diagnostics}
            linked={detail?.linkedDiagnostics}
          />
          <Accordion allowsMultipleExpanded defaultExpandedKeys={['entry']}>
            {entry ? (
              <Disclosure id="entry" icon={record} heading={t('feedback.entry')}>
                <dl className="pfb-fields">
                  <Field label={t('feedback.field_entry_id')} value={entry.id} />
                  <Field label={t('feedback.field_recording_id')} value={text(entry.recordingId)} />
                  <Field
                    label={t('feedback.field_record_mode')}
                    value={entry.mode ? t(MODE_LABELS[entry.mode]) : DASH}
                  />
                  <Field
                    label={t('feedback.field_input_mode')}
                    value={entry.inputMode ? t(MODE_LABELS[entry.inputMode]) : DASH}
                  />
                  <Field
                    label={t('feedback.col_entry_status')}
                    value={entry.status ? t(ENTRY_STATUS_LABELS[entry.status]) : DASH}
                  />
                  <Field
                    label={t('timing.intent')}
                    value={entry.delivery ? t(`intent.${entry.delivery}`) : DASH}
                  />
                  <Field
                    label={t('feedback.field_app_name')}
                    userContent
                    value={text(entry.appName)}
                  />
                  <Field
                    label={t('feedback.field_detected_language')}
                    value={text(entry.detectedLanguage)}
                  />
                  <Field
                    label={t('feedback.field_duration')}
                    value={`${entry.durationMs.toLocaleString(locale)} ms`}
                  />
                  <Field
                    label={t('feedback.field_word_count')}
                    value={entry.wordCount.toLocaleString(locale)}
                  />
                  <Field
                    label={t('feedback.field_entry_created_at')}
                    value={dateTime(entry.createdAt)}
                  />
                  <Field
                    label={t('feedback.field_asr_complete')}
                    value={yesNo(entry.asrComplete)}
                  />
                  <Field
                    label={t('feedback.field_recording_state')}
                    value={text(entry.recording?.state)}
                  />
                  <Field
                    label={t('feedback.field_no_speech')}
                    value={yesNo(entry.recording?.noSpeech)}
                  />
                  <Field
                    label={t('feedback.field_cancelled')}
                    value={yesNo(entry.recording?.cancelled)}
                  />
                </dl>
              </Disclosure>
            ) : null}

            {entry && (
              <Disclosure id="context" icon={contextIcon} heading={t('feedback.context')}>
                <FeedbackContextSection context={entry.context} />
              </Disclosure>
            )}
            {environment ? (
              <Disclosure id="environment" icon={microphone} heading={t('feedback.environment')}>
                <dl className="pfb-fields">
                  <Field
                    label={t('feedback.platform')}
                    value={PLATFORM_LABELS[environment.platform]}
                  />
                  <Field label={t('timing.version')} value={environment.clientVersion} />
                  <Field label={t('feedback.field_os_version')} value={environment.osVersion} />
                  <Field
                    label={t('feedback.field_device_model')}
                    value={text(environment.deviceModel)}
                  />
                  <Field label={t('language.label')} value={environment.locale} />
                  <Field
                    label={t('feedback.field_microphone_name')}
                    userContent
                    value={text(environment.microphoneName)}
                  />
                  <Field
                    label={t('feedback.field_microphone_permission')}
                    value={text(environment.microphonePermission)}
                  />
                  <Field
                    label={t('feedback.field_accessibility')}
                    value={yesNo(environment.accessibilityPermission)}
                  />
                  <Field
                    label={t('feedback.field_keyboard_enabled')}
                    value={yesNo(environment.keyboardEnabled)}
                  />
                  <Field
                    label={t('feedback.field_keyboard_full_access')}
                    value={yesNo(environment.keyboardFullAccess)}
                  />
                </dl>
              </Disclosure>
            ) : null}

            <Disclosure id="handling" icon={handlingIcon} heading={t('feedback.handling')}>
              <dl className="pfb-fields">
                <Field label={t('feedback.field_id')} value={summary.id} />
                <Field label={t('feedback.col_account')} value={summary.email} />
                <Field label={t('feedback.col_client')} value={platformAndVersion(summary)} />
                <Field label={t('feedback.col_time')} value={dateTime(summary.createdAt)} />
                <Field
                  label={t('feedback.field_expires_at')}
                  value={detail ? dateTime(detail.expiresAt) : DASH}
                />
                <Field label={t('feedback.status')} value={t(STATUS_LABELS[summary.status])} />
                <Field
                  label={t('feedback.field_resolved_at')}
                  value={dateTime(handling?.resolvedAt ?? null)}
                />
                <Field
                  label={t('feedback.field_resolved_by')}
                  value={text(handling?.resolvedByEmail)}
                />
              </dl>
            </Disclosure>
          </Accordion>
          {detail && (
            <div className="pfb-note">
              {t('feedback.expires')} · {dateTime(detail.expiresAt)}
            </div>
          )}
        </div>
      </Drawer.Body>
      {statusError ? <ErrorAlert role="alert">{t(statusError)}</ErrorAlert> : null}
      <Drawer.Footer className="pfb-actions">
        <Button isDisabled={statusBusy} onPress={() => setDeleting(true)} variant="danger-soft">
          <Icon icon={removeIcon} width={16} aria-hidden="true" />
          {t('feedback.delete')}
        </Button>
        <PendingButton
          isPending={statusBusy}
          onPress={() => void changeStatus()}
          variant={summary.status === 'open' ? 'primary' : 'secondary'}
        >
          <Icon icon={summary.status === 'open' ? check : reopen} width={16} aria-hidden="true" />
          {t(summary.status === 'open' ? 'feedback.resolve' : 'feedback.reopen')}
        </PendingButton>
      </Drawer.Footer>

      {deleting ? (
        <FeedbackDeleteDialog
          onClose={() => setDeleting(false)}
          onDeleted={() => onDeleted(summary.id)}
          onSessionExpired={onSessionExpired}
          summary={summary}
          token={token}
        />
      ) : null}
    </>
  );
}

const CONTEXT_FIELDS = [
  ['appId', 'feedback.context_app_id'],
  ['appName', 'feedback.context_app_name'],
  ['windowTitle', 'feedback.context_window_title'],
  ['pageTitle', 'feedback.context_page_title'],
  ['pageUrl', 'feedback.context_page_url'],
] as const satisfies readonly (readonly [keyof FeedbackContext, MessageKey])[];

/**
 * Oral context: The application, windows, and screen text read by the client at that moment are all user-generated content.
 *
 * - Only listed items: The range that can be read from each end is different; missing items are not placeholder; the entire list is null (rows created for old records, instructions, file restoration).
 *   When neither value is available, show the unrecorded label in the same subdued style as a missing transcript.
 * Short items go into a definition list, long text goes into a scrollable block of text; both are marked with `translate="no"` and rendered as text nodes.
 * - Web page address only as text: This is the page the user was on at the time, and there is no direct access from the backend.
 */
function FeedbackContextSection({
  context,
}: {
  context: FeedbackContext | null;
}): React.JSX.Element {
  const { t } = useI18n();
  const present = (value: string | undefined): value is string =>
    value !== undefined && value !== '';
  const fields = CONTEXT_FIELDS.flatMap(([key, label]) => {
    const value = context?.[key];
    return present(value) ? [{ label, value }] : [];
  });
  const blocks = (
    [
      ['feedback.context_input_before', context?.input?.before],
      ['feedback.context_input_selected', context?.input?.selected],
      ['feedback.context_input_after', context?.input?.after],
      ['feedback.context_related_before', context?.relatedBefore],
      ['feedback.context_related_after', context?.relatedAfter],
      ['feedback.context_visible_text', context?.visibleText],
    ] as const satisfies readonly (readonly [MessageKey, string | undefined])[]
  ).flatMap(([label, value]) => (present(value) ? [{ label, value }] : []));
  return (
    <section aria-label={t('feedback.context')} className="grid min-w-0 gap-3">
      {fields.length === 0 && blocks.length === 0 ? (
        <Typography color="muted" type="body-sm">
          {t('feedback.context_missing')}
        </Typography>
      ) : null}
      {fields.length > 0 ? (
        <dl className="pfb-fields">
          {fields.map(({ label, value }) => (
            <Field key={label} label={t(label)} userContent value={value} />
          ))}
        </dl>
      ) : null}
      {blocks.map(({ label, value }) => (
        <TextBlock key={label} label={t(label)} value={value} />
      ))}
    </section>
  );
}

function Disclosure({
  id,
  icon,
  heading,
  children,
}: {
  id: string;
  icon: React.ComponentProps<typeof Icon>['icon'];
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <Accordion.Item id={id}>
      <Accordion.Heading>
        <Accordion.Trigger className="pfb-disclosure">
          <span className="pfb-inline">
            <Icon icon={icon} width={17} className="pfb-dim" aria-hidden="true" />
            {heading}
          </span>
          <Accordion.Indicator />
        </Accordion.Trigger>
      </Accordion.Heading>
      <Accordion.Panel>
        <Accordion.Body>{children}</Accordion.Body>
      </Accordion.Panel>
    </Accordion.Item>
  );
}

function Field({
  label,
  value,
  userContent,
}: {
  label: string;
  value: string;
  userContent?: boolean;
}): React.JSX.Element {
  return (
    <div>
      <dt>{label}</dt>
      <dd translate={userContent ? 'no' : undefined}>{value}</dd>
    </div>
  );
}

/**
 * User text: Plain text node rendering, with line breaks retained; if too long, it scrolls vertically within the block, without pushing the rest of the content out of view.
 * Display `empty` as null or an empty string (default is a dash), separated from the main text with a lighter color.
 */
function TextBlock({
  label,
  value,
  empty = DASH,
}: {
  label: string;
  value: string | null;
  empty?: string;
}): React.JSX.Element {
  const missing = value === null || value === '';
  return (
    <div className="pfb-attachment">
      <Typography color="muted" type="body-xs" weight="medium">
        {label}
      </Typography>
      {/* Focusable scrolling area: Keyboard users can also scroll through long texts. */}
      <div
        aria-label={label}
        className="pfb-text"
        dir="auto"
        role="group"
        tabIndex={0}
        translate={missing ? undefined : 'no'}
      >
        {missing ? (
          <Typography color="muted" type="body-sm">
            {empty}
          </Typography>
        ) : (
          value
        )}
      </div>
    </div>
  );
}

function formatBytes(bytes: number, locale: string): string {
  return `${(bytes / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} KB`;
}

type AudioPhase =
  | { readonly phase: 'idle' }
  | { readonly phase: 'requesting' }
  | { readonly phase: 'ready'; readonly url: string }
  | { readonly phase: 'error'; readonly message: MessageKey };

/**
 * Audio player.
 *
 * Only when the recording is confirmed (attached) will the playback interface be available; click "Play Recording" to obtain the address. An audit record is written for each issuance, so pre-fetching is never allowed.
 * Address valid for 5 minutes, only available in the component state: not stored in sessionStorage, URL, logs, or error materials. Discarded when the component is uninstalled.
 * Play with native audio elements (HeroUI does not have a media playback component), `controlsList="nodownload"`, and block the right-click menu. No download option is provided.
 */
function FeedbackAudio({
  token,
  feedbackId,
  audioState,
  onSessionExpired,
}: {
  token: string;
  feedbackId: string;
  audioState: FeedbackAudioState;
  onSessionExpired?: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [state, setState] = useState<AudioPhase>({ phase: 'idle' });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (audioState !== 'attached') {
    return (
      <Typography color="muted" type="body-sm">
        {t(FEEDBACK_AUDIO_STATE_LABELS[audioState])}
      </Typography>
    );
  }

  const play = async () => {
    setState({ phase: 'requesting' });
    try {
      const { url } = await adminApi.feedbackAudioUrl(token, feedbackId);
      if (mounted.current) setState({ phase: 'ready', url });
    } catch (reason) {
      if (!mounted.current) return;
      if (needsReauth(reason)) {
        onSessionExpired?.();
        return;
      }
      // Act according to the contract branch, not based on the error code literal: 409 No confirmed recording → reread_then_retry; 503 Storage not configured → retry_later.
      const action = reason instanceof ApiError ? reason.action : null;
      setState({
        phase: 'error',
        message:
          action === 'reread_then_retry'
            ? 'feedback.audio_missing'
            : action === 'retry_later'
              ? 'feedback.audio_unavailable'
              : errorKey(reason, 'feedback.audio_error'),
      });
    }
  };

  return (
    <div className="grid min-w-0 gap-2">
      <div className="pfb-player">
        {state.phase === 'ready' ? (
          <audio
            aria-label={t('feedback.audio_player')}
            autoPlay
            className="w-full"
            controls
            controlsList="nodownload"
            onContextMenu={(event) => event.preventDefault()}
            // If the address expires or the object becomes unreadable, return to the entrance and let the operation restart playback (a new token will be issued and an audit record will be written).
            onError={() => setState({ phase: 'error', message: 'feedback.audio_playback_error' })}
            src={state.url}
          />
        ) : (
          <PendingButton
            isPending={state.phase === 'requesting'}
            onPress={() => void play()}
            size="sm"
            variant="tertiary"
          >
            <Icon icon={playIcon} width={16} aria-hidden="true" />
            {t('feedback.audio_play')}
          </PendingButton>
        )}
        <div className="pfb-note">{t('feedback.audit_note')}</div>
      </div>
      {state.phase === 'error' ? <ErrorAlert role="alert">{t(state.message)}</ErrorAlert> : null}
    </div>
  );
}

/**
 * Delete Confirmation: Destructive write operation, danger status icon and button; must provide a reason of 3–500 words (the same reason field and validation as the quota).
 * If successful, call back the parent level to remove the line and close the drawer; if failed, remain in the dialog box to display the error, and retry directly.
 */
function FeedbackDeleteDialog({
  token,
  summary,
  onClose,
  onDeleted,
  onSessionExpired,
}: {
  token: string;
  summary: AdminFeedbackSummary;
  onClose(): void;
  onDeleted(): void;
  onSessionExpired?: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const tooShort = reason.trim().length < 3;
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await adminApi.deleteFeedback(token, summary.id, reason.trim());
      onDeleted();
    } catch (value) {
      if (needsReauth(value)) onSessionExpired?.();
      else setError(errorKey(value, 'feedback.delete_error'));
      setBusy(false);
    }
  };
  return (
    <AdminDialog
      action={
        <PendingButton
          isDisabled={tooShort}
          isPending={busy}
          onPress={() => void remove()}
          variant="danger"
        >
          {t('feedback.delete_confirm')}
        </PendingButton>
      }
      description={t('feedback.delete_description', { email: summary.email })}
      heading={t('feedback.delete_title')}
      onClose={onClose}
      status="danger"
    >
      <ReasonField
        hint={tooShort}
        onChange={setReason}
        placeholder={t('feedback.delete_reason_placeholder')}
        value={reason}
      />
      {error ? <ErrorAlert role="alert">{t(error)}</ErrorAlert> : null}
    </AdminDialog>
  );
}
