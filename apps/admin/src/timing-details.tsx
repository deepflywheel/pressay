import { Icon } from '@iconify/react';
import eyeIcon from '@iconify-icons/gravity-ui/eye';
import { Button, EmptyState, Skeleton, Table, Typography } from '@heroui/react';
import React from 'react';
import type { AdminTimingDetail, AdminDeliverySample, AdminTimingSort } from '@pressay/contracts';
import { useI18n, type MessageKey } from './i18n.js';
import { TIMING_COLUMNS, timingColumnLabel, type TimingSortDescriptor } from './timing-columns.js';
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
    ...callMetrics.map((metric) => ({ metric, values: calls.map((call) => call[metric]) })),
    ...diagnostics.map((key) => ({
      metric: `diagnostics.${key}`,
      values: calls.map((call) => call.diagnostics?.[key]),
    })),
  ];
  return (
    <Table className="timing-calls-table">
      <Table.ScrollContainer>
        <Table.Content
          aria-label={t('timing.calls')}
          style={{ minWidth: 220 + calls.length * 160 }}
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
            {rows.map(({ metric, values }) => (
              <Table.Row id={metric} key={metric}>
                <Table.Cell>{metric}</Table.Cell>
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

export function TimingSamplesTable({
  rows,
  onInspect,
  onRetry,
  columns = TIMING_COLUMNS,
  sort,
  onSortChange,
}: {
  columns?: readonly AdminTimingSort[];
  sort?: TimingSortDescriptor;
  onSortChange?(sort: TimingSortDescriptor): void;
  rows: readonly SampleRow[];
  onInspect(eventId: string): void;
  onRetry(): void;
}) {
  const { locale, t } = useI18n();
  return (
    <Table className="admin-table timing-samples-table">
      <Table.ScrollContainer>
        <Table.Content
          aria-label={t('timing.samples')}
          sortDescriptor={sort}
          onSortChange={(descriptor) => {
            const column = TIMING_COLUMNS.find((id) => id === descriptor.column);
            if (column)
              onSortChange?.({
                column,
                direction: column === sort?.column ? descriptor.direction : 'descending',
              });
          }}
          style={{ minWidth: columns.length * 180 + 180 }}
        >
          <Table.Header>
            {columns.map((id, index) => (
              <Table.Column
                id={id}
                isRowHeader={index === 0}
                key={id}
                allowsSorting={Boolean(onSortChange)}
              >
                {({ sortDirection }) => (
                  <Table.SortableColumnHeader sortDirection={sortDirection}>
                    {timingColumnLabel(id, t)}
                  </Table.SortableColumnHeader>
                )}
              </Table.Column>
            ))}
            <Table.Column className="timing-sample-action">{t('timing.actions')}</Table.Column>
          </Table.Header>
          <Table.Body>
            {rows.map(({ sample, position, detail, error }) => (
              <Table.Row id={sample.clientEventId} key={sample.clientEventId}>
                {[
                  sample.startedAt
                    ? `${new Date(sample.startedAt).toISOString().slice(0, 19).replace('T', ' ')} UTC`
                    : '—',
                  ...(detail
                    ? timingCells(detail, locale, t)
                    : [
                        sample.stopKeyToDeliveryMs === null
                          ? '—'
                          : sample.stopKeyToDeliveryMs.toLocaleString(locale),
                        ...Array<string | null>(TIMING_COLUMNS.length - 2).fill(error ? '—' : null),
                      ]),
                ]
                  .filter((_value, index) => columns.includes(TIMING_COLUMNS[index]!))
                  .map((value, index) => (
                    <Table.Cell key={columns[index]}>
                      {value ?? <Skeleton aria-hidden="true" className="h-4 w-16 rounded-lg" />}
                    </Table.Cell>
                  ))}
                <Table.Cell className="timing-sample-action">
                  {error ? (
                    <div className="timing-row-error" role="alert">
                      <Typography className="text-danger" type="body-xs">
                        {t(error)}
                      </Typography>
                      <Button onPress={onRetry} size="sm" variant="danger">
                        {t('timing.retry')}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      aria-label={t('timing.inspect', {
                        position: position.toLocaleString(locale),
                      })}
                      isDisabled={!detail}
                      isIconOnly
                      onPress={() => onInspect(sample.clientEventId)}
                      size="sm"
                      variant="tertiary"
                    >
                      <Icon aria-hidden="true" icon={eyeIcon} width={18} height={18} />
                    </Button>
                  )}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
    </Table>
  );
}

function timingCells(data: Detail, locale: string, t: ReturnType<typeof useI18n>['t']): string[] {
  const format = (value: number | null) => (value === null ? '—' : value.toLocaleString(locale));
  const difference = (left: number | null, right: number | null) =>
    left === null || right === null ? null : left - right;
  const cells = [
    data.stopKeyToDeliveryMs,
    data.stopKeyToStopSentMs,
    data.stopSentToFinalReceivedMs,
    data.finalReceivedToDeliveryMs,
    difference(data.stopSentToFinalReceivedMs, data.stopReceivedToFinalSendMs),
    data.stopReceivedToFinalSendMs,
    data.tailMs,
    data.settlementMs,
  ].map(format);
  cells.splice(
    2,
    0,
    data.fileAsrEnabled == null ? '—' : t(data.fileAsrEnabled ? 'timing.yes' : 'timing.no'),
  );
  cells.push(format(data.audioDurationMs ?? null));
  return cells;
}

export function TimingDetails({ data }: { data: Detail | null }) {
  const { locale, t } = useI18n();
  return (
    <section className="timing-details">
      {!data ? (
        <EmptyState className="timing-empty">
          <Typography weight="semibold">{t('timing.empty')}</Typography>
          <Typography color="muted" type="body-sm">
            {t('groups.adjust')}
          </Typography>
        </EmptyState>
      ) : (
        <>
          <dl className="timing-identifiers">
            <div>
              <dt>{t('timing.client_event_id')}</dt>
              <dd>{data.clientEventId}</dd>
            </div>
            <div>
              <dt>{t('timing.user_id')}</dt>
              <dd>{data.userId}</dd>
            </div>
            <div>
              <dt>{t('timing.email')}</dt>
              <dd>{data.email ?? '—'}</dd>
            </div>
          </dl>
          <dl className="timing-identifiers">
            <div>
              <dt>{t('timing.mode')}</dt>
              <dd>{t(`mode.${data.productMode ?? data.mode}`)}</dd>
            </div>
            {data.mode === 'command' && (
              <div>
                <dt>{t('timing.intent')}</dt>
                <dd>{data.deliveryIntent ? t(`intent.${data.deliveryIntent}`) : '—'}</dd>
              </div>
            )}
            <div>
              <dt>{t('timing.outcome')}</dt>
              <dd>{t(outcomeLabels[data.outcome ?? 'delivered'])}</dd>
            </div>
            {data.outcome === 'failed' && (
              <div>
                <dt>{t('timing.failure_reason')}</dt>
                <dd>
                  {data.reason === 'audio_encoding_failed'
                    ? `${t('timing.audio_encoding_failed')} (${data.reason})`
                    : (data.reason ?? '—')}
                </dd>
              </div>
            )}
            <div>
              <dt>{t('timing.client_os')}</dt>
              <dd>{data.platform === null ? '—' : platformLabels[data.platform]}</dd>
            </div>
            {(['tailFullInputChars', 'tailFullOutputChars'] as const).map((field) => (
              <div key={field}>
                <dt>{timingColumnLabel(field, t)}</dt>
                <dd>{data[field] === null ? '—' : data[field].toLocaleString(locale)}</dd>
              </div>
            ))}
          </dl>
          <section className="admin-section" aria-label={t('timing.asr_attempts')}>
            <div className="admin-section-title">
              <Typography.Heading className="admin-section-heading" level={2}>
                {t('timing.asr_attempts')}
              </Typography.Heading>
            </div>
            <dl className="timing-identifiers">
              <div>
                <dt>{t('timing.realtime_asr_result')}</dt>
                <dd>{data.realtimeAsrResult ?? '—'}</dd>
              </div>
              <div>
                <dt>{t('timing.realtime_asr_failure_step')}</dt>
                <dd>{data.realtimeAsrFailureStep ?? '—'}</dd>
              </div>
              <div>
                <dt>{t('timing.realtime_grant_wait_ms')}</dt>
                <dd>
                  {data.realtimeGrantWaitMs == null
                    ? '—'
                    : `${data.realtimeGrantWaitMs.toLocaleString(locale)} ms${
                        // An unknown count stays unknown: never shown as a single request.
                        data.realtimeGrantAttempts == null
                          ? ''
                          : ` · ${t('timing.realtime_grant_attempts', { count: data.realtimeGrantAttempts.toLocaleString(locale) })}`
                      }`}
                </dd>
              </div>
              <div>
                <dt>{t('timing.asr_finish_wait_ms')}</dt>
                <dd>
                  {data.asrFinishWaitMs == null
                    ? '—'
                    : `${data.asrFinishWaitMs.toLocaleString(locale)} ms`}
                </dd>
              </div>
              <div>
                <dt>{t('timing.asr_finish_result')}</dt>
                <dd>{data.asrFinishResult ?? '—'}</dd>
              </div>
              <div>
                <dt>{t('timing.file_asr_wait_ms')}</dt>
                <dd>
                  {data.fileAsrWaitMs == null
                    ? '—'
                    : `${data.fileAsrWaitMs.toLocaleString(locale)} ms`}
                </dd>
              </div>
              <div>
                <dt>{t('timing.file_asr_failure_step')}</dt>
                <dd>{data.fileAsrFailureStep ?? '—'}</dd>
              </div>
              <div>
                <dt>{t('timing.file_asr_result')}</dt>
                <dd>{data.fileAsrResult ?? '—'}</dd>
              </div>
            </dl>
            <Typography color="muted" type="body-sm">
              {t('timing.asr_parallel_note')}
            </Typography>
          </section>
          <section className="admin-section">
            <div className="admin-section-title">
              <Typography.Heading className="admin-section-heading" level={2}>
                {t('timing.calls')}
              </Typography.Heading>
            </div>
            {data.mode === 'command' ? (
              <Typography color="muted" type="body-sm">
                {t('timing.command_scope')}
              </Typography>
            ) : data.calls === null ? (
              <Typography color="muted" type="body-sm">
                {t('timing.server_missing')}
              </Typography>
            ) : data.calls.length === 0 ? (
              <Typography color="muted" type="body-sm">
                {t('timing.calls_empty')}
              </Typography>
            ) : (
              <TimingCallsTable calls={data.calls} />
            )}
          </section>
        </>
      )}
    </section>
  );
}

/** When the filter list has not been retrieved, it is placed in the placeholder according to the currently visible list. */
export function TimingDetailSkeleton({
  columns = TIMING_COLUMNS,
}: {
  columns?: readonly AdminTimingSort[];
}) {
  const { t } = useI18n();
  return <TableSkeleton columns={columns.length + 2} label={t('timing.samples')} rows={5} />;
}
