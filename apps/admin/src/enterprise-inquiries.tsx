import { Button, Card, Chip, EmptyState, Form, SearchField, Typography } from '@heroui/react';
import copy from '@iconify-icons/gravity-ui/copy';
import { Icon } from '@iconify/react';
import { useEffect, useState } from 'react';
import type { EnterpriseInquiry, EnterpriseInquiriesResponse } from '@pressay/contracts';
import { adminApi, ApiError } from './api.js';
import { useI18n, type MessageKey } from './i18n.js';
import {
  AvatarText,
  DataTable,
  Drill,
  formatUtc,
  Facts,
  SectionHeading,
  Pages,
  DetailDrawer,
} from './parts.js';
import { ErrorAlert, TableSkeleton } from './ui.js';
import './enterprise-inquiries.css';

export function EnterpriseInquiries({
  token,
  refreshKey,
  onSessionExpired,
}: {
  token: string;
  refreshKey: number;
  onSessionExpired(): void;
}) {
  const { t, locale } = useI18n();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<EnterpriseInquiriesResponse | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<EnterpriseInquiry | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError('');
    setSelected(null);
    void adminApi
      .enterpriseInquiries(token, { page, pageSize: 30, search: query }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.action === 'reauth') onSessionExpired();
        else setError(reason instanceof ApiError ? t(reason.messageKey) : t('error.load'));
      });
    return () => controller.abort();
  }, [token, page, query, refreshKey, retry, t, onSessionExpired]);

  const rows = data?.items.map((item) => ({
    id: item.id,
    cells: [
      <div className="inq-card">
        <Company item={item} />
        <div className="sub inq-small">
          {item.workEmail} · {formatUtc(item.createdAt, locale, true)} UTC
        </div>
        <div className="inq-preview inq-small" lang={item.locale} translate="no" dir="auto">
          {item.message || '—'}
        </div>
      </div>,
      <div className="inq-contact" translate="no">
        <div>{item.workEmail}</div>
        <div className="sub" lang={item.locale} dir="auto">
          {item.jobTitle}
        </div>
      </div>,
      <Chip size="sm" variant="soft">
        {range(item.expectedUsers)}
      </Chip>,
      <div className="inq-preview" lang={item.locale} translate="no" dir="auto">
        {item.message || '—'}
      </div>,
      formatUtc(item.createdAt, locale, true),
      <Drill
        label={t('enterprise.open') + ' · ' + item.companyName}
        go={() => setSelected(item)}
      />,
    ],
  }));
  return (
    <Card className="panel data-view inq-panel">
      <div className="between">
        <div className="row">
          <SectionHeading>{t('enterprise.website')}</SectionHeading>
          {data && (
            <Chip size="sm" variant="soft">
              {data.totalItems.toLocaleString(locale)}
            </Chip>
          )}
        </div>
        <Form
          className="row inq-search"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setQuery(search.trim());
          }}
        >
          <SearchField
            aria-label={t('enterprise.search')}
            value={search}
            onChange={setSearch}
            onClear={() => {
              setPage(1);
              setQuery('');
            }}
            variant="secondary"
            className="data-search"
          >
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input maxLength={200} placeholder={t('enterprise.searchPlaceholder')} />
              <SearchField.ClearButton aria-label={t('enterprise.clearSearch')} />
            </SearchField.Group>
          </SearchField>
          <Button type="submit" size="sm" variant="tertiary" aria-label={t('enterprise.search')}>
            {t('enterprise.searchAction')}
          </Button>
        </Form>
      </div>
      {error ? (
        <ErrorAlert
          role="alert"
          action={
            <Button variant="danger" onPress={() => setRetry((value) => value + 1)}>
              {t('common.refresh')}
            </Button>
          }
        >
          {error}
        </ErrorAlert>
      ) : !data ? (
        <TableSkeleton columns={6} rows={3} label={t('loading.production')} />
      ) : (
        <>
          {rows?.length ? (
            <DataTable
              name={t('nav.enterprise')}
              min={0}
              cols={[
                t('enterprise.company'),
                t('enterprise.contact'),
                t('enterprise.users'),
                t('enterprise.message'),
                t('enterprise.created') + ' · UTC',
                '',
              ]}
              rows={rows}
              onRow={(id) => setSelected(data.items.find((item) => item.id === id) ?? null)}
            />
          ) : (
            <EmptyState>{t('enterprise.empty')}</EmptyState>
          )}
          <Pages page={page} size={data.pageSize} setPage={setPage} total={data.totalItems} />
        </>
      )}
      <DetailDrawer
        title={t('enterprise.detail')}
        open={!!selected}
        onClose={() => setSelected(null)}
      >
        {selected && <Inquiry item={selected} />}
      </DetailDrawer>
    </Card>
  );
}

const range = (value: string) => value.replace('-', '–');

function Company({ item }: { item: EnterpriseInquiry }) {
  const { t } = useI18n();
  return (
    <div className="row">
      <AvatarText name={item.companyName} index={item.companyName.codePointAt(0) ?? 0} />
      <div className="min-w-0">
        <div className="font-semibold text-foreground" lang={item.locale} dir="auto" translate="no">
          {item.companyName}
        </div>
        <div className="sub">{t('enterprise.people', { range: range(item.companySize) })}</div>
      </div>
    </div>
  );
}

function Inquiry({ item }: { item: EnterpriseInquiry }) {
  const { t, locale } = useI18n();
  const [feedback, setFeedback] = useState<MessageKey | null>(null);
  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(item.workEmail);
      setFeedback('enterprise.copied');
    } catch {
      setFeedback('enterprise.copy_failed');
    }
  };
  return (
    <>
      <section className="between">
        <Company item={item} />
        <Chip variant="soft" color="accent" size="sm">
          {t('enterprise.expected', { range: range(item.expectedUsers) })}
        </Chip>
      </section>
      <section>
        <Typography.Heading level={3}>{t('enterprise.message')}</Typography.Heading>
        <div
          className="well whitespace-pre-wrap text-foreground"
          lang={item.locale}
          dir="auto"
          translate="no"
        >
          {item.message || '—'}
        </div>
      </section>
      <section>
        <Typography.Heading level={3}>{t('enterprise.info')}</Typography.Heading>
        <Facts
          rows={[
            [
              t('enterprise.email'),
              <div>
                <span className="inq-email">
                  <span translate="no">{item.workEmail}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label={t('enterprise.copy')}
                    onPress={() => void copyAddress()}
                  >
                    <Icon icon={copy} width={15} />
                  </Button>
                </span>
                {feedback && (
                  <div role="status" className="sub">
                    {t(feedback)}
                  </div>
                )}
              </div>,
            ],
            [
              t('enterprise.job'),
              <span lang={item.locale} translate="no" dir="auto">
                {item.jobTitle || '—'}
              </span>,
            ],
            [t('enterprise.size'), range(item.companySize)],
            [t('enterprise.users'), range(item.expectedUsers)],
          ]}
        />
      </section>
      <section>
        <Typography.Heading level={3}>{t('enterprise.submission')}</Typography.Heading>
        <Facts
          rows={[
            [
              t('enterprise.locale'),
              new Intl.DisplayNames([locale], { type: 'language' }).of(item.locale) ?? item.locale,
            ],
            [t('enterprise.created'), formatUtc(item.createdAt, locale) + ' UTC'],
          ]}
        />
      </section>
    </>
  );
}
