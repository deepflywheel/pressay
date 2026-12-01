import Purchases, {
  LOG_LEVEL,
  PURCHASES_ERROR_CODE,
  type MakePurchaseResult,
} from 'react-native-purchases';
import type { BillingStoreContext } from '@pressay/contracts';
import { devlog } from '../../../services/devlog';

type Observation = { appUserId: string; products: ReadonlySet<string> };
let observation: Observation | null = null;
let callSequence = 0;
export const STORE_PURCHASE_DIAGNOSTICS_REVISION = 2;

// Never forward raw SDK logs: they may contain identities, receipts or backend payloads.
export function configureStorePurchaseDiagnostics(context: BillingStoreContext | null): void {
  const enabled =
    typeof __DEV__ !== 'undefined' &&
    __DEV__ &&
    context?.store === 'apple' &&
    context.environment === 'sandbox';
  if (!enabled) observation = null;
  else if (observation?.appUserId !== context.appUserId) {
    observation = {
      appUserId: context.appUserId,
      products: new Set(context.products.map((product) => product.productId)),
    };
    record('billing.store.observer_ready', { revision: STORE_PURCHASE_DIAGNOSTICS_REVISION });
  }
  Purchases.setLogHandler((_level, message) => {
    if (!observation) return;
    const match =
      /(?:^| )Finishing transaction '([0-9]{1,32})' for product '([A-Za-z0-9._-]{1,160})'$/.exec(
        message,
      );
    if (match && observation.products.has(match[2]!)) {
      record('billing.store.finish_requested', { transactionId: match[1]!, productId: match[2]! });
    }
    const success = /(?:^| )Purchased product - '([A-Za-z0-9._-]{1,160})'$/.exec(message);
    if (success && observation.products.has(success[1]!)) {
      record('billing.store.native_purchase_succeeded', { productId: success[1]! });
    }
  });
  // Install the filtering handler before increasing verbosity.
  Purchases.setLogLevel(enabled ? LOG_LEVEL.INFO : LOG_LEVEL.ERROR);
}

export function observeStorePurchaseReturn(): (result: MakePurchaseResult) => void {
  const owner = observation;
  return (result) => {
    if (!current(owner)) return;
    const transaction = result?.transaction;
    const reason = !transaction
      ? 'missing_transaction'
      : typeof transaction.transactionIdentifier !== 'string'
        ? 'transaction_id_type'
        : !/^[0-9]{1,32}$/.test(transaction.transactionIdentifier)
          ? 'transaction_id_format'
          : !owner.products.has(transaction.productIdentifier)
            ? 'unlisted_product'
            : null;
    if (reason) {
      record('billing.store.purchase_return_unmatched', { reason });
      return;
    }
    record('billing.store.purchase_returned', {
      transactionId: transaction.transactionIdentifier,
      productId: transaction.productIdentifier,
    });
  };
}

export async function observeStoreSdkCall<T>(
  stage: 'bind_sync' | 'prepurchase_sync' | 'purchase',
  operation: () => Promise<T>,
): Promise<T> {
  const owner = observation;
  const callId = ++callSequence;
  if (owner) record('billing.store.sdk_call_started', { stage, callId });
  try {
    const result = await operation();
    if (current(owner)) record('billing.store.sdk_call_resolved', { stage, callId });
    return result;
  } catch (error) {
    if (current(owner)) {
      const code = (error as { code?: unknown } | null)?.code;
      const sdkCode =
        typeof code === 'string' &&
        Object.values(PURCHASES_ERROR_CODE).some((value) => value === code)
          ? code
          : 'unknown';
      record('billing.store.sdk_call_rejected', { stage, callId, sdkCode });
    }
    throw error;
  }
}

function current(owner: Observation | null): owner is Observation {
  if (!owner) return false;
  if (owner === observation) return true;
  // No account, transaction or product data from the old observation crosses this boundary.
  if (typeof __DEV__ !== 'undefined' && __DEV__ && observation) {
    record('billing.store.observation_discarded', { reason: 'binding_changed' });
  }
  return false;
}

function record(event: string, details: Readonly<Record<string, string | number>>): void {
  // Diagnostics must never turn a completed purchase into an application failure.
  try {
    devlog('info', event, details);
  } catch {
    /* best effort */
  }
}
