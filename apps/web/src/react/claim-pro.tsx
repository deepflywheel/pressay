import { Link } from '@heroui/react';
import { useEffect, useState } from 'react';
import { billingApi } from '../lib/billing';
import { ACCOUNT_BODY, ACCOUNT_TITLE, AccountCard } from './account-card';
import { PlanWaveform } from './plan-waveform';

interface Props {
  copy: { closed: string; closedBody: string; allowance: string; back: string; download: string };
  loginHref: string;
  downloadHref: string;
  pricingHref: string;
}
/** Retain the historical URL, only check the session and indicate that the beta testing has ended. Do not claim, vote, or create a Checkout. */
export default function ClaimPro({ copy, loginHref, downloadHref, pricingHref }: Props) {
  const [email, setEmail] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void billingApi
      .session(controller.signal)
      .then((session) => {
        if (!controller.signal.aborted) setEmail(session.user.email);
      })
      .catch(() => {
        if (!controller.signal.aborted) window.location.replace(loginHref);
      });
    return () => controller.abort();
  }, [loginHref]);
  return (
    <AccountCard data-claim-pro>
      <PlanWaveform plan="pro" />
      <h1 className={ACCOUNT_TITLE} data-claim-title>
        {copy.closed}
      </h1>
      <p className={ACCOUNT_BODY} data-claim-message>
        {copy.closedBody}
        <span>{copy.allowance}</span>
      </p>
      <p data-user-content className="account-identity" dir="auto">
        {email}
      </p>
      <Link className="site-ink-action mt-7 w-full" href={pricingHref}>
        {copy.back}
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
      <Link className="mt-2 min-h-12 w-full justify-center font-medium" href={downloadHref}>
        {copy.download}
      </Link>
    </AccountCard>
  );
}
