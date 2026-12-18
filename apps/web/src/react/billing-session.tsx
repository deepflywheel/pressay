import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DELETE_WEBSITE_SESSION_ENDPOINT,
  externalApiPath,
  type GetBillingAccountResponse,
  type GetBillingOffersResponse,
} from '@pressay/contracts';
import { billingApi, BillingError } from '../lib/billing';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import type { BillingCopy } from '../content/billing';

export interface BillingSession {
  id: string;
  email: string;
  account: GetBillingAccountResponse;
  catalog: GetBillingOffersResponse;
  signal: AbortSignal;
}
/** Each round of identity exclusive AbortController; after changing numbers, exiting, or losing focus, the old account's views and in-process tasks are cleared. */
export function useBillingSession(locale: SiteLocale, copy: BillingCopy) {
  const [session, setSession] = useState<BillingSession | null>(null);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const login = useCallback(() => {
    window.location.replace(
      `${localizedPath('/login/', locale)}?next=${encodeURIComponent(location.pathname + location.search)}`,
    );
  }, [locale]);
  const fail = useCallback(
    (failure: unknown) => {
      if (failure instanceof BillingError && failure.action === 'reauth') {
        setSession(null);
        controller.current?.abort();
        login();
        return;
      }
      setError(
        failure instanceof BillingError && failure.status === 404 ? copy.inaccessible : copy.failed,
      );
    },
    [copy, login],
  );
  const refresh = useCallback(
    async (notice?: string, preserveConfirmation = false) => {
      controller.current?.abort();
      const next = new AbortController();
      controller.current = next;
      setSession((previous) => (preserveConfirmation && previous ? { ...previous } : null));
      setError(notice ?? '');
      try {
        const identity = await billingApi.session(next.signal);
        const [account, catalog] = await Promise.all([
          billingApi.account(next.signal),
          billingApi.offers(next.signal),
        ]);
        if (!next.signal.aborted)
          setSession({
            id: identity.user.id,
            email: identity.user.email,
            account,
            catalog,
            signal: next.signal,
          });
      } catch (failure) {
        if (!next.signal.aborted) fail(failure);
      }
    },
    [fail],
  );
  useEffect(() => {
    void refresh();
    const changed = () => {
      void refresh();
    };
    // Recheck identity when switching back from email; retain confirmation steps for the same account, cancel old requests immediately, and reset with the new key on a different device.
    const focused = () => {
      void refresh(undefined, document.querySelector('[data-account-dialog]') !== null);
    };
    const channel =
      typeof BroadcastChannel === 'function' ? new BroadcastChannel('pressay.website-auth') : null;
    channel?.addEventListener('message', changed);
    window.addEventListener('pressay:auth-changed', changed);
    window.addEventListener('focus', focused);
    return () => {
      controller.current?.abort();
      channel?.close();
      window.removeEventListener('pressay:auth-changed', changed);
      window.removeEventListener('focus', focused);
    };
  }, [refresh]);
  const changeAccount = async () => {
    controller.current?.abort();
    setSession(null);
    setError('');
    try {
      const response = await fetch(externalApiPath(DELETE_WEBSITE_SESSION_ENDPOINT.path), {
        method: DELETE_WEBSITE_SESSION_ENDPOINT.method,
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok && response.status !== 401) throw new Error('sign out failed');
      window.dispatchEvent(new Event('pressay:auth-changed'));
      login();
    } catch {
      setError(copy.failed);
    }
  };
  return { session, error, fail, refresh, changeAccount, clearError: () => setError('') };
}
