import React, { useEffect, useRef, useState } from 'react';
import { Button, Chip, Card, Meter, EmptyState, Typography } from '@heroui/react';
import { Icon } from '@iconify/react';
import copy from '@iconify-icons/gravity-ui/copy';
import arrow from '@iconify-icons/gravity-ui/arrow-right';
import filters from '@iconify-icons/gravity-ui/sliders';
import {
  Choice,
  formatCount,
  formatUtc,
  AvatarText,
  SectionHeading,
  DetailDrawer,
  Facts,
  Search,
  DataTable,
  Drill,
  Pages,
} from './parts.js';

import { useI18n, type MessageKey } from './i18n.js';
import { ENTITLEMENT_CHIP_COLORS, StatusChip } from './ui.js';
import { ENTITLEMENT_SOURCE_LABELS } from './api.js';
import type { AdminUser } from '@pressay/contracts';
type AccountProps = { user: AdminUser };
function quota(user: AdminUser) {
  const limit = user.wordsLimitPerPeriod;
  if (limit === null) return null;
  return limit === 0 ? 100 : Math.min(100, Math.floor((100 * user.wordsUsedThisPeriod) / limit));
}
function watch(user: AdminUser) {
  return (quota(user) ?? 0) >= 80;
}
function Plan({ user }: AccountProps) {
  const { t } = useI18n();
  return (
    <StatusChip color={ENTITLEMENT_CHIP_COLORS[user.entitlementSource]}>
      {t(ENTITLEMENT_SOURCE_LABELS[user.entitlementSource])}
    </StatusChip>
  );
}
function Bar({ user }: AccountProps) {
  const { t } = useI18n();
  const v = quota(user);
  if (v === null) return null;
  return (
    <div className="quota-fill row">
      <Meter
        size="sm"
        color={v === 100 ? 'danger' : 'accent'}
        aria-label={t('users.quota_used')}
        value={v}
      >
        <Meter.Track>
          <Meter.Fill />
        </Meter.Track>
      </Meter>
      <span className={v === 100 ? 'text-danger' : ''}>{v}%</span>
    </div>
  );
}
function Identity({ user }: AccountProps) {
  return (
    <div className="row">
      <AvatarText index={user.email.codePointAt(0) ?? 0} name={user.email} />
      <span>{user.email}</span>
    </div>
  );
}
function Usage({ words: n, runs: m }: { words: number; runs: number }) {
  const { t } = useI18n();
  return (
    <div>
      <div>
        {formatCount(n)} {t('common.words')}
      </div>
      <div className="sub">
        {formatCount(m)} {t('common.runs')}
      </div>
    </div>
  );
}
function UserSheet({ user, close }: { user: AdminUser | null; close(): void }) {
  const { t, locale } = useI18n();

  const [notice, notify] = useState('');
  return (
    <DetailDrawer title={t('users.details')} open={!!user} onClose={close}>
      {user && (
        <>
          <section>
            <div className="between mb-3">
              <div className="font-semibold">
                <Identity user={user} />
              </div>
              <Plan user={user} />
            </div>
            <div className="row sub">
              <span>{user.id}</span>
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                aria-label={t('users.id_copy')}
                onPress={async () => {
                  try {
                    await navigator.clipboard.writeText(user.id);
                    notify(t('users.id_copied'));
                  } catch {
                    notify(t('users.id_manual'));
                  }
                }}
              >
                <Icon icon={copy} width={14} />
              </Button>
            </div>
            {notice && (
              <span role="status" className="sub">
                {notice}
              </span>
            )}
          </section>
          <section className="well">
            <div className="between">
              <span>{t('users.weekly')} · UTC</span>
              <span className="muted">
                {formatCount(user.runsThisPeriod)} {t('common.runs')}
              </span>
            </div>
            <div className="my-3">
              <span className="major">{formatCount(user.wordsUsedThisPeriod)}</span>{' '}
              <span className="muted">
                /{' '}
                {user.wordsLimitPerPeriod === null
                  ? t('common.unlimited')
                  : formatCount(user.wordsLimitPerPeriod) + ' ' + t('common.words')}
              </span>
            </div>
            {user.wordsLimitPerPeriod !== null && (
              <>
                <Bar user={user} />
                <div className="sub mt-3">
                  {t('users.remaining', { words: formatCount(user.wordsRemainingThisPeriod) })}
                </div>
              </>
            )}
          </section>
          <section>
            <Typography.Heading level={3}>{t('users.account')}</Typography.Heading>
            <Facts
              rows={[
                [t('users.source'), t(ENTITLEMENT_SOURCE_LABELS[user.entitlementSource])],
                [t('users.total'), <Usage words={user.totalWords} runs={user.totalRuns} />],
                [t('users.created'), formatUtc(user.createdAt, locale) + ' UTC'],
                [
                  t('users.last_active'),
                  user.lastActiveAt ? formatUtc(user.lastActiveAt, locale) + ' UTC' : '—',
                ],
              ]}
            />
          </section>
          <div className="muted">{t('users.terms')}</div>
        </>
      )}
    </DetailDrawer>
  );
}
export function Attention({
  users,
  usersError,
  exhausted,
  onWatch,
  onPreviewVisible,
}: {
  users: AdminUser[] | null;
  usersError?: MessageKey | null;
  exhausted: number;
  onWatch?: () => void;
  onPreviewVisible?: (visible: boolean) => void;
}) {
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!onPreviewVisible || !preview.current || users || usersError) return;
    if (typeof IntersectionObserver === 'undefined') {
      onPreviewVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        onPreviewVisible(true);
      }
    });
    observer.observe(preview.current);
    return () => observer.disconnect();
  }, [onPreviewVisible, users, usersError]);
  const [user, pick] = useState<AdminUser | null>(null);
  const { t } = useI18n();
  const focusUsers = users?.filter(watch).sort((a, b) => quota(b)! - quota(a)!);
  return (
    <Card className="panel attention">
      <div className="between">
        <div className="row">
          <SectionHeading>{t('attention.watch')}</SectionHeading>
          {focusUsers && (
            <Chip size="sm" variant="soft">
              {focusUsers.length}
            </Chip>
          )}
        </div>
        {onWatch && (
          <Button size="sm" variant="ghost" onPress={onWatch}>
            {t('attention.show_all')}
            <Icon icon={arrow} width={14} />
          </Button>
        )}
      </div>
      <div className="muted caption">{t('attention.note', { count: formatCount(exhausted) })}</div>
      <div className="watchlist" ref={preview}>
        {usersError && <span role="alert">{t(usersError)}</span>}
        {!usersError && !focusUsers && <span className="muted">{t('loading.production')}</span>}
        {focusUsers?.length === 0 && <EmptyState>{t('attention.empty')}</EmptyState>}
        {focusUsers?.slice(0, 4).map((a) => (
          <Button key={a.id} fullWidth className="watchrow" onPress={() => pick(a)} variant="ghost">
            <Identity user={a} />
            <span className="sub quotawords">
              {formatCount(a.wordsUsedThisPeriod)} / {formatCount(a.wordsLimitPerPeriod)}{' '}
              {t('common.words')}
            </span>
            <Bar user={a} />
          </Button>
        ))}
      </div>
      {user && <UserSheet user={user} close={() => pick(null)} />}
    </Card>
  );
}
type Filter = 'all' | 'watch' | 'empty' | 'pro' | 'free';
export function Users({ users, initial = 'all' }: { users: AdminUser[]; initial?: Filter }) {
  const { locale, t } = useI18n();

  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState<Filter>(initial),
    [page, setPage] = useState(1),
    [user, pick] = useState<AdminUser | null>(null);
  const types = {
    all: t('users.all'),
    watch: t('users.watch'),
    empty: t('users.exhausted'),
    free: 'Free',
    pro: 'Pro',
  };
  const term = query.trim().toLowerCase();
  const list = users.filter(
    (a) =>
      (filter === 'watch'
        ? watch(a)
        : filter === 'empty'
          ? quota(a) === 100
          : filter === 'all' || filter === a.entitlementSource) &&
      a.email.toLowerCase().includes(term),
  );
  const rows = list.slice((page - 1) * 10, page * 10).map((a) => ({
    id: a.id,
    cells: [
      <div className="user-summary">
        <Identity user={a} />
        <div className="sub user-small">
          {formatCount(a.wordsUsedThisPeriod)} {t('common.words')} · {formatCount(a.runsThisPeriod)}{' '}
          {t('common.runs')}
        </div>
      </div>,
      <div>
        <Plan user={a} />
        <div className="sub user-small">
          {a.wordsLimitPerPeriod === null ? t('common.unlimited') : quota(a) + '%'}
        </div>
      </div>,
      <Usage words={a.wordsUsedThisPeriod} runs={a.runsThisPeriod} />,
      a.wordsLimitPerPeriod === null ? (
        <span className="muted">{t('common.unlimited')}</span>
      ) : (
        <div style={{ width: 147 }}>
          <div className="text-xs mb-1">
            {formatCount(a.wordsUsedThisPeriod)} / <span>{formatCount(a.wordsLimitPerPeriod)}</span>
          </div>
          <Bar user={a} />
        </div>
      ),
      <Usage words={a.totalWords} runs={a.totalRuns} />,
      a.lastActiveAt ? formatUtc(a.lastActiveAt, locale, true) : '—',
      <Drill label={t('users.view', { email: a.email })} go={() => pick(a)} />,
    ],
  }));
  return (
    <Card className="panel data-view account-view">
      <div className="between">
        <div className="row">
          <SectionHeading>{t('users.list')}</SectionHeading>
          <Chip size="sm" variant="soft">
            {formatCount(list.length)}
          </Chip>
        </div>
        <div className="row account-tools">
          <Search
            label={t('users.search')}
            query={query}
            onChange={(q) => {
              setPage(1);
              setQuery(q);
            }}
          />
          <Choice
            value={filter}
            icon={filters}
            options={types}
            label={t('users.filter')}
            onChange={(v) => {
              setFilter(v);
              setPage(1);
            }}
          />
        </div>
      </div>
      <DataTable
        name={t('title.users')}
        cols={[
          t('users.user'),
          t('users.source'),
          t('users.weekly'),
          t('users.quota'),
          t('users.total'),
          t('users.last_active') + ' · UTC',
          '',
        ]}
        rows={rows}
        min={0}
        onRow={(id) => pick(list.find((a) => a.id === id) ?? null)}
      />
      <Pages page={page} setPage={setPage} total={list.length} />
      {user && <UserSheet user={user} close={() => pick(null)} />}
    </Card>
  );
}
