import React, { useMemo, useState, useSyncExternalStore } from 'react';
import { StyleSheet } from 'react-native';

import { useApp } from '../AppProvider';
import { Button, Card, EntitlementBadge, PageHeader, Row, Screen } from '../../ui/primitives';
import { showAlert } from '../../ui/AlertDialog';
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

  if (purchases)
    return (
      <PurchasesScreen
        onBack={() => setPurchases(false)}
        onOpenAccount={() => setPurchases(false)}
      />
    );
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
      <Card>
        <Row icon="mail" title="电子邮件" value={user?.email} valueIsUserContent />
        <Row
          icon="credit-card"
          title="mobile.account.plan"
          badge={<EntitlementBadge pro={pro} />}
          onPress={() => setPurchases(true)}
        />
      </Card>
      <Button
        label={signingOut ? '正在退出…' : '退出登录'}
        loading={signingOut}
        variant="tertiary"
        style={{ marginTop: 24 }}
        onPress={confirmSignOut}
      />
      <Text accessibilityRole="header" style={styles.dangerTitle}>
        mobile.account.danger
      </Text>
      <Card>
        <Row
          icon="trash"
          danger
          onPress={signingOut || !user ? undefined : () => setDeleting(true)}
          title="删除账户"
        />
      </Card>
      <Text style={styles.warning}>mobile.account.delete_warning</Text>
    </Screen>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    dangerTitle: {
      marginTop: 46,
      marginBottom: 8,
      marginLeft: 6,
      fontSize: 14,
      color: theme.muted,
    },
    warning: {
      marginTop: 9,
      marginHorizontal: 6,
      fontSize: 14,
      lineHeight: 21,
      color: theme.muted,
    },
  });
