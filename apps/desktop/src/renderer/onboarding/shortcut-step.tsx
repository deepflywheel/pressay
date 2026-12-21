import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';

import { Button } from '@heroui/react';
import { shortcutBindingMatchesPressed, type ShortcutBinding } from '../../shared/shortcuts.js';

import type { DesktopSettingsView } from '../../shared/ipc-contract.js';

import { bridge } from '../shared/bridge.js';

import { OnboardingSplit } from '../shared/onboarding-shell.js';
import { ShortcutKeys } from '../shared/shortcut-keys.js';
import { ShortcutRecorder } from '../shared/shortcut-recorder.js';
import { useDesktopLocalization } from '../shared/i18n.js';

import { KeyboardMap, keyboardMapShows, ShortcutKeyDisplay } from './keyboard-map.js';
import {
  ActionRow,
  BackButton,
  ShortcutInstruction,
  StepDescription,
  StepTitle,
} from './layout.js';
import type { OnboardingStep } from './steps.js';

const EMPTY_BINDING: ShortcutBinding = [];

/** Three-mode shared real key confirmation; only observe key input, no recording initiated. */
interface ShortcutStepProps {
  step: OnboardingStep;
  settings: DesktopSettingsView;
  platform: string;
  onBack: () => void;
  onNext: () => void;
}
export function ShortcutStep(props: ShortcutStepProps): ReactNode {
  // Register before the first paint and keep the whole page isolated across binding changes.
  useLayoutEffect(() => {
    const { onboarding } = bridge();
    onboarding.setShortcutDemoActive(true);
    return () => onboarding.setShortcutDemoActive(false);
  }, []);

  const field =
    props.step.mode === 'translation'
      ? 'translationShortcut'
      : props.step.mode === 'command'
        ? 'commandShortcut'
        : 'voiceShortcut';
  return <ShortcutConfirmation key={JSON.stringify(props.settings.device[field])} {...props} />;
}
function ShortcutConfirmation({
  step,
  settings,
  platform,
  onBack,
  onNext,
}: ShortcutStepProps): ReactNode {
  const { t } = useDesktopLocalization();
  const field =
    step.mode === 'translation'
      ? 'translationShortcut'
      : step.mode === 'command'
        ? 'commandShortcut'
        : 'voiceShortcut';
  const binding = settings.device[field] ?? EMPTY_BINDING;
  const showKeyboardMap = keyboardMapShows(binding, platform);
  const signature = JSON.stringify(binding);
  const [pressed, setPressed] = useState<string[]>([]);
  const [everPressed, setEverPressed] = useState(false);
  const [matchedBinding, setMatchedBinding] = useState<string | null>(null);
  const matchedOnce = matchedBinding === signature && binding.length > 0;
  const [recorderOpen, setRecorderOpen] = useState(false);

  useEffect(() => {
    // When the recording mode is enabled, it takes over the button flow. Let's move aside for now to avoid monitoring the same events in two places simultaneously.
    if (recorderOpen) return;
    return bridge().keyboard.onKeysChanged((keys) => {
      if (!document.hasFocus()) {
        setPressed([]);
        return;
      }
      setPressed(keys);
      if (keys.length > 0) setEverPressed(true);
      if (binding.length > 0 && shortcutBindingMatchesPressed(binding, keys)) {
        setMatchedBinding(signature);
      }
    });
  }, [binding, recorderOpen, signature]);

  return (
    <div className="onboarding-task">
      <OnboardingSplit
        shore={step.mode === 'translation'}
        visual={
          binding.length === 0 ? null : showKeyboardMap ? (
            <KeyboardMap binding={binding} pressedKeys={pressed} platform={platform} />
          ) : (
            <ShortcutKeyDisplay binding={binding} pressedKeys={pressed} />
          )
        }
        back={<BackButton onClick={onBack} />}
        footer={
          <ActionRow
            beside={
              <Button variant="tertiary" onPress={() => setRecorderOpen(true)}>
                {t('onboarding.shortcut_answer_no')}
              </Button>
            }
            right={
              // Yes must be true: If no real key press has been received for this binding, then no response can be given.
              <Button isDisabled={!matchedOnce} onPress={onNext}>
                {t('onboarding.answer_yes')}
              </Button>
            }
          />
        }
      >
        <StepTitle>{t(step.title)}</StepTitle>
        <StepDescription>{step.description ? t(step.description) : undefined}</StepDescription>
        {/* Never suggest a different shortcut from the one being tested. */}
        <p
          data-testid="onboarding-shortcut-recommendation"
          className="mt-1 text-base leading-[1.7] text-muted"
        >
          {field === 'voiceShortcut' && showKeyboardMap
            ? t(
                platform === 'win32'
                  ? 'onboarding.shortcut_recommend_windows'
                  : 'onboarding.shortcut_recommend_mac',
              )
            : binding.length === 0
              ? t('modes.disabled')
              : null}
        </p>
        {binding.length > 0 && (
          <div className="mt-8 w-fit">
            <ShortcutKeys
              size="md"
              binding={binding}
              active={shortcutBindingMatchesPressed(binding, pressed)}
            />
          </div>
        )}
        <p
          role="status"
          className="mt-8 min-h-8 text-base font-medium leading-[1.7] text-foreground"
        >
          {matchedOnce ? (
            t('onboarding.shortcut_received')
          ) : everPressed ? (
            <ShortcutInstruction message={t('onboarding.shortcut_wrong_key')} binding={binding} />
          ) : null}
        </p>
      </OnboardingSplit>

      <ShortcutRecorder
        field={field}
        open={recorderOpen}
        onClose={() => setRecorderOpen(false)}
        onCapture={async (captured) => {
          await bridge().settings.update({ device: { [field]: captured } });
          setMatchedBinding(null);
          setEverPressed(false);
          setPressed([]);
        }}
      />
    </div>
  );
}
