import { View } from 'react-native';
import { Text } from '../../ui/i18n';
import { Wordmark } from '../../ui/primitives';
import React from 'react';

import storeConfig from '../../../store/app-store/config.json';
import { checkForMobileUpdate } from '../../ui/check-for-mobile-update';
import { mobileRuntime } from '../../native/mobile-runtime';
import { Card, PageHeader, Row, Screen } from '../../ui/primitives';
import { localizedWebUrl, useLocale } from '../../ui/i18n';

const APP_VERSION = `v${storeConfig.version} (${storeConfig.build})`;

export function AboutScreen({ onBack }: { onBack(): void }): React.JSX.Element {
  const locale = useLocale();
  return (
    <Screen header={<PageHeader onBack={onBack} title="关于" />}>
      <View style={{ alignItems: 'center', gap: 12, marginVertical: 44 }}>
        <Wordmark height={32} />
        <Text localize={false}>{APP_VERSION}</Text>
      </View>
      <Card>
        <Row title="mobile.update.check" onPress={checkForMobileUpdate} />
      </Card>
      <Card style={{ marginTop: 20 }}>
        <Row
          onPress={() => void mobileRuntime.openUrl(localizedWebUrl(locale, '/privacy'))}
          title="隐私政策"
          external
        />
        <Row
          onPress={() => void mobileRuntime.openUrl(localizedWebUrl(locale, '/terms'))}
          title="服务条款"
          external
        />
      </Card>
    </Screen>
  );
}
