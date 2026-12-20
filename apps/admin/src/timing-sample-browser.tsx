import { DetailDrawer } from './ui.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AdminTimingDetail, AdminDeliverySample } from '@pressay/contracts';
import { Pages } from './parts.js';
import { EmptyState, Typography } from '@heroui/react';
import { adminApi, ApiError } from './api.js';
import { useI18n, type MessageKey } from './i18n.js';
import type { TimingColumn, TimingSortDescriptor } from './timing-columns.js';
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
  columns?: readonly TimingColumn[];
  sort?: TimingSortDescriptor;
  onSortChange?(sort: TimingSortDescriptor): void;
}) {
  const { t } = useI18n();
  const [pagination, setPagination] = useState({ samples, token, page: 0 });
  const [selection, setSelection] = useState<string | null>(null);
  const requeue = useRef<((eventId: string) => void) | null>(null);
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
    const queue = visible.map((sample) => sample.clientEventId);
    let running = 0;
    const worker = async () => {
      running++;
      while (!controller.signal.aborted && queue.length > 0) {
        const eventId = queue.shift()!;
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
      running--;
    };
    // A retry shares the page queue and concurrency limit without evicting successful rows.
    requeue.current = (eventId) => {
      setState((previous) => {
        if (!previous) return previous;
        const errors = { ...previous.errors };
        delete errors[eventId];
        return { ...previous, errors };
      });
      queue.unshift(eventId);
      if (running < CONCURRENCY) void worker();
    };
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, visible.length) }, worker));
    return () => {
      controller.abort();
      requeue.current = null;
    };
  }, [samples, visible, token, page, onSessionExpired]);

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
        onRetry={(eventId) => requeue.current?.(eventId)}
      />
      <footer className="timing-pagination">
        <Pages
          total={samples.length}
          size={PAGE_SIZE}
          page={page + 1}
          setPage={(next) => goTo(next - 1)}
        />
      </footer>
      {notes}
      <DetailDrawer
        title={t('timing.detail_title')}
        open={Boolean(selected)}
        onClose={() => setSelection(null)}
        wide
      >
        {selected ? (
          <TimingDetails
            data={selected}
            sample={visible.find((sample) => sample.clientEventId === selection)}
          />
        ) : null}
      </DetailDrawer>
    </section>
  );
}
