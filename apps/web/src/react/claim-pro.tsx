import { useEffect, useState, type ReactNode } from 'react';
import { billingApi } from '../lib/billing';
import { ACCOUNT_BODY, ACCOUNT_TITLE, AccountCard } from './account-card';
import { LinkButton } from './links';

interface Props {
  copy: { closed: string; closedBody: string; back: string; download: string };
  loginHref: string;
  downloadHref: string;
  pricingHref: string;
  children?: ReactNode;
}
/** Retain the historical URL, only check the session and indicate that the beta testing has ended. Do not claim, vote, or create a Checkout. */
export default function ClaimPro({ copy, loginHref, downloadHref, pricingHref, children }: Props) {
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
      <div className="flex justify-center">{children}</div>
      <h1 className={ACCOUNT_TITLE} data-claim-title>
        {copy.closed}
      </h1>
      <p data-user-content className="mt-3 break-all text-sm text-foreground">
        {email}
      </p>
      <p className={ACCOUNT_BODY} data-claim-message>
        {copy.closedBody}
      </p>
      <LinkButton className="mt-6" href={pricingHref} variant="primary" size="lg" fullWidth>
        {copy.back}
      </LinkButton>
      <LinkButton className="mt-3" href={downloadHref} variant="outline" size="lg" fullWidth>
        {copy.download}
      </LinkButton>
    </AccountCard>
  );
}
