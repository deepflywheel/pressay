import { useLayoutEffect, useEffect, useRef, useState, type ReactNode } from 'react';

import { findLanguage } from '@pressay/contracts';
import type { ShortcutBinding } from '../../shared/shortcuts.js';

import type { OnboardingPracticeResult } from '../../shared/ipc-contract.js';
import { bridge } from '../shared/bridge.js';
import { ShortcutKeys } from '../shared/shortcut-keys.js';
import { OnboardingArtwork, OnboardingContent } from '../shared/onboarding-shell.js';
import { useDesktopLocalization } from '../shared/i18n.js';

import { PracticeNavigation, ShortcutInstruction, StepDescription, StepTitle } from './layout.js';
import { insertAtCaret, applyPracticeEdit, PracticeHost } from './practice-host.js';
import { PracticeGuide, usePracticeHint } from './practice-guide.js';
import { PracticeValue } from './practice-value.js';
import { practiceExample } from './practice-examples.js';
import type { OnboardingStep } from './steps.js';

/** Oral results can be expressed as follows: The organized draft comes first, with the original words serving as a backup. */
export function practiceText(result: OnboardingPracticeResult): string {
  return result.refinedText || result.transcript;
}

/**
 * Oral practice: Click, speak, click again, and enter the prepared text into the scene input box on the right.
 *
 * This page displays the actual run state and the actual final state.
 * Neither falsifying the progress nor pre-manufacturing the finished product; the indicativeness during the recording is the embedded form of the capsule itself.
 */
export function PracticeStep({
  step,
  binding,
  stopBinding,
  keyPressed,
  stopKeyPressed = false,
  targetLanguage,
  multipleTargets,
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
  targetLanguage?: string;
  multipleTargets?: boolean;
  memo?: string;
  result: OnboardingPracticeResult | null;
  /** Completed or reached steps thereafter: Continued without being taken back. */
  completed: boolean;
  onResult: (result: OnboardingPracticeResult | null) => void;
  /** Oral receipt for this example: The container is marked as having reached the next step accordingly. */
  onComplete: () => void;
  /** Retain the latest text of this example and resume when returning to this example. */
  onMemoChange: (text: string) => void;
  onBack?: () => void;
  onNext: () => void;
}): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const example = practiceExample(step.exercise);
  const [practiceId] = useState(() => crypto.randomUUID());
  const { hint, clearHint } = usePracticeHint(practiceId, example.mode, binding);
  const [text, setText] = useState(() => memo ?? (result ? practiceText(result) : ''));
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const pendingDelivery = useRef<string | null>(null);
  // The subscription callback only follows the lifecycle of the practice page: Once completed, the progress changes, and the callback identity also changes accordingly. It cannot be canceled or re-opened during the practice.
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);
  useLayoutEffect(() => {
    const runId = pendingDelivery.current;
    if (runId && fieldRef.current?.value === text) {
      pendingDelivery.current = null;
      bridge().onboarding.reportPracticeDelivered(runId);
    }
  }, [text, result]);

  useEffect(() => {
    const api = bridge();
    api.onboarding.setPracticeActive(true, 'editable', practiceId, example.mode);
    api.onboarding.reportPracticeSelection(null);
    const unsubscribers = [
      api.voice.onStateChanged((state) => {
        // Start a new oral confirmation only after closing the previous receipt (value sentence); candidates who are immediately rejected, long presses, and Esc do not count as opening.
        if (state.confirmed && (state.phase === 'preparing' || state.phase === 'sustained')) {
          clearHint();
          onResult(null);
        }
      }),
      api.onboarding.onPracticeResult((next) => {
        if (next.practiceId !== practiceId) return;
        const expected = next.inputMode === example.mode;
        if (next.destination === 'notice') {
          if (expected) {
            onResult(next);
            onCompleteRef.current();
          }
          return;
        }
        const field = fieldRef.current;
        if (!field) {
          api.onboarding.reportPracticeDelivered(next.runId, true);
          return;
        }
        if (next.delivery === 'insert' && field.selectionStart !== field.selectionEnd) {
          api.onboarding.reportPracticeDelivered(next.runId, true);
          if (expected) {
            onResult({ ...next, destination: 'notice' });
            onCompleteRef.current();
          }
          return;
        }
        const written = practiceText(next);
        if (next.delivery === 'replace' && next.selection)
          applyPracticeEdit(field, next.selection, written, null);
        else insertAtCaret(field, written);
        pendingDelivery.current = next.runId;
        setText(field.value);
        onMemoChange(field.value);
        if (expected) {
          onResult(next);
          onCompleteRef.current();
        }
      }),
    ];

    return () => {
      api.onboarding.setPracticeActive(false);
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, [clearHint, onMemoChange, onResult, practiceId, example.mode]);

  return (
    <div className="onboarding-split onboarding-practice-split" data-practice-id={practiceId}>
      <PracticeNavigation completed={completed} onBack={onBack} onNext={onNext} />
      <OnboardingContent>
        <StepTitle accessory={<ShortcutKeys binding={binding} active={keyPressed} />}>
          {t(step.title)}
        </StepTitle>
        {step.description ? (
          <StepDescription>
            {example.mode === 'translation' && targetLanguage ? (
              <>
                <span>
                  {t(
                    multipleTargets
                      ? 'onboarding.translation_default_target_label'
                      : 'onboarding.translation_target_label',
                  )}
                </span>{' '}
                <span data-user-content lang={targetLanguage}>
                  {findLanguage(targetLanguage)?.native ?? targetLanguage}
                </span>
              </>
            ) : (
              t(step.description)
            )}
          </StepDescription>
        ) : null}
        <PracticeGuide
          hint={hint}
          message={
            <ShortcutInstruction
              message={t(
                example.mode === 'command'
                  ? 'onboarding.command_idle'
                  : example.mode === 'translation'
                    ? 'onboarding.translation_idle'
                    : 'onboarding.dictation_idle',
              )}
              binding={binding}
              stopBinding={stopBinding}
              active={keyPressed}
              stopActive={stopKeyPressed}
            />
          }
        >
          <span data-user-content>{t(`onboarding.${example.id}_prompt`)}</span>
        </PracticeGuide>
      </OnboardingContent>

      <OnboardingArtwork shore={example.mode === 'translation'}>
        <PracticeHost
          locale={locale}
          example={example}
          fieldRef={fieldRef}
          value={text}
          contentLanguage={
            result?.inputMode === 'translation'
              ? (result.outputLanguage ?? targetLanguage ?? locale)
              : (result?.detectedLanguage ?? locale)
          }
          onSelect={() => {
            const field = fieldRef.current;
            if (field)
              bridge().onboarding.reportPracticeSelection(
                field.value.slice(field.selectionStart, field.selectionEnd) || null,
              );
          }}
          onChange={(next) => {
            setText(next);
            onMemoChange(next);
          }}
        />
        <PracticeValue
          destination={result?.destination}
          exampleId={example.id}
          shown={Boolean(result && result.inputMode === example.mode)}
        />
      </OnboardingArtwork>
    </div>
  );
}
