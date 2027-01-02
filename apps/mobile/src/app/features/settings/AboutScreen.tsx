import { View } from 'react-native';
import { Text } from '../../../ui/i18n';
import { Landscape } from '../../../ui/Landscape';
import { useTheme } from '../../../ui/theme';
import React, { useState } from 'react';

import storeConfig from '../../../../store/app-store/config.json';
import { mobilePolicy, openMobileUpdate } from '../../../services/api-client';
import { useMobileUpdate } from '../../../ui/use-mobile-update';
import { translate } from '../../../ui/i18n-core';
import { mobileRuntime } from '../../../native/mobile-runtime';
import { KEYBOARD_PLATFORM } from '../../../native/platform';
import { Button, Card, PageHeader, Row, Screen, Wordmark } from '../../../ui/primitives';
import { localizedWebUrl, useLocale } from '../../../ui/i18n';

function appVersion(): string {
  if (KEYBOARD_PLATFORM === 'ios') return `v${storeConfig.version} (${storeConfig.build})`;
  const identity = mobileRuntime.clientIdentity;
  const version = identity?.versionName ?? identity?.clientVersion ?? storeConfig.version;
  return identity?.versionCode ? `v${version} (${identity.versionCode})` : `v${version}`;
}

export function AboutScreen({ onBack }: { onBack(): void }): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const { offer, current } = useMobileUpdate();
  const [phase, setPhase] = useState<'idle' | 'checking' | 'opening' | 'failed'>('idle');
  const busy = phase === 'checking' || phase === 'opening';
  const update = async () => {
    if (busy) return;
    setPhase(offer ? 'opening' : 'checking');
    try {
      const policy = offer ?? (await mobilePolicy.check('manual'));
      if (!policy) {
        setPhase('failed');
        return;
      }
      if (policy.status !== 'supported') await openMobileUpdate(policy.downloadUrl);
      setPhase('idle');
    } catch {
      setPhase('failed');
    }
  };
  const hint =
    phase === 'failed'
      ? translate(locale, offer ? 'mobile.update.open_failed' : 'mobile.update.check_failed')
      : offer
        ? translate(locale, 'mobile.update.available', { version: offer.recommendedVersion })
        : current && !busy
          ? translate(locale, 'mobile.update.latest')
          : null;
  const action =
    phase === 'checking'
      ? 'mobile.update.checking'
      : phase === 'failed'
        ? 'mobile.update.retry'
        : offer
          ? 'mobile.update.action'
          : 'mobile.update.check';
  return (
    <Screen header={<PageHeader onBack={onBack} title="关于" />}>
      <View
        style={{
          alignItems: 'center',
          gap: 10,
          marginHorizontal: -20,
          paddingTop: 26,
          paddingBottom: 116,
          minHeight: 224,
        }}
      >
        <Landscape scene="hero" />
        <Wordmark height={36} />
        <Text style={{ color: theme.muted, fontSize: 16 }}>mobile.onboarding.finish.ready</Text>
      </View>
      <Card>
        <Row
          title="mobile.account.version"
          description={hint ? `${appVersion()} · ${hint}` : appVersion()}
          descriptionIsUserContent
          accessory={
            <Button
              size="sm"
              label={action}
              disabled={busy}
              variant={offer ? 'primary' : 'tertiary'}
              accent={!!offer}
              onPress={() => void update()}
            />
          }
        />
      </Card>
      <Card style={{ marginTop: 16 }}>
        <Row
          onPress={() => void mobileRuntime.openUrl(localizedWebUrl(locale, '/privacy'))}
          icon="shield-check"
          title="隐私政策"
          external
        />
        <Row
          onPress={() => void mobileRuntime.openUrl(localizedWebUrl(locale, '/terms'))}
          icon="changelog"
          title="服务条款"
          external
        />
      </Card>
    </Screen>
  );
}
