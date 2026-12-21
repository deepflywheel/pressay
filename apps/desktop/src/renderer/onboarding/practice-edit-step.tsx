import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import type { ShortcutBinding } from '../../shared/shortcuts.js';

import type { OnboardingPracticeResult, VoiceRunState } from '../../shared/ipc-contract.js';
import { bridge } from '../shared/bridge.js';
import { ShortcutKeys } from '../shared/shortcut-keys.js';
import { OnboardingArtwork, OnboardingContent } from '../shared/onboarding-shell.js';
import { useDesktopLocalization } from '../shared/i18n.js';

import { PracticeNavigation, ShortcutInstruction, StepDescription, StepTitle } from './layout.js';
import { applyPracticeEdit, insertAtCaret, PracticeHost } from './practice-host.js';
import { PracticeGuide, usePracticeHint } from './practice-guide.js';
import { PracticeValue } from './practice-value.js';
import { practiceExample } from './practice-examples.js';
import type { OnboardingStep } from './steps.js';

interface SelectionHint {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * Electoral rewriting exercise uses real run: writable draft for in-place replacement, and when writing is not possible, it is reported to the official results.
 *
 * The practice box is in Pressay's own window. The accessibility feature does not read it, so the selection is reported to the main process from here.
 * The main process freezes it at `T_press` and proceeds with the formal rewriting pipeline, which is the same process as selecting and clicking in other applications.
 * The pattern is determined solely by the actual shortcut keys; the returned delivery determines whether to insert or replace, and read-only materials are always given official notice.
 */
export function PracticeEditStep({
  step,
  binding,
  stopBinding,
  keyPressed,
  stopKeyPressed = false,
  memo,
  result,
  completed,
  onResult,
  onComplete,
  onMemoChange,
  onBack,
  onNext,
}: {
  step: OnboardingStep;
  binding: ShortcutBinding;
  stopBinding: ShortcutBinding;
  stopKeyPressed?: boolean;
  keyPressed: boolean;
  /** This example uses existing edited content if available; otherwise, it uses examples in the current language. */
  memo: string;
  result: OnboardingPracticeResult | null;
  /** Completed or reached steps thereafter: Continued without being taken back. */
  completed: boolean;
  onResult: (result: OnboardingPracticeResult | null) => void;
  /** Received instructions for this example: the container is marked as ready to proceed to the next step. */
  onComplete: () => void;
  onMemoChange: (text: string) => void;
  onBack?: () => void;
  onNext: () => void;
}): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const example = practiceExample(step.exercise);
  const [practiceId] = useState(() => crypto.randomUUID());
  const [instructionStarted, setInstructionStarted] = useState(result?.mode === 'command');
  const [selectionText, setSelectionText] = useState('');
  const hasSelection = selectionText.length > 0;
  const showInstruction = hasSelection || instructionStarted;
  const { hint, clearHint } = usePracticeHint(practiceId, example.mode, binding, !showInstruction);
  const [text, setText] = useState(memo);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const selectionRef = useRef<SelectionHint | null>(null);
  // The subscription callback only follows the lifecycle of the practice page: If the callback identity is dependent, the subscription will be re-established as soon as the progress changes after completion.
  // On cleanup, cancel the exercise and clear the main process selection so the next rewrite falls back to dictation.
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  // The selection is reported every time it changes; at the `T_press` moment, the main process is holding the most recent version.
  const reportSelection = useCallback(() => {
    const field = fieldRef.current;
    if (!field) return;
    const start = Math.min(field.selectionStart, field.selectionEnd);
    const end = Math.max(field.selectionStart, field.selectionEnd);
    const selected = field.value.slice(start, end);
    const previous = selectionRef.current?.text ?? '';
    selectionRef.current = selected ? { start, end, text: selected } : null;
    setSelectionText(selected);
    if (selected !== previous) bridge().onboarding.reportPracticeSelection(selected || null);
  }, []);

  useEffect(() => {
    const api = bridge();
    let active = true;
    api.onboarding.setPracticeActive(true, 'editable', practiceId, example.mode);
    api.onboarding.reportPracticeSelection(null);
    const receiveRunState = (state: VoiceRunState) => {
      // After the command starts, even if the result is written back and the selection is collapsed, the original operation statements and examples on the left side will continue to be retained.
      if (state.confirmed && state.mode === 'command' && state.phase !== 'idle')
        setInstructionStarted(true);
    };
    void api.voice.getState().then((state) => {
      if (active) receiveRunState(state);
    });

    const unsubscribers = [
      api.voice.onStateChanged((state) => {
        // Start a new oral confirmation only after closing the previous receipt (value sentence); candidates who are immediately rejected, long presses, and Esc do not count as opening.
        if (state.confirmed && (state.phase === 'preparing' || state.phase === 'sustained')) {
          clearHint();
          onResult(null);
        }
        receiveRunState(state);
      }),
      api.onboarding.onPracticeResult((next) => {
        if (next.practiceId !== practiceId) return;
        const expected = next.inputMode === 'command';
        const complete = (result: OnboardingPracticeResult): void => {
          if (!expected) return;
          onResult(result);
          setInstructionStarted(true);
          onCompleteRef.current();
        };
        if (next.destination === 'notice') {
          complete(next);
          return;
        }
        const field = fieldRef.current;
        if (!field) {
          api.onboarding.reportPracticeDelivered(next.runId, true);
          return;
        }
        if (next.delivery === 'replace' && next.selection) {
          applyPracticeEdit(field, next.selection, next.refinedText, selectionRef.current);
        } else {
          if (next.delivery === 'insert' && field.selectionStart !== field.selectionEnd) {
            api.onboarding.reportPracticeDelivered(next.runId, true);
            complete({ ...next, destination: 'notice' });
            return;
          }
          insertAtCaret(field, next.refinedText || next.transcript);
        }
        api.onboarding.reportPracticeDelivered(next.runId);
        setText(field.value);
        onMemoChange(field.value);
        reportSelection();
        complete(next);
      }),
    ];
    document.addEventListener('selectionchange', reportSelection);

    return () => {
      active = false;
      document.removeEventListener('selectionchange', reportSelection);
      api.onboarding.setPracticeActive(false);
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, [clearHint, onResult, onMemoChange, reportSelection, practiceId, example.mode]);

  const edited = result?.inputMode === 'command' ? result : null;
  // Select only the character to be taught, and then give the command key and read the requirements after selection.
  const status = t(showInstruction ? 'onboarding.selection_ready' : 'onboarding.select_hint');
  const instruction = t(`onboarding.${example.id}_prompt`);

  return (
    <div className="onboarding-split onboarding-practice-split" data-practice-id={practiceId}>
      <PracticeNavigation completed={completed} onBack={onBack} onNext={onNext} />
      <OnboardingContent>
        <StepTitle
          accessory={
            showInstruction ? <ShortcutKeys binding={binding} active={keyPressed} /> : undefined
          }
        >
          {t(step.title)}
        </StepTitle>
        {step.description ? <StepDescription>{t(step.description)}</StepDescription> : null}
        <PracticeGuide
          hint={hint}
          message={
            <ShortcutInstruction
              message={status}
              binding={binding}
              stopBinding={stopBinding}
              active={keyPressed}
              stopActive={stopKeyPressed}
            />
          }
          speaking={showInstruction}
        >
          {showInstruction ? <span data-user-content>{instruction}</span> : null}
        </PracticeGuide>
      </OnboardingContent>

      <OnboardingArtwork>
        <PracticeHost
          locale={locale}
          example={example}
          fieldRef={fieldRef}
          value={text}
          contentLanguage={locale}
          onChange={(next) => {
            setText(next);
            onMemoChange(next);
          }}
          onSelect={reportSelection}
        />
        <PracticeValue
          destination={result?.destination}
          exampleId={example.id}
          shown={Boolean(edited)}
        />
      </OnboardingArtwork>
    </div>
  );
}
