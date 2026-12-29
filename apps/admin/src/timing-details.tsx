import { DiagnosticPanel } from './run-diagnostics.js';
import { Icon } from '@iconify/react';
import next from '@iconify-icons/gravity-ui/chevron-right';
import { Button, Chip, EmptyState, Skeleton, Table, Typography } from '@heroui/react';
import React from 'react';
import type { AdminTimingDetail, AdminDeliverySample } from '@pressay/contracts';
import { useI18n, type MessageKey } from './i18n.js';
import {
  DEFAULT_TIMING_COLUMNS,
  TIMING_SORTS,
  type TimingColumn,
  defaultTimingSort,
  timingColumnLabel,
  type TimingSortDescriptor,
} from './timing-columns.js';
import { TableSkeleton } from './ui.js';

type Detail = AdminTimingDetail;
const outcomeLabels: Record<NonNullable<Detail['outcome']>, MessageKey> = {
  delivered: 'timing.delivered',
  failed: 'timing.failed',
  cancelled: 'timing.cancelled',
  empty: 'timing.empty_outcome',
};
const platformLabels: Record<NonNullable<Detail['platform']>, string> = {
  macos: 'macOS',
  windows: 'Windows',
  ios: 'iOS',
  android: 'Android',
  harmony: 'HarmonyOS',
  web: 'Web',
};
const callMetrics = [
  'phase',
  'revision',
  'tier',
  'attempt',
  'model',
  'startMs',
  'endMs',
  'inputTokens',
  'cacheReadInputTokens',
  'cacheWriteInputTokens',
  'outputTokens',
  'outcome',
  'rejection',
  'escalation',
] as const satisfies readonly (keyof NonNullable<Detail['calls']>[number])[];

function TimingCallsTable({ calls }: { calls: NonNullable<Detail['calls']> }) {
  const { locale, t } = useI18n();
  const diagnostics = [
    ...new Set(calls.flatMap((call) => Object.keys(call.diagnostics ?? {}))),
  ] as (keyof NonNullable<(typeof calls)[number]['diagnostics']>)[];
  const rows = [
    ...callMetrics.map((metric) => ({
      metric,
      label: t(`timing.call.${metric}`),
      values: calls.map((call) => call[metric]),
    })),
    ...diagnostics.map((key) => ({
      metric: `diagnostics.${key}`,
      label: t(`timing.call.${key}`),
      values: calls.map((call) => call.diagnostics?.[key]),
    })),
  ];
  return (
    <Table className="timing-calls-table">
      <Table.ScrollContainer>
        <Table.Content
          aria-label={t('timing.calls')}
          style={{ minWidth: calls.length > 1 ? 180 + calls.length * 136 : undefined }}
        >
          <Table.Header>
            <Table.Column id="metric" isRowHeader>
              {t('timing.metric')}
            </Table.Column>
            {calls.map((_call, index) => (
              <Table.Column id={`call-${index}`} key={index}>
                {t('timing.call_number', { number: (index + 1).toLocaleString(locale) })}
              </Table.Column>
            ))}
          </Table.Header>
          <Table.Body>
            {rows.map(({ metric, label, values }) => (
              <Table.Row id={metric} key={metric}>
                <Table.Cell>
                  <span title={metric}>{label}</span>
                </Table.Cell>
                {values.map((value, index) => (
                  <Table.Cell key={index}>
                    {typeof value === 'number' ? value.toLocaleString(locale) : (value ?? '—')}
                  </Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
    </Table>
  );
}

type SampleRow = {
  sample: AdminDeliverySample;
  position: number;
  detail: Detail | null;
  error: MessageKey | null;
};

function Outcome({ outcome }: { outcome: NonNullable<Detail['outcome']> }) {
  const { t } = useI18n();
  const colors = {
    delivered: 'success',
    failed: 'danger',
    cancelled: 'default',
    empty: 'accent',
  } as const;
  return (
    <Chip color={colors[outcome]} size="sm" variant="soft">
      {t(outcomeLabels[outcome])}
    </Chip>
  );
}

function timestamp(value: string) {
  return new Date(value).toISOString().slice(0, 19).replace('T', ' ');
}

function network(data: Detail) {
  const client = data.stopSentToFinalReceivedMs;
  const server = data.stopReceivedToFinalSendMs;
  return client == null || server == null ? null : client - server;
}

function timingCell(
  id: TimingColumn,
  { sample, detail, error }: SampleRow,
  locale: string,
  t: ReturnType<typeof useI18n>['t'],
) {
  if (id === 'startedAt')
    return sample.startedAt ? (
      <time dateTime={sample.startedAt}>{timestamp(sample.startedAt)}</time>
    ) : (
      '—'
    );
  if (id === 'stopKeyToDeliveryMs') {
    const value = detail ? detail.stopKeyToDeliveryMs : sample.stopKeyToDeliveryMs;
    return <b>{value?.toLocaleString(locale) ?? '—'}</b>;
  }
  if (id === 'outcome') {
    const outcome = detail?.outcome ?? sample.outcome;
    return outcome ? <Outcome outcome={outcome} /> : '—';
  }
  if (!detail) return error ? '—' : <Skeleton aria-hidden="true" className="h-4 w-16 rounded-lg" />;
  if (id === 'fileAsrEnabled')
    return detail.fileAsrEnabled == null
      ? '—'
      : t(detail.fileAsrEnabled ? 'timing.yes' : 'timing.no');
  if (id === 'platform') return detail.platform ? platformLabels[detail.platform] : '—';
  const value = id === 'networkTransferMs' ? network(detail) : detail[id];
  return value?.toLocaleString(locale) ?? '—';
}

export function TimingSamplesTable({
  rows,
  onInspect,
  onRetry,
  columns = DEFAULT_TIMING_COLUMNS,
  sort,
  onSortChange,
}: {
  columns?: readonly TimingColumn[];
  sort?: TimingSortDescriptor;
  onSortChange?(sort: TimingSortDescriptor): void;
  rows: readonly SampleRow[];
  onInspect(eventId: string): void;
  onRetry(eventId: string): void;
}) {
  const { locale, t } = useI18n();
  return (
    <Table variant="secondary" className="lat-table">
      <Table.ScrollContainer>
        <Table.Content
          aria-label={t('timing.samples')}
          sortDescriptor={sort}
          onSortChange={(descriptor) => {
            const column = TIMING_SORTS.find((id) => id === descriptor.column);
            if (column)
              onSortChange?.(
                column === sort?.column
                  ? { column, direction: descriptor.direction }
                  : defaultTimingSort(column),
              );
          }}
        >
          <Table.Header>
            {columns.map((id) => (
              <Table.Column
                id={id}
                aria-label={timingColumnLabel(id, t)}
                isRowHeader={id === 'startedAt'}
                key={id}
                allowsSorting={id !== 'outcome' && Boolean(onSortChange)}
              >
                {id === 'outcome'
                  ? timingColumnLabel(id, t, true)
                  : ({ sortDirection }) => (
                      <Table.SortableColumnHeader sortDirection={sortDirection}>
                        <span title={timingColumnLabel(id, t)}>
                          {timingColumnLabel(id, t, true)}
                        </span>
                      </Table.SortableColumnHeader>
                    )}
              </Table.Column>
            ))}
            <Table.Column id="action" className="lat-action">
              {t('timing.actions')}
            </Table.Column>
          </Table.Header>
          <Table.Body>
            {rows.map((row) => {
              const { sample, position, detail, error } = row;
              const inspect = () => onInspect(sample.clientEventId);
              return (
                <Table.Row
                  id={sample.clientEventId}
                  key={sample.clientEventId}
                  onAction={detail ? inspect : undefined}
                >
                  {columns.map((id) => (
                    <Table.Cell key={id}>{timingCell(id, row, locale, t)}</Table.Cell>
                  ))}
                  <Table.Cell className="lat-action">
                    {error ? (
                      <div className="timing-row-error" role="alert">
                        <Typography className="text-danger" type="body-xs">
                          {t(error)}
                        </Typography>
                        <Button
                          onPress={() => onRetry(sample.clientEventId)}
                          size="sm"
                          variant="danger"
                        >
                          {t('timing.retry')}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        aria-label={t('timing.inspect', {
                          position: position.toLocaleString(locale),
                        })}
                        isDisabled={!detail}
                        onPress={inspect}
                        size="sm"
                        variant="ghost"
                      >
                        {t('timing.view')} <Icon aria-hidden="true" icon={next} width={13} />
                      </Button>
                    )}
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

function Metadata({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="lat-dl">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TimingDetails({
  data,
  sample,
}: {
  data: Detail | null;
  sample?: AdminDeliverySample;
}) {
  const { locale, t } = useI18n();
  if (!data)
    return (
      <EmptyState className="lat-empty">
        <Typography weight="semibold">{t('timing.empty')}</Typography>
        <Typography color="muted" type="body-sm">
          {t('groups.adjust')}
        </Typography>
      </EmptyState>
    );
  const ms = (value: number | null | undefined) =>
    value == null ? '—' : value.toLocaleString(locale) + ' ms';
  const command = data.mode === 'command';
  const outcome = data.outcome ?? sample?.outcome;
  const reason = data.reason ?? sample?.reason;
  const timings: [string, number | null | undefined][] = [
    [t('timing.stop_latency'), data.stopKeyToStopSentMs],
    [t('timing.server'), data.stopReceivedToFinalSendMs],
    [t('timing.network'), network(data)],
    [t('timing.insertion'), data.finalReceivedToDeliveryMs],
  ];
  const fallback =
    data.fileAsrEnabled == null ? '—' : t(data.fileAsrEnabled ? 'timing.yes' : 'timing.no');
  return (
    <div className="lat-drawer-body">
      <section>
        <div className="between">
          <div className="row">
            {outcome && <Outcome outcome={outcome} />}
            <b>{t(`mode.${data.productMode ?? data.mode}`)}</b>
          </div>
          {sample?.startedAt && (
            <time dateTime={sample.startedAt} className="muted">
              {timestamp(sample.startedAt)} UTC
            </time>
          )}
        </div>
        {outcome === 'failed' && (
          <Typography type="body-sm" className="lat-failure">
            <span className="sr-only">{t('timing.failure_reason')}</span>
            <span>
              {reason === 'audio_encoding_failed'
                ? `${t('timing.audio_encoding_failed')} (${reason})`
                : (reason ?? '—')}
            </span>
          </Typography>
        )}
        <Metadata
          items={[
            [t('timing.email'), data.email],
            [t('timing.client_os'), data.platform ? platformLabels[data.platform] : null],
            ...(command
              ? [
                  [
                    t('timing.intent'),
                    data.deliveryIntent ? t(`intent.${data.deliveryIntent}`) : null,
                  ] as [string, string | null],
                ]
              : []),
            [t('timing.user_id'), data.userId],
            [t('timing.client_event_id'), data.clientEventId],
          ]}
        />
      </section>
      <section>
        <div className="between">
          <Typography.Heading level={3}>{t('timing.outcome_latency')}</Typography.Heading>
          <b className="lat-highlight">{ms(data.stopKeyToDeliveryMs)}</b>
        </div>
        {!command &&
          data.stopKeyToDeliveryMs != null &&
          timings.every(([, n]) => n != null && n >= 0) &&
          timings.some(([, n]) => n) && (
            <div className="lat-phase" aria-hidden="true">
              {timings.map(([label, value], i) =>
                value ? (
                  <i
                    key={label}
                    title={label + ' · ' + ms(value)}
                    style={{ flex: value, background: `var(--chart-${i + 2})` }}
                  />
                ) : null,
              )}
            </div>
          )}
        <Metadata
          items={[
            [t('timing.audio_duration'), ms(data.audioDurationMs)],
            [t('timing.stop_latency'), ms(data.stopKeyToStopSentMs)],
          ]}
        />
        {!command && (
          <Metadata
            items={[
              [t('timing.stop_to_final'), ms(data.stopSentToFinalReceivedMs)],
              [t('timing.server'), ms(data.stopReceivedToFinalSendMs)],
              [t('timing.network'), ms(network(data))],
              [t('timing.insertion'), ms(data.finalReceivedToDeliveryMs)],
              [t('timing.race'), ms(data.tailMs)],
              [t('timing.settlement'), ms(data.settlementMs)],
            ]}
          />
        )}
      </section>
      <section aria-label={t('timing.asr_attempts')}>
        <Typography.Heading level={3}>{t('timing.asr_attempts')}</Typography.Heading>
        <Metadata items={[[t('timing.file'), fallback]]} />
        {!command && (
          <>
            <Metadata
              items={[
                [t('timing.realtime_asr_result'), data.realtimeAsrResult],
                [t('timing.realtime_asr_failure_step'), data.realtimeAsrFailureStep],
                [
                  t('timing.realtime_grant_wait_ms'),
                  ms(data.realtimeGrantWaitMs) +
                    (data.realtimeGrantWaitMs == null || data.realtimeGrantAttempts == null
                      ? ''
                      : ' · ' +
                        t('timing.realtime_grant_attempts', {
                          count: data.realtimeGrantAttempts.toLocaleString(locale),
                        })),
                ],
                [t('timing.asr_finish_wait_ms'), ms(data.asrFinishWaitMs)],
                [t('timing.asr_finish_result'), data.asrFinishResult],
                [t('timing.file_asr_wait_ms'), ms(data.fileAsrWaitMs)],
                [t('timing.file_asr_failure_step'), data.fileAsrFailureStep],
                [t('timing.file_asr_result'), data.fileAsrResult],
              ]}
            />
            <Typography color="muted" type="body-sm">
              {t('timing.asr_parallel_note')}
            </Typography>
          </>
        )}
      </section>
      <DiagnosticPanel linked={data.runDiagnostics} />
      {data.speechTrace?.length ? (
        <section aria-label={t('timing.trace')}>
          <Typography.Heading level={3}>{t('timing.trace')}</Typography.Heading>
          <Typography color="muted" type="body-sm">
            {t('timing.trace_note')}
          </Typography>
          {data.speechTrace.map((row, index) => {
            const items: [string, React.ReactNode][] = [[t('timing.trace_start'), ms(row.startMs)]];
            if (row.trigger) items.push([t('timing.trace_trigger'), row.trigger]);
            if (row.reused) items.push([t('timing.reused'), t('timing.yes')]);
            if (row.status) items.push(['HTTP', row.status]);
            for (const key of [
              'socketMs',
              'lookupMs',
              'connectMs',
              'secureMs',
              'sentMs',
              'headersMs',
              'readyMs',
              'firstAudioMs',
              'firstResponseMs',
              'lastProgressMs',
              'processedMs',
              'finishMs',
              'pendingMs',
            ] as const) {
              if (row[key] != null) items.push([t(`timing.${key}`), ms(row[key])]);
            }
            return (
              <React.Fragment key={index}>
                <details open={Boolean(row.error && row.error !== 'cancelled')}>
                  <summary>
                    {[row.kind, row.provider, row.stage, row.error, ms(row.durationMs)]
                      .filter(Boolean)
                      .join(' · ')}
                  </summary>
                  <Metadata items={items} />
                </details>
                {row.truncated && (
                  <Typography color="muted" type="body-sm">
                    {t('timing.trace_cut')}
                  </Typography>
                )}
              </React.Fragment>
            );
          })}
        </section>
      ) : null}
      <section>
        <Typography.Heading level={3}>{t('timing.calls')}</Typography.Heading>
        {!command && (
          <Metadata
            items={[
              [t('timing.call.input'), data.tailFullInputChars?.toLocaleString(locale)],
              [t('timing.call.output'), data.tailFullOutputChars?.toLocaleString(locale)],
            ]}
          />
        )}
        {command || !data.calls?.length ? (
          <Typography color="muted" type="body-sm">
            {t(
              command
                ? 'timing.command_scope'
                : data.calls === null
                  ? 'timing.server_missing'
                  : 'timing.calls_empty',
            )}
          </Typography>
        ) : (
          <div className="lat-call">
            <TimingCallsTable calls={data.calls} />
          </div>
        )}
      </section>
    </div>
  );
}

export function TimingDetailSkeleton({
  columns = DEFAULT_TIMING_COLUMNS,
}: {
  columns?: readonly TimingColumn[];
}) {
  const { t } = useI18n();
  return <TableSkeleton columns={columns.length + 1} label={t('timing.samples')} rows={5} />;
}
