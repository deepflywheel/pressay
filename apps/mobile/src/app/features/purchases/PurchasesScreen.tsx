import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Linking, Platform, View } from 'react-native';
import { Description, Typography } from 'heroui-native';
import type { BillingStoreSubscriptionView } from '@pressay/contracts';

import { useApp } from '../../AppProvider';
import { mobileRuntime } from '../../../native/mobile-runtime';
import { storePurchases } from './store-purchases-runtime';
import { StorePurchaseError, type PurchaseStatus } from './store-purchases';
import {
  Button,
  Card,
  CheckList,
  Heading,
  PageHeader,
  RadioList,
  Screen,
  TextLink,
} from '../../../ui/primitives';
import { localizedWebUrl, translate, useLocale } from '../../../ui/i18n';
import { storeRenewalCopyKey } from '../../../ui/billing-copy';

const statusCopy: Record<PurchaseStatus, string | null> = {
  idle: 'mobile.billing.status.idle',
  loading: 'mobile.billing.status.loading',
  ready: null,
  purchasing: 'mobile.billing.status.purchasing',
  confirming: 'mobile.billing.status.confirming',
  pending: 'mobile.billing.status.pending',
  complete: 'mobile.billing.status.complete',
  empty: 'mobile.billing.status.empty',
  conflict: 'mobile.billing.status.conflict',
  error: 'mobile.billing.status.error',
};

export function PurchasesScreen({ onBack }: { onBack(): void }): React.JSX.Element {
  const { state, adjudicateSessionError } = useApp();
  const snapshot = useSyncExternalStore(storePurchases.subscribe, storePurchases.getSnapshot);
  const locale = useLocale();
  const [selected, setSelected] = useState<string>();
  const [accepted, setAccepted] = useState(false);
  const [replacement, setReplacement] = useState<BillingStoreSubscriptionView | null>(null);
  const lastAction = useRef<'purchase' | 'replacement' | null>(null);
  const busy = ['loading', 'purchasing', 'confirming'].includes(snapshot.status);
  const unavailable =
    snapshot.channel === 'unavailable' || snapshot.account?.availability === 'unsupported_realm';
  const resumable =
    snapshot.channel === 'apple' &&
    !snapshot.account?.entitlement.paidThrough &&
    !snapshot.account?.hasPurchaseConflict &&
    snapshot.status !== 'complete'
      ? snapshot.context?.resumablePurchase
      : undefined;
  const resumeProduct = snapshot.products.find(
    (item) => item.productId === resumable?.productId && item.basePlanId === resumable?.basePlanId,
  );
  const chosen =
    resumeProduct ??
    snapshot.products.find((item) => item.key === selected) ??
    snapshot.products.find((item) => item.interval === 'year') ??
    snapshot.products[0];
  const subscriptions = (snapshot.account?.storeSubscriptions ?? []).filter(
    (subscription) =>
      subscription.status !== 'ended' &&
      !(
        subscription.status === 'active' &&
        subscription.autoRenews === false &&
        (subscription.accessExpiresAt === null ||
          Date.parse(subscription.accessExpiresAt) <= Date.now())
      ),
  );
  const hasWebsiteSubscription = Boolean(
    snapshot.account?.subscription && snapshot.account.subscription.state !== 'ended',
  );
  const localSubscription =
    snapshot.channel === 'website'
      ? hasWebsiteSubscription
      : subscriptions.some((subscription) => subscription.provider === snapshot.channel);
  const readOnlyStore = subscriptions.length > 0 && !localSubscription;
  const appleSubscription = subscriptions.find((subscription) => subscription.provider === 'apple');
  useEffect(() => {
    void storePurchases.refresh();
  }, []);
  useEffect(() => {
    if (snapshot.status === 'purchasing') setAccepted(false);
    if (snapshot.status === 'complete') {
      setReplacement(null);
      setAccepted(false);
    }
    if (snapshot.error) adjudicateSessionError(snapshot.error);
  }, [adjudicateSessionError, snapshot.error, snapshot.status]);
  const websiteUrl = (path: string) => {
    const url = localizedWebUrl(locale, path);
    return mobileRuntime.developmentBuild
      ? url.replace('https://pressay.ai', mobileRuntime.developmentWebsiteOrigin())
      : url;
  };
  const open = (url: string) => void Linking.openURL(url).catch(() => undefined);
  const manage = (subscription: BillingStoreSubscriptionView) => {
    if (subscription.provider === 'apple') {
      if (Platform.OS === 'ios')
        void mobileRuntime
          .manageAppleSubscriptions()
          .then(() => storePurchases.refresh(true))
          .catch(() => open('https://apps.apple.com/account/subscriptions'));
      else open('https://apps.apple.com/account/subscriptions');
    } else {
      open(
        subscription.managementUrl ??
          `https://play.google.com/store/account/subscriptions?sku=${encodeURIComponent(subscription.productId)}&package=com.deepflywheel.pressay`,
      );
    }
  };
  const canBuy = Boolean(
    chosen &&
    (snapshot.context?.canPurchase || replacement || resumeProduct) &&
    !busy &&
    accepted &&
    (snapshot.status === 'ready' || resumeProduct),
  );
  const blocked = snapshot.context && !snapshot.context.canPurchase && !replacement && !unavailable;
  const websitePending =
    snapshot.channel === 'website' && Boolean(snapshot.account?.pendingOrderId);
  // App Store review requirements allow for the restoration of in-app purchases with a restoration link: Only available for the App Store version, when the current Apple subscription is not available for this account.
  const showRestore =
    snapshot.channel === 'apple' &&
    Boolean(snapshot.context) &&
    !unavailable &&
    !localSubscription &&
    !readOnlyStore &&
    snapshot.status !== 'conflict';
  const showRefresh =
    !busy &&
    (snapshot.status === 'error' ||
      snapshot.status === 'pending' ||
      (snapshot.status === 'ready' && websitePending));
  const message =
    snapshot.status === 'ready' && blocked
      ? snapshot.context?.purchaseBlockedReason === 'existing_purchase'
        ? 'mobile.billing.blocked.existing_purchase'
        : snapshot.context?.purchaseBlockedReason === 'disabled'
          ? 'mobile.billing.blocked.disabled'
          : 'mobile.billing.blocked.unknown'
      : snapshot.status === 'ready' && websitePending
        ? statusCopy.pending
        : snapshot.status === 'complete' && lastAction.current === 'replacement'
          ? 'mobile.billing.switch_confirmed'
          : statusCopy[snapshot.status];
  return (
    <Screen header={<PageHeader onBack={onBack} title="mobile.billing.title" />}>
      <View style={{ gap: 20 }}>
        <Heading type="h3" localize={false}>
          Pressay Pro
        </Heading>
        <Description testID="pro-benefit">
          {translate(locale, 'mobile.billing.pro_benefit')}
        </Description>
        <Typography.Paragraph>
          {translate(locale, 'mobile.billing.account', { email: state.account?.user.email ?? '' })}
        </Typography.Paragraph>
        {snapshot.account?.entitlement.paidThrough ? (
          <Typography.Paragraph>
            {translate(locale, 'mobile.billing.valid_until', {
              date: new Date(snapshot.account.entitlement.paidThrough).toLocaleDateString(locale),
            })}
          </Typography.Paragraph>
        ) : null}
        {subscriptions.length > 0 ? (
          <Card>
            <View testID="subscription-management" style={{ padding: 16, gap: 12 }}>
              {subscriptions.map((subscription) => (
                <View key={subscription.id} style={{ gap: 12 }}>
                  <Typography.Paragraph>
                    {subscription.provider === 'apple' ? 'Apple App Store' : 'Google Play'}
                  </Typography.Paragraph>
                  <Description>
                    {translate(
                      locale,
                      subscription.interval === 'year'
                        ? 'mobile.billing.annual_plan'
                        : 'mobile.billing.monthly_plan',
                    )}
                  </Description>
                  <Description>{translate(locale, storeRenewalCopyKey(subscription))}</Description>
                  {!readOnlyStore && subscription.provider === 'google_play' ? (
                    <TextLink label="mobile.billing.manage" onPress={() => manage(subscription)} />
                  ) : null}
                  {snapshot.channel === 'google_play' &&
                  subscription.provider === 'google_play' &&
                  subscription.canSwitchInterval ? (
                    <Button
                      label="mobile.billing.switch"
                      variant="tertiary"
                      onPress={() => {
                        setReplacement(subscription);
                        setAccepted(false);
                        setSelected(
                          snapshot.products.find((item) => item.interval !== subscription.interval)
                            ?.key,
                        );
                      }}
                    />
                  ) : null}
                </View>
              ))}
              {readOnlyStore ? (
                <Description>
                  {translate(locale, 'mobile.billing.original_store_management')}
                </Description>
              ) : null}
              {!readOnlyStore && appleSubscription ? (
                <TextLink label="mobile.billing.manage" onPress={() => manage(appleSubscription)} />
              ) : null}
            </View>
          </Card>
        ) : null}
        {snapshot.account?.subscription &&
        snapshot.account.subscription.state !== 'ended' &&
        snapshot.channel !== 'website' ? (
          <Description>{translate(locale, 'mobile.billing.stripe_management')}</Description>
        ) : null}
        {snapshot.channel === 'website' &&
        !readOnlyStore &&
        snapshot.account?.availability !== 'unsupported_realm' ? (
          <Button
            label={
              snapshot.account?.subscription
                ? 'mobile.billing.website_billing'
                : 'mobile.billing.website_prices'
            }
            onPress={() =>
              open(
                websiteUrl(snapshot.account?.subscription ? '/billing-subscription' : '/pricing'),
              )
            }
          />
        ) : null}
        {!readOnlyStore &&
        snapshot.products.length > 0 &&
        (snapshot.context?.canPurchase || replacement || resumeProduct) ? (
          <>
            {resumeProduct ? (
              <>
                <Description>{translate(locale, 'mobile.billing.resume_explanation')}</Description>
                <Typography.Paragraph>
                  {translate(
                    locale,
                    resumeProduct.interval === 'year'
                      ? 'mobile.billing.annual_price'
                      : 'mobile.billing.monthly_price',
                    { price: resumeProduct.priceString },
                  )}
                </Typography.Paragraph>
              </>
            ) : (
              <RadioList
                priceColumn
                disabled={busy}
                value={chosen?.key}
                onChange={(value) => {
                  setSelected(value);
                  setAccepted(false);
                }}
                options={snapshot.products
                  .filter((item) => !replacement || item.interval !== replacement.interval)
                  .map((item) => ({
                    value: item.key,
                    label: translate(
                      locale,
                      item.interval === 'year'
                        ? 'mobile.billing.annual_title'
                        : 'mobile.billing.monthly_title',
                    ),
                    description: translate(
                      locale,
                      item.interval === 'year'
                        ? 'mobile.billing.annual_price'
                        : 'mobile.billing.monthly_price',
                      { price: item.priceString },
                    ),
                  }))}
              />
            )}
            <Description>
              {translate(
                locale,
                replacement ? 'mobile.billing.switch_terms' : 'mobile.billing.renewal_terms',
              )}
            </Description>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
              <TextLink
                label="服务条款"
                size="sm"
                onPress={() => open(localizedWebUrl(locale, '/terms'))}
              />
              <TextLink
                label="隐私政策"
                size="sm"
                onPress={() => open(localizedWebUrl(locale, '/privacy'))}
              />
            </View>
            <CheckList
              options={[
                {
                  key: 'accept',
                  label: translate(locale, 'mobile.billing.accept'),
                  checked: accepted,
                  disabled: busy,
                },
              ]}
              onToggle={() => setAccepted((value) => !value)}
            />
            <Button
              disabled={!canBuy}
              loading={snapshot.status === 'purchasing' || snapshot.status === 'confirming'}
              label={
                resumeProduct
                  ? 'mobile.billing.resume_payment'
                  : replacement
                    ? 'mobile.billing.switch'
                    : 'mobile.billing.buy'
              }
              onPress={() => {
                lastAction.current = replacement ? 'replacement' : 'purchase';
                setAccepted(false);
                if (resumeProduct) void storePurchases.resume();
                else if (chosen) void storePurchases.buy(chosen.key, locale, replacement);
              }}
            />
          </>
        ) : null}
        {message && !(unavailable && ['idle', 'ready'].includes(snapshot.status)) ? (
          <View
            accessibilityLiveRegion="polite"
            testID={
              mobileRuntime.developmentBuild &&
              snapshot.error instanceof StorePurchaseError &&
              snapshot.error.sdkCode
                ? `billing-sdk-error-${snapshot.error.sdkCode}${snapshot.error.sdkReason ? `-${snapshot.error.sdkReason}` : ''}`
                : undefined
            }
          >
            <Description>{translate(locale, message)}</Description>
          </View>
        ) : null}
        {showRestore ? (
          <Button
            label="mobile.billing.restore"
            variant="ghost"
            disabled={busy}
            onPress={() => void storePurchases.restore()}
          />
        ) : null}
        {showRefresh ? (
          <Button
            label={snapshot.status === 'error' ? 'mobile.billing.retry' : 'mobile.billing.refresh'}
            variant="ghost"
            onPress={() => void storePurchases.refresh()}
          />
        ) : null}
        {unavailable ? (
          <Description>{translate(locale, 'mobile.billing.unavailable')}</Description>
        ) : null}
        {snapshot.status === 'conflict' ? (
          <Description>{translate(locale, 'mobile.billing.restore_conflict')}</Description>
        ) : null}
      </View>
    </Screen>
  );
}
