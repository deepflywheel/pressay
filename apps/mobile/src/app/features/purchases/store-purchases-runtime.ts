import { mobileRuntime } from '../../../native/mobile-runtime';
import {
  getBillingAccount,
  getStorePurchase,
  getStorePurchaseContext,
  prepareStorePurchase,
  reconcileStorePurchases,
  recordStorePurchaseOutcome,
} from '../../../services/api-client';
import { StorePurchases, type StoreSdk } from './store-purchases';
import { makeUuid } from '../../../services/uuid';

let sdk: Promise<StoreSdk> | null = null;
const loaded = () => (sdk ??= mobileRuntime.purchaseSdk());

export const storePurchases = new StorePurchases({
  api: {
    account: getBillingAccount,
    context: getStorePurchaseContext,
    prepare: prepareStorePurchase,
    purchase: getStorePurchase,
    reconcile: reconcileStorePurchases,
    outcome: recordStorePurchaseOutcome,
  },
  installation: () => mobileRuntime.purchaseInstallation(),
  uuid: makeUuid,
  playCancellation: mobileRuntime.playCancellation,
  sdk: {
    bind: async (context) => (await loaded()).bind(context),
    unbind: async () => {
      if (sdk) await (await sdk).unbind();
    },
    products: async (context) => (await loaded()).products(context),
    purchase: async (product, replacement, beforeLaunch) =>
      (await loaded()).purchase(product, replacement, beforeLaunch),
    restore: async () => (await loaded()).restore(),
  },
});
