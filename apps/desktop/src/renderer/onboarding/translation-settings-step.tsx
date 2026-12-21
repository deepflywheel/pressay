import { defaultTranslationTarget } from '../../shared/translation-target.js';
import { useEffect, useRef, type ReactNode } from 'react';
import { Button, Card } from '@heroui/react';
import { findLanguage } from '@pressay/contracts';
import type { DesktopSettingsView } from '../../shared/ipc-contract.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { OnboardingSplit } from '../shared/onboarding-shell.js';
import { GlobeIcon } from '../shared/icons.js';
import {
  TranslationTargetManager,
  useTranslationTargetEditor,
} from '../shared/translation-target-manager.js';
import { ActionRow, BackButton, StepDescription, StepTitle } from './layout.js';
import type { OnboardingStep } from './steps.js';

export function TranslationSettingsStep({
  step,
  settings,
  onBack,
  onNext,
}: {
  step: OnboardingStep;
  settings: DesktopSettingsView;
  onBack: () => void;
  onNext: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const editor = useTranslationTargetEditor(
    settings.preferences.translationLanguages,
    settings.locale === 'en-US' ? 'zh-CN' : 'en-US',
  );
  const target = editor.suggested ?? defaultTranslationTarget(settings.preferences);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function confirm() {
    if (!target || editor.busy) return;
    if (editor.suggested && !(await editor.save([editor.suggested]))) return;
    if (active.current) onNext();
  }
  return (
    <div className="onboarding-task">
      <OnboardingSplit
        shore
        visual={
          target ? (
            <Card className="mx-auto w-full max-w-[306px] gap-0 p-8">
              <GlobeIcon size={32} />
              <p className="mt-5 text-sm text-muted">
                {t(
                  editor.languages.length > 1
                    ? 'onboarding.translation_default_target_label'
                    : 'onboarding.translation_target_label',
                )}
              </p>
              <h2
                data-user-content
                lang={target}
                className="mt-1 text-3xl font-semibold tracking-tight text-balance"
              >
                {findLanguage(target)?.native ?? target}
              </h2>
            </Card>
          ) : null
        }
        back={<BackButton onClick={onBack} />}
        footer={
          <ActionRow
            right={
              <Button isDisabled={editor.busy || !target} onPress={() => void confirm()}>
                {t('onboarding.continue')}
              </Button>
            }
          />
        }
      >
        <StepTitle>{t(step.title)}</StepTitle>
        <StepDescription>{step.description ? t(step.description) : null}</StepDescription>
        <div className="onboarding-task-control">
          <Card className="w-full gap-2 p-5">
            <TranslationTargetManager editor={editor} />
          </Card>
        </div>
      </OnboardingSplit>
    </div>
  );
}
