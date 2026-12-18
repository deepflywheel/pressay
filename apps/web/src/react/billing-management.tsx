import { Button, Card, Link } from '@heroui/react';
import { useState } from 'react';
import type { BillingCopy } from '../content/billing';
import { billingApi, BillingError, currentStoreSubscriptions, stripeUrl } from '../lib/billing';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import { BillingIcon } from './billing-icon';
import { BillingAccountActions } from './billing-account-actions';
import type { BillingSession } from './billing-session';
import { InlineLink } from './links';
import { PlanWaveform } from './plan-waveform';
import { PendingLabel } from './waiting';

export interface BillingManagementProps {
  locale: SiteLocale;
  copy: BillingCopy;
  session: BillingSession;
  refresh(notice?: string): Promise<void>;
  fail(error: unknown): void;
}

export function BillingManagement({
  session,
  locale,
  copy,
  refresh,
  fail,
}: BillingManagementProps) {
  const { account, signal } = session;
  const [opening, setOpening] = useState<'receipt' | 'subscription' | null>(null);
  const portal = async (target: 'receipt' | 'subscription') => {
    setOpening(target);
    try {
      const result = await billingApi.portal(locale, signal);
      const url = stripeUrl(result.url, 'portal');
      if (!signal.aborted) {
        if (!url) throw new Error('invalid portal');
        window.location.assign(url);
      }
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof BillingError && error.action === 'reread_then_retry')
          await refresh(copy.conflict);
        else fail(error);
      }
    } finally {
      if (!signal.aborted) setOpening(null);
    }
  };
  const paidThrough = account.entitlement.paidThrough;
  const date = paidThrough
    ? new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
        timeZone: 'UTC',
        timeZoneName: 'short',
      }).format(new Date(paidThrough))
    : null;
  const stores = new Set(
    currentStoreSubscriptions(account).map((sub) =>
      sub.provider === 'apple' ? 'Apple App Store' : 'Google Play',
    ),
  );
  const storeOnly =
    stores.size > 0 && (!account.subscription || account.subscription.state === 'ended');
  const canOpenPortal = !storeOnly && account.actions.includes('open_portal');
  const pendingOrder = storeOnly ? null : account.pendingOrderId;
  const portalSubscription = canOpenPortal ? account.subscription : null;
  const paymentHint = canOpenPortal
    ? copy.receiptHelp
    : account.availability === 'unsupported_realm'
      ? '—'
      : copy.noReceipts;
  const subscriptionHints = {
    active: copy.portalHelp,
    processing: copy.portalProcessing,
    payment_due: copy.portalPaymentDue,
    ended: copy.portalHistory,
  };
  const plan = account.entitlement.source;
  const portalButton = (target: 'receipt' | 'subscription') => (
    <Button
      variant="outline"
      isDisabled={opening !== null}
      isPending={opening === target}
      onPress={() => void portal(target)}
    >
      <PendingLabel isPending={opening === target}>{copy[target]}</PendingLabel>
      <BillingIcon name="external" />
    </Button>
  );

  return (
    <Card data-billing-account variant="transparent" className="billing-statement">
      <Card.Header className="billing-plan" data-current-plan={plan}>
        <p>{copy.currentPlan}</p>
        <strong>
          {plan === 'pro' ? 'Pressay Pro' : 'Pressay Free'}
          <PlanWaveform plan={plan} />
        </strong>
      </Card.Header>

      {account.availability === 'unsupported_realm' ? (
        <p className="billing-note">{copy.unsupported}</p>
      ) : null}
      {account.hasPurchaseConflict ? (
        <p className="billing-note" role="status">
          {copy.purchaseConflict}
        </p>
      ) : null}
      <Card className="billing-section billing-row" data-billing-payment>
        <BillingIcon name="payment" />
        <Card.Content>
          <h2>{copy.payment}</h2>
          {pendingOrder ? <p role="status">{copy.pendingOrder}</p> : null}
          {paidThrough ? (
            <p>
              {copy.paidThrough} <time dateTime={paidThrough}>{date}</time>
            </p>
          ) : !pendingOrder ? (
            <p>{paymentHint}</p>
          ) : null}
        </Card.Content>
        <div className="billing-actions">
          {canOpenPortal ? portalButton('receipt') : null}
          {pendingOrder ? (
            <>
              <Link
                href={`${localizedPath('/billing/return/', locale)}?orderId=${pendingOrder}`}
                className="site-ink-action"
              >
                {copy.continue}
                <BillingIcon name="arrow" />
              </Link>
              <Button variant="ghost" onPress={() => void refresh()}>
                {copy.refresh}
              </Button>
            </>
          ) : null}
        </div>
      </Card>

      <Card className="billing-section billing-row" data-billing-subscription>
        <BillingIcon name="subscription" />
        <Card.Content>
          <h2>{copy.subscriptionHeading}</h2>
          <p>
            {portalSubscription ? subscriptionHints[portalSubscription.state] : copy.noSubscription}
          </p>
          {Array.from(stores, (store) => (
            <p key={store}>{copy.storeSubscription.replace('{store}', store)}</p>
          ))}
        </Card.Content>
        <div className="billing-actions">
          {portalSubscription ? portalButton('subscription') : null}
          {!storeOnly && account.purchasableOfferIds.length > 0 ? (
            <Link
              href={localizedPath('/subscribe/', locale)}
              className={pendingOrder ? 'billing-alternative' : 'site-ink-action'}
            >
              {copy.subscribe}
              <BillingIcon name="arrow" />
            </Link>
          ) : null}
        </div>
      </Card>

      <Card.Footer className="billing-section billing-row">
        <BillingIcon name="account" />
        <div className="billing-identity">
          <h2>{copy.account}</h2>
          <bdi data-user-content>{session.email}</bdi>
        </div>
        <BillingAccountActions session={session} locale={locale} copy={copy} fail={fail} />
        <p className="billing-deletion">
          {copy.deletion.split('{refund}').map((part, index) => (
            <span key={index}>
              {index > 0 ? (
                <InlineLink href={localizedPath('/refund/', locale)}>{copy.refundVerb}</InlineLink>
              ) : null}
              {part}
            </span>
          ))}
        </p>
      </Card.Footer>
    </Card>
  );
}
