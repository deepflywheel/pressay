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
      <View style={styles.profile}>
        <View accessible={false} style={styles.avatar}>
          <Text localize={false} style={styles.initial}>
            {Array.from(user?.email ?? '')[0]?.toUpperCase()}
          </Text>
        </View>
        <Text localize={false} style={styles.email}>
          {user?.email ?? translate(locale, '电子邮件')}
        </Text>
        <View>
          <EntitlementBadge pro={pro} />
        </View>
      </View>
      <Card style={styles.card}>
        <Row
          accessory={
            // The logo is aligned to the top with a top margin (for placement below the email); it should be wrapped in a layer at the end of the line to be vertically centered.
            <View style={styles.planAccessory}>
              <Icon color={theme.muted} name="chevron-right" size={18} />
            </View>
          }
          onPress={() => setPurchases(true)}
          title="mobile.account.plan"
        />
        <Button
          label={signingOut ? '正在退出…' : '退出登录'}
          loading={signingOut}
          variant="ghost"
          onPress={confirmSignOut}
        />
      </Card>
      <Card>
        <Row
          icon="trash"
          description="mobile.account.delete_warning"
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
    card: { marginBottom: 24 },
    planAccessory: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    profile: { alignItems: 'center', paddingVertical: 36, gap: 12 },
    avatar: {
      width: 76,
      height: 76,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.accent,
    },
    initial: { color: theme.accentForeground, fontWeight: '600', fontSize: 32 },
    email: { textAlign: 'center', fontSize: 18, fontWeight: '600', color: theme.foreground },
  });
