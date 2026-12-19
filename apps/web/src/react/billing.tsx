import { Button, Card, Checkbox, Label, Link, RadioGroup, Spinner } from '@heroui/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { BillingOrderView, CreateBillingOrderBody } from '@pressay/contracts';
import type { BillingCopy } from '../content/billing';
import { billingApi, BillingError, localOrderId, openCheckout, pollBilling } from '../lib/billing';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import { useBillingSession } from './billing-session';
import { InlineLink, LinkButton } from './links';
import { PendingLabel } from './waiting';
import { BillingIcon } from './billing-icon';
import { BilledTotal, OfferChoice } from './billing-offer';
import { PlanWaveform } from './plan-waveform';
import { BillingSuccess } from './billing-success';
import { BillingManagement, type BillingManagementProps } from './billing-management';

export type BillingPageMode = 'subscribe' | 'billing' | 'return';
interface Props {
  locale: SiteLocale;
  copy: BillingCopy;
  mode: BillingPageMode;
  children?: ReactNode;
}
type PanelProps = BillingManagementProps & {
  error: string;
  clearError(): void;
};
function Consent({
  copy,
  locale,
  accepted,
  setAccepted,
  disabled = false,
}: {
  copy: BillingCopy;
  locale: SiteLocale;
  accepted: boolean;
  setAccepted(value: boolean): void;
  disabled?: boolean;
}) {
  return (
    <div className="checkout-consent">
      <Checkbox isSelected={accepted} onChange={setAccepted} isDisabled={disabled}>
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>
            {copy.consent.split(/(\{terms\}|\{refund\})/u).map((part, index) =>
              part === '{terms}' ? (
                <InlineLink
                  key={index}
                  href={localizedPath('/terms/', locale)}
                  target="_blank"
                  rel="noopener"
                >
                  {copy.terms}
                </InlineLink>
              ) : part === '{refund}' ? (
                <InlineLink
                  key={index}
                  href={localizedPath('/refund/', locale)}
                  target="_blank"
                  rel="noopener"
                >
                  {copy.refund}
                </InlineLink>
              ) : (
                part
              ),
            )}
          </Label>
        </Checkbox.Content>
      </Checkbox>
    </div>
  );
}
/** All accounts in Billing share the same identity lifecycle. The business view does not store data in localStorage or track analytics events. */
export default function BillingPage({ locale, copy, mode, children }: Props) {
  const state = useBillingSession(locale, copy);
  const [paidOrderId, setPaidOrderId] = useState<string | null>(null);
  useEffect(() => {
    if (mode !== 'billing' || !new URLSearchParams(location.hash.slice(1)).has('orderId')) return;
    const id = localOrderId(location.hash.slice(1));
    history.replaceState(history.state, '', location.pathname + location.search);
    setPaidOrderId(id);
  }, [mode]);
  return (
    <div className="billing-panel" data-billing-page={mode}>
      <h1 className="billing-title">
        {mode === 'subscribe'
          ? copy.subscribe
          : mode === 'return'
            ? copy.returnTitle
            : copy.billing}
      </h1>
      {state.error && (!state.session || mode === 'billing') ? (
        <div role="alert" className="space-y-3">
          <p>{state.error}</p>
          <Button variant="outline" onPress={() => void state.refresh()}>
            {copy.refresh}
          </Button>
        </div>
      ) : null}
      {!state.session && !state.error ? (
        <p role="status" className="flex items-center justify-center gap-2 text-foreground">
          <Spinner size="sm" color="current" aria-hidden />
          {copy.loading}
        </p>
      ) : null}
      {state.session ? (
        <div key={state.session.id} className="space-y-6">
          {mode === 'subscribe' ? (
            <Subscribe
              changeAccount={state.changeAccount}
              locale={locale}
              copy={copy}
              error={state.error}
              clearError={state.clearError}
              session={state.session}
              refresh={state.refresh}
              fail={state.fail}
            />
          ) : mode === 'return' ? (
            <PaymentReturn
              changeAccount={state.changeAccount}
              locale={locale}
              copy={copy}
              error={state.error}
              clearError={state.clearError}
              session={state.session}
              fail={state.fail}
            />
          ) : (
            <BillingManagement
              locale={locale}
              copy={copy}
              session={state.session}
              refresh={state.refresh}
              fail={state.fail}
            />
          )}
          {mode === 'billing' && paidOrderId ? (
            <BillingSuccess
              session={state.session}
              orderId={paidOrderId}
              copy={copy}
              onClose={() => setPaidOrderId(null)}
              fail={state.fail}
            >
              {children}
            </BillingSuccess>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
function PurchasingAccount({
  copy,
  session,
  changeAccount,
}: Pick<PanelProps, 'copy' | 'session'> & { changeAccount(): Promise<void> }) {
  return (
    <Card.Content className="billing-section billing-row" data-billing-account>
      <BillingIcon name="account" />
      <div className="billing-identity">
        <h2>{copy.account}</h2>
        <bdi data-user-content>{session.email}</bdi>
        <p>{copy.accountHelp}</p>
      </div>
      <div className="billing-actions">
        <Button variant="outline" onPress={() => void changeAccount()}>
          {copy.changeAccount}
        </Button>
      </div>
    </Card.Content>
  );
}
function Subscribe({
  session,
  locale,
  copy,
  refresh,
  fail,
  error,
  clearError,
  changeAccount,
}: PanelProps & { changeAccount(): Promise<void> }) {
  const { account, catalog, signal } = session;
  const offers = catalog.offers
    .filter((offer) => account.purchasableOfferIds.includes(offer.id))
    .sort((a, b) => Number(b.interval === 'year') - Number(a.interval === 'year'));
  const [selected, setSelected] = useState<string | null>(() =>
    !error ? (offers.find((offer) => offer.interval === 'year')?.id ?? null) : null,
  );
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const intent = useRef<CreateBillingOrderBody | null>(null);
  const orderRef = useRef<BillingOrderView | null>(null);
  const monthly = catalog.offers.find((offer) => offer.interval === 'month');
  const handleOrder = (order: BillingOrderView) => {
    orderRef.current = order;
    const url = openCheckout(order);
    if (url) {
      window.location.assign(url);
      return;
    }
    if (order.status === 'paid') {
      window.location.replace(paidBillingPath(locale, order.id));
      return;
    }
    setMessage(
      order.status === 'expired' || order.checkoutState === 'expired'
        ? copy.expired
        : order.checkoutState === 'failed'
          ? copy.failed
          : copy.preparing,
    );
  };
  const submit = async () => {
    setBusy(true);
    clearError();
    setMessage(copy.preparing);
    intent.current ??= {
      requestId: crypto.randomUUID(),
      expectedUserId: session.id,
      offerId: selected!,
      acceptance: {
        locale,
        termsVersion: catalog.termsVersion,
        refundPolicyVersion: catalog.refundPolicyVersion,
      },
    };
    try {
      const order = orderRef.current ?? (await billingApi.createOrder(intent.current, signal));
      if (signal.aborted) return;
      handleOrder(order);
      if (order.status === 'pending' && order.checkoutState === 'preparing') {
        await pollBilling(
          (requestSignal) => billingApi.order(order.id, requestSignal),
          (value) => value.checkoutState !== 'preparing',
          handleOrder,
          signal,
        );
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof BillingError && error.action === 'reread_then_retry') {
        await refresh(copy.conflict);
        return;
      }
      setMessage('');
      fail(error);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  if (account.availability !== 'available' || offers.length === 0) {
    const unsupported = account.availability === 'unsupported_realm';
    const resume = account.availability === 'disabled' && account.pendingOrderId;
    return (
      <Card className="billing-plan checkout-notice" variant="transparent">
        <p role="status">
          {unsupported
            ? copy.unsupported
            : resume
              ? copy.pendingOrder
              : account.entitlement.source === 'pro'
                ? copy.alreadyPro
                : copy.unavailable}
        </p>
        {resume ? (
          <Link
            href={`${localizedPath('/billing/return/', locale)}?orderId=${resume}`}
            className="site-ink-action"
          >
            {copy.continue}
            <BillingIcon name="arrow" />
          </Link>
        ) : !unsupported ? (
          <LinkButton href={localizedPath('/billing-subscription/', locale)} variant="outline">
            {copy.billing}
            <BillingIcon name="arrow" />
          </LinkButton>
        ) : null}
      </Card>
    );
  }
  return (
    <div className="checkout-form">
      {error ? (
        <p role="alert" className="billing-note">
          {error}
        </p>
      ) : null}
      <Card variant="transparent" className="billing-statement">
        <PurchasingAccount copy={copy} session={session} changeAccount={changeAccount} />
      </Card>
      <RadioGroup
        aria-label={copy.subscribe}
        value={selected}
        isDisabled={busy || intent.current !== null}
        onChange={(value) => {
          setSelected(value);
          setAccepted(false);
        }}
        className="checkout-options"
      >
        {offers.map((offer) => (
          <OfferChoice key={offer.id} offer={offer} monthly={monthly} locale={locale} copy={copy} />
        ))}
      </RadioGroup>
      {offers.some((offer) => !offer.taxInclusive) ? (
        <p data-billing-tax>{copy.taxNotice}</p>
      ) : null}
      <p className="checkout-renewal">{copy.renewalNotice}</p>
      <div className="checkout-submit">
        <Consent
          copy={copy}
          locale={locale}
          accepted={accepted}
          setAccepted={setAccepted}
          disabled={busy || intent.current !== null}
        />
        <Button
          variant="primary"
          size="lg"
          isDisabled={!selected || !accepted || busy}
          isPending={busy}
          onPress={() => void submit()}
        >
          {({ isPending }) => (
            <PendingLabel isPending={isPending}>
              {orderRef.current ? copy.refresh : copy.continue}
              {!isPending ? <BillingIcon name={orderRef.current ? 'refresh' : 'arrow'} /> : null}
            </PendingLabel>
          )}
        </Button>
      </div>
      {message ? <p role="status">{message}</p> : null}
      {orderRef.current &&
      (orderRef.current.status === 'expired' ||
        orderRef.current.checkoutState === 'expired' ||
        orderRef.current.checkoutState === 'failed') ? (
        <LinkButton href={localizedPath('/subscribe/', locale)} variant="outline">
          {copy.subscribe}
        </LinkButton>
      ) : null}
    </div>
  );
}
function paidBillingPath(locale: SiteLocale, orderId: string): string {
  return `${localizedPath('/billing-subscription/', locale)}#orderId=${encodeURIComponent(orderId)}`;
}
function PaymentReturn({
  session,
  locale,
  copy,
  fail,
  error,
  clearError,
  changeAccount,
}: Omit<PanelProps, 'refresh'> & { changeAccount(): Promise<void> }) {
  const [order, setOrder] = useState<BillingOrderView | null>(null);
  const [busy, setBusy] = useState<'check' | 'resume' | null>(null);
  const [invalid, setInvalid] = useState(false);
  const reconciled = useRef(false);
  const run = async () => {
    const id = localOrderId(location.search);
    if (!id) {
      setInvalid(true);
      return;
    }
    clearError();
    setBusy('check');
    try {
      if (!reconciled.current) {
        reconciled.current = true;
        await billingApi.reconcile(id, session.signal);
      }
      let paid = false;
      await pollBilling(
        (requestSignal) => billingApi.order(id, requestSignal),
        (value) => value.status !== 'pending' || openCheckout(value) !== null,
        (value) => {
          paid = value.status === 'paid';
          setOrder(value);
        },
        session.signal,
      );
      if (session.signal.aborted) return;
      if (paid) window.location.replace(paidBillingPath(locale, id));
      else await billingApi.account(session.signal);
    } catch (error) {
      if (!session.signal.aborted) fail(error);
    } finally {
      if (!session.signal.aborted) setBusy(null);
    }
  };
  const resume = async (previous: BillingOrderView) => {
    clearError();
    setBusy('resume');
    try {
      const latest = await billingApi.order(previous.id, session.signal);
      if (!session.signal.aborted) {
        setOrder(latest);
        if (latest.status === 'paid') {
          window.location.replace(paidBillingPath(locale, latest.id));
          return;
        }
        const url = openCheckout(latest);
        if (url) window.location.assign(url);
      }
    } catch (error) {
      if (!session.signal.aborted) fail(error);
    } finally {
      if (!session.signal.aborted) setBusy(null);
    }
  };
  useEffect(() => {
    void run();
  }, []);
  const unavailable = invalid || error === copy.inaccessible;
  const resumable = !unavailable && order && openCheckout(order) ? order : null;
  const [title, message] = paymentSummary(copy, order, unavailable, error, resumable !== null);
  return (
    <Card variant="transparent" className="billing-statement checkout-result">
      <Card.Header className="billing-plan checkout-summary" role={error ? 'alert' : 'status'}>
        <h2>{title}</h2>
        <p>{message}</p>
      </Card.Header>
      {resumable ? (
        <Card.Content className="billing-section billing-row">
          <BillingIcon name="payment" />
          <div className="billing-identity">
            <h2>
              Pressay Pro · {copy[resumable.offer.interval]} <PlanWaveform plan="pro" />
            </h2>
            <p>
              <BilledTotal offer={resumable.offer} locale={locale} copy={copy} />
            </p>
          </div>
          <div className="billing-actions">
            <Button
              variant="primary"
              isPending={busy === 'resume'}
              isDisabled={busy !== null}
              onPress={() => void resume(resumable)}
            >
              <PendingLabel isPending={busy === 'resume'}>{copy.continue}</PendingLabel>
              <BillingIcon name="arrow" />
            </Button>
          </div>
        </Card.Content>
      ) : null}
      <PurchasingAccount copy={copy} session={session} changeAccount={changeAccount} />
      <Card.Footer className="checkout-footer">
        {!invalid ? (
          <Button
            isPending={busy === 'check'}
            isDisabled={busy !== null}
            variant="ghost"
            onPress={() => void run()}
          >
            {busy === 'check' ? (
              <Spinner aria-hidden size="sm" color="current" />
            ) : (
              <BillingIcon name="refresh" />
            )}
            {copy.refresh}
          </Button>
        ) : null}
        <Link
          className={resumable ? 'billing-alternative' : 'site-ink-action'}
          href={localizedPath('/billing-subscription/', locale)}
        >
          {copy.billing}
          <BillingIcon name="arrow" />
        </Link>
      </Card.Footer>
    </Card>
  );
}

function paymentSummary(
  copy: BillingCopy,
  order: BillingOrderView | null,
  unavailable: boolean,
  error: string,
  resumable: boolean,
): [string, string] {
  if (unavailable) return [copy.orderUnavailable, copy.inaccessible];
  if (error) return [copy.checkFailed, error];
  if (order?.status === 'paid') return [copy.paymentSuccess, copy.paid];
  if (order?.status === 'expired') return [copy.expired, copy.chooseAgain];
  if (order && order.status !== 'pending') return [copy.paymentAdjusted, copy.adjusted];
  if (resumable) return [copy.awaitingPayment, copy.paymentIncomplete];
  return [copy.checkingPayment, copy.pending];
}
