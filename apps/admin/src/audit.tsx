import { Card, Chip, EmptyState, Typography } from '@heroui/react';
import archive from '@iconify-icons/gravity-ui/archive';
import arrow from '@iconify-icons/gravity-ui/arrow-right';
import flag from '@iconify-icons/gravity-ui/flag';
import funnel from '@iconify-icons/gravity-ui/funnel';
import gear from '@iconify-icons/gravity-ui/gear-branches';
import receipt from '@iconify-icons/gravity-ui/receipt';
import trash from '@iconify-icons/gravity-ui/trash-bin';
import audio from '@iconify-icons/gravity-ui/volume';
import { Icon, type IconifyIcon } from '@iconify/react';
import { ADMIN_AUDIT_LOG_LIMIT, type AdminAuditLog } from '@pressay/contracts';
import { useState } from 'react';

import { FEEDBACK_AUDIO_STATE_LABELS } from './feedback.js';
import { useI18n, type MessageKey } from './i18n.js';
import {
  Choice,
  DataTable,
  Drill,
  formatUtc,
  Facts,
  SectionHeading,
  Help,
  Pages,
  Search,
  DetailDrawer,
} from './parts.js';
import './audit.css';

type Action = AdminAuditLog['action'];
type Translate = ReturnType<typeof useI18n>['t'];

const actions = {
  quota_override_set: [archive, 'audit.adjust', 'audit.account_target'],
  quota_override_revoked: [archive, 'audit.revoke', 'audit.account_target'],
  speech_policy_updated: [gear, 'audit.speech_policy', 'audit.speech_target'],
  billing_operation: [receipt, 'audit.billing_operation', 'audit.billing_target'],
  feedback_audio_accessed: [audio, 'audit.feedback_audio', 'audit.feedback_target'],
  feedback_deleted: [trash, 'audit.feedback_deleted', 'audit.feedback_target'],
  feature_flag_updated: [flag, 'audit.feature_flag_updated', 'audit.feature_flag_target'],
} as const satisfies Record<Action, readonly [IconifyIcon, MessageKey, MessageKey]>;

const target = (log: AdminAuditLog, t: Translate) => log.targetEmail ?? t(actions[log.action][2]);
const stamp = (date: string) =>
  new Date(date)
    .toISOString()
    .replace('T', ' ')
    .replace(/(?:\.000)?Z$/u, ' UTC');
const pageSize = 10;

function ActionLabel({ action }: { action: Action }) {
  const { t } = useI18n();
  const [icon, label] = actions[action];
  return (
    <div className="row audit-event">
      <span className="audit-art" data-kind={action}>
        <Icon aria-hidden="true" icon={icon} width={16} />
      </span>
      <span>{t(label)}</span>
    </div>
  );
}

function summary({ action, before, after, reason }: AdminAuditLog, t: Translate) {
  if (action === 'feedback_audio_accessed') return '';
  if (before && 'enabledProviderIds' in before && after && 'enabledProviderIds' in after) {
    const changes = [
      ...after.enabledProviderIds
        .filter((id) => !before.enabledProviderIds.includes(id))
        .map((id) => t('audit.enabled', { id })),
      ...before.enabledProviderIds
        .filter((id) => !after.enabledProviderIds.includes(id))
        .map((id) => t('audit.disabled', { id })),
    ];
    if (changes.length) return changes.join(' · ');
  }
  return reason;
}

function snapshotId(snapshot: AdminAuditLog['before']) {
  if (!snapshot) return '';
  if ('feedbackId' in snapshot) return snapshot.feedbackId;
  if ('businessKey' in snapshot) return snapshot.businessKey;
  if ('key' in snapshot) return snapshot.key;
  return '';
}

// Use only the known snapshot fields. Feedback bodies and playback URLs are never part of this view.
function snapshotFields(value: AdminAuditLog['before'], t: Translate, locale: string) {
  const fields = new Map<MessageKey, string>();
  if (!value) return fields;
  if ('revision' in value) {
    fields.set('audit.revision', value.revision.toLocaleString(locale));
    fields.set('audit.providers', value.enabledProviderIds.join(', ') || t('audit.no_providers'));
  } else if ('enabled' in value) {
    fields.set('audit.flag', value.key);
    fields.set('audit.state', t(value.enabled ? 'speech.enabled' : 'speech.disabled'));
  } else if ('businessKey' in value) {
    fields.set('audit.environment', value.environment);
    fields.set('audit.business', value.businessKey);
    fields.set('audit.operation', value.operation);
    fields.set('audit.state', value.state);
    if (value.amountMinor !== null)
      fields.set('audit.amount', value.amountMinor.toLocaleString(locale));
    if (value.effectiveAt) fields.set('audit.effective', stamp(value.effectiveAt));
    if (value.reference) fields.set('audit.reference', value.reference);
  } else if ('wordsLimitPerPeriod' in value) {
    fields.set('audit.word_limit', value.wordsLimitPerPeriod.toLocaleString(locale));
    if (value.expiresAt) fields.set('audit.expires', stamp(value.expiresAt));
    fields.set('audit.original_reason', value.reason);
    fields.set('audit.updated', stamp(value.updatedAt));
  }
  return fields;
}

function Snapshot({ log }: { log: AdminAuditLog }) {
  const { locale, t } = useI18n();
  if (log.action === 'feedback_audio_accessed' || log.action === 'feedback_deleted') {
    const feedback = log.before && 'feedbackId' in log.before ? log.before : null;
    return (
      <section>
        <Typography.Heading level={3}>{t('audit.feedback_at_action')}</Typography.Heading>
        <Facts
          rows={[
            [t('feedback.field_id'), feedback?.feedbackId ?? '—'],
            [
              t('feedback.col_audio'),
              feedback ? t(FEEDBACK_AUDIO_STATE_LABELS[feedback.audioState]) : '—',
            ],
          ]}
        />
        <div className="muted mt-3">
          {t(
            log.action === 'feedback_audio_accessed'
              ? 'audit.playback_hint'
              : 'audit.deletion_hint',
          )}
        </div>
      </section>
    );
  }
  const before = snapshotFields(log.before, t, locale);
  const after = snapshotFields(log.after, t, locale);
  const fields = [...new Set([...before.keys(), ...after.keys()])];
  const changed = fields.filter((key) => before.get(key) !== after.get(key));
  const unchanged = fields.filter((key) => before.get(key) === after.get(key));
  return (
    <section>
      <Typography.Heading level={3}>{t('audit.changes')}</Typography.Heading>
      {changed.length ? (
        <div className="audit-diff">
          <div className="audit-compare muted">
            <span>{t('audit.before')}</span>
            <span />
            <span>{t('audit.after')}</span>
          </div>
          {changed.map((key) => (
            <div key={key} className="audit-delta">
              <div className="sub">{t(key)}</div>
              <div className="audit-compare">
                <span>{before.get(key) ?? '—'}</span>
                <Icon icon={arrow} width={15} className="text-muted" aria-hidden="true" />
                <span className="font-semibold">{after.get(key) ?? '—'}</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="muted">{t('audit.no_changes')}</div>
      )}
      {unchanged.length > 0 && <Facts rows={unchanged.map((key) => [t(key), before.get(key)])} />}
      {(log.action === 'quota_override_set' || log.action === 'quota_override_revoked') && (
        <div className="muted mt-3">{t('audit.retired')}</div>
      )}
    </section>
  );
}

function AuditDetail({ log }: { log: AdminAuditLog }) {
  const { t } = useI18n();
  return (
    <>
      <section>
        <div className="mb-3">
          <ActionLabel action={log.action} />
        </div>
        <Facts
          rows={[
            [t('audit.actor'), log.actorEmail],
            [t('audit.target'), target(log, t)],
            [t('audit.time'), stamp(log.createdAt)],
          ]}
        />
      </section>
      {log.action !== 'feedback_audio_accessed' && (
        <section>
          <Typography.Heading level={3}>{t('audit.reason')}</Typography.Heading>
          <div className="well whitespace-pre-wrap" translate="no" dir="auto">
            {log.reason}
          </div>
        </section>
      )}
      <Snapshot log={log} />
      <section className="audit-meta sub">
        <div>
          {t('audit.type')} · {log.action}
        </div>
        <div>
          {t('audit.id')} · {log.id}
        </div>
      </section>
    </>
  );
}

export function Audit({ logs }: { logs: AdminAuditLog[] }) {
  const { t, locale } = useI18n();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [chosen, choose] = useState<string | null>(null);
  const selected = logs.find((log) => log.id === chosen);
  const needle = query.trim().toLowerCase();
  const options = {
    all: t('audit.all'),
    ...Object.fromEntries(Object.entries(actions).map(([key, [, label]]) => [key, t(label)])),
  };
  const list = logs.filter((log) => {
    if (filter !== 'all' && log.action !== filter) return false;
    return [
      log.actorEmail,
      target(log, t),
      log.id,
      log.action,
      t(actions[log.action][1]),
      log.reason,
      summary(log, t),
      snapshotId(log.before),
      snapshotId(log.after),
    ]
      .join(' ')
      .toLowerCase()
      .includes(needle);
  });
  const activePage = Math.min(page, Math.max(1, Math.ceil(list.length / pageSize)));
  const rows = list.slice((activePage - 1) * pageSize, activePage * pageSize).map((log) => {
    const note =
      log.before && 'feedbackId' in log.before
        ? t('audit.feedback_snapshot', {
            id: log.before.feedbackId,
            audio: t(FEEDBACK_AUDIO_STATE_LABELS[log.before.audioState]),
          })
        : null;
    return {
      id: log.id,
      cells: [
        <div>
          <ActionLabel action={log.action} />
          <div className="audit-compact sub">{formatUtc(log.createdAt, locale, true)} UTC</div>
        </div>,
        <div className="audit-target">
          <div>{target(log, t)}</div>
          {log.action !== 'feedback_audio_accessed' && (
            <div className="sub" translate="no" dir="auto">
              {summary(log, t)}
            </div>
          )}
          {note && <div className="sub">{note}</div>}
          <div className="audit-compact sub">
            {t('audit.actor')} · {log.actorEmail}
          </div>
        </div>,
        log.actorEmail,
        formatUtc(log.createdAt, locale, true),
        <Drill
          label={t('audit.inspect', { time: stamp(log.createdAt) })}
          go={() => choose(log.id)}
        />,
      ],
    };
  });
  return (
    <Card className="panel data-view audit-pane">
      <div className="between">
        <div className="row">
          <SectionHeading>{t('audit.recent')}</SectionHeading>
          <Chip size="sm" variant="soft">
            {list.length.toLocaleString(locale)}
          </Chip>
          <Help label={t('audit.scope')}>
            {t('audit.scope_note', { count: ADMIN_AUDIT_LOG_LIMIT })}
          </Help>
        </div>
        <div className="row audit-tools">
          <Search
            label={t('audit.search')}
            query={query}
            onChange={(value) => {
              setQuery(value);
              setPage(1);
            }}
          />
          <Choice
            value={filter}
            label={t('audit.filter')}
            icon={funnel}
            options={options}
            onChange={(value) => {
              setFilter(value);
              setPage(1);
            }}
          />
        </div>
      </div>
      {!logs.length ? (
        <EmptyState>{t('audit.empty')}</EmptyState>
      ) : (
        <DataTable
          min={0}
          name={t('nav.audit')}
          cols={[
            t('audit.action'),
            t('audit.summary'),
            t('audit.actor'),
            t('audit.time') + ' · UTC',
            '',
          ]}
          rows={rows}
          onRow={choose}
        />
      )}
      <Pages page={activePage} setPage={setPage} total={list.length} size={pageSize} />
      <DetailDrawer title={t('audit.detail')} open={!!selected} onClose={() => choose(null)}>
        {selected && <AuditDetail log={selected} />}
      </DetailDrawer>
    </Card>
  );
}
