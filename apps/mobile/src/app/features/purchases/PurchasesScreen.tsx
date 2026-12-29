import { ContactSheet } from '../../screens/ContactSheet';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Linking, Platform, View } from 'react-native';
import { Checkbox, ControlField, Description, Label, Surface } from 'heroui-native';
import type { BillingStoreSubscriptionView } from '@pressay/contracts';

import { useApp } from '../../AppProvider';
import { mobileRuntime } from '../../../native/mobile-runtime';
import { storePurchases } from './store-purchases-runtime';
import { StorePurchaseError, type PurchaseStatus } from './store-purchases';
import { Button, PageHeader, Screen, TextLink } from '../../../ui/primitives';
import { IS_HARMONY } from '../../../native/platform';
import { PlanPicker } from './PlanPicker';
import {
  BillingHeader,
  BillingNotice,
  ManageLink,
  PaidThrough,
  SubscriptionCard,
  SubscriptionDetails,
} from './BillingDetails';
import { localizedWebUrl, translate, useLocale } from '../../../ui/i18n';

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

export function PurchasesScreen({
  onBack,
  onOpenAccount = onBack,
}: {
  onBack(): void;
  onOpenAccount?(): void;
}): React.JSX.Element {
  const { state, adjudicateSessionError } = useApp();
  const snapshot = useSyncExternalStore(storePurchases.subscribe, storePurchases.getSnapshot);
  const locale = useLocale();
  const [contact, setContact] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [acceptedQuote, setAcceptedQuote] = useState<string | null>(null);
  const [replacementId, setReplacementId] = useState<string | null>(null);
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
  const replacement =
    subscriptions.find(
      (subscription) =>
        subscription.id === replacementId &&
        subscription.provider === 'google_play' &&
        snapshot.channel === 'google_play' &&
        subscription.canSwitchInterval,
    ) ?? null;
  const products = snapshot.products.filter(
    (product) => product.interval !== replacement?.interval,
  );
  const chosen =
    resumeProduct ??
    products.find((item) => item.key === selected) ??
    products.find((item) => item.interval === 'year') ??
    products[0];
  // A store refresh can replace an offer under the same product key. Never carry
  // consent across changes to its price, period, legal terms or purchase intent.
  const quote = JSON.stringify([
    state.ownerId,
    snapshot.context?.appUserId,
    locale,
    snapshot.channel,
    chosen?.key,
    chosen?.productId,
    chosen?.basePlanId,
    chosen?.interval,
    chosen?.price,
    chosen?.priceString,
    chosen?.currencyCode,
    replacement?.id,
    resumable?.id,
    snapshot.context?.termsVersion,
    snapshot.context?.refundPolicyVersion,
  ]);
  const accepted = acceptedQuote === quote;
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
    if (snapshot.status !== 'ready' && snapshot.status !== 'pending') setAcceptedQuote(null);
    if (snapshot.status === 'complete') {
      setReplacementId(null);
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
  const store = snapshot.channel === 'google_play' ? 'Google Play' : 'App Store';
  const web = snapshot.account?.subscription;
  const showWebsite = snapshot.channel === 'website' && !readOnlyStore && !unavailable;
  const managing = subscriptions.length > 0 || (showWebsite && hasWebsiteSubscription);
  const confirmed = snapshot.status === 'complete' && managing;
  const checkout = Boolean(
    !unavailable &&
    !readOnlyStore &&
    !hasWebsiteSubscription &&
    (snapshot.channel === 'apple' || snapshot.channel === 'google_play') &&
    ((snapshot.status === 'ready' &&
      ((snapshot.context?.canPurchase && !managing) || replacement)) ||
      ((snapshot.status === 'pending' || snapshot.status === 'ready') && resumeProduct)),
  );
  const missingQuote = checkout && !chosen;
  const switching = Boolean(checkout && replacement && chosen);
  const paidThrough = snapshot.account?.entitlement.paidThrough;
  const websiteAction = (
    <Button
      label={web ? 'mobile.billing.website_billing' : 'mobile.billing.website_prices'}
      onPress={() => open(websiteUrl(web ? '/billing-subscription' : '/pricing'))}
    />
  );
  const retryOffer = snapshot.status === 'error' || missingQuote;
  const refresh =
    showRefresh || missingQuote ? (
      <Button
        label={retryOffer ? 'mobile.billing.retry' : 'mobile.billing.refresh'}
        variant={resumeProduct || retryOffer ? 'tertiary' : 'primary'}
        onPress={() => void storePurchases.refresh()}
      />
    ) : null;
  const sdkError =
    mobileRuntime.developmentBuild &&
    snapshot.error instanceof StorePurchaseError &&
    snapshot.error.sdkCode
      ? `billing-sdk-error-${snapshot.error.sdkCode}${snapshot.error.sdkReason ? `-${snapshot.error.sdkReason}` : ''}`
      : undefined;
  const notice = () => {
    if (unavailable)
      return (
        <BillingNotice
          title="mobile.billing.unavailable_title"
          body={translate(locale, 'mobile.billing.unavailable')}
        />
      );
    if (snapshot.status === 'conflict')
      return (
        <BillingNotice
          icon="user"
          title="mobile.billing.status.conflict"
          body={translate(locale, 'mobile.billing.restore_conflict')}
          testID={sdkError}
        >
          <Button label="账户设置" onPress={onOpenAccount} />
          <Button
            label="mobile.account.contact"
            variant="tertiary"
            onPress={() => setContact(true)}
          />
          <ContactSheet visible={contact} onClose={() => setContact(false)} />
        </BillingNotice>
      );
    if (snapshot.status === 'empty')
      return (
        <BillingNotice
          icon="history"
          title="mobile.billing.empty_title"
          body={translate(locale, 'mobile.billing.status.empty')}
        >
          <Button
            label="mobile.billing.view_plans"
            variant="tertiary"
            onPress={() => void storePurchases.refresh()}
          />
        </BillingNotice>
      );
    if (retryOffer)
      return (
        <BillingNotice
          title="mobile.billing.error_title"
          body={translate(locale, 'mobile.billing.error_body')}
          testID={sdkError}
        >
          {refresh}
        </BillingNotice>
      );
    if (message === statusCopy.pending && !checkout)
      return (
        <BillingNotice
          icon="history"
          title="mobile.billing.pending_title"
          body={translate(locale, 'mobile.billing.pending_body')}
          testID={sdkError}
        >
          {refresh}
        </BillingNotice>
      );
    if (!message || confirmed || checkout || (blocked && managing && snapshot.status === 'ready'))
      return null;
    return (
      <BillingNotice
        title={message}
        icon={
          busy || snapshot.status === 'idle'
            ? 'spinner'
            : snapshot.status === 'complete'
              ? 'check'
              : 'info'
        }
        body={
          snapshot.status === 'confirming' && !showWebsite
            ? translate(locale, 'mobile.billing.checking', { store })
            : undefined
        }
        testID={sdkError}
      />
    );
  };
  return (
    <Screen header={<PageHeader onBack={onBack} title="mobile.billing.title" />}>
      <View style={{ gap: 20, paddingTop: 8 }}>
        <BillingHeader email={state.account?.user.email ?? ''} />
        {paidThrough && !managing ? <PaidThrough date={paidThrough} /> : null}
        {managing && !switching ? (
          <SubscriptionCard confirmed={confirmed ? message : null}>
            {subscriptions.map((subscription) => (
              <SubscriptionDetails
                key={subscription.id}
                subscription={subscription}
                paidThrough={subscriptions.length === 1 ? paidThrough : undefined}
              >
                {!readOnlyStore && subscription.provider === 'google_play' ? (
                  <ManageLink onPress={() => manage(subscription)} />
                ) : null}
                {snapshot.channel === 'google_play' &&
                subscription.provider === 'google_play' &&
                subscription.canSwitchInterval &&
                !replacement &&
                !unavailable &&
                snapshot.products.some((item) => item.interval !== subscription.interval) &&
                snapshot.status === 'ready' ? (
                  <Button
                    label="mobile.billing.switch"
                    variant="tertiary"
                    onPress={() => {
                      setReplacementId(subscription.id);
                      setAcceptedQuote(null);
                      setSelected(
                        snapshot.products.find((item) => item.interval !== subscription.interval)
                          ?.key,
                      );
                    }}
                  />
                ) : null}
              </SubscriptionDetails>
            ))}
            {readOnlyStore ? (
              <Description>
                {translate(locale, 'mobile.billing.original_store_management')}
              </Description>
            ) : null}
            {!readOnlyStore && appleSubscription ? (
              <ManageLink onPress={() => manage(appleSubscription)} />
            ) : null}
            {showWebsite && web && hasWebsiteSubscription ? (
              <SubscriptionDetails subscription={web} paidThrough={paidThrough}>
                {websiteAction}
              </SubscriptionDetails>
            ) : null}
          </SubscriptionCard>
        ) : null}
        {hasWebsiteSubscription && snapshot.channel !== 'website' ? (
          <Description>{translate(locale, 'mobile.billing.stripe_management')}</Description>
        ) : null}
        {showWebsite && !hasWebsiteSubscription ? (
          web ? (
            websiteAction
          ) : (
            <BillingNotice
              icon="external-link"
              title="mobile.billing.web_title"
              body={translate(locale, 'mobile.billing.web_body')}
            >
              {websiteAction}
            </BillingNotice>
          )
        ) : null}
        {checkout && chosen ? (
          <>
            {resumeProduct ? (
              <Description>{translate(locale, 'mobile.billing.resume_explanation')}</Description>
            ) : null}
            {replacement ? (
              <Description>
                {translate(locale, 'mobile.billing.switch_from', {
                  plan: translate(
                    locale,
                    replacement.interval === 'year'
                      ? 'mobile.billing.annual_title'
                      : 'mobile.billing.monthly_title',
                  ),
                })}
              </Description>
            ) : null}
            <PlanPicker
              products={resumeProduct ? [resumeProduct] : products}
              selected={chosen.key}
              onChange={
                resumeProduct || replacement
                  ? undefined
                  : (value) => {
                      setSelected(value);
                      setAcceptedQuote(null);
                    }
              }
            />
            <View style={{ gap: 10 }}>
              <Description style={{ fontSize: 14, lineHeight: 21 }}>
                {replacement
                  ? translate(locale, 'mobile.billing.switch_terms')
                  : translate(locale, 'mobile.billing.store_terms', { store })}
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
              <Surface variant="transparent" className="p-0">
                <ControlField
                  accessibilityRole="checkbox"
                  accessibilityLabel={translate(locale, 'mobile.billing.accept')}
                  accessibilityState={{ checked: accepted }}
                  isSelected={accepted}
                  onSelectedChange={(next) => setAcceptedQuote(next ? quote : null)}
                  style={{ gap: 10, alignItems: 'flex-start', paddingVertical: 6 }}
                >
                  <ControlField.Indicator variant="checkbox">
                    <Checkbox
                      animation={IS_HARMONY ? 'disable-all' : undefined}
                      variant="primary"
                    />
                  </ControlField.Indicator>
                  <View style={{ flex: 1 }}>
                    <Label>
                      <Label.Text style={{ fontSize: 14, lineHeight: 21 }}>
                        {translate(locale, 'mobile.billing.accept')}
                      </Label.Text>
                    </Label>
                  </View>
                </ControlField>
              </Surface>
              <Button
                disabled={!canBuy}
                label={
                  resumeProduct
                    ? 'mobile.billing.resume_payment'
                    : replacement
                      ? 'mobile.billing.switch'
                      : 'mobile.billing.buy'
                }
                onPress={() => {
                  lastAction.current = replacement ? 'replacement' : 'purchase';
                  setAcceptedQuote(null);
                  if (resumeProduct) void storePurchases.resume();
                  else void storePurchases.buy(chosen.key, locale, replacement);
                }}
              />
              {resumeProduct ? refresh : null}
            </View>
          </>
        ) : null}
        {notice()}
        {showRestore ? (
          <Button
            label="mobile.billing.restore"
            variant="ghost"
            disabled={busy}
            onPress={() => {
              lastAction.current = null;
              setAcceptedQuote(null);
              void storePurchases.restore();
            }}
          />
        ) : null}
      </View>
    </Screen>
  );
}
