import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Link, Radio, RadioGroup } from '@heroui/react';
import { SPEECH_PROVIDER_SCHEMA, type GetSpeechProvidersResponse } from '@pressay/contracts';

import { bridge } from './bridge.js';
import { useDesktopLocalization } from './i18n.js';
import { ArrowUpRightIcon, RetryIcon } from './icons.js';

type Directory = GetSpeechProvidersResponse['providers'];
const supported = new Set<string>(SPEECH_PROVIDER_SCHEMA.options);

/** Each visit reads the current server policy. Do not offer a provider the client cannot use. */
export function useSpeechProviders() {
  const [providers, setProviders] = useState<Directory | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const pending = useRef(false);
  const active = useRef(false);

  useEffect(() => {
    active.current = true;
    let stale = false;
    void bridge()
      .speech.getProviders()
      .then((result) => {
        if (!stale)
          setProviders((result?.providers ?? []).filter((item) => supported.has(item.id)));
      })
      .catch(() => {
        if (!stale) setProviders([]);
      });
    return () => {
      stale = true;
      active.current = false;
    };
  }, [attempt]);

  function retry() {
    setProviders(null);
    setAttempt((previous) => previous + 1);
  }

  async function save(id: string): Promise<boolean> {
    if (pending.current || !providers?.some((item) => item.id === id)) return false;
    pending.current = true;
    setSaving(true);
    setFailed(null);
    try {
      const result = await bridge().auth.updateSpeechProvider(id);
      if (!active.current) return false;
      if (result.ok) return true;
      if (result.action !== 'network' && result.action !== 'retry_later') retry();
    } catch {
      // Keep the choice on transport errors. A retry must write again even after a local echo.
    } finally {
      pending.current = false;
      if (active.current) setSaving(false);
    }
    if (active.current) setFailed(id);
    return false;
  }

  return { providers, retry, saving, failed, save };
}

export function providerNameKey(id: string) {
  return id === 'soniox' ? 'settings.speech.soniox_name' : 'settings.speech.bailian_name';
}

export function ProviderOptions({
  directory,
  value,
  onChange,
  surface,
}: {
  directory: ReturnType<typeof useSpeechProviders>;
  value: string | null;
  onChange(id: string): void;
  surface: 'settings' | 'onboarding';
}): ReactNode {
  const { t } = useDesktopLocalization();
  const { providers, retry, saving, failed } = directory;
  if (!providers)
    return (
      <p role="status" className="text-sm text-muted">
        {t('onboarding.provider_loading')}
      </p>
    );
  if (providers.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="text-sm text-muted">
          {t('settings.privacy.unavailable')}
        </p>
        <Button variant="secondary" size="sm" onPress={retry}>
          <RetryIcon />
          {t('onboarding.provider_retry')}
        </Button>
      </div>
    );
  }

  const single = providers.length === 1;
  const inSettings = surface === 'settings';
  const options = providers.map((provider) => {
    const name = inSettings
      ? t(provider.id === 'soniox' ? 'settings.speech.soniox' : 'settings.speech.bailian')
      : t(providerNameKey(provider.id));
    const label = <span className="text-sm font-medium">{name}</span>;
    return (
      <div
        key={provider.id}
        className="relative flex min-h-14 items-center gap-2 rounded-2xl border border-separator px-4 has-[:checked]:border-foreground has-[:checked]:bg-background"
      >
        {single ? (
          label
        ) : (
          <Radio value={provider.id} className="m-0 min-w-0 flex-1 self-stretch p-0">
            <Radio.Content className="min-h-13 w-full items-center gap-3">
              <Radio.Control
                className={`rounded-full border shadow-none ${value === provider.id ? 'border-foreground bg-foreground' : 'border-muted bg-surface'}`}
              >
                <Radio.Indicator>
                  <span className="size-1.5 rounded-full bg-surface" />
                </Radio.Indicator>
              </Radio.Control>
              {label}
            </Radio.Content>
          </Radio>
        )}
        <Link
          className="relative ml-auto shrink-0 gap-0.5 py-3 text-xs text-muted hover:text-foreground"
          aria-label={name + ' · ' + t('legal.privacy')}
          onPress={() => void bridge().app.openExternal(provider.privacyPolicyUrl)}
        >
          {t('legal.privacy')}
          <ArrowUpRightIcon size={13} />
        </Link>
      </div>
    );
  });

  return (
    <div className="grid gap-3">
      {single ? (
        options
      ) : (
        <RadioGroup
          aria-label={t('settings.speech.priority')}
          value={value}
          onChange={onChange}
          isDisabled={saving}
          className="gap-2"
        >
          {options}
        </RadioGroup>
      )}
      {failed && providers.some((item) => item.id === failed) ? (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-sm text-danger">
            {t('onboarding.provider_save_error')}
          </p>
          {inSettings ? (
            <Button size="sm" variant="secondary" onPress={() => onChange(failed)}>
              {t('onboarding.provider_retry')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {inSettings ? (
        <p className="text-sm leading-relaxed text-muted">
          {t(single ? 'onboarding.provider_only' : 'settings.speech.fallback')}
        </p>
      ) : null}
    </div>
  );
}
