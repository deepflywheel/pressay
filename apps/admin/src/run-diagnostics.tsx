import { useState } from 'react';
import { Button, Table, Typography } from '@heroui/react';
import {
  safeDiagnostics,
  type AdminFeedback,
  type GetAdminOverviewResponse,
} from '@pressay/contracts';
import { useI18n } from './i18n.js';
import './run-diagnostics.css';

type Snapshot = NonNullable<AdminFeedback['linkedDiagnostics']>;
export function reportTimeline(source: Snapshot | undefined) {
  const d = safeDiagnostics(source?.runDiagnostics) ?? source;
  const rows: Array<{ atMs: number; event: string; result?: string }> = [];
  const add = (atMs: unknown, event: string, result?: unknown) => {
    if (typeof atMs === 'number' && Number.isFinite(atMs))
      rows.push({ atMs, event, ...(typeof result === 'string' ? { result } : {}) });
  };
  if (source?.schemaVersion !== 1 || d?.schemaVersion !== 1) return rows;
  add(d.finishAtMs, 'finish_start');
  add(d.finishEndMs, 'finish_end', source?.asrFinishResult);
  add(d.slowNoticeMs, 'slow_notice');
  add(d.retryOfferedMs, 'retry_offered');
  add(d.refinementStartMs, 'refinement_start');
  add(d.refinementEndMs, 'refinement_end');
  if (Array.isArray(d.attempts))
    for (const a of d.attempts) {
      if (!a || typeof a.atMs !== 'number') continue;
      add(a.atMs, a.manual ? 'retry_start' : 'file_start');
      if (typeof a.durationMs === 'number')
        add(a.atMs + a.durationMs, a.manual ? 'retry_end' : 'file_end', a.result);
    }
  add(d.terminalMs, 'terminal');
  add(source?.stopKeyToDeliveryMs, 'delivery', source?.outcome);
  if (rows.length) rows.unshift({ atMs: 0, event: 'stop' });
  return rows.sort((a, b) => a.atMs - b.atMs);
}
export function DiagnosticPanel({
  local,
  linked,
}: {
  local?: Snapshot | undefined;
  linked?: Snapshot | undefined;
}) {
  const { t } = useI18n();
  const [copy, setCopy] = useState<'ok' | 'failed'>();
  if (!local && !linked) return null;
  const eventNames: Record<string, string> = {
    stop: t('diag.event.stop'),
    finish_start: t('diag.event.finish_start'),
    finish_end: t('diag.event.finish_end'),
    slow_notice: t('diag.event.slow_notice'),
    retry_offered: t('diag.event.retry_offered'),
    refinement_start: t('diag.event.refinement_start'),
    refinement_end: t('diag.event.refinement_end'),
    retry_start: t('diag.event.retry_start'),
    file_start: t('diag.event.file_start'),
    retry_end: t('diag.event.retry_end'),
    file_end: t('diag.event.file_end'),
    terminal: t('diag.event.terminal'),
    delivery: t('diag.event.delivery'),
  };
  const timeline = reportTimeline(linked?.runDiagnostics ? linked : (local ?? linked));
  const json = JSON.stringify({ schemaVersion: 1, local, linked, timeline }, null, 2);
  const download = () => {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pressay-diagnostics.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <details className="run-report">
      <summary>{t('diag.title')}</summary>
      <Typography type="body-sm">
        {local ? t('diag.local') : null}
        {local && linked ? ' · ' : null}
        {linked ? t('diag.linked') : null}
      </Typography>
      {timeline.length ? (
        <ol>
          {timeline.map(({ atMs, event, result }, i) => (
            <li key={i}>
              <code>+{atMs} ms</code> {eventNames[event] ?? event} {result ?? ''}
            </li>
          ))}
        </ol>
      ) : (
        <Typography type="body-sm">{t('diag.noTimeline')}</Typography>
      )}
      <div className="run-actions">
        <Button
          size="sm"
          onPress={() => {
            void (async () => {
              try {
                await navigator.clipboard.writeText(json);
                setCopy('ok');
              } catch {
                setCopy('failed');
              }
            })();
          }}
        >
          {t('diag.copy')}
        </Button>
        <Button size="sm" onPress={download}>
          {t('diag.download')}
        </Button>
        <span role="status">{copy ? t(copy === 'ok' ? 'diag.copied' : 'diag.failed') : null}</span>
      </div>
      <pre>{json}</pre>
    </details>
  );
}

export function ProviderHealth({
  data,
}: {
  data: Pick<GetAdminOverviewResponse, 'providerHealth'>;
}) {
  const { t, locale } = useI18n();
  if (!data.providerHealth?.length) return null;
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const ratio = (n: number, total: number) =>
    total ? percent.format(n / total) + ' (' + n + '/' + total + ')' : '—';
  const times = (values: number[] | null, count: number) =>
    count && values ? values.join(' / ') + ' (' + count + ')' : '—';
  return (
    <details className="run-report run-health">
      <summary>{t('diag.health')}</summary>
      <Typography type="body-sm">{t('diag.note')}</Typography>
      <Table variant="secondary">
        <Table.ScrollContainer className="run-scroll">
          <Table.Content aria-label={t('diag.health')}>
            <Table.Header>
              {(
                [
                  'source',
                  'samples',
                  'finish',
                  'slow',
                  'race',
                  'wins',
                  'rtFail',
                  'fileFail',
                  'dual',
                  'partial',
                  'retry',
                  'delivery',
                ] as const
              ).map((key) => (
                <Table.Column id={key} isRowHeader={key === 'source'} key={key}>
                  {t(`diag.${key}`)}
                </Table.Column>
              ))}
            </Table.Header>
            <Table.Body>
              {data.providerHealth.map((g, i) => (
                <Table.Row id={i} key={i}>
                  <Table.Cell>
                    {g.platform} · {g.version}
                    <span> · </span>
                    {g.provider} / {g.fileProvider}
                  </Table.Cell>
                  <Table.Cell>
                    {g.diagnosed} / {g.runs}
                  </Table.Cell>
                  <Table.Cell>{times(g.finishMs, g.finishSamples)}</Table.Cell>
                  <Table.Cell>{ratio(g.overSecond, g.finishSamples)}</Table.Cell>
                  <Table.Cell>{ratio(g.races, g.diagnosed)}</Table.Cell>
                  <Table.Cell>{ratio(g.fileWins, g.races)}</Table.Cell>
                  <Table.Cell>{ratio(g.realtimeFailures, g.realtimeAttempts)}</Table.Cell>
                  <Table.Cell>{ratio(g.fileFailures, g.fileAttempts)}</Table.Cell>
                  <Table.Cell>{ratio(g.dualFailures, g.runs)}</Table.Cell>
                  <Table.Cell>{ratio(g.partialDeliveries, g.diagnosed)}</Table.Cell>
                  <Table.Cell>{ratio(g.retrySuccesses, g.retries)}</Table.Cell>
                  <Table.Cell>{times(g.deliveryMs, g.deliverySamples)}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
    </details>
  );
}
