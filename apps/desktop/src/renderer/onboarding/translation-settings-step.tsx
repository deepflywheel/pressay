import { useState, type ReactNode } from 'react';
import { Button, Card } from '@heroui/react';
import type { DesktopSettingsView } from '../../shared/ipc-contract.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { OnboardingArtwork, OnboardingContent } from '../shared/onboarding-shell.js';
import { TranslationTargetManager } from '../shared/translation-target-manager.js';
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
  const [busy, setBusy] = useState(false);
  return (
    <div className="onboarding-split">
      <OnboardingContent
        back={<BackButton onClick={onBack} />}
        footer={
          <ActionRow
            right={
              <Button
                isDisabled={busy || settings.preferences.translationLanguages.length === 0}
                onPress={onNext}
              >
                {t('onboarding.continue')}
              </Button>
            }
          />
        }
      >
        <StepTitle>{t(step.title)}</StepTitle>
        <StepDescription>{step.description ? t(step.description) : null}</StepDescription>
      </OnboardingContent>
      <OnboardingArtwork>
        <Card className="w-full gap-2 p-5">
          <Card.Header>
            <Card.Title>{t('modes.target')}</Card.Title>
            <Card.Description>{t('targets.description')}</Card.Description>
          </Card.Header>
          <TranslationTargetManager
            inline
            languages={settings.preferences.translationLanguages}
            onClose={() => {}}
            onBusyChange={setBusy}
          />
        </Card>
      </OnboardingArtwork>
    </div>
  );
}
