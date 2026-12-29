import { ProviderHealth } from './run-diagnostics.js';
import { Button, Card, Chip, Modal, Typography } from '@heroui/react';
import { Icon } from '@iconify/react';
import arrow from '@iconify-icons/gravity-ui/arrow-right';
import info from '@iconify-icons/gravity-ui/circle-info';
import delivered from '@iconify-icons/gravity-ui/circle-check';
import failed from '@iconify-icons/gravity-ui/circle-xmark';
import cancelled from '@iconify-icons/gravity-ui/circle-minus';
import silent from '@iconify-icons/gravity-ui/microphone-slash';
import type { AdminTimingQuery, GetAdminOverviewResponse } from '@pressay/contracts';
import React, { useState } from 'react';
import { useI18n } from './i18n.js';

type Overview = GetAdminOverviewResponse;
type Mode = NonNullable<AdminTimingQuery['timingMode']>;
export type TimingOutcome = Exclude<AdminTimingQuery['timingOutcome'], 'all' | undefined>;

const outcomeIcons = { delivered, failed, cancelled, empty: silent };
const percentiles = ['p50', 'p95', 'p99', 'max'] as const;

function Distribution({ data }: { data: Overview }) {
  const { locale, t } = useI18n();
  const series = [data.stopKeyToTerminalMs, data.stopKeyToStopSentMs];
  const maximum = Math.max(1, ...series.map((item) => item?.maxMs ?? 0));
  const interval = maximum > 400 ? 100 : maximum > 50 ? 25 : 1;
  const step = Math.ceil(maximum / 4 / interval) * interval;
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return (
    <Card className="panel lat-chart">
      <div className="between">
        <Typography.Heading level={2}>{t('timing.percentiles')}</Typography.Heading>
        <span className="muted">{t('timing.units')}</span>
      </div>
      <div className="lat-legend">
        <span>
          <i className="lat-fill-0" />
          {t('timing.outcome_latency')}
        </span>
        <span>
          <i className="lat-fill-1" />
          {t('timing.stop_latency')}
        </span>
      </div>
      <div className="lat-graph" role="group" aria-label={t('timing.percentiles')}>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} aria-hidden="true" className="lat-axis" style={{ bottom: i * 25 + '%' }}>
            <span>{formatter.format(step * i)}</span>
          </div>
        ))}
        {percentiles.map((key) => (
          <div key={key} className="lat-group">
            <span className="lat-axis-title">{key === 'max' ? 'Max' : key.toUpperCase()}</span>
            {series.map((item, index) => {
              const duration = item?.[`${key}Ms`];
              const value = duration == null ? '—' : formatter.format(duration);
              const name =
                index === 0
                  ? t(key === 'max' ? 'latency.maximum' : `latency.${key}`)
                  : t(`latency.stop_sent_${key}`);
              const desc = `${name} · ${value}`;
              return (
                <div className="lat-track" key={index} role="img" aria-label={desc} title={desc}>
                  <div
                    className={`lat-bar lat-fill-${index}`}
                    style={
                      { '--amount': ((duration ?? 0) * 25) / step + '%' } as React.CSSProperties
                    }
                  >
                    <span data-metric-value>{value}</span>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <Typography type="body-sm" color="muted">
        {t('timing.scope_note')}
      </Typography>
    </Card>
  );
}

function Definitions({ mode }: { mode: Mode }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" onPress={() => setOpen(true)}>
        <Icon aria-hidden="true" icon={info} width={15} />
        {t('timing.definitions')}
      </Button>
      <Modal.Backdrop isOpen={open} onOpenChange={setOpen}>
        <Modal.Container size="md">
          <Modal.Dialog>
            <Modal.CloseTrigger aria-label={t('common.close')} />
            <Modal.Header>
              <Modal.Heading>{t('timing.definitions')}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="lat-note">
              <Typography weight="semibold">{t('groups.samples')}</Typography>
              <Typography color="muted" type="body-sm">
                {t('timing.sample_definition')}
              </Typography>
              <Typography color="muted" type="body-sm">
                {t('timing.delivery_definition')} {t('timing.failure_definition')}
              </Typography>
              <Typography weight="semibold">{t('timing.percentiles')}</Typography>
              <Typography color="muted" type="body-sm">
                {t('timing.percentile_definition')}
              </Typography>
              <Typography weight="semibold">{t('groups.diagnostics')}</Typography>
              <Typography color="muted" type="body-sm">
                {t('timing.diagnostics_definition')}
              </Typography>
              <Typography color="muted" type="body-sm">
                {t(mode === 'command' ? 'timing.command_scope' : 'timing.mode_scope', {
                  mode: t(`mode.${mode}`),
                })}
              </Typography>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}

export function TimingSummary({
  data,
  mode,
  onInspect,
}: {
  data: Overview;
  mode: Mode;
  onInspect?(outcome: TimingOutcome): void;
}) {
  const { locale, t } = useI18n();
  const command = mode === 'command';
  const modeName = { mode: t(`mode.${mode}`) };
  const outcomes: Array<[TimingOutcome, string, number | undefined, string]> = [
    [
      'delivered',
      t('timing.delivered'),
      data.stopKeyToDeliveryMs.sampleCount,
      mode === 'dictation' ? t('latency.sample_count') : t('timing.mode_delivered', modeName),
    ],
    [
      'failed',
      t('timing.failed'),
      data.stopKeyToFailedMs.sampleCount,
      mode === 'dictation' ? t('failure_latency.sample_count') : t('timing.mode_failed', modeName),
    ],
    [
      'cancelled',
      t('timing.cancelled'),
      data.dictationCancelledSampleCount,
      mode === 'dictation'
        ? t('latency.dictation_cancelled_count')
        : t('timing.mode_cancelled', modeName),
    ],
    [
      'empty',
      t('timing.empty_outcome'),
      data.dictationEmptySampleCount,
      mode === 'dictation' ? t('latency.dictation_empty_count') : t('timing.mode_empty', modeName),
    ],
  ];
  const total = outcomes.every(([, , count]) => count != null)
    ? outcomes.reduce((sum, [, , count]) => sum + (count ?? 0), 0)
    : null;
  const percent = new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const encodingFailedCount = new Set(
    data.deliverySamples
      .filter((sample) => sample.outcome === 'failed' && sample.reason === 'audio_encoding_failed')
      .map((sample) => sample.clientEventId),
  ).size;
  const diagnostics: Array<[string, number | undefined]> = [
    [t('timing.fallback'), data.fileAsrEnabledSampleCount],
    [t('timing.opus'), encodingFailedCount],
    [t('timing.llm_failure'), command ? undefined : data.llmFailedDeliverySampleCount],
    [t('timing.llm_timeout'), command ? undefined : data.llmTimeoutDeliverySampleCount],
    [t('timing.llm_retry'), command ? undefined : data.llmRetryDeliverySampleCount],
    [
      t('timing.slow_insert'),
      command ? undefined : data.finalReceivedToDeliveryOver100MsSampleCount,
    ],
    [t('timing.slow_network'), command ? undefined : data.networkTransferOver400MsSampleCount],
  ];
  return (
    <div className="lat-summary">
      <Card className="panel lat-sample-counts">
        <div className="between">
          <div className="row">
            <Typography.Heading level={2}>{t('groups.samples')}</Typography.Heading>
            <Chip size="sm" variant="soft">
              {total?.toLocaleString(locale) ?? '—'}
            </Chip>
          </div>
          <Definitions mode={mode} />
        </div>
        <div className="lat-outcomes">
          {outcomes.map(([id, label, count, description]) => (
            <Button
              key={id}
              variant="ghost"
              className="lat-outcome"
              isDisabled={!count || !onInspect}
              onPress={() => onInspect?.(id)}
            >
              <span className="lat-title" aria-hidden="true">
                <Icon icon={outcomeIcons[id]} className={`lat-icon-${id}`} width={17} />
                {label}
                <Icon icon={arrow} width={13} />
              </span>
              <span className="sr-only">{description}</span>
              <span className="lat-stat">
                <b data-metric-value>{count?.toLocaleString(locale) ?? '—'}</b>
                <span>{total && count != null ? percent.format(count / total) : '—'}</span>
              </span>
            </Button>
          ))}
        </div>
      </Card>
      <ProviderHealth data={data} />
      <Distribution data={data} />
      <Card className="panel lat-diags">
        <div className="between">
          <Typography.Heading level={2}>{t('groups.diagnostics')}</Typography.Heading>
          <span className="muted">{t('timing.sample_total')}</span>
        </div>
        <dl className="lat-measures">
          {diagnostics.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd data-metric-value>{value?.toLocaleString(locale) ?? '—'}</dd>
            </div>
          ))}
        </dl>
      </Card>
      {command && (
        <Typography type="body-sm" color="muted" className="lat-scope">
          {t('timing.command_scope')}
        </Typography>
      )}
    </div>
  );
}
