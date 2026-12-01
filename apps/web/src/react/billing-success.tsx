import { Modal } from '@heroui/react';
import { useEffect, useState, type ReactNode } from 'react';
import type { BillingOrderView } from '@pressay/contracts';
import type { BillingCopy } from '../content/billing';
import { billingApi } from '../lib/billing';
import { desktopSchemeForHost } from '../lib/desktop-app-link';
import type { BillingSession } from './billing-session';
import { LinkButton } from './links';

/** The jump markers only locate orders; successful status, cycle, and identity are still obtained from the server response of the current session. */
export function BillingSuccess({
  session,
  orderId,
  copy,
  onClose,
  fail,
  children,
}: {
  session: BillingSession;
  orderId: string;
  copy: BillingCopy;
  onClose(): void;
  fail(error: unknown): void;
  children?: ReactNode;
}) {
  const [order, setOrder] = useState<BillingOrderView | null>(null);
  useEffect(() => {
    let mounted = true;
    void billingApi
      .order(orderId, session.signal)
      .then((value) => {
        if (
          mounted &&
          !session.signal.aborted &&
          value.status === 'paid' &&
          session.account.entitlement.source === 'pro'
        )
          setOrder(value);
      })
      .catch((error) => {
        if (mounted && !session.signal.aborted) fail(error);
      });
    return () => {
      mounted = false;
    };
  }, [orderId, session, fail]);
  const android = /Android/iu.test(navigator.userAgent);
  const scheme = android ? null : desktopSchemeForHost(location.hostname);
  if (!order) return null;
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable
    >
      <Modal.Container placement="center" size="lg">
        <Modal.Dialog data-payment-success className="p-6 sm:p-8">
          <Modal.CloseTrigger aria-label={copy.close} />
          <Modal.Header className="items-center gap-5 text-center">
            <div className="flex justify-center">{children}</div>
            <Modal.Heading className="text-3xl font-semibold tracking-tight sm:text-4xl">
              {copy.paymentSuccess}
            </Modal.Heading>
          </Modal.Header>
          <Modal.Body className="text-center">
            <p className="text-lg text-foreground">
              {order.offer.interval === 'year' ? copy.upgradedYearly : copy.upgradedMonthly}
            </p>
            {android ? <p className="mt-5 text-muted">{copy.returnMobile}</p> : null}
            {scheme ? (
              <LinkButton href={`${scheme}://home`} variant="primary" className="mt-7">
                {copy.openDesktop}
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M7 17 17 7M7 7h10v10" />
                </svg>
              </LinkButton>
            ) : null}
          </Modal.Body>
          <Modal.Footer className="mt-5 justify-end">
            <p data-user-content className="min-w-0 break-all text-right text-sm text-foreground">
              {session.email}
            </p>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
