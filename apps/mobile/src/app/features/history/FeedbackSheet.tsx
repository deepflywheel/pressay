import { feedbackWithDiagnostics } from '@pressay/contracts';
import { validateFeedbackMessage } from '@pressay/speech-client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type TextInput } from 'react-native';
import { Button as HeroButton } from 'heroui-native';
import {
  FEEDBACK_MESSAGE_MAX_LENGTH,
  type CreateFeedbackBody,
  type FeedbackCapabilities,
} from '@pressay/contracts';
import type { HistoryEntry } from '@pressay/local-storage';

import { useApp } from '../../AppProvider';
import { userFacingErrorKey } from '../../../services/api-error';
import {
  buildFeedbackEntry,
  probeFeedbackAudio,
  readFeedbackEnvironment,
  submitFeedback,
} from './feedback';
import type { RecordingHistoryEntry } from './recording-history';
import { Icon } from '../../../ui/Icon';
import { Button, ErrorText, Field, Sheet } from '../../../ui/primitives';
import { Text, translate, useLocale, type Localizable } from '../../../ui/i18n';
import { useTheme, withAlpha, type Theme } from '../../../ui/theme';

/** Single open feedback form: The attached historical rows and the feedback ID generated during this opening (reusable after retrying, discarded upon closing). */
export interface FeedbackTarget {
  feedbackId: string;
  refreshed: Promise<RecordingHistoryEntry>;
  /** The line displayed after the historical page was merged. */
  row: RecordingHistoryEntry;
  /** Its original line in the historical log; null when there is only audio recording and no historical lines. */
  stored: HistoryEntry | null;
  /** The text displayed in history; lines without text are the same status descriptions in history (translated to the interface language). */
  preview: string;
}

/**
 * Historical Record Feedback Panel: HeroUI `BottomSheet`
 * Top-down is the attached record card (with an information icon button in the upper right corner), feedback text, and "Cancel" and "Send" buttons at the bottom. The recording has no switch: this line has available local recording capabilities, and the server will always attach the recording when receiving it. The form does not provide a way to play the recording.
 * Sending: locks the "Send" button and closes the window; closing will discard the draft and feedback ID.
 * The attached content description is the second bottom panel stacked on top of the form: read-only, close it without affecting the form or draft.
 */
export function FeedbackSheet({
  target,
  capabilities,
  onClose,
  onSent,
}: {
  target: FeedbackTarget | null;
  capabilities: FeedbackCapabilities;
  onClose(): void;
  /** All feedback (including the attached audio) has been delivered: The panel closes and "Feedback sent" is displayed. */
  onSent(): void;
}): React.JSX.Element {
  const [locked, setLocked] = useState(false);
  // Changing sheet size replaces its scroll container. Keep the accepted payload
  // above that boundary so retries reuse the original feedback ID and contents.
  const [failedUpload, setFailedUpload] = useState<CreateFeedbackBody | null>(null);
  const retryBody = failedUpload?.feedbackId === target?.feedbackId ? failedUpload : null;
  /** Open attached content description: Choose one of the two copy texts based on whether there is an attached recording in that line. */
  const [info, setInfo] = useState<Localizable | null>(null);
  /** The input box will only focus and display the keyboard after the panel slides into place; focusing during the opening animation will push the panel content off the edge of the screen. */
  const input = useRef<TextInput>(null);
  // No in-traffic submission when the panel is closed; the lock and instructions left when last opened are not carried over to the next time.
  useEffect(() => {
    if (!target) {
      setLocked(false);
      setInfo(null);
      setFailedUpload(null);
    }
  }, [target]);
  return (
    <>
      <Sheet
        dismissible={!locked}
        onClose={onClose}
        onOpened={() => input.current?.focus?.()}
        size={retryBody ? 'content' : 'full'}
        title="mobile.feedback.title"
        visible={Boolean(target)}
      >
        {target ? (
          <FeedbackForm
            key={target.feedbackId}
            capabilities={capabilities}
            inputRef={input}
            retryBody={retryBody}
            onUploadFailure={setFailedUpload}
            onClose={onClose}
            onLockedChange={setLocked}
            onSent={onSent}
            onShowInfo={setInfo}
            target={target}
          />
        ) : null}
      </Sheet>
      {/* Same presentation as the "More" option on the history page: a pop-up card with a mask at the bottom; collapse by clicking on the mask, swiping down, or closing the button. It is displayed after the form, stacked above it. */}
      <Sheet
        onClose={() => setInfo(null)}
        size="content"
        title="mobile.feedback.attachment_info"
        visible={info !== null}
      >
        {info ? <InfoNote text={info} /> : null}
      </Sheet>
    </>
  );
}

function InfoNote({ text }: { text: Localizable }): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  return (
    <Text localize={false} style={styles.infoNote}>
      {translate(locale, text)}
    </Text>
  );
}

type Phase = 'editing' | 'sending' | 'audio_failed' | 'retrying';

function FeedbackForm({
  target,
  capabilities,
  inputRef,
  retryBody,
  onUploadFailure,
  onClose,
  onSent,
  onLockedChange,
  onShowInfo,
}: {
  target: FeedbackTarget;
  inputRef: React.Ref<TextInput>;
  retryBody: CreateFeedbackBody | null;
  onUploadFailure(body: CreateFeedbackBody): void;
  capabilities: FeedbackCapabilities;
  onClose(): void;
  onSent(): void;
  onLockedChange(locked: boolean): void;
  onShowInfo(note: Localizable): void;
}): React.JSX.Element {
  const { state, captureRunOwnerStage, adjudicateSessionError } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [message, setMessage] = useState('');
  /** Whether the text area is focused: The emphasis color outline is drawn on the entire composite container, not on the text area itself. */
  const [focused, setFocused] = useState(false);
  /** Number of bytes that can be attached as audio recording; null indicates that there is no available local recording, or the server does not accept audio recordings, and only text is sent. */
  const [audioBytes, setAudioBytes] = useState<number | null>();
  const preparation = useRef<Promise<{ row: RecordingHistoryEntry; bytes: number | null }> | null>(
    null,
  );
  const pending = useRef(false);
  const { message: text, tooLong } = validateFeedbackMessage(message, FEEDBACK_MESSAGE_MAX_LENGTH);
  const [phase, setPhase] = useState<Phase>(retryBody ? 'audio_failed' : 'editing');
  const [error, setError] = useState<Localizable | null>(null);
  /**
   * Account review: Captures the owner level when the form is opened. It is false after account switching or logging out.
   * The form uninstallation is also invalid, and the late receipt will no longer appear on the interface.
   */
  const guard = useRef<{
    current(): boolean;
    alive: boolean;
    abort: AbortController | null;
  } | null>(null);
  guard.current ??= { current: captureRunOwnerStage(), alive: true, abort: null };
  const current = () => guard.current!.alive && guard.current!.current();
  const token = state.auth?.session.accessToken ?? null;
  const recording = target.row.recording ?? null;
  const busy = phase === 'sending' || phase === 'retrying';

  useEffect(() => {
    const scope = guard.current!;
    scope.alive = true;
    if (!retryBody) {
      preparation.current ??= target.refreshed.then(async (row) => ({
        row,
        bytes: current() ? await probeFeedbackAudio(row, capabilities) : null,
      }));
      void preparation.current.then(({ bytes }) => {
        if (scope.alive && scope.current()) setAudioBytes(bytes);
      });
    }
    return () => {
      // Close the form, exit the history page, or replace the account: abort the in-progress request and discard the draft.
      scope.alive = false;
      scope.abort?.abort();
    };
    // The form is rebuilt based on the feedback ID, and the attached records remain unchanged throughout its lifecycle.
  }, []);
  // The ongoing submission will be terminated when the session is changed (logout, relogin, account switch); the native upload will be canceled along with the recording storage as the session changes.
  useEffect(
    () => () => {
      guard.current?.abort?.abort();
    },
    [token],
  );
  useEffect(() => {
    onLockedChange(busy);
  }, [busy, onLockedChange]);

  const deliver = async (body: CreateFeedbackBody, failedPhase: Phase) => {
    if (!token) return;
    const controller = new AbortController();
    guard.current!.abort = controller;
    try {
      const result = await submitFeedback({
        token,
        body,
        current,
        signal: controller.signal,
        wantsAudio: capabilities.audio && body.entry.recording !== null,
        recordingId: body.audioBytes !== null && recording ? recording.id : null,
      });
      if (result === 'aborted' || !current()) return;
      if (result === 'sent') onSent();
      else {
        onUploadFailure(body);
        setPhase('audio_failed');
      }
    } catch (failure) {
      if (!current() || adjudicateSessionError(failure)) return;
      if (failedPhase === 'editing')
        setError(userFacingErrorKey(failure, 'mobile.feedback.send_failed'));
      setPhase(failedPhase);
    }
  };

  const send = async () => {
    if (
      phase !== 'editing' ||
      pending.current ||
      !text ||
      tooLong ||
      !token ||
      !preparation.current
    )
      return;
    pending.current = true;
    try {
      setPhase('sending');
      setError(null);
      // Environment pickup time.
      const [{ row, bytes }, environment] = await Promise.all([
        preparation.current,
        readFeedbackEnvironment(locale),
      ]);
      if (!current()) return;
      await deliver(
        feedbackWithDiagnostics(
          {
            feedbackId: target.feedbackId,
            message: text,
            entry: buildFeedbackEntry(row, target.stored, state.account?.encryptionPublicKey),
            environment,
            audioBytes: bytes,
          },
          capabilities.diagnostics === true,
          row.recording?.diagnostics ?? target.stored?.diagnostics,
        ),
        'editing',
      );
    } catch {
      if (current()) {
        setError('mobile.feedback.send_failed');
        setPhase('editing');
      }
    } finally {
      pending.current = false;
    }
  };

  const retry = async () => {
    if (phase !== 'audio_failed' || pending.current || !retryBody) return;
    pending.current = true;
    try {
      setPhase('retrying');
      await deliver(retryBody, 'audio_failed');
    } finally {
      pending.current = false;
    }
  };

  if (phase === 'audio_failed' || phase === 'retrying') {
    return (
      <View>
        <Text accessibilityRole="alert" style={styles.notice}>
          {retryBody?.audioBytes == null
            ? 'mobile.feedback.audio_unavailable'
            : 'mobile.feedback.audio_failed'}
        </Text>
        <View style={styles.actions}>
          <Button
            disabled={busy}
            label="完成"
            onPress={onClose}
            style={styles.action}
            variant="tertiary"
          />
          {retryBody?.audioBytes != null && (
            <Button
              label="mobile.feedback.retry"
              loading={busy}
              onPress={() => void retry()}
              style={styles.action}
            />
          )}
        </View>
      </View>
    );
  }

  /** The line contains an attached recording: The recording is mentioned in the accompanying instructions. */
  const attachable = Boolean(recording) && audioBytes != null;
  return (
    <View>
      {/*
        A comprehensive input container (isomorphic to Typeless): The upper half contains the referenced transcription, and the lower half is the text area for users to write comments.
        It reads like a passage—quotations at the top, comments below. The focus is on outlining the border across the entire container.
      */}
      <View style={[styles.composer, focused && styles.composerFocused]}>
        <View style={styles.quote}>
          <View style={styles.quoteHeader}>
            <Text style={styles.quoteTitle}>mobile.feedback.quote_title</Text>
            {/* Information icon button next to the title indicates what is included. */}
            <HeroButton
              accessibilityLabel={translate(locale, 'mobile.feedback.attachment_info')}
              hitSlop={8}
              isDisabled={audioBytes === undefined}
              isIconOnly
              onPress={() =>
                onShowInfo(
                  attachable
                    ? 'mobile.feedback.attachment_note'
                    : 'mobile.feedback.attachment_note_no_audio',
                )
              }
              size="sm"
              style={styles.infoButton}
              variant="ghost"
            >
              <Icon color={theme.accent} name="info" size={16} />
            </HeroButton>
          </View>
          {/* Read-only citation text: The user content is displayed as is, with a maximum of two lines, and a vertical citation line on the left. */}
          <View style={styles.quoteBody}>
            <Text localize={false} numberOfLines={2} style={styles.quoteText}>
              {target.preview}
            </Text>
          </View>
        </View>
        <Field
          bare
          disabled={busy}
          inputRef={inputRef}
          multiline
          onChangeText={setMessage}
          onFocusChange={setFocused}
          placeholder="mobile.feedback.placeholder"
          prose
          value={message}
        />
      </View>
      {tooLong || error ? (
        <View style={styles.error}>
          <ErrorText>
            {translate(locale, tooLong ? 'mobile.feedback.message_too_long' : error!)}
          </ErrorText>
        </View>
      ) : null}
      <View style={styles.actions}>
        <Button
          disabled={busy}
          label="取消"
          onPress={onClose}
          style={styles.action}
          variant="tertiary"
        />
        <Button
          disabled={!text || tooLong}
          label="mobile.feedback.send"
          loading={busy}
          onPress={() => void send()}
          style={styles.action}
        />
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    // The combined container refers to the input boxes on this panel: the background color is the same as the input boxes in the panel, the outline is 2, and the focus changes to a different color for emphasis.
    composer: {
      borderRadius: 16,
      borderWidth: 2,
      borderColor: 'transparent',
      backgroundColor: theme.default,
      padding: 12,
      gap: 12,
    },
    composerFocused: { borderColor: theme.accent },
    // The reference block is one level deeper than the container, containing a title line and the text with vertical lines.
    quote: {
      borderRadius: 12,
      backgroundColor: withAlpha(theme.foreground, 0.07),
      paddingHorizontal: 12,
      paddingVertical: 10,
      gap: 6,
    },
    quoteHeader: { flexDirection: 'row', alignItems: 'center', gap: 2 },
    quoteTitle: {
      flexShrink: 1,
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '600',
      color: theme.foreground,
    },
    infoButton: { width: 24, height: 24, minWidth: 24, minHeight: 24 },
    quoteBody: { borderLeftWidth: 2, borderLeftColor: theme.accent, paddingLeft: 8 },
    quoteText: { fontSize: 14, lineHeight: 21, color: theme.muted },
    infoNote: { fontSize: 16, lineHeight: 24, color: theme.foreground, paddingBottom: 8 },
    notice: { fontSize: 16, lineHeight: 24, color: theme.foreground },
    error: { marginTop: 12 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 16 },
    action: { flex: 1, minHeight: 48 },
  });
