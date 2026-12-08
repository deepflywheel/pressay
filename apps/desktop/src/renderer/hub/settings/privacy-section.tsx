import { useEffect, useState, type ReactNode } from 'react';
import { Card, Link, Separator } from '@heroui/react';
import { SPEECH_PROVIDER_SCHEMA, type GetSpeechProvidersResponse } from '@pressay/contracts';

import { bridge } from '../../shared/bridge.js';
import { Select } from './controls.js';
import { SettingRow, SettingSection } from './setting-row.js';
import { useDesktopLocalization } from '../../shared/i18n.js';

const supportedProviders = new Set<string>(SPEECH_PROVIDER_SCHEMA.options);
const elevenLabsPolicy = 'https://elevenlabs.io/privacy-policy';

export function PrivacySection({
  preferred,
  onSelect,
  onOpenHistory,
}: {
  preferred: string;
  onSelect(value: string): Promise<void>;
  onOpenHistory(): void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [directory, setDirectory] = useState<GetSpeechProvidersResponse['providers'] | null>(null);

  const selected = directory?.find((provider) => provider.id === preferred) ?? directory?.[0];
  useEffect(() => {
    let active = true;
    void bridge()
      .speech.getProviders()
      .then((result) => {
        if (active)
          setDirectory(
            (result?.providers ?? []).filter((provider) => supportedProviders.has(provider.id)),
          );
      })
      .catch(() => {
        if (active) setDirectory([]);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <SettingSection title="隐私">
      <div className="grid gap-5" data-testid="settings-privacy">
        <p className="text-sm text-muted">{t('settings.privacy.overview')}</p>
        <section className="grid gap-2" aria-labelledby="privacy-live">
          <h3 id="privacy-live" className="text-sm font-semibold">
            {t('settings.privacy.live')}
          </h3>
          <p className="text-sm text-muted">{t('settings.privacy.live_intro')}</p>
          {selected && directory && directory.length > 1 ? (
            <SettingRow
              title={t('settings.speech.priority')}
              description={t('settings.speech.fallback')}
            >
              <Select
                value={selected.id}
                options={directory.map((provider) => ({
                  value: provider.id,
                  label: t(
                    provider.id === 'soniox' ? 'settings.speech.soniox' : 'settings.speech.bailian',
                  ),
                  noLocalize: true,
                }))}
                onChange={onSelect}
              />
            </SettingRow>
          ) : null}
          {directory?.length === 0 ? (
            <p className="text-sm text-muted">{t('settings.privacy.unavailable')}</p>
          ) : null}
          {directory?.map((provider) => (
            <ProviderCard
              key={provider.id}
              name={provider.displayName}
              url={provider.privacyPolicyUrl}
              description={t(
                provider.id === 'soniox' ? 'settings.privacy.soniox' : 'settings.privacy.other',
              )}
            />
          ))}
        </section>
        <section className="grid gap-2" aria-labelledby="privacy-file">
          <h3 id="privacy-file" className="text-sm font-semibold">
            {t('settings.privacy.file')}
          </h3>
          <p className="text-sm text-muted">{t('settings.privacy.file_intro')}</p>
          <ProviderCard
            name="ElevenLabs"
            url={elevenLabsPolicy}
            description={t('settings.privacy.elevenlabs')}
          />
        </section>
        <Separator />
        <section className="grid gap-2" aria-labelledby="privacy-local">
          <h3 id="privacy-local" className="text-sm font-semibold">
            {t('settings.privacy.local')}
          </h3>
          <p className="text-sm text-muted">{t('settings.privacy.local_body')}</p>
          <Link className="w-fit text-sm" onPress={onOpenHistory}>
            {t('settings.privacy.history')}
          </Link>
        </section>
      </div>
    </SettingSection>
  );
}

function ProviderCard({
  name,
  url,
  description,
}: {
  name: string;
  url: string;
  description: string;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const policy = t('legal.privacy');
  return (
    <Card className="gap-2 border border-separator p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <strong className="text-sm font-semibold" data-no-localize>
          {name}
        </strong>
        <Link
          className="text-sm"
          aria-label={`${name} · ${policy}`}
          onPress={() => void bridge().app.openExternal(url)}
        >
          {policy}
        </Link>
      </div>
      <p className="text-sm text-muted">{description}</p>
    </Card>
  );
}
