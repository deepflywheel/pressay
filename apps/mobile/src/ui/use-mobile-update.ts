import { useSyncExternalStore } from 'react';
import { parseClientHeader, resolveClientPolicy } from '@pressay/contracts';
import { CLIENT_HEADER_VALUE, mobilePolicy } from '../services/api-client';

export function useMobileUpdate() {
  const { policy } = useSyncExternalStore(mobilePolicy.subscribe, mobilePolicy.snapshot);
  // A dismissed offer can outlive the installed binary during the automatic check cooldown.
  const installed = parseClientHeader(CLIENT_HEADER_VALUE);
  const current =
    policy?.status === 'supported' ||
    !!(policy && installed && resolveClientPolicy(installed, policy).status === 'supported');
  return { offer: current ? null : policy, current };
}
