import { validateFeedbackMessage } from '@pressay/speech-client';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Button, FieldError, Spinner, TextArea, TextField, Tooltip } from '@heroui/react';
import { FEEDBACK_MESSAGE_MAX_LENGTH } from '@pressay/contracts';

import type { MessageKey } from '../../../../shared/i18n.js';
import { bridge } from '../../../shared/bridge.js';
import { useDesktopLocalization } from '../../../shared/i18n.js';
import { Modal, ModalBody, ModalFooter } from '../../../shared/modal.js';
import { InfoIcon } from '../../../shared/icons.js';
import { recordingStatus, type HistoryRecord } from './history-records.js';
import { useRecordingAvailable } from './recording-availability.js';

/**
 * Feedback pop-up for historical rows.
 *
 * Top-down: The attached record card (with an information icon button in the upper right corner indicating what is included), required feedback text; "Cancel" and "Send" at the bottom.
 * Audio recording required, no user options: If the system has available local audio recording, the main process will upload it along with feedback when the server accepts the recording. Otherwise, only text will be sent.
 * No additional instructions are provided in the form, nor is a playback recording available.
 * The submission in the main process is completed, and the page only requires identity and text. The feedback ID is generated when the pop-up appears, and retries are reused.
 * The pop-up will be uninstalled upon closing, and the draft and feedback IDs will be discarded. The caller must mount this component based on row conditions and must not reuse instances.
 *
 * Three possible outcomes: The message fails to deliver and an error is reported, with the draft retained; the message is delivered, but the recording is not transmitted, resulting in "Retry" and "Completed".
 * If everything is successful, a pop-up will appear to indicate success immediately. The "Send" button will be locked, and all other pathways will be closed.
 */
type Phase = 'editing' | 'sending' | 'sent' | 'unavailable' | 'audio_failed' | 'retrying';

export function HistoryFeedbackDialog({
  record,
  audioAllowed,
  onClose,
}: {
  record: HistoryRecord;
  /** Server Capability `feedbackCapabilities.audio`; if false, no recording will be provided, and no mention of a recording will be made in the accompanying instructions. */
  audioAllowed: boolean;
  onClose: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [feedbackId] = useState(() => crypto.randomUUID());
  const [draft, setDraft] = useState('');
  const [phase, setPhase] = useState<Phase>('editing');
  const [error, setError] = useState<MessageKey | null>(null);
  const active = useRef(true);
  const pending = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  // Same recording identity rules as historical lines; recordings are included only when the record has available local recordings.
  // Whether the upload is truly determined by the main process using the same criteria, with no page-specific switch.
  const recordingId = record.recording?.id ?? record.history?.recordingId ?? record.id;
  const showAudio = useRecordingAvailable(recordingId) && audioAllowed;
  const { message, tooLong } = validateFeedbackMessage(draft, FEEDBACK_MESSAGE_MAX_LENGTH);
  const busy = phase === 'sending' || phase === 'retrying';
  const close = (): void => {
    if (!pending.current) onClose();
  };

  const submit = async (retry: boolean): Promise<void> => {
    if (pending.current || message.length < 1 || tooLong) return;
    pending.current = true;
    setPhase(retry ? 'retrying' : 'sending');
    setError(null);
    // Text not delivered: Return to the form upon first submission and keep the draft; when retried, it is reported that the text has already been delivered, but the issue remains "audio recording not uploaded".
    const failed = (reason: 'rate_limited' | 'failed'): void => {
      if (retry) {
        setPhase('audio_failed');
        return;
      }
      setPhase('editing');
      setError(reason === 'rate_limited' ? 'feedback.rate_limited' : 'feedback.failed');
    };
    try {
      const result = await bridge().history.sendFeedback({
        feedbackId,
        feedbackText: message,
        historyId: record.history?.id ?? null,
        // Retry the same process again: The server will deduplicate based on feedbackId. The delivered text will not be stored repeatedly, only the recording will be re-sent.
        recordingId: record.recording?.id ?? null,
      });
      if (!active.current) return;
      if (result.status === 'failed') failed(result.reason);
      else if (result.audio === 'unavailable') setPhase('unavailable');
      else setPhase(result.audio === 'failed' ? 'audio_failed' : 'sent');
    } catch {
      if (active.current) failed('failed');
    } finally {
      pending.current = false;
    }
  };

  if (
    phase === 'unavailable' ||
    phase === 'sent' ||
    phase === 'audio_failed' ||
    phase === 'retrying'
  ) {
    const delivered = phase === 'sent' || phase === 'unavailable';
    return (
      <Modal
        open
        title={t('feedback.title')}
        onClose={close}
        isDismissable={!busy}
        testId="history-feedback-dialog"
      >
        <ModalBody>
          <p
            role="status"
            data-testid="history-feedback-result"
            className="text-sm leading-relaxed text-foreground"
          >
            {t(
              phase === 'unavailable'
                ? 'feedback.audio_unavailable'
                : delivered
                  ? 'feedback.sent'
                  : 'feedback.audio_failed',
            )}
          </p>
        </ModalBody>
        <ModalFooter render={(props) => <footer {...props} />}>
          {delivered ? null : (
            <Button variant="tertiary" isPending={busy} onPress={() => void submit(true)}>
              {({ isPending }) => (
                <>
                  {isPending ? <Spinner color="current" size="sm" /> : null}
                  {t('recordings.retry')}
                </>
              )}
            </Button>
          )}
          <Button autoFocus isDisabled={busy} onPress={close}>
            {t('feedback.done')}
          </Button>
        </ModalFooter>
      </Modal>
    );
  }

  return (
    <Modal
      open
      title={t('feedback.title')}
      onClose={close}
      isDismissable={!busy}
      testId="history-feedback-dialog"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(false);
        }}
        className="contents"
      >
        <ModalBody className="flex flex-col gap-4">
          {/*
          A comprehensive input container (isomorphic to Typeless): The upper half contains the referenced transcription, and the lower half is the text area for users to write comments.
          It reads like a passage—quotes at the top, comments at the bottom. The focus is on outlining the text across the entire container, with the text area not having any bottom or side outlines.
        */}
          <div
            data-testid="history-feedback-composer"
            className="flex flex-col overflow-hidden rounded-xl border border-border bg-background outline-2 -outline-offset-2 outline-transparent transition-[outline-color] focus-within:outline-focus"
          >
            {/* Reference block: The title row contains an icon for adding references, and there is a vertical line to the left of the text. The text represents the user’s content, while the status description is part of the interface text. These two elements do not share the same node. */}
            <div
              aria-label={t('feedback.entry_label')}
              data-testid="history-feedback-entry"
              className="flex flex-col gap-1.5 bg-default px-4 py-3"
            >
              <div className="flex items-center gap-0.5">
                <span className="text-xs font-semibold text-muted">
                  {t('feedback.quote_title')}
                </span>
                {/* Instructions are included in the information icon next to the title: Hover or keyboard focus to display Tooltips. If there is no recording available, the instructions will not mention the recording. */}
                <Tooltip>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="tertiary"
                    className="-my-1.5 size-6 min-w-6 shrink-0"
                    aria-label={t('feedback.attachments_info')}
                    data-testid="history-feedback-info"
                  >
                    <InfoIcon size={14} />
                  </Button>
                  <Tooltip.Content className="max-w-xs break-normal">
                    {t(
                      showAudio
                        ? 'feedback.attachments_hint'
                        : 'feedback.attachments_hint_no_audio',
                    )}
                  </Tooltip.Content>
                </Tooltip>
              </div>
              <div className="border-l-2 border-muted pl-2.5 text-sm leading-relaxed">
                {record.text.trim() ? (
                  <p
                    data-selectable
                    data-user-content
                    className="line-clamp-2 break-words whitespace-pre-wrap text-muted"
                  >
                    {record.text}
                  </p>
                ) : (
                  <p className="text-muted">
                    {t(
                      record.recording
                        ? `recordings.${recordingStatus(record.recording)}`
                        : 'feedback.entry_empty',
                    )}
                  </p>
                )}
              </div>
            </div>
            <TextField
              aria-label={t('feedback.message_label')}
              value={draft}
              isDisabled={busy}
              isInvalid={tooLong}
              onChange={(next) => {
                setDraft(next);
                setError(null);
              }}
              fullWidth
            >
              <TextArea
                autoFocus
                rows={4}
                placeholder={t('feedback.message_placeholder')}
                className="resize-none rounded-none border-0 bg-transparent px-4 py-3.5 shadow-none outline-none focus:outline-none focus-visible:outline-none focus:ring-0 focus-visible:ring-0 hover:bg-transparent focus:bg-transparent"
              />
              {tooLong ? (
                <div role="alert">
                  <FieldError className="mt-1">
                    {t('feedback.message_too_long', { count: FEEDBACK_MESSAGE_MAX_LENGTH })}
                  </FieldError>
                </div>
              ) : null}
            </TextField>
          </div>
          {/*
          Submission failed. It is not marked in the text box: Once the field is in an invalid state, the native form validation will prevent the next submission.
          And what the user needs to do at this moment is to send the content as it is again. The draft remains unchanged, and the explanation is presented on a separate line.
        */}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {t(error)}
            </p>
          ) : null}
        </ModalBody>
        <ModalFooter render={(props) => <footer {...props} />}>
          <Button variant="tertiary" isDisabled={busy} onPress={close}>
            {t('auth.cancel')}
          </Button>
          <Button type="submit" isPending={busy} isDisabled={message.length < 1 || tooLong}>
            {({ isPending }) => (
              <>
                {isPending ? <Spinner color="current" size="sm" /> : null}
                {t(isPending ? 'feedback.sending' : 'feedback.send')}
              </>
            )}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
