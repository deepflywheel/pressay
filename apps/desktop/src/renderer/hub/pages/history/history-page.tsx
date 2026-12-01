import { RecordingAvailabilityProvider, useRecordingAvailable } from './recording-availability.js';
import { HistoryFeedbackDialog } from './history-feedback-dialog.js';
import { mergeHistoryRecords, type HistoryRecord } from './history-records.js';
import {
  RecordingStatusNote,
  RecordingRecoveryError,
  RecordingRetryButton,
  useRecordingRecovery,
} from './recording-recovery-button.js';
import type { MessageKey } from '../../../../shared/i18n.js';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Button, Card, Skeleton } from '@heroui/react';
import { HISTORY_RETENTION_OPTIONS, type HistoryRetention } from '@pressay/contracts';
import type { HistoryEntry } from '@pressay/local-storage';

import type { AuthState, DesktopSettingsView } from '../../../../shared/ipc-contract.js';
import { defaultSettingsView } from '../../../shared/settings-view.js';
import { bridge, useBridgeState } from '../../../shared/bridge.js';
import { EmptyState, HUB_PAGE_CLASS, PageHeader, SegmentedTabs } from '../page-layout.js';
import { IconButton } from './icon-button.js';
import { useDesktopLocalization } from '../../../shared/i18n.js';
import { Modal, ModalBody } from '../../../shared/modal.js';
import { ConfirmDialog } from './confirm-dialog.js';
import {
  CheckIcon,
  CopyIcon,
  EyeIcon,
  FlagIcon,
  HistoryIcon,
  RetryIcon,
  TrashIcon,
} from '../../../shared/icons.js';
import { MoreMenu, MoreMenuItem } from '../../more-menu.js';
import { Select } from '../../settings/controls.js';

/**
 * Save duration. It is placed on the history page rather than in the settings because it answers the question of "how long should the content on this page remain?"
 * Only those who are looking at these records can make judgments. The set of options belongs to the “Contract” category (all three parties are in the same group). Here, only text descriptions are provided.
 */
const RETENTION_LABELS: Record<HistoryRetention, string> = {
  none: '从不',
  '1d': '24 小时',
  '7d': '1 周',
  '30d': '1 个月',
  forever: '永远',
};
const RETENTION_OPTIONS = HISTORY_RETENTION_OPTIONS.map((retention) => ({
  value: retention,
  label: RETENTION_LABELS[retention],
}));

function parseRetention(value: string): HistoryRetention | null {
  return HISTORY_RETENTION_OPTIONS.find((retention) => retention === value) ?? null;
}

/**
 * Options are arranged from longest to shortest, with larger subscripts indicating a shorter expiration date.
 */
function retentionRank(retention: HistoryRetention): number {
  return HISTORY_RETENTION_OPTIONS.indexOf(retention);
}

/**
 * Only failed to mark; remains after closing, not attached to the clipboard or with an end status.
 */
const EXIT_LABELS: Partial<Record<HistoryEntry['status'], string>> = {
  failed: '失败',
};

/** Old records may not contain details of instructions; if there are any, they are presented as a complete "original text + instructions". Any absence of any item is considered unprocessed, without speculation. */
interface CommandDetail {
  readonly original: string;
  readonly instruction: string;
}
function commandDetail(entry: HistoryEntry | undefined): CommandDetail | null {
  const command = entry?.command as Partial<CommandDetail> | undefined;
  return command && typeof command.original === 'string' && typeof command.instruction === 'string'
    ? { original: command.original, instruction: command.instruction }
    : null;
}

/** Final result for retrieval; detailed instructions and results share the local lifecycle. */
const HISTORY_MODES = ['all', 'dictation', 'translation', 'command'] as const;
type HistoryMode = (typeof HISTORY_MODES)[number];
const HISTORY_PAGE_SIZE = 100;
/** The account snapshot is treated as unlogged in before reading: The feedback capability is unknown, so the entry is not displayed. */
const SIGNED_OUT: AuthState = {
  user: null,
  preferences: null,
  signedIn: false,
  quota: null,
  stats: null,
  entitlement: null,
};

export function HistoryPage({ focusRecordingId }: { focusRecordingId?: string }): ReactNode {
  return (
    <RecordingAvailabilityProvider>
      <HistoryContent focusRecordingId={focusRecordingId} />
    </RecordingAvailabilityProvider>
  );
}

function HistoryContent({ focusRecordingId }: { focusRecordingId?: string }): ReactNode {
  const contentRef = useRef<HTMLDivElement>(null);
  const focusedRecording = useRef<string | undefined>(undefined);
  const { locale, t } = useDesktopLocalization();
  const { preferences } = useBridgeState<DesktopSettingsView>(
    (api) => api.settings.get(),
    (api, listener) => api.settings.onChanged(listener),
    defaultSettingsView(bridge().app.getPlatform()),
  );
  // Feedback capability delivered with `GET /v1/me`: No "feedback" appears on the page when unavailable or not enabled. Feedback received during recording will not be accompanied by the recording.
  const { feedbackCapabilities } = useBridgeState<AuthState>(
    (api) => api.auth.getState(),
    (api, listener) => api.auth.onStateChanged(listener),
    SIGNED_OUT,
  );
  const feedbackEnabled = feedbackCapabilities?.enabled === true;
  const [entries, setEntries] = useState<HistoryRecord[]>([]);
  /** The list position before the first read completion is Skeleton. Do not flash "No records yet". */
  const [loaded, setLoaded] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(HISTORY_PAGE_SIZE);
  const [mode, setMode] = useState<HistoryMode>('all');
  const [detailId, setDetailId] = useState<string | null>(null);
  /** The line being fed back; when closed, it will be cleared, and the pop-up will uninstall and discard the draft and feedback ID. */
  const [feedbackRowId, setFeedbackRowId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pendingRemoveId, setPendingRemoveId] = useState<string | null>(null);
  const [removeFailed, setRemoveFailed] = useState(false);
  const pendingRemove = entries.find((entry) => entry.id === pendingRemoveId);
  /** Pending confirmation of the shortened target; null indicates no changes pending confirmation. */
  const [pendingRetention, setPendingRetention] = useState<HistoryRetention | null>(null);

  useEffect(() => {
    const api = bridge();
    let active = true;
    let request = 0;
    const refresh = (): void => {
      const current = ++request;
      void Promise.all([api.history.list(), api.recordings.list()]).then(
        ([history, recordings]) => {
          if (active && current === request) {
            setEntries(mergeHistoryRecords(history, recordings));
            setLoaded(true);
          }
        },
      );
    };
    refresh();
    const unsubscribe = api.history.onChanged(refresh);
    const unsubscribeRecordings = api.recordings.onChanged(refresh);
    return () => {
      active = false;
      unsubscribe();
      unsubscribeRecordings();
    };
  }, []);

  useEffect(() => {
    focusedRecording.current = undefined;
  }, [focusRecordingId]);
  useEffect(() => {
    if (!loaded || !focusRecordingId || focusedRecording.current === focusRecordingId) return;
    const index = entries.findIndex(
      (entry) =>
        (entry.recording?.id ?? entry.history?.recordingId ?? entry.id) === focusRecordingId,
    );
    if (index < 0) return;
    if (mode !== 'all') {
      setMode('all');
      return;
    }
    if (visibleLimit <= index) {
      setVisibleLimit(index + 1);
      return;
    }
    const row = [
      ...(contentRef.current?.querySelectorAll<HTMLElement>('[data-recording-id]') ?? []),
    ].find((element) => element.dataset.recordingId === focusRecordingId);
    if (!row) return;
    row.scrollIntoView?.({ block: 'center' });
    row.focus({ preventScroll: true });
    focusedRecording.current = focusRecordingId;
  }, [loaded, focusRecordingId, entries, mode, visibleLimit]);

  const applyRetention = (retention: HistoryRetention): void => {
    // Save period synchronized with account: Write to local cache immediately for immediate effect, then PATCH the account.
    void bridge().settings.update({ preferences: { historyRetention: retention } });
  };

  const changeRetention = (retention: HistoryRetention): void => {
    // Shortening the duration will delete a batch of records on the spot, and there is no option to undo: If there is something that can be deleted, you must ask for permission first.
    const shortens = retentionRank(retention) > retentionRank(preferences.historyRetention);
    if (shortens && entries.some((entry) => entry.history !== undefined)) {
      setPendingRetention(retention);
      return;
    }
    applyRetention(retention);
  };

  const filtered = useMemo(
    () => (mode === 'all' ? entries : entries.filter((entry) => entry.mode === mode)),
    [entries, mode],
  );
  const visible = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit]);
  const hasMore = filtered.length > visibleLimit;
  const detail = entries.find((entry) => entry.id === detailId)?.history;
  const detailCommand = commandDetail(detail);
  // The pop-up disappears when a row is deleted, expires, or its capabilities are revoked: No records are available for attachment, and no feedback can be provided.
  const feedbackRecord = feedbackEnabled
    ? entries.find((entry) => entry.id === feedbackRowId)
    : undefined;
  const selectMode = (next: HistoryMode): void => {
    setMode(next);
    setVisibleLimit(HISTORY_PAGE_SIZE);
  };

  const grouped = useMemo(() => {
    const groups = new Map<string, HistoryRecord[]>();
    for (const entry of visible) {
      const key = formatDayLabel(entry.createdAt, locale, t);
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    return [...groups.entries()];
  }, [visible, locale, t]);

  const copy = async (text: string, id: string): Promise<void> => {
    await bridge().history.copy(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1400);
  };

  return (
    <div ref={contentRef} className={HUB_PAGE_CLASS}>
      <PageHeader title="历史记录" />

      {/* According to HeroUI Pro Orders: The description on the line below the page name is the privacy statement. */}
      <p data-testid="history-description" className="max-w-[620px] text-sm text-muted">
        {t('history.private_note')}
      </p>

      {/* Toolbar: On the left is the filtering option (default format for HeroUI Tabs), on the right is a dropdown for saving the expiration date; the dropdown on the toolbar is always set to secondary with a gray background, regardless of the surface it appears on.
          (HeroUI Pro Toolbar). */}
      <div
        data-testid="history-toolbar"
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <SegmentedTabs<HistoryMode>
          label={t('history.filter')}
          value={mode}
          onChange={selectMode}
          options={HISTORY_MODES.map((item) => ({ key: item, label: t(`mode.${item}`) }))}
        />
        <Select
          label={t('history.keep_title')}
          showLabel
          size="sm"
          variant="secondary"
          value={preferences.historyRetention}
          options={RETENTION_OPTIONS}
          width={120}
          onChange={(value) => {
            const retention = parseRetention(value);
            if (retention !== null) changeRetention(retention);
          }}
        />
      </div>

      {removeFailed ? (
        <p role="status" className="text-sm text-danger">
          {t('history.delete_failed')}
        </p>
      ) : null}

      {!loaded ? (
        <HistorySkeleton status={t('history.loading')} />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<HistoryIcon size={20} />}
          title="还没有记录"
          description={t('history.empty_note')}
        />
      ) : grouped.length === 0 ? (
        <EmptyState
          icon={<HistoryIcon size={20} />}
          title={t('history.filter_empty')}
          description={t('history.filter_hint')}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {grouped.map(([day, items]) => (
            <section key={day}>
              <h2 className="mb-1 px-1 text-xs leading-7 font-medium text-muted">{day}</h2>
              <Card className="gap-0 divide-y divide-separator overflow-hidden rounded-2xl p-0">
                {items.map((entry) => (
                  <HistoryRow
                    key={entry.id}
                    entry={entry}
                    copied={copiedId === entry.id}
                    onCopy={(text) => void copy(text, entry.id)}
                    onRemove={() => {
                      setRemoveFailed(false);
                      setPendingRemoveId(entry.id);
                    }}
                    onDetails={() => setDetailId(entry.id)}
                    onFeedback={feedbackEnabled ? () => setFeedbackRowId(entry.id) : undefined}
                    locale={locale}
                    t={t}
                  />
                ))}
              </Card>
            </section>
          ))}
          {hasMore ? (
            <Button
              variant="tertiary"
              className="mx-auto"
              onPress={() => setVisibleLimit((current) => current + HISTORY_PAGE_SIZE)}
            >
              加载更早记录
            </Button>
          ) : null}
        </div>
      )}

      {/* Details consist of three sections: original text, instructions, and results. Each section is accompanied by a copy; the results are placed at the end, without an additional copy of the entire section. */}
      <Modal
        open={detail !== undefined}
        title={t('history.details')}
        onClose={() => setDetailId(null)}
        size="lg"
      >
        {detail ? (
          <ModalBody>
            {detailCommand ? (
              <>
                <DetailSection
                  title={t('history.original')}
                  text={detailCommand.original}
                  copyLabel={t('history.copy_original')}
                  copied={copiedId === `${detail.id}:original`}
                  onCopy={() => void copy(detailCommand.original, `${detail.id}:original`)}
                  t={t}
                />
                <DetailSection
                  title={t('history.instruction')}
                  text={detailCommand.instruction}
                  copyLabel={t('history.copy_instruction')}
                  copied={copiedId === `${detail.id}:instruction`}
                  onCopy={() => void copy(detailCommand.instruction, `${detail.id}:instruction`)}
                  t={t}
                />
              </>
            ) : (
              <p className="mb-4 text-sm text-muted">{t('history.details_missing')}</p>
            )}
            <DetailSection
              title={t('history.result')}
              text={detail.text}
              copyLabel={t('history.copy_result')}
              copied={copiedId === `${detail.id}:result`}
              onCopy={() => void copy(detail.text, `${detail.id}:result`)}
              t={t}
            />
          </ModalBody>
        ) : null}
      </Modal>

      {/* Row-based mounting: Each opening creates a new instance. Draft and feedback IDs are not kept across rows or instances. */}
      {feedbackRecord ? (
        <HistoryFeedbackDialog
          key={feedbackRecord.id}
          record={feedbackRecord}
          audioAllowed={feedbackCapabilities?.audio === true}
          onClose={() => setFeedbackRowId(null)}
        />
      ) : null}

      <ConfirmDialog
        open={pendingRetention !== null}
        title={t('history.shorten_keep_title')}
        body={t('history.shorten_keep_body')}
        confirmLabel="继续"
        destructive
        onConfirm={() => {
          if (pendingRetention !== null) applyRetention(pendingRetention);
        }}
        onClose={() => setPendingRetention(null)}
      />

      <ConfirmDialog
        open={pendingRemoveId !== null}
        title="删除这条记录？"
        body={pendingRemove?.recording ? t('history.delete_with_audio') : t('history.delete_body')}
        confirmLabel="删除"
        destructive
        onConfirm={() => {
          if (!pendingRemove) return;
          const removal = pendingRemove.history
            ? bridge().history.remove(pendingRemove.history.id)
            : bridge().recordings.remove(pendingRemove.recording!.id);
          void removal.catch(() => setRemoveFailed(true));
        }}
        onClose={() => setPendingRemoveId(null)}
      />
    </div>
  );
}

function HistoryRow({
  entry,
  copied,
  onCopy,
  onRemove,
  locale,
  t,
  onDetails,
  onFeedback,
}: {
  entry: HistoryRecord;
  copied: boolean;
  onCopy: (text: string) => void;
  onRemove: () => void;
  locale: string;
  onDetails: () => void;
  /** When feedback is not available, it is defined as undefined, and the line does not display "feedback". */
  onFeedback?: () => void;
  /** From the page: Each subscription setting on a line will cause 100 rows on one page to send IPC 100 times. */
  t: (key: MessageKey) => string;
}): ReactNode {
  const recordingId = entry.recording?.id ?? entry.history?.recordingId ?? entry.id;
  const [menuOpen, setMenuOpen] = useState(false);
  const available = useRecordingAvailable(recordingId);
  const recovery = useRecordingRecovery(recordingId);
  const hasText = entry.text.trim().length > 0;
  const command = entry.history?.mode === 'command';
  // Always showing "Retry": Lines without text (cancelled, audio silent, pending recovery), as well as unfinished or unknown fragments of ASR; all require the native recording to be available.
  const retry = (!hasText || entry.asrIncomplete) && available;
  // "Retry Transcription" does not provide instructions or translation records. Their text is model results rather than recognized words. Re-identification will simply replace the results with the recognized original text.
  const modelResult = command || entry.history?.inputMode === 'translation';
  const retryTranscript = hasText && !modelResult && available;
  // Fault recording actions often display: no text, ASR incomplete, delivery failed, or just recovered failed; a clear silence does not count as a fault, and it only appears when retrying is still possible.
  const needsAttention =
    !entry.recording?.noSpeech &&
    (!hasText ||
      entry.asrIncomplete ||
      entry.history?.status === 'failed' ||
      Boolean(recovery.failed));
  const exitLabel = entry.history ? EXIT_LABELS[entry.history.status] : undefined;
  // The text in the command record is the result, and the button is called "Copy Result"; the oral record has only one piece of text, which can be called "Copy" simply.
  const copyLabel = copied
    ? t('action.copied')
    : t(entry.history?.mode === 'command' ? 'history.copy_result' : 'action.copy');

  return (
    <article
      data-testid="history-row"
      data-recording-id={recordingId}
      tabIndex={-1}
      className="group grid grid-cols-[58px_minmax(0,1fr)_auto] items-start gap-x-3 py-3 pr-4 pl-5"
    >
      {/* Only time is indicated within the line, without verbal instructions or commands: This is distinguished from line actions through tool-based filtering. */}
      <div className="pt-px text-xs leading-5 text-muted">
        <time className="tabular-nums" dateTime={entry.createdAt}>
          {formatTime(entry.createdAt, locale)}
        </time>
      </div>

      {/*
        Action column is an independent column within the grid; text cannot always fit into it: Icon button with background color
        The text floating above the main content will make it difficult to read when those words are pressed. `break-words` Counters the long URL-like tokens to prevent them from being pushed into the action column.
        The status label is part of the interface text, while the main content is the user’s input. Both are separated into two distinct sections. The “failed” label remains outside of `data-user-content`.
        Translated from the interface language by the document translator; `min-w-0` remains outside the text, and the line breaks in the main text remain unchanged.
      */}
      <div className="min-w-0 text-sm leading-relaxed">
        {entry.text.trim() ? (
          <>
            <p>
              {exitLabel ? <span className="mr-1.5 text-muted">{exitLabel}</span> : null}
              <span
                data-selectable
                data-user-content
                className="break-words whitespace-pre-wrap text-foreground"
              >
                {entry.text}
              </span>
            </p>
            {entry.asrIncomplete ? (
              <p role="status" className="mt-2 text-sm text-muted">
                {t(
                  entry.history?.asrComplete === undefined
                    ? 'recordings.unverified'
                    : 'recordings.partial',
                )}
              </p>
            ) : null}
            {/* Active retry on the original line: Indicates that the processing is in progress. If it fails or results in a blank, the original text is retained with an explanation of the reason. */}
            {recovery.busy ? (
              <p role="status" className="mt-2 text-sm text-muted">
                {t('recordings.recovering')}
              </p>
            ) : null}
            <RecordingRecoveryError recovery={recovery} t={t} />
          </>
        ) : entry.recording ? (
          <RecordingStatusNote recording={entry.recording} recovery={recovery} t={t} />
        ) : null}
      </div>

      {/*
        The inline action will appear only when the row is focused or the keyboard is focused.
        Fault record, always visible retry, copy receipt displayed, always visible during retry processing or when the "More" menu is open.
        Retry for the text-based neutral tertiary, and use the ghost icon button for the rest of the actions.
        "More" is always on the far right, "Feedback" is immediately to its left, and actions with the same name in various records are placed on the same vertical line; delete is under the More menu.
        Button visual size changed to 32×32, hit area expanded to 36×36, with 5px reduction on both sides to maintain the same height.
        The moment the copy is successfully copied is marked with a checkmark and highlighted in blue: that is the delivery receipt.
      */}
      <div
        data-testid="history-actions"
        className={`row-actions -my-[5px] ml-4 flex shrink-0 items-center gap-1${needsAttention || retry || copied || recovery.busy || menuOpen ? ' opacity-100' : ''}`}
      >
        {/* Retry is at the far left, followed by Details (only for instructions), Copy (when there is a text body), Feedback, More. */}
        {retry ? <RecordingRetryButton recovery={recovery} t={t} /> : null}
        {command ? (
          <IconButton variant="ghost" label={t('history.details')} onPress={onDetails}>
            <EyeIcon />
          </IconButton>
        ) : null}
        {hasText ? (
          <IconButton
            variant="ghost"
            label={copyLabel}
            className={copied ? 'text-accent' : undefined}
            onPress={() => onCopy(entry.text)}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
          </IconButton>
        ) : null}
        {/* Every line is included, including lines without text; the entrance is controlled only by the server-side capability switch. */}
        {onFeedback ? (
          <IconButton variant="ghost" label={t('feedback.title')} onPress={onFeedback}>
            <FlagIcon />
          </IconButton>
        ) : null}
        {/*
          "More" includes only retrying transcription (with text, not instructions or translations, and local recording still available) and deleting transcripts.
          The retry entry is always displayed as "Retry", and the menu items are not repeated.
          The "danger" item in the menu actually refers to the danger in the confirmation dialog. The actual deletion is still performed by the danger in the confirmation dialog.
        */}
        <MoreMenu
          label={t('action.more')}
          variant="ghost"
          open={menuOpen}
          onOpenChange={setMenuOpen}
        >
          {retryTranscript ? (
            <MoreMenuItem
              icon={<RetryIcon />}
              disabled={recovery.busy}
              onSelect={() => void recovery.recover(true)}
            >
              {t('history.retry_transcript')}
            </MoreMenuItem>
          ) : null}
          <MoreMenuItem icon={<TrashIcon />} danger onSelect={onRemove}>
            {t('history.delete_transcript')}
          </MoreMenuItem>
        </MoreMenu>
      </div>
    </article>
  );
}

/**
 * placeholder before first read completion (Block and list loading to HeroUI):
 * Isomorphic to the actual list—one entry for date title, three lines in the same day card, each line containing time, text, and actions at the end, without skipping pages when replacing.
 * The entire skeleton is hidden from screen readers. A short status announcement from the same block prevents screen readers from reading each element individually.
 */
function HistorySkeleton({ status }: { status: string }): ReactNode {
  return (
    <section data-testid="history-skeleton" aria-busy="true" className="flex flex-col">
      <p role="status" className="sr-only">
        {status}
      </p>
      <div aria-hidden className="flex flex-col">
        <Skeleton className="mb-2.5 ml-1 h-3 w-12 rounded-lg" />
        <Card className="gap-0 divide-y divide-separator overflow-hidden rounded-2xl p-0">
          {[0.82, 0.6, 0.72].map((width) => (
            <div
              key={width}
              className="grid grid-cols-[58px_minmax(0,1fr)_auto] items-center gap-x-3 py-3.5 pr-4 pl-5"
            >
              <Skeleton className="h-3 w-10 rounded-lg" />
              <Skeleton className="h-3.5 rounded-lg" style={{ width: `${width * 100}%` }} />
              <div className="ml-4 flex gap-1">
                <Skeleton className="size-8 rounded-full" />
                <Skeleton className="size-8 rounded-full" />
              </div>
            </div>
          ))}
        </Card>
      </div>
    </section>
  );
}

function formatDayLabel(
  iso: string,
  locale: string,
  translate: (key: 'history.today' | 'history.yesterday') => string,
): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 24 * 3600 * 1000);
  if (isSameDay(date, today)) return translate('history.today');
  if (isSameDay(date, yesterday)) return translate('history.yesterday');
  return date.toLocaleDateString(locale, {
    year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function isSameDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function formatTime(iso: string, locale: string): string {
  return new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

function DetailSection({
  title,
  text,
  copyLabel,
  copied,
  onCopy,
  t,
}: {
  title: string;
  text: string;
  copyLabel: string;
  copied: boolean;
  onCopy: () => void;
  t: (key: 'action.copied') => string;
}): ReactNode {
  const label = copied ? t('action.copied') : copyLabel;
  return (
    <section className="mb-4">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="text-xs font-medium text-muted">{title}</h3>
        {/* The action at the segment header is to select the icon button of the HeroUI Pro card header for tertiary. */}
        <IconButton
          variant="tertiary"
          label={label}
          className={copied ? 'text-accent' : undefined}
          onPress={onCopy}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </IconButton>
      </div>
      <Card
        variant="secondary"
        data-selectable
        data-user-content
        render={(props) => <p {...props} />}
        className="block rounded-2xl text-sm leading-relaxed whitespace-pre-wrap break-words text-foreground"
      >
        {text}
      </Card>
    </section>
  );
}
