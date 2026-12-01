import type { ReactNode } from 'react';

import { Button, Radio, RadioGroup } from '@heroui/react';
import type { OnboardingSurveyQuestion } from '@pressay/contracts';

import { useDesktopLocalization } from '../shared/i18n.js';

import { ActionRow, StepColumn, StepTitle } from './layout.js';
import { SurveyChoiceIcon } from './survey-icons.js';
import { SURVEY_COLUMNS, surveyLabelKey, type SurveyChoice } from './survey-options.js';
import { SURVEY_CHOICE_CLASS, SurveyOtherChoice } from './survey-other.js';
import type { OnboardingStep } from './steps.js';

/**
 * Questionnaire Page: One question, one HeroUI single-choice card (style of the official "Delivery & Payment" card)
 * Single-choice checkboxes retained), active actions in the lower right corner, and only a background image in the right column.
 *
 * Single selection: Click on another option to change the choice; cannot cancel. If the previous option is selected, you cannot click on "Others"; if you choose "Others", you need to fill in some text before you can click on it.
 * The selected value, self-filled description, and display order are all held by the guidance container, and remain the same when viewed again.
 * The industry is the last page of the entire guidance: the action is "to start speaking," and clicking completes the guidance.
 */
export function SurveyStep<Q extends OnboardingSurveyQuestion>({
  step,
  question,
  choices,
  selected,
  otherText,
  last,
  onSelect,
  onOtherTextChange,
  onBack,
  onNext,
}: {
  step: OnboardingStep;
  question: Q;
  choices: readonly SurveyChoice<Q>[];
  selected: SurveyChoice<Q> | undefined;
  otherText: string;
  last: boolean;
  onSelect: (choice: SurveyChoice<Q>) => void;
  onOtherTextChange: (text: string) => void;
  onBack: () => void;
  onNext: () => void;
}): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const answered = selected !== undefined && (selected !== 'other' || otherText.trim().length > 0);
  return (
    <StepColumn
      visual={null}
      onBack={onBack}
      footer={
        <ActionRow
          right={
            <Button isDisabled={!answered} onPress={onNext}>
              {t(last ? 'onboarding.done_action' : 'onboarding.continue')}
            </Button>
          }
        />
      }
    >
      <StepTitle>{t(step.title)}</StepTitle>
      <RadioGroup
        aria-label={t(step.title)}
        data-testid={`onboarding-survey-${question}`}
        value={selected ?? null}
        onChange={(value) => {
          const next = choices.find((choice) => choice === value);
          if (next !== undefined) onSelect(next);
        }}
        variant="secondary"
        className="onboarding-survey-grid mt-6"
        style={{
          gridTemplateColumns: `repeat(${String(locale === 'en-US' ? 2 : SURVEY_COLUMNS[question])}, minmax(0, 1fr))`,
        }}
      >
        {choices.map((choice) =>
          choice === 'other' ? (
            <SurveyOtherChoice
              key={choice}
              icon={<SurveyChoiceIcon question={question} choice={choice} />}
              label={t(surveyLabelKey(question, choice))}
              placeholder={t('onboarding.survey_other_placeholder')}
              selected={selected === choice}
              text={otherText}
              onTextChange={onOtherTextChange}
            />
          ) : (
            <Radio key={choice} value={choice} className="onboarding-survey-option">
              <Radio.Content data-survey-choice={choice} className={SURVEY_CHOICE_CLASS}>
                <SurveyChoiceIcon question={question} choice={choice} />
                <span className="line-clamp-2 min-w-0 flex-1 text-balance">
                  {t(surveyLabelKey(question, choice))}
                </span>
                <Radio.Control>
                  <Radio.Indicator />
                </Radio.Control>
              </Radio.Content>
            </Radio>
          ),
        )}
      </RadioGroup>
    </StepColumn>
  );
}
