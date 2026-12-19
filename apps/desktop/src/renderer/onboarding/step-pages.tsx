import type { ReactNode } from 'react';

import { Button } from '@heroui/react';

import { MicIcon, GlobeIcon, SparkleIcon } from '../shared/icons.js';
import { OnboardingContent } from '../shared/onboarding-shell.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { BackButton, StepDescription, StepTitle } from './layout.js';
import type { OnboardingStep } from './steps.js';

/**
 * Three full window transition pages: The background image fills the screen, each page focuses on one thing.
 * Each page introduces the next pattern, without mixing in button testing or settings.
 * Title is styled in two colors: the text before the comma uses a secondary color `muted`, while the text after the comma uses a foreground color.
 */
export function IntroStep({
  step,
  onBack,
  onNext,
}: {
  step: OnboardingStep;
  onBack: () => void;
  onNext: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const Icon =
    step.key === 'dictation-intro'
      ? MicIcon
      : step.key === 'translation-intro'
        ? GlobeIcon
        : SparkleIcon;
  return (
    <section data-testid={`onboarding-${step.key}`} className="onboarding-backdrop h-full">
      <div
        aria-hidden
        className={`onboarding-mist ${step.key === 'translation-intro' ? 'pressay-shore' : 'pressay-ridge'}`}
      />
      <OnboardingContent
        className="onboarding-complete onboarding-mode"
        back={<BackButton onClick={onBack} />}
      >
        <span className="mb-5 grid size-16 place-items-center rounded-3xl bg-background text-foreground">
          <Icon size={32} />
        </span>
        <StepTitle>
          <TwoToneTitle text={t(step.title)} />
        </StepTitle>
        <StepDescription>{step.description ? t(step.description) : undefined}</StepDescription>
        <Button className="onboarding-intro-action mt-8" onPress={onNext}>
          {t('onboarding.continue')}
        </Button>
      </OnboardingContent>
    </section>
  );
}

/** 「Now, start voice input」: If there is a comma before the first item, take the `muted` value; if there is no comma, take the foreground color of the entire sentence. */
function TwoToneTitle({ text }: { text: string }): ReactNode {
  const match = /^(.*?[，,]\s*)(.+)$/u.exec(text);
  if (!match) return text;
  return (
    <>
      <span data-testid="intro-title-lead" className="text-muted">
        {match[1]}
      </span>
      {match[2]}
    </>
  );
}
