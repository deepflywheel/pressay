import type { CSSProperties, ReactNode } from 'react';

import { PILL_COMPLETE_EXIT_DELAY_MS, RefiningProgress } from './refining-progress.js';
import { durationClock, type RunDurationNotice } from './run-duration.js';
import { Waveform } from './waveform.js';

/**
 * Transcription Capsule: The only status indicator during recording and organization.
 *
 * The capsule window and guidance practice page must always be the same, so there is only one implementation.
 * The only difference between the two implementations is the bearing surface—it has a projection when floating, and no external projection when embedded in the page.
 * The capsule is connected to two additional actions by its outer layer, but the waveform and progress are still controlled by this component alone.
 *
 * It does not contain a second stop button, and does not frequently display the recorded duration; it only provides a shared alert when approaching the upper limit of the recording duration.
 */
export type TranscribeMode = 'recording' | 'refining' | 'complete';

export function TranscribePill({
  mode,
  surface,
  level,
  activity,
  capturing,
  durationNotice,
  warningLabel,
  urgentLabel,
  refiningLabel,
  completeLabel,
  testId,
  waveTestId,
  progressTestId,
  statusTestId,
}: {
  mode: TranscribeMode;
  /** overlay: Transparent background drawn by the capsule window and projection; inline: The same type of floating bottom pills embedded in the page. */
  surface: 'overlay' | 'inline';
  level: number;
  activity?: number;
  /** Is the microphone actually sending data? Before data is sent, the waveform remains at its lowest state. */
  capturing: boolean;
  /** Do not pass or set to null when not entering the duration warning phase; replace the waveform slot when floating, and use independent fixed-width slots when embedded. */
  durationNotice?: RunDurationNotice | null;
  warningLabel?: string;
  urgentLabel?: (seconds: number) => string;
  refiningLabel: string;
  completeLabel: string;
  testId: string;
  waveTestId: string;
  progressTestId: string;
  statusTestId: string;
}): ReactNode {
  return (
    <div
      data-testid={testId}
      data-surface={surface}
      // The capsule window and the practice page share the same state attribute name: there should not be two different names for the same assertion.
      data-presentation={mode}
      className="cmp-transcribe-pill"
      style={
        {
          '--cmp-pill-exit-delay': `${String(PILL_COMPLETE_EXIT_DELAY_MS)}ms`,
        } as CSSProperties
      }
    >
      {/*
        The recording state and organizing state are the same pill with different content, not different sizes: the content of both states is stacked together.
        In the compartment, the hidden side still occupies its space, and the width of the slot is always equal to the sum of the two. Organizing the text is not as likely to cause the pill to jump as arranging the waveform slot.
      */}
      <span className="cmp-pill-slot">
        <span
          className="cmp-pill-slot-item"
          data-active={mode === 'recording'}
          aria-hidden={mode !== 'recording'}
        >
          {mode === 'recording' && surface === 'overlay' && durationNotice ? (
            <span
              className="cmp-transcribe-duration"
              data-urgency={durationNotice.kind}
              aria-label={urgentLabel?.(durationNotice.remainingSeconds)}
              aria-live={durationNotice.kind === 'urgent' ? 'polite' : undefined}
            >
              {durationClock(durationNotice)}
            </span>
          ) : mode === 'recording' ? (
            <Waveform
              level={capturing ? level : 0}
              activity={activity}
              capturing={capturing}
              testId={waveTestId}
            />
          ) : (
            <span className="cmp-pill-wave-placeholder" />
          )}
        </span>
        <span
          className="cmp-pill-slot-item"
          data-active={mode !== 'recording'}
          aria-hidden={mode === 'recording'}
        >
          {mode === 'recording' ? (
            <span className="cmp-refining-label text-[12px] font-medium whitespace-nowrap">
              {refiningLabel}
            </span>
          ) : (
            <RefiningProgress
              label={refiningLabel}
              completeLabel={completeLabel}
              progressTestId={progressTestId}
              statusTestId={statusTestId}
              complete={mode === 'complete'}
            />
          )}
        </span>
      </span>
      {mode === 'recording' && surface === 'inline' && durationNotice ? (
        <span
          data-testid={`${testId}-duration-notice`}
          data-urgency={durationNotice.kind}
          className="cmp-transcribe-duration"
          aria-live={durationNotice.kind === 'urgent' ? 'polite' : undefined}
        >
          {durationNotice.kind === 'warning'
            ? (warningLabel ?? '1:00')
            : (urgentLabel?.(durationNotice.remainingSeconds) ??
              String(durationNotice.remainingSeconds))}
        </span>
      ) : null}
    </div>
  );
}
