import { EnterpriseContact } from './enterprise-contact';
import { Button, Card, Chip, Popover, Skeleton, popoverVariants } from '@heroui/react';
import { useEffect, useRef, useState } from 'react';
import type {
  GetBillingAccountResponse,
  GetBillingOffersResponse,
  GetBillingPlansResponse,
  GetWebsiteSessionResponse,
} from '@pressay/contracts';
import { billingApi, currentStoreSubscriptions, money } from '../lib/billing';
import {
  PRICING_PLANS,
  PRICING_PRICE,
  FREE_FEATURES,
  PRO_FEATURES,
  PRO_FEATURES_HEADING,
  ENTERPRISE_FEATURES,
  ENTERPRISE_FEATURES_HEADING,
  REALTIME_QUOTA_INFO,
} from '../content/pricing';
import { REALTIME_QUOTA_EXPLANATION } from '../content/free-allowance';
import { BILLING_COPY } from '../content/billing';
import { pick } from '../content/locale-copy';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import { LinkButton } from './links';

const ALLOWANCE_HOVER_CLOSE_DELAY_MS = 150;
// When manually controlling hover and click-to-open, using Content independently requires explicit application of HeroUI's slot styles.
const allowancePopoverStyles = popoverVariants();

export default function PricingCards({ locale }: { locale: SiteLocale }) {
  const [plans, setPlans] = useState<GetBillingPlansResponse | null>(null);
  const [session, setSession] = useState<GetWebsiteSessionResponse | null>(null);
  const [account, setAccount] = useState<GetBillingAccountResponse | null>(null);
  const [catalog, setCatalog] = useState<GetBillingOffersResponse | null>(null);
  const [priceFailed, setPriceFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void billingApi
      .plans(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setPlans(value);
      })
      .catch(() => undefined);
    void billingApi
      .offers(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setCatalog(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setPriceFailed(true);
      });
    void billingApi
      .session(controller.signal)
      .then(async (value) => {
        if (controller.signal.aborted) return;
        setSession(value);
        const billing = await billingApi.account(controller.signal);
        if (!controller.signal.aborted) setAccount(billing);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  const managed =
    account != null &&
    ((account.subscription != null && account.subscription.state !== 'ended') ||
      currentStoreSubscriptions(account).length > 0);
  const loginHref = `${localizedPath('/login/', locale)}?next=${encodeURIComponent(localizedPath('/download/', locale))}`;
  return (
    <div className="mx-auto grid max-w-[1280px] gap-6 lg:grid-cols-3 lg:grid-rows-[auto_auto_auto]">
      {PRICING_PLANS.map((plan) => {
        const current = plan.id === 'free' && session?.entitlement.source === 'free';
        const target =
          plan.id === 'free'
            ? session
              ? localizedPath('/download/', locale)
              : loginHref
            : plan.id === 'pro'
              ? localizedPath(managed ? '/billing-subscription/' : '/subscribe/', locale)
              : undefined;
        return (
          <Card
            key={plan.id}
            data-plan={plan.id}
            className={`gap-0 border shadow-none p-6 md:p-8 lg:row-span-3 lg:grid lg:grid-rows-subgrid lg:gap-y-0 ${plan.id === 'pro' ? 'border-accent bg-[color-mix(in_srgb,var(--accent)_5%,var(--surface))]' : 'border-border'}`}
          >
            <div className="lg:row-span-2 lg:grid lg:grid-rows-subgrid lg:gap-y-0">
              <div data-plan-summary>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-3xl font-semibold tracking-tight">{plan.name}</h2>
                  {plan.badge ? (
                    <Chip color="accent" variant="soft" size="sm">
                      {pick(locale, plan.badge)}
                    </Chip>
                  ) : null}
                </div>
                <p className="mt-2 text-base text-muted">{pick(locale, plan.audience)}</p>
                <div data-plan-price className="mt-6 lg:min-h-28">
                  {plan.id === 'free' ? (
                    <>
                      <span className="text-5xl leading-tight font-semibold">$0</span>
                      <span className="ml-1 text-2xl font-semibold">USD</span>
                    </>
                  ) : plan.id === 'pro' ? (
                    <ProPrice locale={locale} catalog={catalog} failed={priceFailed} />
                  ) : (
                    <>
                      <p className="flex min-h-10 items-center text-2xl font-semibold tracking-tight">
                        {pick(locale, PRICING_PRICE.enterprise)}
                      </p>
                      <p className="mt-1 text-sm text-muted">
                        {pick(locale, PRICING_PRICE.enterpriseDetail)}
                      </p>
                    </>
                  )}
                </div>
              </div>
              <div data-plan-action className="flex flex-col">
                {plan.id === 'enterprise' ? (
                  <EnterpriseContact locale={locale} />
                ) : (
                  <LinkButton
                    data-plan-cta={plan.id}
                    href={target}
                    isDisabled={!plans || !plans.plans.some((value) => value.id === plan.id)}
                    variant={plan.id === 'pro' ? 'primary' : 'outline'}
                    size="lg"
                    fullWidth
                    className="mt-6 min-h-12 text-base font-semibold"
                  >
                    {current
                      ? pick(locale, plan.ctaCurrent!)
                      : plan.id === 'pro' && managed
                        ? pick(locale, BILLING_COPY.billing)
                        : pick(locale, plan.cta)}
                  </LinkButton>
                )}
              </div>
            </div>
            <div data-plan-features className="pt-6">
              {plan.id !== 'free' ? (
                <p className="text-sm leading-7 font-medium">
                  {pick(
                    locale,
                    plan.id === 'pro' ? PRO_FEATURES_HEADING : ENTERPRISE_FEATURES_HEADING,
                  )}
                </p>
              ) : null}
              <ul className="text-base">
                {(plan.id === 'free'
                  ? FREE_FEATURES
                  : plan.id === 'pro'
                    ? PRO_FEATURES
                    : ENTERPRISE_FEATURES
                ).map((feature) => (
                  <li
                    key={feature.id}
                    data-feature={feature.id}
                    className="flex items-start gap-3 py-2 leading-6"
                  >
                    <svg
                      data-plan-check
                      viewBox="0 0 20 20"
                      width="20"
                      height="20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className={`mt-0.5 shrink-0 ${plan.id === 'pro' ? 'text-accent' : 'text-muted'}`}
                      aria-hidden="true"
                    >
                      <circle cx="10" cy="10" r="8" />
                      <path d="m6 10 2.5 2.5 5.5-6" />
                    </svg>
                    {plan.id === 'free' && feature.id === 'unlimited-words' ? (
                      <span className="inline-flex items-center gap-1">
                        {pick(locale, feature.label)}
                        <RealtimeAllowance locale={locale} />
                      </span>
                    ) : (
                      pick(locale, feature.label)
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

function RealtimeAllowance({ locale }: { locale: SiteLocale }) {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const timer = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = pick(locale, REALTIME_QUOTA_INFO);
  const explanation = pick(locale, REALTIME_QUOTA_EXPLANATION);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const changeOpen = (next: boolean) => {
    if (!next) pinned.current = false;
    setOpen(next);
  };
  const hoverOpen = () => {
    window.clearTimeout(timer.current);
    setOpen(true);
  };
  const hoverClose = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!pinned.current) setOpen(false);
    }, ALLOWANCE_HOVER_CLOSE_DELAY_MS);
  };
  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        isIconOnly
        className="size-6 min-w-6 rounded-full p-0 text-base leading-none"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onHoverStart={hoverOpen}
        onHoverEnd={hoverClose}
        onPress={() => {
          window.clearTimeout(timer.current);
          pinned.current = !pinned.current;
          setOpen(pinned.current);
        }}
      >
        <span aria-hidden="true">ⓘ</span>
      </Button>
      <Popover.Content
        triggerRef={trigger}
        isOpen={open}
        onOpenChange={changeOpen}
        isNonModal
        placement="bottom start"
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') hoverOpen();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse') hoverClose();
        }}
        className={allowancePopoverStyles.base({
          className: 'max-w-[min(18rem,calc(100vw-1.5rem))] animate-none',
        })}
      >
        <Popover.Dialog aria-label={label} className={allowancePopoverStyles.dialog()}>
          {explanation}
        </Popover.Dialog>
      </Popover.Content>
    </>
  );
}

function ProPrice({
  locale,
  catalog,
  failed,
}: {
  locale: SiteLocale;
  catalog: GetBillingOffersResponse | null;
  failed: boolean;
}) {
  const yearly = catalog?.offers.find((offer) => offer.interval === 'year');
  const monthly = catalog?.offers.find((offer) => offer.interval === 'month');
  if (failed || (catalog && (!yearly || !monthly)))
    return (
      <p role="status" className="text-sm text-foreground">
        {pick(locale, PRICING_PRICE.unavailable)}
      </p>
    );
  if (!yearly || !monthly)
    return (
      <div role="status">
        <span className="sr-only">{pick(locale, BILLING_COPY.loading)}</span>
        <Skeleton aria-hidden="true" className="h-10 w-28 rounded-lg" />
      </div>
    );
  return (
    <>
      <p className="whitespace-nowrap">
        <span data-price-primary className="text-5xl leading-tight font-semibold">
          {money(yearly, locale, 12 * yearly.intervalCount)}
        </span>
        <span className="ml-1 text-2xl font-semibold">{yearly.currency}</span>
      </p>
      <p data-price-yearly className="mt-2 text-base text-muted">
        {pick(locale, PRICING_PRICE.yearly)}
      </p>
      <p data-price-monthly className="mt-2 text-base text-muted">
        <strong className="font-semibold text-foreground">{money(monthly, locale)}</strong>{' '}
        {pick(locale, PRICING_PRICE.monthly)}
      </p>
    </>
  );
}
