import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';

import { useApp } from '../AppProvider';
import { Button, Card, EntitlementBadge, PageHeader, Row, Screen } from '../../ui/primitives';
import { showAlert } from '../../ui/AlertDialog';
import { Icon } from '../../ui/Icon';
import { useTheme, type Theme } from '../../ui/theme';
import { Text, translate, useLocale } from '../../ui/i18n';
import { DeleteAccountScreen } from './DeleteAccountScreen';
import { PurchasesScreen } from '../features/purchases/PurchasesScreen';
import { storePurchases } from '../features/purchases/store-purchases-runtime';

export function AccountSettingsScreen({ onBack }: { onBack(): void }): React.JSX.Element {
  const { state, stats, signOut } = useApp();
  const purchaseSnapshot = useSyncExternalStore(
    storePurchases.subscribe,
    storePurchases.getSnapshot,
  );
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [signingOut, setSigningOut] = useState(false);
  // The deletion button is a separate double confirmation page, not a native confirmation box: both the email and verification code need to be entered manually.
  const [deleting, setDeleting] = useState(false);
  const [purchases, setPurchases] = useState(false);
  const user = state.account?.user;
  const pro = stats?.entitlement.source === 'pro';

  if (purchases) return <PurchasesScreen onBack={() => setPurchases(false)} />;
  if (deleting && user)
    return (
      <DeleteAccountScreen
        email={user.email}
        billingAccount={purchaseSnapshot.account}
        onCancel={() => setDeleting(false)}
        onManageSubscriptions={() => {
          setDeleting(false);
          setPurchases(true);
        }}
      />
    );

  const confirmSignOut = () =>
    showAlert(
      // Same confirmation text and buttons as the desktop account partition; logging out only unlinks them, while history and dictionary remain on the local machine
      // No things are destroyed, so "log out" is a `primary` of HeroUI, not `danger`.
      translate(locale, 'mobile.account.sign_out_title'),
      translate(locale, 'mobile.account.sign_out_body'),
      [
        { text: translate(locale, '取消'), style: 'cancel' },
        {
          text: translate(locale, '退出登录'),
          onPress: () => {
            setSigningOut(true);
            void signOut().finally(() => setSigningOut(false));
          },
        },
      ],
    );

  return (
    <Screen header={<PageHeader onBack={onBack} title="账户设置" />}>
      {/*
       * Account information consists of two lines: email and package, all on the same HeroUI ListGroup card. Lines are separated by the card's own separator line, with each line containing one card.
       *. The package row leads to the purchase and subscription page: Press the right arrow next to the logo to access the sub-page.
       * Don't let the logo take up the arrow space; it's hard to see where to click.
       */}
      <Card style={styles.card}>
        <Row title="电子邮件" value={user?.email} valueIsUserContent />
        <Row
          accessory={
            // The logo is aligned to the top with a top margin (for placement below the email); it should be wrapped in a layer at the end of the line to be vertically centered.
            <View style={styles.planAccessory}>
              <View>
                <EntitlementBadge pro={pro} />
              </View>
              <Icon color={theme.muted} name="chevron-right" size={18} />
            </View>
          }
          onPress={() => setPurchases(true)}
          title="mobile.account.plan"
        />
      </Card>

      {/*
       * Exit login only unlinks, does not destroy data: HeroUI tertiary button, does not set to danger.
       * The submission is in a loading state of a button: a spinning circle with a phrase indicating progress.
       */}
      <Button
        label={signingOut ? '正在退出…' : '退出登录'}
        loading={signingOut}
        onPress={confirmSignOut}
        style={styles.card}
        variant="tertiary"
      />

      <Text accessibilityRole="header" style={styles.sectionTitle}>
        mobile.account.danger_zone
      </Text>
      <Card>
        <Row
          danger
          onPress={signingOut || !user ? undefined : () => setDeleting(true)}
          title="删除账户"
        />
      </Card>
    </Screen>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    // Group interval: 24; Group name: Regular font in weakened color, No. 14, following the official list example.
    card: { marginBottom: 24 },
    planAccessory: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    sectionTitle: {
      fontSize: 14,
      lineHeight: 20,
      color: theme.muted,
      marginBottom: 8,
      marginLeft: 8,
    },
  });
