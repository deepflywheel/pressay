import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Description, Separator, Spinner } from 'heroui-native';
import type { BillingAccountView, BillingStoreSubscriptionView } from '@pressay/contracts';

import { Icon, type IconName } from '../../../ui/Icon';
import { Card, TextLink } from '../../../ui/primitives';
import { localeTag, Text, translate, useLocale } from '../../../ui/i18n';
import { useTheme } from '../../../ui/theme';
import { storeRenewalCopyKey, websiteRenewalCopyKey } from '../../../ui/billing-copy';

const signal = [1, 2, 4, 9, 17, 24, 17, 9, 6, 12, 22, 32, 23, 13, 6, 2, 1];

export function BillingHeader({ email }: { email: string }): React.JSX.Element {
  const theme = useTheme();
  const locale = useLocale();
  return (
    <>
      <View style={styles.intro}>
        <View style={styles.item}>
          <Text
            accessibilityRole="header"
            localize={false}
            style={[styles.pro, { color: theme.foreground }]}
          >
            Pressay Pro
          </Text>
          <View
            style={styles.signal}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            {signal.map((height, index) => (
              <View
                key={index}
                style={{
                  width: 2,
                  height: height + 2,
                  borderRadius: 1,
                  backgroundColor: theme.foreground,
                }}
              />
            ))}
          </View>
        </View>
        <Description testID="pro-benefit" style={styles.description}>
          {translate(locale, 'mobile.billing.pro_benefit')}
        </Description>
      </View>
      <BillingItem label="mobile.billing.account_label" value={email} />
    </>
  );
}

function BillingItem({
  label,
  value,
  accessibilityLabel,
}: {
  label: string;
  value: string;
  accessibilityLabel?: string;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={styles.item} accessible accessibilityLabel={accessibilityLabel}>
      <Text style={[styles.label, { color: theme.muted }]}>{label}</Text>
      <Text localize={false} style={[styles.value, { color: theme.foreground }]}>
        {value}
      </Text>
    </View>
  );
}

export function PaidThrough({ date }: { date: string }): React.JSX.Element {
  const locale = useLocale();
  return (
    <BillingItem
      label="mobile.billing.paid_until"
      value={new Date(date).toLocaleDateString(localeTag(locale), {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })}
    />
  );
}

export function SubscriptionCard({
  confirmed,
  children,
}: {
  confirmed?: string | null;
  children: React.ReactNode;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <Card style={{ padding: 16 }}>
      <View testID="subscription-management" style={styles.subscription}>
        <View style={styles.title}>
          {confirmed ? <Icon color={theme.success} name="check" size={20} /> : null}
          <Text accessibilityRole="header" style={[styles.heading, { color: theme.foreground }]}>
            {confirmed ?? 'mobile.billing.current'}
          </Text>
        </View>
        <Separator />
        {children}
      </View>
    </Card>
  );
}

export function SubscriptionDetails({
  subscription,
  paidThrough,
  children,
}: {
  paidThrough?: string | null;
  subscription: BillingStoreSubscriptionView | NonNullable<BillingAccountView['subscription']>;
  children?: React.ReactNode;
}): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const store = 'provider' in subscription;
  const provider = store
    ? subscription.provider === 'apple'
      ? 'Apple App Store'
      : 'Google Play'
    : translate(locale, 'mobile.billing.web_provider');
  const interval = store ? subscription.interval : subscription.offer.interval;
  const renewal = store ? storeRenewalCopyKey(subscription) : websiteRenewalCopyKey(subscription);
  const due = renewal === 'mobile.billing.payment_due';
  const expires = (store ? subscription.accessExpiresAt : subscription.periodEndsAt) ?? paidThrough;
  const renews = renewal === 'mobile.billing.renews' || renewal === 'mobile.billing.not_renewing';
  return (
    <View style={styles.subscription}>
      <BillingItem label="mobile.billing.provider" value={provider} />
      <BillingItem
        label="mobile.billing.plan"
        value={translate(
          locale,
          interval === 'year' ? 'mobile.billing.annual_plan' : 'mobile.billing.monthly_plan',
        )}
      />
      {expires && !due ? <PaidThrough date={expires} /> : null}
      {renews ? (
        <BillingItem
          label="mobile.billing.renewal_label"
          value={translate(
            locale,
            renewal === 'mobile.billing.renews'
              ? 'mobile.billing.renewal_on'
              : 'mobile.billing.renewal_off',
          )}
          accessibilityLabel={translate(locale, renewal)}
        />
      ) : (
        <View style={styles.title}>
          {due ? <Icon name="info" size={18} color={theme.danger} /> : null}
          <Text
            style={[styles.description, { color: due ? theme.danger : theme.muted, flexShrink: 1 }]}
          >
            {renewal}
          </Text>
        </View>
      )}
      {children}
    </View>
  );
}

export function ManageLink({ onPress }: { onPress(): void }): React.JSX.Element {
  const theme = useTheme();
  return (
    <TextLink
      label="mobile.billing.manage"
      onPress={onPress}
      style={[styles.manage, { backgroundColor: theme.foreground }]}
      labelStyle={{ fontSize: 16, fontWeight: '600', color: theme.surface }}
    />
  );
}

export function BillingNotice({
  title,
  body,
  icon = 'info',
  children,
  testID,
}: {
  title: string;
  body?: string;
  icon?: IconName | 'spinner';
  children?: React.ReactNode;
  testID?: string;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <Card style={{ padding: 16 }}>
      <View style={styles.notice} accessibilityLiveRegion="polite" testID={testID}>
        <View style={[styles.icon, { backgroundColor: theme.surfaceSecondary }]}>
          {icon === 'spinner' ? (
            <Spinner color={theme.foreground} />
          ) : (
            <Icon color={theme.foreground} name={icon} size={24} />
          )}
        </View>
        <Text
          accessibilityRole="header"
          style={[styles.heading, styles.center, { color: theme.foreground }]}
        >
          {title}
        </Text>
        {body ? (
          <Text
            localize={false}
            style={[styles.description, styles.center, { color: theme.muted }]}
          >
            {body}
          </Text>
        ) : null}
        {children ? <View style={styles.action}>{children}</View> : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  intro: { gap: 10 },
  pro: { fontSize: 30, fontWeight: '600', lineHeight: 36, letterSpacing: -1.1, flexShrink: 1 },
  signal: {
    width: 68,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 2,
  },
  item: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  description: { fontSize: 14, lineHeight: 21 },
  label: { fontSize: 14, lineHeight: 21, maxWidth: '49%' },
  value: {
    fontSize: 14,
    lineHeight: 21,
    fontWeight: '500',
    textAlign: 'right',
    flexShrink: 1,
    fontVariant: ['tabular-nums'],
  },
  subscription: { gap: 16 },
  title: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heading: { fontSize: 17, lineHeight: 24, fontWeight: '600', flexShrink: 1 },
  manage: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    borderRadius: 24,
    paddingHorizontal: 16,
  },
  notice: { paddingTop: 16, paddingBottom: 4, gap: 8, alignItems: 'center' },
  icon: {
    width: 50,
    height: 50,
    borderRadius: 25,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  center: { textAlign: 'center', maxWidth: 268 },
  action: { alignSelf: 'stretch', gap: 10, marginTop: 12 },
});
