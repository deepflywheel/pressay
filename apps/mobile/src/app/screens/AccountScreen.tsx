import React from 'react';
import { useMobileUpdate } from '../../ui/use-mobile-update';
import { useTheme } from '../../ui/theme';
import { StyleSheet, View } from 'react-native';

import { useApp } from '../AppProvider';
import { mobileRuntime } from '../../native/mobile-runtime';
import {
  AccountAvatar,
  Card,
  EntitlementBadge,
  PageHeader,
  Row,
  Screen,
} from '../../ui/primitives';
import { localizedWebUrl, translate, useLocale } from '../../ui/i18n';

export type DetailPage = 'settings' | 'about' | 'account-settings' | 'practice';

export function AccountScreen({ open }: { open(page: DetailPage): void }): React.JSX.Element {
  const { state, stats, avatarUri } = useApp();
  const locale = useLocale();
  const { offer } = useMobileUpdate();
  const theme = useTheme();
  const user = state.account?.user;
  const pro = stats?.entitlement.source === 'pro';

  return (
    <Screen backdrop={276} header={<PageHeader title="账户" />}>
      {/* The row order is the same as for the Typeless account page; the entries are organized in the four sections of the desktop settings: Account, Settings, About, and Help. */}
      <Card style={styles.group}>
        <Row
          avatar={<AccountAvatar uri={avatarUri} size={46} />}
          description="账户设置"
          badge={<EntitlementBadge pro={pro} />}
          onPress={() => open('account-settings')}
          // The email address is part of the user’s information; the alternative name is what actually determines the content of the message. Decisions are made independently within each branch, without relying on the rule “Don’t click unless it contains @”.
          title={user?.email ?? translate(locale, 'Pressay 用户')}
          titleIsUserContent
        />
      </Card>

      <Card style={styles.group}>
        <Row icon="gear" onPress={() => open('settings')} title="设置" />
        <Row
          icon="info"
          onPress={() => open('about')}
          title="关于"
          badge={
            offer ? (
              <View
                accessible
                accessibilityLabel={translate(locale, 'mobile.update.available', {
                  version: offer.recommendedVersion,
                })}
                style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.accent }}
              />
            ) : null
          }
        />
      </Card>

      <Card style={styles.group}>
        <Row
          external
          icon="help"
          onPress={() => void openUrl(localizedWebUrl(locale, '/help'))}
          title="帮助中心"
        />
        <Row icon="mic" title="mobile.account.practice" onPress={() => open('practice')} />
        <Row
          external
          icon="changelog"
          onPress={() => void openUrl(localizedWebUrl(locale, '/updates'))}
          title="mobile.account.release_notes"
        />
        {/* Same as Typeless: Do not open emails, instead open the website of the current interface language in the browser. */}
        <Row
          external
          icon="mail"
          onPress={() => void openUrl(localizedWebUrl(locale, '/contact'))}
          title="mobile.account.contact"
        />
      </Card>
    </Screen>
  );
}

async function openUrl(url: string): Promise<void> {
  await mobileRuntime.openUrl(url);
}

const styles = StyleSheet.create({
  // The group is 24 units away from another group, which has the same value as the `mb-6` indicated in the official list (components「Pages and Lists)».
  group: { marginBottom: 16 },
});
