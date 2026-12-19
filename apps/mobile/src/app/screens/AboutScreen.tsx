import { View } from 'react-native';
import { Text } from '../../ui/i18n';
import { Landscape } from '../../ui/Landscape';
import { useTheme } from '../../ui/theme';
import React from 'react';

import storeConfig from '../../../store/app-store/config.json';
import { checkForMobileUpdate } from '../../ui/check-for-mobile-update';
import { mobileRuntime } from '../../native/mobile-runtime';
import { Card, PageHeader, Row, Screen, Wordmark } from '../../ui/primitives';
import { localizedWebUrl, useLocale } from '../../ui/i18n';

const APP_VERSION = `v${storeConfig.version} (${storeConfig.build})`;

export function AboutScreen({ onBack }: { onBack(): void }): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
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
          icon="arrows-rotate-right"
          title="mobile.update.check"
          onPress={() => void checkForMobileUpdate(locale)}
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
        <Row icon="info" title="mobile.account.version" value={APP_VERSION} valueIsUserContent />
      </Card>
    </Screen>
  );
}
