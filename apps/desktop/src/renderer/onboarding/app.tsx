import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { PermissionState } from '../../shared/desktop-status.js';
import type {
  AuthState,
  DesktopSettingsView,
  OnboardingPracticeResult,
  OnboardingSurveyReply,
} from '../../shared/ipc-contract.js';
import { defaultSettingsView } from '../shared/settings-view.js';

import { onboardingProgressFor } from '@pressay/local-storage';
import { shortcutBindingMatchesPressed } from '../../shared/shortcuts.js';

import { bridge, useBridgeState } from '../shared/bridge.js';
import { useDesktopLocalization } from '../shared/i18n.js';

import { MicrophoneCheck } from './microphone-check.js';
import { LanguageStep } from './language-step.js';
import { ProviderStep } from './provider-step.js';
import { PermissionsStep } from './permissions-step.js';
import { PracticeEditStep } from './practice-edit-step.js';
import { PracticeStep } from './practice-step.js';
import { OnboardingContent, OnboardingShell } from '../shared/onboarding-shell.js';
import { SignInForm } from '../shared/sign-in.js';
import { ShortcutStep } from './shortcut-step.js';
import { TranslationSettingsStep } from './translation-settings-step.js';
import { IntroStep } from './step-pages.js';
import { shuffledSurveyOrders, surveyChoices, type AnySurveyChoice } from './survey-options.js';
import { SurveyStep } from './survey-step.js';
import {
  advanceOnboarding,
  isStepConfirmed,
  type OnboardingProgress,
  resumeOnboarding,
  seekOnboarding,
} from './progress.js';
import { practiceExample } from './practice-examples.js';
import { ONBOARDING_STEPS, type OnboardingStep } from './steps.js';

/**
 * Bootstrap container. The window entrance is at `main.tsx`, responsible only for "which step is being rendered now" and the top progress bar.
 *
 * It's separated because the progress isn't confined to memory anymore: it needs to reconcile with the device files, and reconciliation can only be done through containers.
 * It can be measured only after being mounted twice (terminated when the window is closed, and mounted again as a fresh instance). The `createRoot` in the entry file
 * Side effects can prevent the container from being mounted individually.
 */
export function OnboardingApp(): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const platform = bridge().app.getPlatform();
  const [completedPractices, setCompletedPractices] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [results, setResults] = useState<Record<string, OnboardingPracticeResult | null>>({});
  const [memos, setMemos] = useState<Record<string, string>>({});
  const [pressedKeys, setPressedKeys] = useState<string[]>([]);
  // The start view only occupies space in the first frame; it is evaluated once using the state initialization function, preventing the React Compiler from treating it as a new value for each frame.
  const [initialSettings] = useState(() => defaultSettingsView(platform));
  /*
   * The display order of the questionnaire is randomized each time the guidance window is opened, and the selected values are also held by the container.
   * The step components are unmounted upon return, and if placed back, they will be rechecked and selected items will be lost.
   */
  const [surveyOrders] = useState(() => shuffledSurveyOrders());
  const [surveyAnswers, setSurveyAnswers] = useState<Partial<Record<string, AnySurveyChoice>>>({});
  // "Other" self-filled notes are kept separately for each item: select another option and then select back; the words written are still there.
  const [surveyOtherTexts, setSurveyOtherTexts] = useState<Partial<Record<string, string>>>({});

  const settings = useBridgeState<DesktopSettingsView>(
    (api) => api.settings.get(),
    (api, listener) => api.settings.onChanged(listener),
    initialSettings,
  );
  const auth = useBridgeState<AuthState | null>(
    (api) => api.auth.getState(),
    (api, listener) => api.auth.onStateChanged(listener),
    null,
  );
  const accountKey = auth?.signedIn ? (auth.user?.id ?? 'signed-in') : null;
  const [surveyFlag, setSurveyFlag] = useState<{ account: string; enabled: boolean } | null>(null);
  useEffect(() => {
    if (!accountKey) return;
    let active = true;
    void bridge()
      .onboarding.getSurveyEnabled()
      .catch(() => false)
      .then((enabled) => {
        if (active) setSurveyFlag({ account: accountKey, enabled: enabled === true });
      });
    return () => {
      active = false;
    };
  }, [accountKey]);
  const surveyReady = surveyFlag !== null && surveyFlag.account === accountKey;
  const surveyEnabled = surveyReady && surveyFlag.enabled;
  const completing = useRef(false);
  const permissions = useBridgeState<PermissionState>(
    (api) => api.permissions.get(),
    (api, listener) => api.permissions.onChanged(listener),
    { accessibility: false, microphone: 'not-determined', keyMonitorRunning: false },
  );
  // Only observe the native key stream, no recording mode: When the voice shortcut key is actually pressed, the left keycap lights up immediately as a confirmation.
  useEffect(() => bridge().keyboard.onKeysChanged(setPressedKeys), []);

  /*
   * The persistent location of the progress is the device file `device.onboardingStep`, not the memory here.
   *
   * The boot window will be destroyed if it is closed. If the boot process is not completed, it will restart every time it is started. The progress is only retained in the rendering process. Exiting midway is equivalent to…
   * Back to "Not Confirmed a Single Step", the language step will refill the explicitly selected empty array with the recommended value.
   * So locally, only the **browsing positions of this session** are stored. The farthest step reached is read from the device file.
   * It is a derived value, not a second state that needs to be reconciled with an effect.
   */
  const [session, setSession] = useState<OnboardingProgress | null>(null);
  // Device progress is attributed to the designated account: Accounts left by others (including new accounts created using the original email after deletion) will not be used, and the process will start over.
  const ownerId = auth?.signedIn ? (auth.user?.id ?? null) : null;
  const persisted = useMemo(
    () =>
      resumeOnboarding(
        onboardingProgressFor(settings.device, ownerId, ONBOARDING_STEPS.length),
        ONBOARDING_STEPS.length,
      ),
    [ownerId, settings.device],
  );
  const saveReached = useCallback(
    (onboardingStep: number) => {
      void bridge().settings.update({ device: { onboardingStep, onboardingOwnerId: ownerId } });
    },
    [ownerId],
  );
  // Writing back requires one IPC call, and the `reached` is processed before the echo arrives. Taking the larger value between the two ensures that progress does not backtrack.
  const progress = useMemo<OnboardingProgress>(
    () =>
      session
        ? {
            index: auth?.signedIn ? session.index : 0,
            reached: Math.max(session.reached, persisted.reached),
          }
        : persisted,
    [auth?.signedIn, persisted, session],
  );
  const index = progress.index;

  const step = ONBOARDING_STEPS[index] as OnboardingStep;

  const surveyStart = ONBOARDING_STEPS.findIndex((item) => item.kind === 'survey');
  const hiddenSurvey = surveyReady && !surveyEnabled && step.kind === 'survey';
  const complete = useCallback(() => {
    if (completing.current) return;
    completing.current = true;
    void bridge().windows.completeOnboarding();
  }, []);
  useEffect(() => {
    if (hiddenSurvey && auth?.signedIn) complete();
  }, [auth?.signedIn, complete, hiddenSurvey]);

  // Only the last practice and survey need the remote flag. Load the provider directory
  // in parallel, once the local device progress has resolved.
  const stepReady = settings !== initialSettings && (surveyReady || index < surveyStart - 1);
  const visibleCount = surveyEnabled ? ONBOARDING_STEPS.length : surveyStart;
  const finished = index >= visibleCount - 1;
  const goNext = useCallback(() => {
    if (finished) {
      complete();
      return;
    }
    const next = advanceOnboarding(progress, ONBOARDING_STEPS.length);
    setSession(next);
    if (next.reached > persisted.reached) saveReached(next.reached);
  }, [complete, finished, persisted.reached, progress, saveReached]);

  /*
   * The arrival progress includes skipping, and the successful exercises recorded during this guidance are separately noted to control the buttons.
   * Save the progress when valid results are received, and advance the browsing position by the user clicking "Continue".
   */
  const markPracticeCompleted = useCallback(() => {
    setCompletedPractices((previous) =>
      previous.has(step.key) ? previous : new Set([...previous, step.key]),
    );
    const reached = Math.min(index + 1, ONBOARDING_STEPS.length - 1);
    if (progress.reached >= reached) return;
    setSession({ index, reached });
    if (reached > persisted.reached) saveReached(reached);
  }, [index, persisted.reached, progress.reached, saveReached, step.key]);

  /** "Return" only moves the browsing position without backing the progress. */
  const goTo = useCallback(
    (target: number) => setSession(seekOnboarding(progress, target)),
    [progress],
  );
  const goBack = useCallback(() => goTo(index - 1), [goTo, index]);

  const binding =
    (step.mode === 'translation'
      ? settings.device.translationShortcut
      : step.mode === 'command'
        ? settings.device.commandShortcut
        : settings.device.voiceShortcut) ?? [];
  const keyPressed = binding.length > 0 && shortcutBindingMatchesPressed(binding, pressedKeys);
  const example = step.exercise ? practiceExample(step.exercise) : null;
  const result = results[step.key] ?? null;
  const onResult = useCallback(
    (next: OnboardingPracticeResult | null) => {
      setResults((previous) => ({ ...previous, [step.key]: next }));
    },
    [step.key],
  );
  const onMemoChange = useCallback(
    (text: string) => {
      setMemos((previous) => ({ ...previous, [step.key]: text }));
    },
    [step.key],
  );

  /*
   * Registration is not a step of the guided process: It is handled by an independent login window, and the user is already logged in when entering the guided window.
   * The login form here is only a backup for when no login is available. It does not count towards the step sequence, and users cannot return to it from the permission page.
   */
  if (auth && !auth.signedIn) {
    return (
      <OnboardingShell stage="signUp" platform={platform} progress={0}>
        <section className="onboarding-backdrop h-full" data-onboarding-step="sign-in">
          <OnboardingContent className="onboarding-complete">
            <SignInForm account={null} onNext={() => undefined} />
          </OnboardingContent>
        </section>
      </OnboardingShell>
    );
  }

  return (
    <OnboardingShell
      stage={step.stage}
      platform={platform}
      // Registration has been completed in the login window, and the progress bar shows a section from the first page.
      progress={Math.min(index + 1, visibleCount) / visibleCount}
    >
      {auth && stepReady && !hiddenSurvey ? (
        <div className="h-full" data-onboarding-step={step.key}>
          {step.kind === 'provider' ? (
            <ProviderStep
              key={accountKey}
              preferred={auth.preferences?.speechProvider ?? settings.preferences.speechProvider}
              onNext={goNext}
            />
          ) : null}
          {step.kind === 'permissions' ? (
            <PermissionsStep
              step={step}
              permissions={permissions}
              platform={platform}
              onBack={index > 0 ? goBack : undefined}
              onNext={goNext}
            />
          ) : null}
          {step.kind === 'microphone' ? (
            <MicrophoneCheck step={step} onBack={goBack} onNext={goNext} />
          ) : null}
          {step.kind === 'shortcut' ? (
            <ShortcutStep
              key={step.key}
              step={step}
              settings={settings}
              platform={platform}
              onBack={goBack}
              onNext={goNext}
            />
          ) : null}
          {step.kind === 'languages' ? (
            <LanguageStep
              step={step}
              settings={settings}
              // After completing the initialization, make sure the language is set correctly; when running the initialization again, the progress will start from zero.
              // Only by checking the progress will he replenish the empty array he saved back to the recommended value.
              confirmed={isStepConfirmed(progress) || settings.preferences.onboardingCompleted}
              onBack={goBack}
              onNext={goNext}
            />
          ) : null}
          {step.kind === 'translation-settings' ? (
            <TranslationSettingsStep
              step={step}
              settings={settings}
              onBack={goBack}
              onNext={goNext}
            />
          ) : null}
          {step.kind === 'practice' ? (
            <PracticeStep
              key={step.key}
              step={step}
              binding={binding}
              stopBinding={settings.device.voiceShortcut}
              stopKeyPressed={shortcutBindingMatchesPressed(
                settings.device.voiceShortcut,
                pressedKeys,
              )}
              keyPressed={keyPressed}
              targetLanguage={
                settings.preferences.lastTranslationLanguage &&
                settings.preferences.translationLanguages.includes(
                  settings.preferences.lastTranslationLanguage,
                )
                  ? settings.preferences.lastTranslationLanguage
                  : settings.preferences.translationLanguages[0]
              }
              memo={memos[step.key]}
              result={result}
              completed={completedPractices.has(step.key)}
              onResult={onResult}
              onComplete={markPracticeCompleted}
              onMemoChange={onMemoChange}
              onBack={goBack}
              onNext={goNext}
            />
          ) : null}
          {step.kind === 'practice-edit' && example?.mode === 'command' ? (
            <PracticeEditStep
              key={`${step.key}:${locale}`}
              step={step}
              binding={binding}
              stopBinding={settings.device.voiceShortcut}
              stopKeyPressed={shortcutBindingMatchesPressed(
                settings.device.voiceShortcut,
                pressedKeys,
              )}
              keyPressed={keyPressed}
              memo={memos[step.key] ?? t('onboarding.rewrite_sample')}
              result={result}
              completed={completedPractices.has(step.key)}
              onResult={onResult}
              onComplete={markPracticeCompleted}
              onMemoChange={onMemoChange}
              onBack={goBack}
              onNext={goNext}
            />
          ) : null}
          {step.kind === 'dictation-intro' ||
          step.kind === 'translation-intro' ||
          step.kind === 'command-intro' ? (
            <IntroStep step={step} onBack={goBack} onNext={goNext} />
          ) : null}
          {step.kind === 'survey' && step.survey ? (
            <SurveyStep
              key={step.key}
              step={step}
              question={step.survey}
              choices={surveyChoices(step.survey, locale, surveyOrders)}
              selected={surveyAnswers[step.survey]}
              otherText={surveyOtherTexts[step.survey] ?? ''}
              // The industry is the last page: its action is to "start speaking," and goNext completes the initialization in the final step.
              last={finished}
              onSelect={(choice) =>
                setSurveyAnswers((previous) => ({ ...previous, [step.survey!]: choice }))
              }
              onOtherTextChange={(text) =>
                setSurveyOtherTexts((previous) => ({ ...previous, [step.survey!]: text }))
              }
              onBack={goBack}
              onNext={() => {
                const answer = surveyAnswers[step.survey!];
                const otherText = (surveyOtherTexts[step.survey!] ?? '').trim();
                // Each page's active actions are submitted immediately; no waiting for a receipt is required, and submission failure does not prevent the user from proceeding. Self-filled instructions are only submitted under the category "Other".
                if (answer) {
                  bridge().onboarding.answerSurvey({
                    question: step.survey,
                    answer,
                    ...(answer === 'other' ? { otherText } : {}),
                  } as OnboardingSurveyReply);
                }
                goNext();
              }}
            />
          ) : null}
        </div>
      ) : null}
    </OnboardingShell>
  );
}
