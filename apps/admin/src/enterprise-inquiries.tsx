import { Button, Form, SearchField, Table, Typography } from '@heroui/react';
import { useEffect, useState } from 'react';
import type { EnterpriseInquiry, EnterpriseInquiriesResponse } from '@pressay/contracts';
import { adminApi, ApiError } from './api.js';
import { useI18n, type MessageKey } from './i18n.js';
import { DetailDrawer, ErrorAlert, TableSkeleton } from './ui.js';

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
  const date = (value: string) => new Date(value).toLocaleString(locale);
  const fields: readonly [keyof EnterpriseInquiry, MessageKey][] = [
    ['companyName', 'enterprise.company'],
    ['workEmail', 'enterprise.email'],
    ['companySize', 'enterprise.size'],
    ['expectedUsers', 'enterprise.users'],
    ['jobTitle', 'enterprise.job'],
  ];
  const submission: readonly [keyof EnterpriseInquiry, MessageKey][] = [
    ['locale', 'enterprise.locale'],
    ['createdAt', 'enterprise.created'],
  ];
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div className="admin-inquiry-toolbar">
        {data && (
          <Typography type="body-sm" className="text-muted tabular-nums" role="status">
            {t('enterprise.count', { total: String(data.totalItems), page: String(data.page) })}
          </Typography>
        )}
        <Form
          className="admin-inquiry-search"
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
            className="min-w-0 flex-1"
          >
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input maxLength={200} placeholder={t('enterprise.searchPlaceholder')} />
              <SearchField.ClearButton aria-label={t('enterprise.clearSearch')} />
            </SearchField.Group>
          </SearchField>
          <Button type="submit" size="sm" aria-label={t('enterprise.search')}>
            {t('enterprise.searchAction')}
          </Button>
        </Form>
      </div>
      {error ? (
        <ErrorAlert
          role="alert"
          action={
            <Button onPress={() => setRetry((value) => value + 1)}>{t('common.refresh')}</Button>
          }
        >
          {error}
        </ErrorAlert>
      ) : !data ? (
        <TableSkeleton columns={5} rows={3} label={t('loading.production')} />
      ) : (
        <>
          <Table className="admin-table">
            <Table.ScrollContainer>
              <Table.Content aria-label={t('nav.enterprise')} className="min-w-[720px]">
                <Table.Header>
                  <Table.Column isRowHeader>{t('enterprise.company')}</Table.Column>
                  <Table.Column>{t('enterprise.email')}</Table.Column>
                  <Table.Column>{t('enterprise.users')}</Table.Column>
                  <Table.Column>{t('enterprise.created')}</Table.Column>
                  <Table.Column className="admin-table-action">
                    {t('enterprise.actions')}
                  </Table.Column>
                </Table.Header>
                <Table.Body>
                  {data.items.length ? (
                    data.items.map((item) => (
                      <Table.Row key={item.id}>
                        <Table.Cell>
                          <span className="inline-block max-w-64 break-words whitespace-normal">
                            {item.companyName}
                          </span>
                        </Table.Cell>
                        <Table.Cell>
                          <span className="inline-block max-w-64 break-words whitespace-normal">
                            {item.workEmail}
                          </span>
                        </Table.Cell>
                        <Table.Cell>{item.expectedUsers}</Table.Cell>
                        <Table.Cell>{date(item.createdAt)}</Table.Cell>
                        <Table.Cell className="admin-table-action">
                          <Button size="sm" variant="ghost" onPress={() => setSelected(item)}>
                            {t('enterprise.open')}
                          </Button>
                        </Table.Cell>
                      </Table.Row>
                    ))
                  ) : (
                    <Table.Row>
                      <Table.Cell colSpan={5}>{t('enterprise.empty')}</Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
          {data.totalItems > data.pageSize && (
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="tertiary"
                isDisabled={page === 1}
                onPress={() => setPage((value) => value - 1)}
              >
                {t('enterprise.previous')}
              </Button>
              <Button
                size="sm"
                variant="tertiary"
                isDisabled={page * data.pageSize >= data.totalItems}
                onPress={() => setPage((value) => value + 1)}
              >
                {t('enterprise.next')}
              </Button>
            </div>
          )}
        </>
      )}
      <DetailDrawer
        title={t('enterprise.detail')}
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <div className="inquiry-details">
            <section>
              <Typography.Heading level={3}>{t('enterprise.info')}</Typography.Heading>
              <dl>
                {fields.map(([key, label]) => (
                  <div key={key}>
                    <dt>{t(label)}</dt>
                    <dd>{selected[key] || '—'}</dd>
                  </div>
                ))}
              </dl>
            </section>
            <section>
              <Typography.Heading level={3}>{t('enterprise.message')}</Typography.Heading>
              <Typography
                type="body-sm"
                className="whitespace-pre-wrap rounded-xl bg-background p-4"
              >
                {selected.message || '—'}
              </Typography>
            </section>
            <section>
              <Typography.Heading level={3}>{t('enterprise.submission')}</Typography.Heading>
              <dl>
                {submission.map(([key, label]) => (
                  <div key={key}>
                    <dt>{t(label)}</dt>
                    <dd>{key === 'createdAt' ? date(selected[key]) : selected[key] || '—'}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        )}
      </DetailDrawer>
    </section>
  );
}
