import { Button, Card, Checkbox, Chip, Label, Radio, RadioGroup, Spinner } from '@heroui/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { BillingOrderView, CreateBillingOrderBody } from '@pressay/contracts';
import type { BillingCopy } from '../content/billing';
import {
  billingApi,
  BillingError,
  currentStoreSubscriptions,
  localOrderId,
  money,
  openCheckout,
  pollBilling,
  stripeUrl,
} from '../lib/billing';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import { useBillingSession, type BillingSession } from './billing-session';
import { InlineLink, LinkButton } from './links';
import { PendingLabel } from './waiting';
import { BillingSuccess } from './billing-success';
import { BillingAccountActions } from './billing-account-actions';

export type BillingPageMode = 'subscribe' | 'billing' | 'return';
interface Props {
  locale: SiteLocale;
  copy: BillingCopy;
  mode: BillingPageMode;
  children?: ReactNode;
}
interface PanelProps extends Props {
  session: BillingSession;
  refresh(notice?: string): Promise<void>;
  fail(error: unknown): void;
}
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
    <div className="space-y-2 text-sm">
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
    <div className="mx-auto w-full max-w-[640px] space-y-6" data-billing-page={mode}>
      <h1 className="text-4xl font-semibold tracking-tight">
        {mode === 'subscribe'
          ? copy.subscribe
          : mode === 'return'
            ? copy.returnTitle
            : copy.billing}
      </h1>
      {state.error ? (
        <div role="alert" className="space-y-3">
          <p>{state.error}</p>
          <Button variant="secondary" onPress={() => void state.refresh()}>
            {copy.refresh}
          </Button>
        </div>
      ) : null}
      {!state.session && !state.error ? (
        <p role="status" className="flex items-center gap-2 text-foreground">
          <Spinner size="sm" />
          {copy.loading}
        </p>
      ) : null}
      {state.session ? (
        <div key={state.session.id} className="space-y-6">
          {mode !== 'subscribe' ? (
            <Card data-billing-account>
              <Card.Content className="flex flex-col gap-2 p-4">
                <span className="text-xs text-foreground">{copy.account}</span>
                <strong data-user-content className="break-all font-medium">
                  {state.session.email}
                </strong>
                {mode === 'billing' ? (
                  <>
                    <BillingAccountActions
                      session={state.session}
                      locale={locale}
                      copy={copy}
                      fail={state.fail}
                    />
                    <p className="text-base leading-[1.7] text-foreground">
                      {copy.deletion.split('{refund}').map((part, index) => (
                        <span key={index}>
                          {index > 0 ? (
                            <InlineLink href={localizedPath('/refund/', locale)}>
                              {copy.refundVerb}
                            </InlineLink>
                          ) : null}
                          {part}
                        </span>
                      ))}
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-foreground">{copy.accountHelp}</p>
                    <Button
                      className="self-start"
                      variant="tertiary"
                      size="sm"
                      onPress={() => void state.changeAccount()}
                    >
                      {copy.changeAccount}
                    </Button>
                  </>
                )}
              </Card.Content>
            </Card>
          ) : null}
          {mode === 'subscribe' ? (
            <Subscribe
              defaultAnnual={!state.error}
              locale={locale}
              copy={copy}
              mode={mode}
              session={state.session}
              refresh={state.refresh}
              fail={state.fail}
            />
          ) : mode === 'return' ? (
            <PaymentReturn
              locale={locale}
              copy={copy}
              mode={mode}
              session={state.session}
              refresh={state.refresh}
              fail={state.fail}
            />
          ) : (
            <Manage
              locale={locale}
              copy={copy}
              mode={mode}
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
function Subscribe({
  session,
  locale,
  copy,
  refresh,
  fail,
  defaultAnnual,
}: PanelProps & { defaultAnnual: boolean }) {
  const { account, catalog, signal } = session;
  const offers = catalog.offers
    .filter((offer) => account.purchasableOfferIds.includes(offer.id))
    .sort((a, b) => Number(b.interval === 'year') - Number(a.interval === 'year'));
  const [selected, setSelected] = useState<string | null>(() =>
    defaultAnnual ? (offers.find((offer) => offer.interval === 'year')?.id ?? null) : null,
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
    setMessage(copy.preparing);
    intent.current ??= {
      requestId: crypto.randomUUID(),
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
      setMessage(copy.failed);
      fail(error);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  if (account.availability === 'unsupported_realm') return <p role="status">{copy.unsupported}</p>;
  if (account.availability === 'disabled' && account.pendingOrderId)
    return (
      <LinkButton
        href={`${localizedPath('/billing/return/', locale)}?orderId=${account.pendingOrderId}`}
        variant="primary"
      >
        {copy.continue}
      </LinkButton>
    );
  if (account.availability === 'disabled') return <p role="status">{copy.unavailable}</p>;
  if (offers.length === 0)
    return (
      <LinkButton href={localizedPath('/billing-subscription/', locale)} variant="primary">
        {copy.billing}
      </LinkButton>
    );
  return (
    <div className="space-y-6">
      <RadioGroup
        aria-label={copy.subscribe}
        value={selected}
        isDisabled={busy || intent.current !== null}
        onChange={(value) => {
          setSelected(value);
          setAccepted(false);
        }}
        className="gap-0 overflow-hidden rounded-2xl bg-surface"
      >
        {offers.map((offer) => (
          <Radio
            key={offer.id}
            value={offer.id}
            className="mt-0 w-full border-b border-separator last:border-b-0"
          >
            <Radio.Content className="w-full p-5 data-[selected=true]:bg-accent-soft">
              <Radio.Control>
                <Radio.Indicator />
              </Radio.Control>
              <Label className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <span className="flex flex-wrap items-center gap-2 text-base font-medium">
                  {offer.interval === 'year' ? copy.year : copy.month}
                  {offer.interval === 'year' && monthly ? (
                    <Chip size="sm" variant="soft" color="accent">
                      {copy.saving.replace(
                        '{percent}',
                        String(
                          Math.round(
                            (1 -
                              offer.amountMinor /
                                (offer.intervalCount * 12) /
                                (monthly.amountMinor / monthly.intervalCount)) *
                              100,
                          ),
                        ),
                      )}
                    </Chip>
                  ) : null}
                </span>
                <span className="sm:text-right">
                  <span
                    data-subscribe-monthly
                    className="block whitespace-nowrap text-2xl font-semibold"
                  >
                    {money(
                      offer,
                      locale,
                      offer.intervalCount * (offer.interval === 'year' ? 12 : 1),
                    )}{' '}
                    {offer.currency}{' '}
                    <span className="text-sm font-normal text-foreground">{copy.perMonth}</span>
                  </span>
                  <span
                    data-subscribe-total
                    className="mt-1 block text-sm font-normal text-foreground"
                  >
                    {copy.billedTotal.replace(
                      '{price}',
                      `${money(offer, locale)} ${offer.currency}`,
                    )}
                    {!offer.taxInclusive ? copy.plusTax : null}
                  </span>
                </span>
              </Label>
            </Radio.Content>
          </Radio>
        ))}
      </RadioGroup>
      {offers.some((offer) => !offer.taxInclusive) ? (
        <p data-billing-tax className="text-sm text-foreground">
          {copy.taxNotice}
        </p>
      ) : null}
      <Consent
        copy={copy}
        locale={locale}
        accepted={accepted}
        setAccepted={setAccepted}
        disabled={busy || intent.current !== null}
      />
      <Button
        variant="primary"
        fullWidth
        isDisabled={!selected || !accepted || busy}
        isPending={busy}
        onPress={() => void submit()}
      >
        {({ isPending }) => (
          <PendingLabel isPending={isPending}>
            {orderRef.current ? copy.refresh : copy.continue}
          </PendingLabel>
        )}
      </Button>
      {message ? <p role="status">{message}</p> : null}
      {orderRef.current &&
      (orderRef.current.status === 'expired' ||
        orderRef.current.checkoutState === 'expired' ||
        orderRef.current.checkoutState === 'failed') ? (
        <LinkButton href={localizedPath('/subscribe/', locale)} variant="secondary">
          {copy.subscribe}
        </LinkButton>
      ) : null}
    </div>
  );
}
function paidBillingPath(locale: SiteLocale, orderId: string): string {
  return `${localizedPath('/billing-subscription/', locale)}#orderId=${encodeURIComponent(orderId)}`;
}
function PaymentReturn({ session, locale, copy, fail }: PanelProps) {
  const [order, setOrder] = useState<BillingOrderView | null>(null);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const reconciled = useRef(false);
  const run = async () => {
    const id = localOrderId(location.search);
    if (!id) {
      setInvalid(true);
      return;
    }
    setBusy(true);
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
      if (!session.signal.aborted) setBusy(false);
    }
  };
  const resume = async (previous: BillingOrderView) => {
    setBusy(true);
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
      if (!session.signal.aborted) setBusy(false);
    }
  };
  useEffect(() => {
    void run();
  }, []);
  const resumable = order ? openCheckout(order) !== null : false;
  const message = invalid
    ? copy.inaccessible
    : order?.status === 'paid'
      ? copy.paid
      : order?.status === 'expired'
        ? copy.expired
        : order && order.status !== 'pending'
          ? copy.adjusted
          : resumable
            ? copy.paymentIncomplete
            : copy.pending;
  return (
    <div className="space-y-5">
      <p role="status">{message}</p>
      {resumable ? (
        <Button
          variant="primary"
          isPending={busy}
          isDisabled={busy}
          onPress={() => void resume(order!)}
        >
          {copy.continue}
        </Button>
      ) : null}
      {!invalid ? (
        <Button isPending={busy} isDisabled={busy} variant="secondary" onPress={() => void run()}>
          {copy.refresh}
        </Button>
      ) : null}
      <LinkButton
        className="ml-2"
        variant={resumable ? 'secondary' : 'primary'}
        href={localizedPath('/billing-subscription/', locale)}
      >
        {copy.billing}
      </LinkButton>
    </div>
  );
}
function Manage({ session, locale, copy, refresh, fail }: PanelProps) {
  const { account, signal } = session;
  const [busy, setBusy] = useState(false);
  const portal = async () => {
    setBusy(true);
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
      if (!signal.aborted) setBusy(false);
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
    : '—';
  const stores = new Set(
    currentStoreSubscriptions(account).map((sub) =>
      sub.provider === 'apple' ? 'Apple App Store' : 'Google Play',
    ),
  );
  const storeOnly =
    stores.size > 0 && (!account.subscription || account.subscription.state === 'ended');
  const canOpenPortal = !storeOnly && account.actions.includes('open_portal');
  return (
    <div className="space-y-6">
      {account.availability === 'unsupported_realm' ? <p>{copy.unsupported}</p> : null}
      {account.hasPurchaseConflict ? <p role="status">{copy.purchaseConflict}</p> : null}
      <Card data-billing-payment>
        <Card.Content className="space-y-3 p-4">
          <h2 className="text-xl font-semibold tracking-tight">{copy.payment}</h2>
          {canOpenPortal ? (
            <Button
              variant="secondary"
              size="sm"
              isDisabled={busy}
              isPending={busy}
              onPress={() => void portal()}
            >
              {copy.receipt}
            </Button>
          ) : null}
          <p className="text-sm">
            {copy.paidThrough}: <time dateTime={paidThrough ?? undefined}>{date}</time>
          </p>
        </Card.Content>
      </Card>
      <Card data-billing-subscription>
        <Card.Content className="space-y-3 p-4">
          <h2 className="text-xl font-semibold tracking-tight">{copy.subscription}</h2>
          {account.subscription && canOpenPortal ? (
            <Button
              variant="secondary"
              size="sm"
              isDisabled={busy}
              isPending={busy}
              onPress={() => void portal()}
            >
              {copy.subscription}
            </Button>
          ) : (
            <p>{copy.noSubscription}</p>
          )}
          {Array.from(stores, (store) => (
            <p key={store}>{copy.storeSubscription.replace('{store}', store)}</p>
          ))}
          {!storeOnly && account.pendingOrderId ? (
            <LinkButton
              href={`${localizedPath('/billing/return/', locale)}?orderId=${account.pendingOrderId}`}
              variant="primary"
            >
              {copy.continue}
            </LinkButton>
          ) : null}
          {!storeOnly && account.purchasableOfferIds.length > 0 ? (
            <LinkButton href={localizedPath('/subscribe/', locale)} variant="primary">
              {copy.subscribe}
            </LinkButton>
          ) : null}
        </Card.Content>
      </Card>
    </div>
  );
}
