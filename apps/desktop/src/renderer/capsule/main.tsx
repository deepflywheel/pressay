import { StrictMode, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { SPEECH_FLOW_MAX_RUN_MS } from '@pressay/contracts';

import type { MessageKey } from '../../shared/i18n.js';
import type { VoiceRunState, CaptureState } from '../../shared/ipc-contract.js';
import { CapsuleTranslationTarget } from './translation-target.js';
import { bridge } from '../shared/bridge.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { useRunElapsed } from './run-elapsed.js';
import { recordingRunId, runDurationNotice } from '../shared/run-duration.js';
import { useSurfaceSize } from '../shared/surface.js';
import '../shared/theme.css';
import { followSystemColorScheme } from '../shared/color-scheme.js';
import '../shared/overlay.css';
import './capsule.css';

import { Capsule } from '../shared/capsule.js';
import { useCapsulePresentation } from './presentation.js';

/**
 * Capsule Window: The only indicator of ongoing oral communication; nothing else is required.
 *
 * It is deliberately a pure display layer—the audio and speech pipelines are kept within the audio renderer, and the capsule only subscribes.
 * The running status of the main process broadcast and the audio live transmission received. Keep the status owner aside.
 * Breaking the window will prevent two renderers from synchronizing with each other.
 *
 * The window size is always equal to the content rendered here (`useSurfaceSize`); there is no content when it is in standby mode.
 * The main process hides the entire window according to the reported pattern (standby without a visible surface).
 */

function App(): ReactNode {
  const { t } = useDesktopLocalization();
  const rootRef = useRef<HTMLDivElement>(null);
  const [runState, setRunState] = useState<VoiceRunState | null>(null);
  const [capture, setCapture] = useState<CaptureState>({ level: 0, capturing: false });
  const [diagnosticElapsedMs, setDiagnosticElapsedMs] = useState<number | null>(null);
  /**
   * Result broadcast. The serial numbers are used because the same key may appear twice in a row.
   * The active area will not be displayed again, even though the user has actually performed two actions.
   */
  const [announcement, setAnnouncement] = useState<{ key: MessageKey; seq: number } | null>(null);

  useSurfaceSize(rootRef);

  useEffect(() => {
    const api = bridge();
    void api.voice.getState().then(setRunState);
    const unsubscribers = [
      api.voice.onStateChanged((state) => {
        setDiagnosticElapsedMs(null);
        setRunState(state);
      }),
      api.voice.onAnnouncement((key) => {
        setAnnouncement((previous) => ({ key, seq: (previous?.seq ?? 0) + 1 }));
      }),
      api.capsule.onCaptureChanged(setCapture),
      // Visual QA and screenshot testing use the same diagnostic process for injection of states.
      api.capsule.onDiagnosticStateRequested((state) => {
        setRunState(state.runState);
        setCapture({ level: state.level, capturing: state.capturing });
        setDiagnosticElapsedMs(state.elapsedMs);
      }),
    ];
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  }, []);

  const presentation = useCapsulePresentation(runState?.phase, capture.capturing);
  const isCommandMode = runState?.mode === 'command';
  const activeRunId = recordingRunId(runState?.phase, runState?.runId);
  const elapsedMs = useRunElapsed(activeRunId, { maxMs: SPEECH_FLOW_MAX_RUN_MS });
  const durationNotice = runDurationNotice(diagnosticElapsedMs ?? elapsedMs);

  // Main process shows and hides windows based on visibility: The window only hides after the performance is completed, and reports an idle status.
  useEffect(() => {
    bridge().windows.reportCapsulePresentation(presentation);
  }, [presentation]);

  return (
    /*
     * `w-max` (width: max-content) instead of `w-fit`: The viewport of the rendering layer is the window itself.
     * Using a constrained width to measure content will result in a flattened outcome, and setting the window width based on this will never converge back to its original state.
     */
    <div ref={rootRef} className="flex w-max flex-col items-center">
      {presentation === 'recording' &&
      runState?.inputMode === 'translation' &&
      runState.runId &&
      runState.outputLanguage ? (
        <CapsuleTranslationTarget
          key={runState.runId}
          language={runState.outputLanguage}
          languages={runState.translationLanguages ?? [runState.outputLanguage]}
          onSelect={(language) =>
            bridge().voice.selectTranslationLanguage(runState.runId!, language)
          }
        />
      ) : null}
      <Capsule
        presentation={presentation}
        listeningLabel={
          runState?.inputMode === 'translation'
            ? `${t('modes.translation')} · ${runState.outputLanguage ?? ''}`
            : t(isCommandMode ? 'capsule.command_mode_listening' : 'capsule.listening')
        }
        refiningLabel={t('capsule.refining')}
        completeLabel={t('capsule.complete')}
        level={capture.level}
        activity={capture.activity}
        capturing={capture.capturing}
        durationNotice={durationNotice}
        durationWarningLabel={t('recording.one_minute_left')}
        durationUrgentLabel={(seconds) => t('recording.seconds_left', { count: seconds })}
        abortLabel={t('capsule.abort')}
        finishLabel={t('capsule.finish')}
        // The two buttons are aliases for two existing exit options: the right button is equivalent to pressing the voice shortcut key again, and the left button is equivalent to Esc.
        onStopRecording={() => bridge().voice.stop()}
        onAbort={() => bridge().voice.cancel()}
      />
      {/*
       * Result broadcast: The rewind compresses the visible phase into an instant.
       * For screen readers, a fleeting appearance of a form does not mean anything. Polite does not rush to broadcast; it only adds a comment during screen reader idle times.
       */}
      <span key={announcement?.seq ?? 0} className="sr-only" role="status" aria-live="polite">
        {announcement ? t(announcement.key) : ''}
      </span>
    </div>
  );
}

followSystemColorScheme();
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
