import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Dimensions, StyleSheet, View } from 'react-native';
import { Button as HeroButton, Separator, Spinner } from 'heroui-native';
import { HISTORY_RETENTION_OPTIONS, type HistoryRetention } from '@pressay/contracts';

import { useApp } from '../../AppProvider';
import { selectPreferences, type HistoryEntry } from '../../../domain/mobile-state';
import type { RecordingManifest } from '@pressay/local-storage';
import {
  retranscribeRecording,
  removeRecording,
  cleanupAbandonedRecordings,
} from '../../../services/file-recovery';
import {
  keptRecordings,
  mergeRecordingHistory,
  type RecordingHistoryEntry,
} from './recording-history';
import { mobileRecordings, mobileRuntime } from '../../../native/mobile-runtime';
import { Icon, type IconName } from '../../../ui/Icon';
import {
  Card,
  Button,
  MenuSheet,
  PageHeader,
  RadioList,
  Row,
  Screen,
  SegmentedTabs,
  Sheet,
} from '../../../ui/primitives';
import { showAlert } from '../../../ui/AlertDialog';
import { confirmCopied, showToast } from '../../../ui/Toast';
import { makeUuid } from '../../../services/uuid';
import { userFacingErrorKey } from '../../../services/api-error';
import { FeedbackSheet, type FeedbackTarget } from './FeedbackSheet';
import { SwipeRow, type SwipeAction } from '../../../ui/SwipeRow';
import { useTheme, type Theme } from '../../../ui/theme';
import { IS_HARMONY } from '../../../native/platform';
import { localeTag, Text, translate, useLocale, type Localizable } from '../../../ui/i18n';

/** The set of options and their order come from the contract (the same group for all five ends); here is only the text description. */
const retentionLabels: Record<HistoryRetention, string> = {
  none: 'mobile.history.keep_none',
  '1d': '24 小时',
  '7d': '1 周',
  '30d': '1 个月',
  forever: '永久',
};

/** Contract options are arranged from longest to shortest, with larger subscripts indicating a shorter retention period. */
const retentionRank = (retention: HistoryRetention) => HISTORY_RETENTION_OPTIONS.indexOf(retention);

/** The duration of the successful copy receipt is the same as the historical row on the desktop. */

/**
 * Only records explicitly marked with `command` are executed via the command line; old records without a mode are processed as if they were entered orally.
 * But no mode specified, no category guessed.
 */
const isCommand = (entry: HistoryEntry) => entry.mode === 'command';

/**
 * Filter by "All / Oral / Translation / Instructions": In-line unmarked mode, view separately by filter.
 * The translation is recorded separately in the oral field, marked as `inputMode: 'translation'`, and is considered as a separate "translation" rather than being mixed with the oral narration.
 * Old records without a pattern are treated as spoken text—its tap and swipe actions are already processed as spoken text, and filtering and actions use the same criteria.
 */
const HISTORY_FILTERS = [
  { key: 'all', label: 'mobile.history.mode.all' },
  { key: 'dictation', label: 'mobile.history.mode.dictation' },
  { key: 'translation', label: 'mobile.history.mode.translation' },
  { key: 'command', label: 'mobile.history.mode.command' },
] as const;
const HISTORY_PAGE_SIZE = 100;

type HistoryFilter = (typeof HISTORY_FILTERS)[number]['key'];
const filterOf = (entry: HistoryEntry): Exclude<HistoryFilter, 'all'> =>
  isCommand(entry) ? 'command' : entry.inputMode === 'translation' ? 'translation' : 'dictation';

export function HistoryScreen(): React.JSX.Element {
  const {
    state,
    stats,
    historyUnavailable,
    updatePreferences,
    deleteHistory,
    saveRetriedHistory,
    refineRecoveredText,
    captureRunOwnerStage,
    adjudicateSessionError,
  } = useApp();
  const locale = useLocale();
  const retention = selectPreferences(state).historyRetention;
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const dateLocale = localeTag(locale);
  const [retentionOpen, setRetentionOpen] = useState(false);
  const [details, setDetails] = useState<HistoryEntry | null>(null);
  const [menuFor, setMenuFor] = useState<RecordingHistoryEntry | null>(null);
  const [feedbackFor, setFeedbackFor] = useState<FeedbackTarget | null>(null);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [visibleLimit, setVisibleLimit] = useState(HISTORY_PAGE_SIZE);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [swiping, setSwiping] = useState(false);

  const [recordings, setRecordings] = useState<RecordingManifest[]>([]);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [recordingErrors, setRecordingErrors] = useState(() => new Map<string, Localizable>());
  const startRecordingAction = (entryId: string) => {
    // Reveal the row body when committing an action from the swipe menu.
    setOpenRow(null);
    setRecordingErrors((errors) => {
      if (!errors.has(entryId)) return errors;
      const next = new Map(errors);
      next.delete(entryId);
      return next;
    });
  };
  const reportRecordingError = (entryId: string, message: Localizable) => {
    setRecordingErrors((errors) => new Map(errors).set(entryId, message));
  };
  const refreshRecordings = useCallback(async () => {
    if (!state.auth) {
      setRecordings((current) => (current.length ? [] : current));
      return;
    }
    const current = captureRunOwnerStage();
    try {
      const rows = await mobileRecordings.list();
      if (current()) {
        setRecordings(rows);
        void cleanupAbandonedRecordings(rows, {
          token: state.auth.session.accessToken,
          current,
          hints: [],
        });
      }
    } catch {
      if (current()) setRecordings([]);
    }
  }, [captureRunOwnerStage, state.auth]);
  useEffect(() => {
    void refreshRecordings();
    const timer = setInterval(() => void refreshRecordings(), 30_000);
    return () => clearInterval(timer);
  }, [refreshRecordings, retention]);
  /**
   * The recording list is a snapshot of a certain moment: the recording is still capturing during the oral narration. Once the oral narration is completed (the history line has changed).
   * Or when the host app returns to the foreground, it will be reread accordingly; otherwise, the just-closed recording will be displayed with the old state and reported along with feedback.
   */
  useEffect(() => {
    void refreshRecordings();
  }, [refreshRecordings, state.history]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refreshRecordings();
    });
    return () => subscription.remove();
  }, [refreshRecordings]);
  const entries = useMemo(
    () => mergeRecordingHistory(state.history, keptRecordings(recordings, retention, Date.now())),
    [state.history, recordings, retention],
  );
  /**
   * The feedback entry is controlled by the capability switch sent from the server:
   * When absent or not open, the left-swipe action does not trigger a "feedback" event.
   */
  const feedbackCapabilities =
    stats?.feedbackCapabilities?.enabled === true ? stats.feedbackCapabilities : null;
  const sessionToken = state.auth?.session.accessToken ?? null;
  // When the session is changed (logout, relogin, account switch), the open feedback form is discarded, along with the draft and feedback ID.
  useEffect(() => {
    setFeedbackFor(null);
    setRecordingErrors((errors) => (errors.size ? new Map() : errors));
  }, [sessionToken]);
  /**
   * No audio recording for the status description, same as the desktop history: Clearly no words, user actively canceled.
   * Please clarify what happened for the remaining recordings without text. For actions with or without recordings, it is null.
   */
  const statusOf = (entry: RecordingHistoryEntry): string | null => {
    if (entry.text || !entry.recording) return null;
    if (entry.recording.noSpeech === true) return 'mobile.history.status.no_speech';
    if (entry.recording.cancelled === true) return 'mobile.history.status.cancelled';
    return 'mobile.history.status.pending';
  };
  /** The text displayed in history; lines without text are status descriptions, and feedback cards use the same description. */
  const displayText = (entry: RecordingHistoryEntry) => {
    const status = statusOf(entry);
    return status ? translate(locale, status) : entry.text;
  };
  /** Feedback generated when the form is opened: id: retry and reuse; discard when closed. */
  const openFeedback = (entry: RecordingHistoryEntry) => {
    const feedbackId = makeUuid();
    const recordingId = entry.recording?.id;
    const refreshed = recordingId
      ? mobileRecordings
          .list()
          .then((rows) => {
            const fresh = rows.find((row) => row.id === recordingId);
            if (fresh) return { ...entry, recording: fresh };
            const row = { ...entry };
            delete row.recording;
            return row;
          })
          .catch(() => entry)
      : Promise.resolve(entry);
    setFeedbackFor({
      feedbackId,
      row: entry,
      refreshed,
      stored: state.history.find((item) => item.id === entry.id) ?? null,
      preview: displayText(entry),
    });
  };
  const closeFeedback = () => setFeedbackFor(null);
  /**
   * User-initiated retry: Re-identification followed by re-organization.
   * 1. Re-identification of entire segments of the recording (all cases are allowed, including those already determined to be silent or containing text). If identification fails or the segment is empty: the lines containing text will be kept as they are.
   *    Lines without text remain unchanged (blank lines are considered silent).
   * 2. Oral recording (not translated, not directed) After identifying the text, organize it once along with the file text notes: If successful, write the new draft into the historical records. The oral original text is the newly identified result.
   *    Identity and time remain unchanged. Sorting failed: lines with text are retained as they were originally written and spoken, with a hint provided; lines without text are preserved for identification (recorded in the audio list), and can be tried again.
   * 3. The instructions and translation recordings only recover the recognized text, without organizing or executing them.
   * Throughout the process, `retrying` remained active, waiting within lines and retrying other entries. The process would terminate when the account was replaced or the historical page was left. As a result, only historical data was processed, and no data was written back to the host.
   */
  const retryAbort = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      retryAbort.current?.abort();
    },
    [sessionToken],
  );
  const retry = async (entry: RecordingHistoryEntry) => {
    const recording = entry.recording;
    if (!recording || retrying || !state.auth) return;
    const id = recording.id;
    const current = captureRunOwnerStage();
    const stored = state.history.find((item) => item.id === entry.id) ?? null;
    const hadText = Boolean(entry.text);
    const refines =
      recording.mode === 'dictation' && !isCommand(entry) && entry.inputMode !== 'translation';
    const controller = new AbortController();
    retryAbort.current = controller;
    setRetrying(id);
    startRecordingAction(entry.id);
    try {
      const outcome = await retranscribeRecording(
        id,
        {
          token: state.auth.session.accessToken,
          current,
          hints: selectPreferences(state).spokenLanguages,
          signal: controller.signal,
        },
        hadText,
      );
      const transcript = outcome.text;
      const taskId = outcome.manifest.taskId;
      if (current() && transcript && refines && taskId) {
        try {
          const refined = await refineRecoveredText(taskId, transcript, controller.signal);
          if (current()) {
            await saveRetriedHistory(
              entry.id,
              {
                text: refined.text,
                transcript,
                wordCount: refined.wordCount,
                detectedLanguage: refined.detectedLanguage,
              },
              stored ?? {
                // Only the lines with recordings: The first historical line of the completed manuscript, with identity and time recorded; the original text is still on the recording list.
                id: entry.id,
                recordingId: id,
                asrComplete: true,
                status: 'closed',
                text: '',
                mode: 'dictation',
                appName: null,
                detectedLanguage: null,
                durationMs: entry.durationMs,
                wordCount: 0,
                createdAt: entry.createdAt,
              },
            );
          }
        } catch (error) {
          // Sort failure: Lines with text are retained as is with explanations; lines without text have been preserved as identified in the original, no additional errors reported.
          if (current() && !adjudicateSessionError(error) && hadText)
            reportRecordingError(
              entry.id,
              userFacingErrorKey(error, 'mobile.recording.retry_failed'),
            );
        }
      }
      if (current()) await refreshRecordings();
    } catch (error) {
      if (current() && !adjudicateSessionError(error))
        reportRecordingError(
          entry.id,
          error instanceof Error && error.message === 'mobile.recording.result_unknown'
            ? error.message
            : 'mobile.recording.unavailable',
        );
    } finally {
      if (retryAbort.current === controller) retryAbort.current = null;
      if (current()) setRetrying(null);
    }
  };
  /** File recognition capability cannot be initiated when it is not enabled or there are retries in progress. */
  const retryBlocked = Boolean(retrying) || stats?.speechFileCapabilities?.enabled !== true;

  const filteredEntries = useMemo(
    () => (filter === 'all' ? entries : entries.filter((entry) => filterOf(entry) === filter)),
    [entries, filter],
  );
  const sections = useMemo(() => {
    const now = new Date();
    const todayKey = now.toDateString();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();
    return filteredEntries
      .slice(0, visibleLimit)
      .reduce<Record<string, RecordingHistoryEntry[]>>((grouped, entry) => {
        const date = new Date(entry.createdAt);
        const key =
          date.toDateString() === todayKey
            ? translate(locale, '今天')
            : date.toDateString() === yesterday
              ? translate(locale, '昨天')
              : date.toLocaleDateString(dateLocale, {
                  month: 'long',
                  day: 'numeric',
                  ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
                });
        (grouped[key] ??= []).push(entry);
        return grouped;
      }, {});
  }, [dateLocale, filteredEntries, locale, visibleLimit]);

  const changeFilter = (value: HistoryFilter) => {
    setOpenRow(null);
    setFilter(value);
    setVisibleLimit(HISTORY_PAGE_SIZE);
  };

  const applyRetention = (option: HistoryRetention) => {
    const apply = () => {
      // Save period is account preference: applied locally and compressed immediately. If a PATCH fails, it is retained for future patching.
      void updatePreferences({ historyRetention: option }).catch(() => undefined);
      setRetentionOpen(false);
    };
    if (entries.length > 0 && retentionRank(option) > retentionRank(retention)) {
      const disable = option === 'none';
      showAlert(
        translate(
          locale,
          disable ? 'mobile.history.disable_keep_title' : 'mobile.history.shorten_keep_title',
        ),
        translate(
          locale,
          disable ? 'mobile.history.disable_keep_body' : 'mobile.history.shorten_keep_body',
        ),
        [
          {
            text: translate(
              locale,
              disable
                ? 'mobile.history.disable_keep_action'
                : 'mobile.notifications.shorten_action',
            ),
            style: 'destructive',
            onPress: apply,
          },
          { text: translate(locale, '取消'), style: 'cancel' },
        ],
        { icon: 'trash' },
      );
      return;
    }
    apply();
  };

  /** Only one "Copied" prompt appears in the copy receipt (same as for Typeless), with no additional markings within the line or details. */
  const copy = (text: string) => {
    void mobileRuntime
      .copyText(text)
      .then(confirmCopied)
      .catch(() => undefined);
  };

  const confirmDelete = (entry: RecordingHistoryEntry) =>
    showAlert(
      translate(locale, '删除这条记录？'),
      translate(
        locale,
        entry.text && entry.recording && entry.recordingId && state.auth
          ? 'mobile.history.delete_with_audio'
          : '这条本机历史将永久删除，无法恢复。',
      ),
      [
        {
          text: translate(locale, '删除'),
          style: 'destructive',
          onPress: () => {
            startRecordingAction(entry.id);
            const current = captureRunOwnerStage();
            void (async () => {
              if (entry.recordingId && state.auth)
                await removeRecording(entry.recordingId, {
                  token: state.auth.session.accessToken,
                  current,
                  hints: [],
                });
              if (!current()) return;
              await deleteHistory(entry.id);
              await refreshRecordings();
            })().catch(() => {
              if (current()) reportRecordingError(entry.id, 'mobile.recording.unavailable');
            });
            setDetails((current) => (current?.id === entry.id ? null : current));
          },
        },
        { text: translate(locale, '取消'), style: 'cancel' },
      ],
      { icon: 'trash' },
    );

  /**
   * Left swipe action can trigger up to three times: The transcribed completed lines are sequentially "copy" (instruction behavior "copy result") -
   * Button names clearly indicate what is being copied: "Copy Result", "Feedback" (when capabilities are unlocked), and "More"; lines without text do not provide a copy.
   * Copying involves taking the value from `primary`, while the rest of the values are taken from `tertiary`. The host app does not support playing recorded audio.
   */
  const actionsOf = (entry: RecordingHistoryEntry): SwipeAction[] => [
    ...(entry.text
      ? [
          {
            key: 'copy',
            label: isCommand(entry) ? 'mobile.history.copy_result' : '复制',
            icon: 'copy' as const,
            emphasis: 'accent' as const,
            onPress: () => copy(entry.text),
          },
        ]
      : []),
    ...(feedbackCapabilities
      ? [
          {
            key: 'feedback',
            label: 'mobile.feedback.title',
            icon: 'flag' as const,
            onPress: () => openFeedback(entry),
          },
        ]
      : []),
    // The line remains expanded when "More" is selected, and does not automatically close after the menu is closed; screen-reader users can perform the same accessible action for "More" by pressing the onPress button.
    {
      key: 'more',
      label: 'mobile.history.more',
      icon: 'more',
      keepOpen: true,
      onPress: () => setMenuFor(entry),
    },
  ];

  /** Canceled, silent audio, and recordings without text: "Retry" is often displayed within the line. */
  const showsInlineRetry = (entry: RecordingHistoryEntry) =>
    !entry.text && Boolean(entry.recording);
  /**
   * Completed oral narration and the local recording are still available: The menu provides an option to "Retry transcription". The text translated and recorded is the model result.
   * Re-identification will replace the translated/result with the original text, without providing a translation.
   */
  const offersRetranscribe = (entry: RecordingHistoryEntry) =>
    Boolean(entry.text) &&
    !isCommand(entry) &&
    entry.inputMode !== 'translation' &&
    Boolean(entry.recording && entry.recording.sampleCount > 0);

  /**
   * “More” menu: The completed rows include “Details” (a text-based command line), and “Retry Transcription” (available when oral commands are still possible, and translation and command records are not provided).
   * Disable retrying during transit or when file recognition capabilities are not available) and "Delete Record"; the remaining lines only contain "Delete Record". What is deleted is the entire record (text, command details, and recording), not just the transcription.
   * The "More" accessibility action on the reading user interface opens the same menu (the swipe left action is synchronized with the `SwipeRow` accessibility action).
   */
  const menuOf = (
    entry: RecordingHistoryEntry,
  ): {
    key: string;
    label: string;
    icon: IconName;
    danger?: boolean;
    disabled?: boolean;
    onSelect(): void;
  }[] => [
    ...(isCommand(entry) && entry.text
      ? [
          {
            key: 'details',
            label: 'mobile.history.details',
            icon: 'eye' as const,
            onSelect: () => setDetails(entry),
          },
        ]
      : []),
    ...(offersRetranscribe(entry)
      ? [
          {
            key: 'retry',
            label: 'mobile.recording.retry',
            icon: 'history' as const,
            disabled: retryBlocked,
            onSelect: () => void retry(entry),
          },
        ]
      : []),
    {
      key: 'delete',
      label: 'mobile.history.delete_record',
      icon: 'trash',
      danger: true,
      onSelect: () => confirmDelete(entry),
    },
  ];

  return (
    // Clearance by saving duration: Set to "Do Not Save" to delete permanently immediately, no separate clearance button provided.
    <Screen
      header={<PageHeader title="历史记录" />}
      onScrollBeginDrag={() => setOpenRow(null)}
      scrollEnabled={!swiping}
    >
      <Card>
        <Row
          icon="lock"
          onPress={() => setRetentionOpen(true)}
          title="mobile.history.keep_title"
          value={retentionLabels[retention]}
        />
      </Card>

      {historyUnavailable ? (
        <Text accessibilityRole="alert" style={styles.readFailed}>
          mobile.history.read_failed
        </Text>
      ) : null}
      {entries.length === 0 && !historyUnavailable ? (
        <View style={styles.empty}>
          <Icon color={theme.muted} name="history" size={34} style={styles.emptyIcon} />
          <Text accessibilityRole="header" style={styles.emptyTitle}>
            {retention === 'none' ? '历史已关闭' : '还没有口述记录'}
          </Text>
          <Text style={styles.emptyText}>
            {retention === 'none'
              ? 'mobile.history.keep_disabled_body'
              : 'mobile.history.keep_enabled_body'}
          </Text>
        </View>
      ) : null}

      {entries.length > 0 ? (
        <View style={styles.filters}>
          <SegmentedTabs<HistoryFilter>
            onChange={changeFilter}
            options={HISTORY_FILTERS}
            value={filter}
          />
        </View>
      ) : null}

      {entries.length > 0 && Object.keys(sections).length === 0 ? (
        <View style={styles.empty}>
          <Icon color={theme.muted} name="history" size={34} style={styles.emptyIcon} />
          <Text accessibilityRole="header" style={styles.emptyTitle}>
            mobile.history.filter_empty.title
          </Text>
          <Text style={styles.emptyText}>mobile.history.filter_empty.body</Text>
          <Button
            label="mobile.history.show_all"
            size="sm"
            variant="tertiary"
            onPress={() => changeFilter('all')}
            style={{ marginTop: 12 }}
          />
        </View>
      ) : (
        Object.entries(sections).map(([title, entries]) => (
          <View key={title}>
            {/* Date is the group name of the list group: No. 14 Weakened color regular text. */}
            <Text accessibilityRole="header" localize={false} style={styles.section}>
              {title}
            </Text>
            <Card>
              {entries.map((entry, index) => (
                <React.Fragment key={entry.id}>
                  {index > 0 ? <Separator className="mx-4" /> : null}
                  <SwipeRow
                    actions={actionsOf(entry)}
                    accessibilityExtras={
                      showsInlineRetry(entry) && !retryBlocked
                        ? [
                            {
                              name: 'retry',
                              label: translate(locale, 'mobile.history.retry'),
                              onPerform: () => void retry(entry),
                            },
                          ]
                        : []
                    }
                    onOpenChange={(open) => setOpenRow(open ? entry.id : null)}
                    onPress={() => {
                      // When one row is open, clicking on any row simply closes it, not considered as a click.
                      if (openRow) {
                        setOpenRow(null);
                        return;
                      }
                      // Oral instructions mean copy by point and click; if there is ambiguity in the command to copy, click to open details like the icon on the right;
                      // Lines without text cannot be copied, clicking does nothing (retry on the inline button).
                      if (!entry.text) return;
                      if (isCommand(entry)) setDetails(entry);
                      else copy(entry.text);
                    }}
                    onSwipingChange={(value) => {
                      setSwiping(value);
                      if (value && openRow !== entry.id) setOpenRow(null);
                    }}
                    open={openRow === entry.id}
                  >
                    <View style={styles.entry}>
                      <Text localize={false} style={styles.entryTime}>
                        {new Date(entry.createdAt).toLocaleTimeString(dateLocale, {
                          hour: '2-digit',
                          minute: '2-digit',
                          hourCycle: 'h23',
                        })}
                      </Text>
                      <View style={styles.entryBody}>
                        {IS_HARMONY && entry.text ? (
                          <Text style={styles.disclosure}>mobile.history.ai_generated</Text>
                        ) : null}
                        {/* The delivery text is user content and is displayed on the screen as is. Lines without text will be displayed in a lighter color at the text position. */}
                        <Text
                          localize={false}
                          style={statusOf(entry) ? styles.entryStatus : styles.entryText}
                        >
                          {displayText(entry)}
                        </Text>
                        {/* Completed line pass menu retry: Only "waiting" is displayed within the line, not a button. */}
                        {!showsInlineRetry(entry) &&
                        entry.recording &&
                        retrying === entry.recording.id ? (
                          <View accessibilityLiveRegion="polite" style={styles.recordingPending}>
                            <Spinner size="sm" />
                            <Text style={styles.recordingPendingText}>
                              mobile.recording.retrying
                            </Text>
                          </View>
                        ) : null}
                        {recordingErrors.has(entry.id) ? (
                          <Text
                            accessibilityRole="alert"
                            accessibilityLiveRegion="polite"
                            localize={false}
                            style={styles.recordingError}
                          >
                            {translate(locale, recordingErrors.get(entry.id)!)}
                          </Text>
                        ) : null}
                      </View>
                      {/*
                       * Playback button not placed within lines; if there is no audio recording, a "Retry" option will appear on the right side, on the same line as the status description, without starting a new line.
                       *(Isomorphic to the desktop history row: left time, middle status description, right action). This is the only button within this row.
                       */}
                      {showsInlineRetry(entry) ? (
                        <HeroButton
                          size="sm"
                          variant="tertiary"
                          style={styles.retryButton}
                          accessibilityLabel={translate(
                            locale,
                            retrying === entry.recording!.id
                              ? 'mobile.recording.retrying'
                              : 'mobile.history.retry',
                          )}
                          isDisabled={retryBlocked}
                          onPress={() => void retry(entry)}
                        >
                          {retrying === entry.recording!.id ? <Spinner size="sm" /> : null}
                          <HeroButton.Label>
                            {translate(
                              locale,
                              retrying === entry.recording!.id
                                ? 'mobile.recording.retrying'
                                : 'mobile.history.retry',
                            )}
                          </HeroButton.Label>
                        </HeroButton>
                      ) : null}
                      {isCommand(entry) && entry.text ? (
                        <HeroButton
                          accessibilityLabel={translate(locale, 'mobile.history.details')}
                          hitSlop={4}
                          isIconOnly
                          onPress={() => {
                            if (openRow) setOpenRow(null);
                            else setDetails(entry);
                          }}
                          size="sm"
                          style={styles.detailButton}
                          variant="ghost"
                        >
                          <Icon color={theme.muted} name="eye" size={19} />
                        </HeroButton>
                      ) : null}
                    </View>
                  </SwipeRow>
                </React.Fragment>
              ))}
            </Card>
          </View>
        ))
      )}

      {filteredEntries.length > visibleLimit ? (
        <HeroButton
          accessibilityLabel={translate(locale, 'mobile.history.load_earlier')}
          variant="tertiary"
          onPress={() => setVisibleLimit((limit) => limit + HISTORY_PAGE_SIZE)}
        >
          <HeroButton.Label>{translate(locale, 'mobile.history.load_earlier')}</HeroButton.Label>
        </HeroButton>
      ) : null}

      <Sheet
        description="mobile.history.keep_description"
        onClose={() => setRetentionOpen(false)}
        size="content"
        title="mobile.history.keep_title"
        visible={retentionOpen}
      >
        <RadioList
          onChange={applyRetention}
          options={HISTORY_RETENTION_OPTIONS.map((option) => ({
            value: option,
            label: translate(locale, retentionLabels[option]),
          }))}
          value={retention}
        />
      </Sheet>

      <MenuSheet
        backdrop
        items={menuFor ? menuOf(menuFor) : []}
        onClose={() => setMenuFor(null)}
        visible={Boolean(menuFor)}
      />

      {/* Feedback Panel: Closes after all deliveries are completed and displays "Feedback Sent"; closing also discards the draft and feedback ID. */}
      {feedbackCapabilities ? (
        <FeedbackSheet
          capabilities={feedbackCapabilities}
          onClose={closeFeedback}
          onSent={() => {
            closeFeedback();
            showToast('mobile.feedback.sent');
          }}
          target={feedbackFor}
        />
      ) : null}

      {/* Keep long originals and results scrollable, with an independent copy action for each. */}
      <Sheet
        onClose={() => setDetails(null)}
        title="mobile.history.details"
        size={detailSize(details)}
        visible={Boolean(details)}
      >
        {details ? (
          <>
            {details.command ? (
              <>
                <DetailSection
                  copyLabel="mobile.history.copy_original"
                  label="mobile.history.original"
                  onCopy={() => copy(details.command?.original ?? '')}
                  text={details.command.original}
                />
                <DetailSection
                  copyLabel="mobile.history.copy_instruction"
                  label="mobile.history.instruction"
                  onCopy={() => copy(details.command?.instruction ?? '')}
                  text={details.command.instruction}
                />
              </>
            ) : (
              <Text localize={false} style={styles.detailsMissing}>
                {translate(locale, 'mobile.history.details_missing')}
              </Text>
            )}
            <DetailSection
              copyLabel="mobile.history.copy_result"
              label="mobile.history.result"
              onCopy={() => copy(details.text)}
              text={details.text}
            />
          </>
        ) : null}
      </Sheet>
    </Screen>
  );
}

/** Use a content detent only when the text fits comfortably. The full detent
 * coordinates its scroll view with the native sheet for long and large-print text. */
function detailSize(details: HistoryEntry | null): 'content' | 'full' {
  if (!details) return 'content';
  const { height, width, fontScale } = Dimensions.get('window');
  const texts = details.command
    ? [details.command.original, details.command.instruction, details.text]
    : [details.text];
  const columns = Math.max(1, Math.floor((width - 80) / (16 * fontScale)));
  let lines = 0;
  for (const text of texts) {
    for (const paragraph of text.split('\n')) {
      lines += Math.max(1, Math.ceil(paragraph.length / columns));
    }
  }
  // Reserve room for the grabber, title, section headers, card padding and safe area.
  const estimatedHeight = 170 + 100 * texts.length + lines * 24 * fontScale;
  return fontScale <= 1.2 && estimatedHeight < height * 0.85 ? 'content' : 'full';
}

function DetailSection({
  label,
  copyLabel,
  text,
  onCopy,
}: {
  label: string;
  copyLabel: string;
  text: string;
  onCopy(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  return (
    <View style={styles.detailSection}>
      <View style={styles.detailHeader}>
        <Text localize={false} style={styles.detailLabel}>
          {translate(locale, label)}
        </Text>
        <HeroButton
          accessibilityLabel={translate(locale, copyLabel)}
          hitSlop={4}
          isIconOnly
          onPress={onCopy}
          size="sm"
          variant="ghost"
        >
          <Icon color={theme.muted} name="copy" size={18} />
        </HeroButton>
      </View>
      {/* The text block on the panel takes the secondary card, and no additional white card is stacked on top of it on the panel. */}
      <Card style={styles.detailCard} variant="secondary">
        {IS_HARMONY && label === 'mobile.history.result' && text ? (
          <Text style={styles.disclosure}>mobile.history.ai_generated</Text>
        ) : null}
        <Text localize={false} selectable style={styles.detailText}>
          {text}
        </Text>
      </Card>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    retryButton: { alignSelf: 'center', marginVertical: -6, maxWidth: '46%' },
    recordingPending: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
    recordingPendingText: { fontSize: 14, lineHeight: 20, color: theme.muted },
    recordingError: { marginTop: 6, fontSize: 14, lineHeight: 20, color: theme.danger },
    filters: { marginTop: 16 },
    readFailed: {
      textAlign: 'center',
      color: theme.muted,
      fontSize: 14,
      lineHeight: 21,
      marginTop: 24,
    },
    empty: { alignItems: 'center', paddingHorizontal: 12, paddingTop: 105, gap: 9 },
    emptyIcon: { marginBottom: 6 },
    emptyTitle: {
      fontSize: 17,
      lineHeight: 24,
      color: theme.foreground,
      textAlign: 'center',
      fontWeight: '600',
    },
    emptyText: {
      maxWidth: 262,
      fontSize: 14,
      lineHeight: 21,
      textAlign: 'center',
      color: theme.muted,
    },
    section: {
      fontSize: 14,
      lineHeight: 20,
      color: theme.muted,
      marginTop: 21,
      marginBottom: 8,
      marginLeft: 8,
    },
    entry: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      paddingHorizontal: 16,
      paddingVertical: 17,
      gap: 13,
    },
    entryBody: { flex: 1 },
    entryTime: {
      minWidth: 37,
      marginTop: 3,
      fontSize: 13,
      lineHeight: 19,
      fontVariant: ['tabular-nums'],
      color: theme.muted,
    },
    disclosure: { fontSize: 13, lineHeight: 20, fontWeight: '500', color: theme.foreground },
    entryText: { fontSize: 16, lineHeight: 24, color: theme.foreground },
    entryStatus: { fontSize: 16, lineHeight: 24, color: theme.muted },
    detailButton: { alignSelf: 'center', marginHorizontal: -8, marginVertical: -6 },
    detailsMissing: { fontSize: 14, lineHeight: 21, color: theme.muted, marginBottom: 4 },
    detailSection: { marginBottom: 13 },
    detailHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 8,
    },
    detailLabel: {
      fontSize: 17,
      lineHeight: 24,
      fontWeight: '600',
      color: theme.foreground,
      flex: 1,
    },
    detailCard: { borderRadius: 16, padding: 16 },
    detailText: { fontSize: 16, lineHeight: 24, color: theme.foreground },
  });
