import React, { useEffect, useMemo, useState } from 'react';
import type { AdminTimingDetail, AdminDeliverySample, AdminTimingSort } from '@pressay/contracts';
import { Button, Drawer, EmptyState, Typography } from '@heroui/react';
import { adminApi, ApiError } from './api.js';
import { useI18n, type MessageKey } from './i18n.js';
import type { TimingSortDescriptor } from './timing-columns.js';
import { TimingDetails, TimingSamplesTable } from './timing-details.js';

const PAGE_SIZE = 10;
const CONCURRENCY = 4;
type PageState = {
  samples: readonly AdminDeliverySample[];
  token: string;
  page: number;
  details: Record<string, AdminTimingDetail>;
  errors: Record<string, MessageKey>;
};

export function TimingSampleBrowser({
  samples,
  token,
  onSessionExpired,
  columns,
  sort,
  onSortChange,
}: {
  samples: readonly AdminDeliverySample[];
  token: string;
  onSessionExpired?: () => void;
  columns?: readonly AdminTimingSort[];
  sort?: TimingSortDescriptor;
  onSortChange?(sort: TimingSortDescriptor): void;
}) {
  const { locale, t } = useI18n();
  const [pagination, setPagination] = useState({ samples, token, page: 0 });
  const [selection, setSelection] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<PageState | null>(null);
  const page = pagination.samples === samples && pagination.token === token ? pagination.page : 0;
  const visible = useMemo(
    () => samples.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
    [samples, page],
  );
  const current =
    state?.samples === samples && state.token === token && state.page === page ? state : null;
  const selected = selection ? current?.details[selection] : null;

  useEffect(() => {
    setSelection(null);
  }, [samples, token]);
  useEffect(() => {
    const controller = new AbortController();
    setState({ samples, token, page, details: {}, errors: {} });
    let cursor = 0;
    const worker = async () => {
      while (!controller.signal.aborted && cursor < visible.length) {
        const eventId = visible[cursor++]!.clientEventId;
        try {
          const { sample } = await adminApi.timingSample(token, eventId, controller.signal);
          if (controller.signal.aborted) return;
          if (sample.clientEventId !== eventId) throw new Error('timing_sample_mismatch');
          setState(
            (previous) =>
              previous && { ...previous, details: { ...previous.details, [eventId]: sample } },
          );
        } catch (error: unknown) {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && error.action === 'reauth') {
            onSessionExpired?.();
            controller.abort();
          }
          setState(
            (previous) =>
              previous && {
                ...previous,
                errors: {
                  ...previous.errors,
                  [eventId]: error instanceof ApiError ? error.messageKey : 'timing.load_error',
                },
              },
          );
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, visible.length) }, worker));
    return () => controller.abort();
  }, [samples, visible, token, page, retry, onSessionExpired]);

  const notes = (
    <footer className="timing-notes">
      <Typography color="muted" type="body-xs">
        {t('timing.notes')}
      </Typography>
      <ol className="mt-1 list-decimal space-y-1 pl-4">
        <li>{t('timing.units_note')}</li>
        <li>{t('timing.failure_timing_note')}</li>
      </ol>
    </footer>
  );
  if (samples.length === 0)
    return (
      <>
        <EmptyState>{t('timing.empty')}</EmptyState>
        {notes}
      </>
    );
  const pages = Math.ceil(samples.length / PAGE_SIZE);
  const goTo = (next: number) => {
    setSelection(null);
    setPagination({ samples, token, page: next });
  };
  const pending = visible.some(
    (sample) => !current?.details[sample.clientEventId] && !current?.errors[sample.clientEventId],
  );
  return (
    <section className="timing-details">
      {pending ? (
        <Typography role="status" color="muted" type="body-sm">
          {t('timing.loading')}
        </Typography>
      ) : null}
      <TimingSamplesTable
        sort={sort}
        onSortChange={onSortChange}
        columns={columns}
        rows={visible.map((sample, index) => ({
          sample,
          position: page * PAGE_SIZE + index + 1,
          detail: current?.details[sample.clientEventId] ?? null,
          error: current?.errors[sample.clientEventId] ?? null,
        }))}
        onInspect={setSelection}
        onRetry={() => {
          setSelection(null);
          setRetry((value) => value + 1);
        }}
      />
      <footer className="timing-pagination">
        <Typography color="muted" type="body-sm">
          {t('timing.page', {
            count: samples.length.toLocaleString(locale),
            page: (page + 1).toLocaleString(locale),
            pages: pages.toLocaleString(locale),
          })}
        </Typography>
        <Button isDisabled={page === 0} onPress={() => goTo(page - 1)} size="sm" variant="tertiary">
          {t('timing.previous')}
        </Button>
        <Button
          isDisabled={page + 1 === pages}
          onPress={() => goTo(page + 1)}
          size="sm"
          variant="tertiary"
        >
          {t('timing.next')}
        </Button>
      </footer>
      {notes}
      <Drawer.Backdrop
        isOpen={Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) setSelection(null);
        }}
      >
        <Drawer.Content placement="right">
          <Drawer.Dialog className="timing-detail-drawer">
            <Drawer.CloseTrigger aria-label={t('common.close')} />
            <Drawer.Header>
              <Drawer.Heading>{t('timing.detail_title')}</Drawer.Heading>
            </Drawer.Header>
            <Drawer.Body>{selected ? <TimingDetails data={selected} /> : null}</Drawer.Body>
          </Drawer.Dialog>
        </Drawer.Content>
      </Drawer.Backdrop>
    </section>
  );
}
