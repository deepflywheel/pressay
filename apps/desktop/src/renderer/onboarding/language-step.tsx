import { useMemo, useState, type ReactNode } from 'react';

import { Button, Spinner, Tag, TagGroup } from '@heroui/react';

import {
  findLanguage,
  MAX_SPOKEN_LANGUAGES,
  normalizeSpokenLanguages,
  resolveOnboardingSpokenLanguages,
  resolveSpokenLanguages,
} from '@pressay/contracts';

import type { DesktopSettingsView } from '../../shared/ipc-contract.js';
import { bridge } from '../shared/bridge.js';
import { LanguagePicker } from '../shared/language-picker.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { localeTag } from '../../shared/i18n.js';

import { OnboardingContent } from '../shared/onboarding-shell.js';

import { BackButton, StepDescription, StepTitle } from './layout.js';
import type { OnboardingStep } from './steps.js';

/**
 * It is recommended to pre-fill the interface at this step, rather than making a permanent decision: it is recommended to allow the interface to be displayed and deleted first, and not to write anything secretly elsewhere.
 *
 * `confirmed` Provided by the boot container according to progress (`progress.ts`) – User confirmed once, return to previous step before re-entering
 * Only echo the value he saved. An empty array saves the default settings of the product, and the selection label is never replenished at any time.
 *
 * Page background image and content centered: only title, one sentence "at most three", language button, and "Confirm and Continue";
 * Write the name of each language separately (Chinese / English / Japanese), without overlapping the translations of interface languages, and without repeating the explanation of the recommendation mechanism.
 */
export function LanguageStep({
  step,
  settings,
  confirmed,
  onBack,
  onNext,
}: {
  step: OnboardingStep;
  settings: DesktopSettingsView;
  confirmed: boolean;
  onBack: () => void;
  onNext: () => void;
}): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const [selected, setSelected] = useState<string[]>([...settings.preferences.spokenLanguages]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // The selector only outputs the code within the directory; here, it is normalized again to account for the historical values and regional variations brought by the account.
  // Ensure that all codes sent by `settings.update` are within the closed range, and not returned by the wire verification.
  const effective = useMemo(() => {
    if (confirmed) return normalizeSpokenLanguages(selected);
    return resolveOnboardingSpokenLanguages(selected).filter((code) => !dismissed.includes(code));
  }, [dismissed, selected, confirmed]);

  const remove = (code: string): void => {
    if (selected.includes(code)) {
      setSelected((current) => current.filter((item) => item !== code));
    } else {
      setDismissed((current) => [...new Set([...current, code])]);
    }
  };

  const save = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    try {
      await bridge().settings.update({ preferences: { spokenLanguages: effective } });
      onNext();
    } finally {
      setSaving(false);
    }
  };

  return (
    <section data-testid="onboarding-languages" className="onboarding-backdrop h-full">
      <div aria-hidden className="onboarding-mist pressay-ridge" />
      <OnboardingContent className="onboarding-complete" back={<BackButton onClick={onBack} />}>
        <StepTitle>{t(step.title)}</StepTitle>
        <StepDescription>{step.description ? t(step.description) : undefined}</StepDescription>

        {/* The selected language is a removable HeroUI tag (TagGroup + Tag; remove by using the remove button provided by the tag). When no language is selected, only "Add" is available.
          Do not explain the automatic recognition mechanism, and do not repeat the description in the selector. */}
        <div className="mt-8 flex flex-wrap items-center justify-center gap-2">
          {effective.length > 0 ? (
            <TagGroup
              aria-label={t(step.title)}
              size="lg"
              onRemove={(keys) => {
                for (const key of keys) remove(String(key));
              }}
            >
              <TagGroup.List className="justify-center gap-2">
                {effective.map((code) => {
                  const recommended = !selected.includes(code);
                  const name = findLanguage(code)?.native ?? code;
                  return (
                    <Tag key={code} id={code} textValue={name}>
                      <span data-user-content lang={code}>
                        {name}
                      </span>
                      {recommended ? <span className="text-xs text-muted">推荐</span> : null}
                      <Tag.RemoveButton
                        data-language-chip
                        aria-label={t('language.remove', { language: name })}
                      />
                    </Tag>
                  );
                })}
              </TagGroup.List>
            </TagGroup>
          ) : (
            <span className="text-sm text-muted">
              {t('language.default', {
                languages: new Intl.ListFormat(localeTag(locale)).format(
                  resolveSpokenLanguages([]).map((code) => findLanguage(code)?.native ?? code),
                ),
              })}
            </span>
          )}
          {/* The edge-drawing button is the "Add" slot: placed next to the selected language, it's immediately clear how many more can be added. */}
          <Button
            variant="outline"
            size="sm"
            className="text-muted"
            onPress={() => setPickerOpen(true)}
          >
            {t(
              selected.length >= MAX_SPOKEN_LANGUAGES
                ? 'onboarding.adjust_languages'
                : 'onboarding.add_language',
            )}
          </Button>
        </div>

        {/* The submit button comes with a pending circle. */}
        <Button
          className="onboarding-intro-action mt-10"
          isPending={saving}
          onPress={() => void save()}
        >
          {({ isPending }) => (
            <>
              {isPending ? <Spinner color="current" size="sm" /> : null}
              {isPending ? '正在保存…' : '确认并继续'}
            </>
          )}
        </Button>
      </OnboardingContent>

      <LanguagePicker
        open={pickerOpen}
        title={t(step.title)}
        selected={selected}
        max={MAX_SPOKEN_LANGUAGES}
        onClose={() => setPickerOpen(false)}
        onChange={(next) => {
          setSelected(next);
          setDismissed((current) => current.filter((code) => !next.includes(code)));
        }}
      />
    </section>
  );
}
