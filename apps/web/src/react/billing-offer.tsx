import { Chip, Label, Radio } from '@heroui/react';
import type { BillingOffer } from '@pressay/contracts';
import type { BillingCopy } from '../content/billing';
import { money } from '../lib/billing';
import type { SiteLocale } from '../lib/site-locale';

interface OfferProps {
  offer: BillingOffer;
  copy: BillingCopy;
  locale: SiteLocale;
}

export function BilledTotal({ offer, copy, locale }: OfferProps) {
  const [label, suffix] = copy.billedTotal.split('{price}');
  return (
    <span data-subscribe-total>
      {label}
      <span className="whitespace-nowrap">
        {money(offer, locale)} {offer.currency}
      </span>
      {suffix}
      {!offer.taxInclusive ? copy.plusTax : null}
    </span>
  );
}

export function OfferChoice({
  offer,
  monthly,
  locale,
  copy,
}: OfferProps & { monthly: BillingOffer | undefined }) {
  const months = offer.intervalCount * (offer.interval === 'year' ? 12 : 1);
  const saving =
    offer.interval === 'year' && monthly
      ? Math.round(
          (1 - offer.amountMinor / months / (monthly.amountMinor / monthly.intervalCount)) * 100,
        )
      : 0;
  return (
    <Radio value={offer.id}>
      <Radio.Content className="checkout-option">
        <Radio.Control>
          <Radio.Indicator />
        </Radio.Control>
        <Label className="checkout-quote">
          <span className="checkout-interval">
            {copy[offer.interval]}
            {saving > 0 ? (
              <Chip size="sm" variant="soft">
                {copy.saving.replace('{percent}', String(saving))}
              </Chip>
            ) : null}
          </span>
          <span data-subscribe-monthly>
            <strong>{money(offer, locale, months)}</strong>{' '}
            <span>
              {offer.currency} {copy.perMonth}
            </span>
          </span>
          <BilledTotal offer={offer} locale={locale} copy={copy} />
        </Label>
      </Radio.Content>
    </Radio>
  );
}
