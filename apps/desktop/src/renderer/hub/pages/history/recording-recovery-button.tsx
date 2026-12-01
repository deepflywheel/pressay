import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Tooltip } from '@heroui/react';
import type { RecordingManifest } from '@pressay/local-storage';
import type { MessageKey } from '../../../../shared/i18n.js';
import { bridge } from '../../../shared/bridge.js';
import { InfoIcon, RetryIcon } from '../../../shared/icons.js';

type Translate = (key: MessageKey) => string;
/** The results are read back through a unified list. Late recovery return values cannot insert old account text into the current page. */
export function useRecordingRecovery(id: string) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<MessageKey | null>(null);
  const live = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  /** `retry`: When the user actively performs "retry" or "retry transcription", the entire recording is re-identified; all interfaces include this option. */
  const recover = async (retry = false) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(null);
    try {
      const result = await bridge().recordings.recover(id, retry);
      // The exhaustion of the quota follows the global rule, while the other reasons are explained locally.
      if (!result.ok && live.current)
        setFailed(
          result.reason === 'quota_exhausted'
            ? 'error.quota_exhausted'
            : `recordings.${result.reason}`,
        );
    } catch {
      if (live.current) setFailed('recordings.failed');
    } finally {
      pending.current = false;
      if (live.current) setBusy(false);
    }
  };
  return { busy, failed, recover };
}
type Recovery = ReturnType<typeof useRecordingRecovery>;

export function RecordingRecoveryError({
  recovery,
  t,
}: {
  recovery: Recovery;
  t: Translate;
}): ReactNode {
  return recovery.failed ? (
    <p role="status" className="mt-2 text-sm text-danger">
      {t(recovery.failed)}
    </p>
  ) : null;
}

export function RecordingRetryButton({
  recovery,
  t,
}: {
  recovery: Recovery;
  t: Translate;
}): ReactNode {
  return (
    <Button
      size="sm"
      variant="tertiary"
      isDisabled={recovery.busy}
      onPress={() => void recovery.recover(true)}
    >
      <RetryIcon />
      {t(recovery.busy ? 'recordings.recovering' : 'recordings.retry')}
    </Button>
  );
}

/**
 * Rows without text are displayed in the text section. There are three possible states: audio silent, canceled, and incomplete. The text in weakened color is marked with a circle “i”.
 * Actions are not shown here: The entrance to retrieve text is the "Retry" button that is always visible on the right side of the line.
 */
export function RecordingStatusNote({
  recording,
  recovery,
  t,
}: {
  recording: RecordingManifest;
  recovery: Recovery;
  t: Translate;
}): ReactNode {
  const hints = [
    recording.state === 'incomplete' ? t('recordings.incomplete') : '',
    recording.mode === 'command' ? t('recordings.command_note') : '',
  ]
    .filter(Boolean)
    .join(' ');
  const status = recording.noSpeech
    ? 'no_speech'
    : recording.cancelled
      ? 'cancelled'
      : 'unfinished';
  return (
    <>
      <span className="inline-flex items-center gap-1 text-muted">
        {t(`recordings.${status}`)}
        <Tooltip>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            className="-my-[5px] text-muted"
            aria-label={t(`recordings.${status}_info`)}
          >
            <InfoIcon size={16} />
          </Button>
          <Tooltip.Content className="max-w-xs break-normal">
            {t(`recordings.${status}_hint`)}
            {status !== 'no_speech' && hints ? ` ${hints}` : ''}
          </Tooltip.Content>
        </Tooltip>
      </span>
      {/* If the active retry fails, explain the issue on the spot. */}
      <RecordingRecoveryError recovery={recovery} t={t} />
    </>
  );
}
