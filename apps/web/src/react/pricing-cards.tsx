import { EnterpriseContact } from './enterprise-contact';
import { Button, Card, Link, Popover, Skeleton, popoverVariants } from '@heroui/react';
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
  type PricingPlan,
} from '../content/pricing';
import { REALTIME_QUOTA_EXPLANATION, REALTIME_QUOTA_SUMMARY } from '../content/free-allowance';
import { BILLING_COPY } from '../content/billing';
import { pick } from '../content/locale-copy';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import { LinkButton } from './links';

const ALLOWANCE_HOVER_CLOSE_DELAY_MS = 150;
// When manually controlling hover and click-to-open, using Content independently requires explicit application of HeroUI's slot styles.
const allowancePopoverStyles = popoverVariants();

// One, two and three pulses, all sharing the same baseline and stroke weight.
const WAVEFORMS = {
  free: [1, 1, 2, 2, 3, 5, 10, 18, 26, 18, 10, 6, 4, 2, 1, 1, 1],
  pro: [1, 2, 4, 9, 17, 24, 17, 9, 6, 12, 22, 32, 23, 13, 6, 2, 1],
  enterprise: [1, 4, 12, 20, 12, 5, 9, 20, 30, 20, 9, 5, 12, 20, 12, 4, 1],
} satisfies Record<PricingPlan['id'], number[]>;

function PlanWaveform({ plan }: { plan: PricingPlan['id'] }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 68 36"
      width="68"
      height="36"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      {WAVEFORMS[plan].map((height, i) => (
        <path key={i} d={`M${i * 4 + 2} ${18 - height / 2}v${height}`} />
      ))}
    </svg>
  );
}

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
    <div
      className="plan-grid"
      role="group"
      aria-labelledby="pricing-heading"
      aria-describedby="pricing-audio"
    >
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
        const disabled = !plans || !plans.plans.some((value) => value.id === plan.id);
        return (
          <Card
            key={plan.id}
            data-plan={plan.id}
            className={`plan border shadow-none ${plan.id === 'pro' ? 'border-foreground' : 'border-border'}`}
          >
            <div data-plan-summary>
              <h2>
                {plan.name}
                <PlanWaveform plan={plan.id} />
              </h2>
              <p className="plan-audience">{pick(locale, plan.audience)}</p>
              <div data-plan-price>
                {plan.id === 'free' ? (
                  <>
                    <p className="plan-rate">
                      <span>$0</span>
                      <span>USD</span>
                    </p>
                    <p className="plan-detail">{pick(locale, REALTIME_QUOTA_SUMMARY)}</p>
                  </>
                ) : plan.id === 'pro' ? (
                  <ProPrice locale={locale} catalog={catalog} failed={priceFailed} />
                ) : (
                  <>
                    <p className="plan-custom">{pick(locale, PRICING_PRICE.enterprise)}</p>
                    <p className="plan-detail">{pick(locale, PRICING_PRICE.enterpriseDetail)}</p>
                  </>
                )}
              </div>
            </div>
            <div data-plan-action>
              {plan.id === 'enterprise' ? (
                <EnterpriseContact locale={locale} />
              ) : plan.id === 'pro' ? (
                <Link
                  data-plan-cta={plan.id}
                  href={target}
                  isDisabled={disabled}
                  className="site-ink-action"
                >
                  {managed ? pick(locale, BILLING_COPY.billing) : pick(locale, plan.cta)}
                  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none">
                    <path
                      d="M3 10h14m-6-6 6 6-6 6"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </Link>
              ) : (
                <LinkButton
                  data-plan-cta={plan.id}
                  href={target}
                  isDisabled={disabled}
                  variant="outline"
                  size="lg"
                  fullWidth
                >
                  {current ? pick(locale, plan.ctaCurrent!) : pick(locale, plan.cta)}
                </LinkButton>
              )}
            </div>
            <div data-plan-features>
              {plan.id !== 'free' ? (
                <p>
                  {pick(
                    locale,
                    plan.id === 'pro' ? PRO_FEATURES_HEADING : ENTERPRISE_FEATURES_HEADING,
                  )}
                </p>
              ) : null}
              <ul>
                {(plan.id === 'free'
                  ? FREE_FEATURES
                  : plan.id === 'pro'
                    ? PRO_FEATURES
                    : ENTERPRISE_FEATURES
                ).map((feature) => (
                  <li
                    key={feature.id}
                    data-feature={feature.id}
                    className="flex items-start gap-2.5"
                  >
                    <svg
                      data-plan-check
                      viewBox="0 0 20 20"
                      width="20"
                      height="20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="mt-0.5 shrink-0 text-foreground"
                      aria-hidden="true"
                    >
                      <path d="m4 10 4 4 8-9" />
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
        <svg
          aria-hidden="true"
          width="17"
          height="17"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        >
          <circle cx="10" cy="10" r="8" />
          <path d="M10 9.5v4M10 6.5v.2" />
        </svg>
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
      <p className="plan-rate">
        <span data-price-primary>{money(yearly, locale, 12 * yearly.intervalCount)}</span>
      </p>
      <p className="plan-detail">
        {yearly.currency} <span data-price-yearly>{pick(locale, PRICING_PRICE.yearly)}</span>
      </p>
      <p data-price-monthly className="plan-detail">
        <strong className="font-semibold text-foreground">{money(monthly, locale)}</strong>{' '}
        {pick(locale, PRICING_PRICE.monthly)}
      </p>
    </>
  );
}
