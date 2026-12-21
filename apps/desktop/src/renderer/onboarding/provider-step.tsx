import { useEffect, useState, type ReactNode } from 'react';
import { Button, Card } from '@heroui/react';

import { bridge } from '../shared/bridge.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { ArrowRightIcon, DisplayPulseIcon, MicIcon } from '../shared/icons.js';
import { Modal, ModalBody } from '../shared/modal.js';
import {
  ProviderOptions,
  providerNameKey,
  useSpeechProviders,
} from '../shared/speech-providers.js';
import { ActionRow, StepColumn, StepDescription, StepTitle } from './layout.js';

const disclosureSections = [
  ['settings.privacy.live', 'onboarding.provider_intro'],
  ['onboarding.provider_text', 'home.text_privacy'],
  [
    'settings.privacy.learning',
    'settings.privacy.learning_body',
    'settings.privacy.learning_providers',
  ],
  ['settings.privacy.file', 'onboarding.provider_file'],
  ['onboarding.provider_feedback_title', 'onboarding.provider_feedback'],
] as const;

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
  const [detailsOpen, setDetailsOpen] = useState(false);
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
    : (providers?.find((item) => item.id === (choice ?? preferred)) ??
      providers?.find((item) => item.id === 'soniox' && item.autoEligible));

  async function confirm() {
    if (!selected || saving) return;
    // A one-provider directory is disclosure, not consent to overwrite an existing preference.
    if ((single && selected.autoEligible) || (await save(selected.id))) onNext();
  }

  const visual = (
    <Card className="w-full items-center gap-0 px-5 pt-8 pb-5 text-center">
      <div className="grid w-full grid-cols-[1fr_minmax(56px,0.9fr)_1fr] items-start text-sm font-medium">
        <div className="grid justify-items-center gap-3">
          <span className="grid size-14 place-items-center rounded-full bg-background">
            <MicIcon size={26} />
          </span>
          {t('home.device')}
        </div>
        <div aria-hidden className="flex h-14 items-center gap-1.5 text-muted">
          <span className="h-px flex-1 bg-current" />
          <span className="flex items-center gap-0.5 text-foreground">
            {[4, 10, 17, 9, 23, 14, 7].map((height) => (
              <span key={height} className="w-0.5 rounded-full bg-current" style={{ height }} />
            ))}
          </span>
          <span className="relative h-px flex-1 bg-current">
            <span className="absolute top-1/2 right-0 size-1.5 -translate-y-1/2 rotate-45 border-t border-r border-current" />
          </span>
        </div>
        <div aria-live="polite" className="grid justify-items-center gap-3">
          <span className="grid size-14 place-items-center rounded-full bg-background">
            <DisplayPulseIcon size={26} />
          </span>
          <span data-no-localize className="text-balance">
            {selected ? t(providerNameKey(selected.id)) : t('home.provider')}
          </span>
        </div>
      </div>
      <h2 className="mt-7 text-base font-semibold text-balance">
        {t('onboarding.provider_bypass')}
      </h2>
      <Button
        variant="ghost"
        size="sm"
        className="mt-1 gap-1 text-sm text-muted"
        aria-haspopup="dialog"
        onPress={() => setDetailsOpen(true)}
      >
        {t('onboarding.provider_more')}
        <ArrowRightIcon size={15} />
      </Button>
      <Modal
        open={detailsOpen}
        title={t('onboarding.provider_detail')}
        onClose={() => setDetailsOpen(false)}
      >
        <ModalBody>
          <dl className="grid gap-5 text-sm leading-relaxed">
            {disclosureSections.map(([title, ...paragraphs]) => (
              <div key={title}>
                <dt className="font-semibold">{t(title)}</dt>
                <dd className="mt-1 grid gap-2 text-muted">
                  {paragraphs.map((key) => (
                    <p key={key}>{t(key)}</p>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </ModalBody>
      </Modal>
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
      <StepTitle>{t('onboarding.provider_title')}</StepTitle>
      <StepDescription>
        {t(single ? 'onboarding.provider_single' : 'onboarding.provider_choose')}
      </StepDescription>
      <div className="mt-7">
        <ProviderOptions
          surface="onboarding"
          directory={directory}
          value={selected?.id ?? null}
          onChange={setChoice}
        />
        {providers && providers.length > 1 ? (
          <p className="mt-3 text-sm leading-relaxed text-muted">
            {t('onboarding.provider_change')}
          </p>
        ) : null}
      </div>
    </StepColumn>
  );
}
