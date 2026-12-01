import { useEffect, type RefObject } from 'react';
import { AppState } from 'react-native';
import type { createOwnerEpoch } from '@pressay/local-storage';

import { storePurchases } from './store-purchases-runtime';

export function usePurchaseReconciliation({
  accessToken,
  adjudicateSessionError,
  offlineQaFixture,
  ownerEpoch,
  ready,
  refreshStats,
}: {
  accessToken: string | undefined;
  adjudicateSessionError(error: unknown): boolean;
  offlineQaFixture: RefObject<boolean>;
  ownerEpoch: RefObject<ReturnType<typeof createOwnerEpoch>>;
  ready: boolean;
  refreshStats(): Promise<unknown>;
}) {
  useEffect(() => {
    if (!ready || accessToken === undefined || offlineQaFixture.current) return;
    const guard = ownerEpoch.current.guard();
    const refresh = () => {
      void storePurchases.refresh().then(() => {
        if (guard.valid()) {
          adjudicateSessionError(storePurchases.getSnapshot().error);
          void refreshStats();
        }
      });
    };
    let previousStatus = storePurchases.getSnapshot().status;
    let previousEntitlement = JSON.stringify(storePurchases.getSnapshot().account?.entitlement);
    const unsubscribe = storePurchases.subscribe(() => {
      if (!guard.valid()) return;
      const next = storePurchases.getSnapshot();
      const entitlement = JSON.stringify(next.account?.entitlement);
      if (
        (next.account && entitlement !== previousEntitlement) ||
        (next.status === 'complete' && previousStatus !== 'complete')
      )
        void refreshStats();
      previousStatus = next.status;
      previousEntitlement = entitlement;
    });
    refresh();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') refresh();
    });
    return () => {
      unsubscribe();
      subscription.remove();
    };
  }, [accessToken, adjudicateSessionError, offlineQaFixture, ownerEpoch, ready, refreshStats]);
}
