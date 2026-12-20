import React, { useState, useMemo } from 'react';
import { Button, Card, Meter } from '@heroui/react';
import { Icon } from '@iconify/react';
import people from '@iconify-icons/gravity-ui/persons';
import active from '@iconify-icons/gravity-ui/pulse';
import check from '@iconify-icons/gravity-ui/circle-check';
import writing from '@iconify-icons/gravity-ui/text';
import arrow from '@iconify-icons/gravity-ui/arrow-right';
import info from '@iconify-icons/gravity-ui/circle-info';
import { SectionHeading, Help, formatCount, Choice } from './parts.js';

import { Attention } from './accounts.js';
import type { AdminUser, GetAdminOverviewResponse, AdminTimingQuery } from '@pressay/contracts';
import { useI18n } from './i18n.js';
import './overview.css';

type Outcome = NonNullable<AdminTimingQuery['timingOutcome']>;
type TrendProps = { data: GetAdminOverviewResponse; onTiming?: (value: Outcome) => void };
const interval = 4 * 60 * 60 * 1000;
const percent = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(1) + '%' : '—');

// Unfiltered overview samples share the server's UTC week across versions.
export function weeklyVolume(data: GetAdminOverviewResponse, now: number) {
  const end = Date.parse(data.periodEndsAt);
  const snapshot = end - 42 * interval;
  const length = Math.max(1, Math.min(42, Math.floor((now - snapshot) / interval) + 1));
  const empty = () => Array<number>(length).fill(0);
  const groups = {
    all: empty(),
    delivered: empty(),
    failed: empty(),
    cancelled: empty(),
    empty: empty(),
  };
  for (const sample of data.deliverySamples) {
    if (!sample.startedAt) continue;
    const i = Math.floor((Date.parse(sample.startedAt) - snapshot) / interval);
    if (!Number.isFinite(i) || i < 0 || i >= length) continue;
    groups.all[i]!++;
    if (sample.outcome) groups[sample.outcome][i]!++;
  }
  return { groups, snapshot };
}
function Trend({ data, onTiming }: TrendProps) {
  const { locale, t } = useI18n();
  const [what, setWhat] = useState<Outcome>('all');
  const [at, setAt] = useState<number | null>(null);
  const [now] = useState(() => Date.now());
  const { groups, snapshot } = useMemo(() => weeklyVolume(data, now), [data, now]);
  const total = groups.all.reduce((a, b) => a + b, 0);
  const last = groups.all.length - 1;
  const tick = new Intl.DateTimeFormat(locale, {
    month: 'numeric',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const list = groups[what],
    sum = list.reduce((a, b) => a + b, 0);
  const names = {
    all: t('timing.all_results'),
    delivered: t('timing.delivered'),
    failed: t('timing.failed'),
    cancelled: t('timing.cancelled'),
    empty: t('timing.empty_outcome'),
  };

  const max = Math.max(1, ...list);
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(max)) - 1);
  const top = Math.ceil(max / (4 * unit)) * 4 * unit;
  const Y = (n: number) => 100 - (list[n]! / top) * 100;
  const X = (n: number) => (last === 0 ? 0 : (n / last) * 100);
  const tangent = (i: number) => {
    if (i <= 0 || i === list.length - 1) return 0;
    const a = Y(i) - Y(i - 1),
      b = Y(i + 1) - Y(i);
    return a * b > 0 ? (2 * a * b) / (a + b) : 0;
  };
  const dx = X(1) / 3;
  const shape = list
    .map((n, i) =>
      i
        ? ' C ' +
          (X(i - 1) + dx) +
          ' ' +
          (Y(i - 1) + tangent(i - 1) / 3) +
          ' ' +
          (X(i) - dx) +
          ' ' +
          (Y(i) - tangent(i) / 3) +
          ' ' +
          X(i) +
          ' ' +
          Y(i)
        : 'M 0 ' + Y(0),
    )
    .join('');
  const tooltip =
    at == null
      ? ''
      : new Date(snapshot + at * interval).toISOString().slice(5, 16).replace('T', '  ');
  return (
    <Card className="panel trend">
      <div className="between">
        <div className="row gap-1">
          <SectionHeading>{t('trend.title')}</SectionHeading>
          <Help label={t('trend.about')}>{t('trend.note')}</Help>
        </div>
        <Choice<Outcome>
          label={t('timing.outcome')}
          options={names}
          value={what}
          onChange={setWhat}
          compact
        />
      </div>
      <div className="trend-kpi">
        <span className="major">{formatCount(sum)}</span>
        <span className="muted">{t('trend.period')}</span>
      </div>
      <div className="plotspace">
        <div
          className="plot"
          tabIndex={0}
          role="img"
          aria-label={t('trend.volume')}
          onPointerMove={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            setAt(Math.min(last, Math.max(0, Math.round(((e.clientX - b.left) / b.width) * last))));
          }}
          onPointerLeave={() => setAt(null)}
          onFocus={() => setAt(last)}
          onBlur={() => setAt(null)}
          onKeyDown={(e) => {
            if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
              e.preventDefault();
              setAt((p) =>
                Math.max(0, Math.min(last, (p ?? last) + (e.key === 'ArrowLeft' ? -1 : 1))),
              );
            }
          }}
        >
          {[0, 1, 2, 3, 4].map((i) => (
            <div className="gridline" style={{ top: i * 25 + '%' }} key={i}>
              <span>{formatCount(((4 - i) * top) / 4)}</span>
            </div>
          ))}
          <svg
            aria-hidden="true"
            className="graph"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {last > 0 && <path d={shape + ' L100 100 L0 100Z'} fill="var(--accent-soft)" />}
            <path
              d={shape}
              fill="none"
              vectorEffect="non-scaling-stroke"
              stroke="var(--accent)"
              strokeWidth="2.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {list.map(
            (_, n) =>
              n % 6 === 0 && (
                <span
                  key={n}
                  className={n % 12 === 0 ? 'date-label' : 'date-label alternate'}
                  style={{ left: X(n) + '%' }}
                >
                  {tick.format(snapshot + n * interval)}
                </span>
              ),
          )}
          {at != null && (
            <>
              <i className="probe" style={{ left: X(at) + '%' }} />
              <div
                className="tip"
                role="status"
                style={{ left: 'clamp(78px,' + X(at) + '%,100% - 78px)', top: Y(at) + '%' }}
              >
                <span>{tooltip} UTC</span>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span>{names[what]}</span>
                  <b>{formatCount(list[at])}</b>
                </div>
              </div>
            </>
          )}
          <span className="spot" style={{ left: X(at ?? last) + '%', top: Y(at ?? last) + '%' }} />
        </div>
      </div>
      <div className="trend-foot between">
        <div className="row">
          <span className="swatch" />
          <span className="muted">{what === 'all' ? t('trend.delivered') : t('trend.share')}</span>
          <b>{percent(what === 'all' ? groups.delivered.reduce((a, b) => a + b) : sum, total)}</b>
        </div>
        {onTiming && (
          <Button variant="ghost" size="sm" onPress={() => onTiming(what)}>
            {t('trend.diagnose')}
            <Icon icon={arrow} width={14} />
          </Button>
        )}
      </div>
    </Card>
  );
}

function Observation({
  observation,
}: {
  observation: GetAdminOverviewResponse['dictationObservation'];
}) {
  const { t } = useI18n();
  const [at, setAt] = useState(-1);
  const { total, unmodified, modified } = observation;
  const confirmed = unmodified + modified;
  const unknown = total - confirmed;
  const data = [unmodified, modified, unknown];
  const totalEdited = percent(unmodified, confirmed);
  const missingRate = percent(unknown, total);
  const colors = ['var(--chart-3)', 'var(--chart-5)', 'var(--surface-tertiary)'];
  const labels = [t('quality.unmodified'), t('quality.modified'), t('quality.unknown')];
  return (
    <Card className="panel donut">
      <div className="between">
        <div className="row gap-1">
          <SectionHeading>{t('quality.title')}</SectionHeading>
          <Help label={t('quality.def')}>{t('quality.note')}</Help>
        </div>
        <span className="sub">{t('groups.week')}</span>
      </div>
      <div
        className="quality-circle"
        role="img"
        aria-label={t('metric.dictation_zero_edit') + ' ' + totalEdited}
      >
        <svg viewBox="0 0 180 180">
          {!confirmed && (
            <circle cx="90" cy="90" r="77" fill="none" stroke={colors[2]} strokeWidth={16} />
          )}
          {data.slice(0, 2).map((n, i) => {
            if (!n) return null;
            const len = (n / confirmed) * 100;
            const a = i === 0 ? 0 : 100 - len;
            const gap = len === 100 ? 0 : Math.min(0.9, len / 2);
            return (
              <circle
                key={i}
                cx="90"
                cy="90"
                r="77"
                fill="none"
                stroke={colors[i]}
                strokeWidth={at === i ? 20 : 16}
                pathLength="100"
                strokeDasharray={len - gap + ' ' + (100 - len + gap)}
                strokeDashoffset={-a - gap / 2}
                transform="rotate(-90 90 90)"
                onPointerEnter={() => setAt(i)}
                onPointerLeave={() => setAt(-1)}
              />
            );
          })}
        </svg>
        <div className="hub">
          <span className="major">{at >= 0 ? formatCount(data[at]) : totalEdited}</span>
          <span className="muted">{at >= 0 ? labels[at] : t('quality.rate')}</span>
        </div>
      </div>
      <div className="legend">
        {data.map((v, i) => (
          <div
            key={i}
            className="between"
            onPointerEnter={() => setAt(i)}
            onPointerLeave={() => setAt(-1)}
          >
            <div className="row">
              <i className="swatch" style={{ background: colors[i] }} />
              {labels[i]}
              {i === 2 && <span className="sub">{missingRate}</span>}
            </div>
            <b>{formatCount(v)}</b>
          </div>
        ))}
      </div>
    </Card>
  );
}

function Pro({ data }: { data: GetAdminOverviewResponse }) {
  const { t } = useI18n();
  const values = [data.betaProGrantCount, data.monthlyProUsersTotal, data.yearlyProUsersTotal];
  const labels = [
    t('metric.beta_pro_grants'),
    t('metric.monthly_pro_total'),
    t('metric.yearly_pro_total'),
  ];
  const max = Math.max(1, ...values.map((n) => n ?? 0));
  return (
    <Card className="panel prodata">
      <div className="between">
        <SectionHeading>{t('overview.pro')}</SectionHeading>
        <span className="sub">{t('overview.life')}</span>
      </div>
      {values.map((n, i) => (
        <div className="pro-row" key={i}>
          <div className="between">
            <span>{labels[i]}</span>
            <b>{formatCount(n)}</b>
          </div>
          {n !== undefined && (
            <Meter aria-label={labels[i]} maxValue={max} value={n} size="sm">
              <Meter.Track>
                <Meter.Fill style={{ background: 'var(--chart-' + (3 + i) + ')' }} />
              </Meter.Track>
            </Meter>
          )}
        </div>
      ))}
      <div className="note-line">
        <Icon icon={info} width={14} />
        <span>{t('metric.pro_total_help')}</span>
      </div>
    </Card>
  );
}
export function Overview({
  data,
  users,
  onTiming,
  onWatch,
}: TrendProps & { users: AdminUser[]; onWatch?: () => void }) {
  const { t } = useI18n();
  const metrics = [
    [people, t('overview.total'), data.totalUsers, t('overview.registered')],
    [active, t('overview.active'), data.activeUsersLast7Days, t('overview.days')],
    [check, t('overview.direct'), data.directDeliverySuccesses, t('overview.days')],
    [
      writing,
      t('overview.words'),
      data.wordsThisPeriod,
      t('overview.runs', { runs: formatCount(data.runsThisPeriod) }),
    ],
  ] as const;
  return (
    <div className="stack overview">
      <div className="kpi-grid">
        {metrics.map(([icon, title, val, meta], idx) => (
          <Card<'article'>
            render={(props) => <article {...props} />}
            className="panel kpi"
            key={idx}
          >
            <div className="between">
              <span>{title}</span>
              <span className="kpi-icon">
                <Icon icon={icon} width={18} />
              </span>
            </div>
            <div className="major">{formatCount(val)}</div>
            <div className="sub">{meta}</div>
          </Card>
        ))}
      </div>
      <div className="pair">
        <Trend data={data} onTiming={onTiming} />
        <Observation observation={data.dictationObservation} />
      </div>
      <div className="pair lower">
        <Attention users={users} exhausted={data.quotaExhaustedUsers} onWatch={onWatch} />
        <Pro data={data} />
      </div>
    </div>
  );
}
