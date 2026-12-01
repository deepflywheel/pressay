import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { NOTICE_FADE_MS } from '../../shared/surface-motion.js';
import type { CapsulePresentation } from '../../shared/ipc-contract.js';
import { CheckIcon, CloseIcon } from './icons.js';
import { PILL_COMPLETE_EXIT_DELAY_MS } from './refining-progress.js';
import type { RunDurationNotice } from './run-duration.js';
import { TranscribePill } from './transcribe-pill.js';

/**
 * Capsule: The only indicator for oral instructions, appearing only during the run.
 *
 * Nothing is rendered when on standby—the window size equals the content; without content, there is no window. No bars, no dragging.
 * The recording mode is like taking a pill with "left button, waveform, right button": the two buttons are two mouse aliases with existing exits.
 * Right button equivalent to pressing the voice shortcut again, left button equivalent to Esc; there is no third action on the capsule.
 */
export function Capsule({
  presentation,
  listeningLabel,
  refiningLabel,
  completeLabel,
  level,
  activity,
  capturing,
  durationNotice,
  durationWarningLabel,
  durationUrgentLabel,
  abortLabel,
  finishLabel,
  onStopRecording,
  onAbort,
}: {
  presentation: CapsulePresentation;
  listeningLabel: string;
  refiningLabel: string;
  completeLabel: string;
  level: number;
  activity?: number;
  /** Is the microphone actually sending data? Before data is sent, the waveform remains at its lowest state. */
  capturing: boolean;
  durationNotice: RunDurationNotice | null;
  durationWarningLabel: string;
  durationUrgentLabel: (seconds: number) => string;
  /** Left button: Termination of equivalent Esc key. */
  abortLabel: string;
  /** Right button: End of the equivalent voice shortcut key press. */
  finishLabel: string;
  /** Same semantics as pressing the shortcut key: stop. */
  onStopRecording: () => void;
  /** Abort all ongoing tasks; same semantics as Esc. */
  onAbort: () => void;
}): ReactNode {
  /*
   * Confirm that shot: Press the right button to toggle the emphasis color to blue.
   * Fade out with the right button and reset after its completion; the next run does not inherit the old confirmation color.
   */
  const [sealed, setSealed] = useState(false);
  const recording = presentation === 'recording';
  const [previousPresentation, setPreviousPresentation] = useState(presentation);
  if (presentation !== previousPresentation) {
    setPreviousPresentation(presentation);
    if (sealed && (recording || presentation === 'idle')) setSealed(false);
  }

  useEffect(() => {
    if (recording || !sealed) return undefined;
    const timer = window.setTimeout(() => setSealed(false), NOTICE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [recording, sealed]);

  if (presentation === 'idle') return null;

  return (
    /*
     * One pill: rounded corners on the outer layer, background color and projection, round buttons at both ends, concentric with the pill.
     * There is only a waveform in the middle. The arrangement progress sweeps across the entire outer layer. The right button fades out; only the transparency is changed, not the position.
     * The width of the pill remains constant throughout the process.
     * Capsule does not express actions: The oral mode and command mode capsules are identical, with no labels or prompts.
     */
    <div className="flex flex-col items-center">
      <div
        data-testid="capsule-transcribe-control"
        data-presentation={presentation}
        className="cmp-capsule-transcribe-control"
        // The completed delay is set using CSS variables, which are only inherited downward. These variables are written on the inner pill, and cannot be accessed from the outer layer.
        style={
          { '--cmp-pill-exit-delay': `${String(PILL_COMPLETE_EXIT_DELAY_MS)}ms` } as CSSProperties
        }
      >
        <CapsuleButton
          testId="capsule-abort"
          edge="leading"
          label={abortLabel}
          active={recording || presentation === 'refining'}
          onActivate={onAbort}
        >
          <CloseIcon size={14} />
        </CapsuleButton>
        <div
          data-testid="capsule"
          className="inline-flex items-center"
          role="status"
          aria-label={
            recording ? listeningLabel : presentation === 'complete' ? completeLabel : refiningLabel
          }
        >
          <TranscribePill
            mode={recording ? 'recording' : presentation === 'complete' ? 'complete' : 'refining'}
            surface="overlay"
            level={level}
            activity={activity}
            capturing={capturing}
            durationNotice={recording ? durationNotice : null}
            warningLabel={durationWarningLabel}
            urgentLabel={durationUrgentLabel}
            refiningLabel={refiningLabel}
            completeLabel={completeLabel}
            testId="capsule-pill"
            waveTestId="capsule-waveform"
            progressTestId="capsule-refining-progress"
            statusTestId="capsule-refining"
          />
        </div>
        <CapsuleButton
          testId="capsule-finish"
          edge="trailing"
          label={finishLabel}
          active={recording}
          pressed={sealed}
          onActivate={() => {
            setSealed(true);
            onStopRecording();
          }}
        >
          <CheckIcon size={14} />
        </CapsuleButton>
      </div>
    </div>
  );
}

/**
 * Round buttons at both ends of the pill.
 *
 * Event local termination: When bubbling up, the "abortion" can be mistakenly interpreted as an "end" – the two have opposite rulings regarding the destination of the result.
 * When not present (organized, completed), only hide without uninstalling: The placeholder remains unchanged, so the pill won't shrink during phase switching.
 * The capsule window cannot obtain focus, the button does not enter the Tab chain; screen reading relies on the status label of the waveform segment and the result broadcast.
 */
function CapsuleButton({
  testId,
  edge,
  label,
  active,
  pressed = false,
  onActivate,
  children,
}: {
  testId: string;
  edge: 'leading' | 'trailing';
  label: string;
  active: boolean;
  pressed?: boolean;
  onActivate: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={testId}
      data-edge={edge}
      data-active={active}
      data-pressed={pressed}
      className="cmp-capsule-button"
      aria-label={label}
      aria-hidden={!active}
      disabled={!active}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        if (active) onActivate();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {children}
    </button>
  );
}
