import { type ReactNode } from 'react';
import { Card, Link, Separator } from '@heroui/react';
import { useSpeechProviders, ProviderOptions } from '../../shared/speech-providers.js';
import { bridge } from '../../shared/bridge.js';
import { SettingSection } from './setting-row.js';
import { useDesktopLocalization } from '../../shared/i18n.js';

const elevenLabsPolicy = 'https://elevenlabs.io/privacy-policy';

export function PrivacySection({
  preferred,
  onOpenHistory,
}: {
  preferred: string;
  onOpenHistory(): void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const directory = useSpeechProviders();

  return (
    <SettingSection title="隐私">
      <div className="grid gap-5" data-testid="settings-privacy">
        <p className="text-sm text-muted">{t('settings.privacy.overview')}</p>
        <section className="grid gap-2" aria-labelledby="privacy-live">
          <h3 id="privacy-live" className="text-sm font-semibold">
            {t('settings.privacy.live')}
          </h3>
          <p className="text-sm text-muted">{t('settings.privacy.live_intro')}</p>
          <ProviderOptions
            surface="settings"
            directory={directory}
            value={preferred}
            onChange={(id) => void directory.save(id)}
          />
          {directory.providers?.map((provider) => (
            <p key={provider.id} className="text-sm leading-relaxed text-muted">
              {provider.id === 'soniox'
                ? t('settings.privacy.soniox')
                : t('settings.privacy.other')}
            </p>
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
        <section className="grid gap-2" aria-labelledby="privacy-learning">
          <h3 id="privacy-learning" className="text-sm font-semibold">
            {t('settings.privacy.learning')}
          </h3>
          <p className="text-sm text-muted">{t('settings.privacy.learning_body')}</p>
          <p className="text-sm text-muted">{t('settings.privacy.learning_providers')}</p>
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
