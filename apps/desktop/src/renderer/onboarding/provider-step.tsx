import { useEffect, useState, type ReactNode } from 'react';
import { Button, Card, Separator } from '@heroui/react';

import { bridge } from '../shared/bridge.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { ArrowRightIcon, DisplayPulseIcon, MicIcon } from '../shared/icons.js';
import { ProviderOptions, useSpeechProviders } from '../shared/speech-providers.js';
import { ActionRow, StepColumn, StepDescription, StepTitle } from './layout.js';

export function ProviderStep({
  preferred,
  onNext,
}: {
  preferred: string;
  onNext(): void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const directory = useSpeechProviders();
  const { providers, saving, save } = directory;
  const [choice, setChoice] = useState<string | null>(null);
  useEffect(() => {
    // Suppress voice shortcuts while choosing, even on a previously authorized device.
    const { onboarding } = bridge();
    onboarding.setShortcutDemoActive(true);
    return () => onboarding.setShortcutDemoActive(false);
  }, []);

  const single = providers?.length === 1;
  const selected = single
    ? providers[0]
    : providers?.find((item) => item.id === (choice ?? preferred));

  async function confirm() {
    if (!selected || saving) return;
    // A one-provider directory is disclosure, not consent to overwrite an existing preference.
    if ((single && selected.autoEligible) || (await save(selected.id))) onNext();
  }

  const visual = (
    <Card className="w-full max-w-[360px] gap-4 p-6 text-sm leading-relaxed">
      <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-2 py-2 text-center text-sm font-medium">
        <div className="grid justify-items-center gap-3">
          <DisplayPulseIcon size={30} />
          {t('home.device')}
        </div>
        <ArrowRightIcon size={20} className="mt-1.5 text-muted" />
        <div aria-live="polite" className="grid justify-items-center gap-3">
          <MicIcon size={30} />
          <span data-no-localize>
            {selected?.id === 'bailian'
              ? t('settings.speech.bailian_name')
              : (selected?.displayName ?? t('home.provider'))}
          </span>
        </div>
      </div>
      <Separator />
      <div className="grid gap-2">
        <h2 className="font-semibold">{t('onboarding.provider_detail')}</h2>
        <p className="text-muted">{t('home.text_privacy')}</p>
        <p className="text-muted">{t('onboarding.provider_feedback')}</p>
      </div>
      <Separator />
      <p className="text-muted">{t('onboarding.provider_file')}</p>
    </Card>
  );
  return (
    <StepColumn
      className="onboarding-task"
      visual={visual}
      footer={
        <ActionRow
          right={
            <Button
              data-testid="provider-continue"
              isDisabled={!selected || saving}
              onPress={() => void confirm()}
            >
              {t('onboarding.continue')}
            </Button>
          }
        />
      }
    >
      <StepTitle>
        {t(single ? 'onboarding.provider_single' : 'onboarding.provider_title')}
      </StepTitle>
      <StepDescription>{t('onboarding.provider_intro')}</StepDescription>
      <div className="mt-7">
        <ProviderOptions directory={directory} value={selected?.id ?? null} onChange={setChoice} />
        {providers && providers.length > 1 ? (
          <p className="mt-1 text-sm text-muted">{t('onboarding.provider_change')}</p>
        ) : null}
      </div>
    </StepColumn>
  );
}
