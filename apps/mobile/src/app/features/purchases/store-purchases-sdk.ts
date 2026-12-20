import Purchases, {
  PRORATION_MODE,
  PURCHASES_ERROR_CODE,
  type PurchasesPackage,
  type SubscriptionOption,
} from 'react-native-purchases';
import type { BillingStoreContext } from '@pressay/contracts';

import { StorePurchaseError, type StoreProduct, type StoreSdk } from './store-purchases';
import {
  configureStorePurchaseDiagnostics,
  observeStorePurchaseReturn,
  observeStoreSdkCall,
} from './store-purchases-diagnostics';

let configuredKey: string | null = null;
let identity: string | null = null;
let boundStore: 'APP_STORE' | 'PLAY_STORE' | null = null;
const packages = new Map<string, { value: PurchasesPackage; option: SubscriptionOption | null }>();

function failure(error: unknown): never {
  const code = (error as { code?: unknown })?.code;
  const sdkCode =
    typeof code === 'string' && Object.values(PURCHASES_ERROR_CODE).some((value) => value === code)
      ? code
      : undefined;
  const details = error as {
    underlyingErrorMessage?: unknown;
    userInfo?: { underlyingErrorMessage?: unknown };
  } | null;
  // Fixed diagnostic classification only: never use a message to decide whether a charge occurred.
  const sdkReason = [
    details?.underlyingErrorMessage,
    details?.userInfo?.underlyingErrorMessage,
  ].some((value) => typeof value === 'string' && /\binit ui failed\b/.test(value))
    ? 'store-ui-init-failed'
    : undefined;
  if (code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR)
    throw new StorePurchaseError('cancelled', undefined, sdkCode, sdkReason);
  if (
    code === PURCHASES_ERROR_CODE.PRODUCT_NOT_AVAILABLE_FOR_PURCHASE_ERROR ||
    code === PURCHASES_ERROR_CODE.PURCHASE_NOT_ALLOWED_ERROR ||
    code === PURCHASES_ERROR_CODE.PURCHASE_INVALID_ERROR ||
    (boundStore === 'PLAY_STORE' && code === PURCHASES_ERROR_CODE.PRODUCT_ALREADY_PURCHASED_ERROR)
  )
    throw new StorePurchaseError('rejected', undefined, sdkCode, sdkReason);
  if (code === PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR)
    throw new StorePurchaseError('pending', undefined, sdkCode, sdkReason);
  if (code === PURCHASES_ERROR_CODE.RECEIPT_ALREADY_IN_USE_ERROR)
    throw new StorePurchaseError('conflict', undefined, sdkCode, sdkReason);
  throw new StorePurchaseError('unavailable', undefined, sdkCode, sdkReason);
}

/** Official SDK owns transaction completion; no observer mode or parallel receipt submission. */
export const storePurchasesSdk: StoreSdk = {
  async bind(context) {
    if (configuredKey && configuredKey !== context.sdkPublicKey)
      throw new StorePurchaseError('unavailable');
    configureStorePurchaseDiagnostics(context);
    if (!configuredKey) {
      Purchases.configure({ apiKey: context.sdkPublicKey, appUserID: context.appUserId });
      configuredKey = context.sdkPublicKey;
    } else if (identity !== context.appUserId) {
      await Purchases.logIn(context.appUserId).catch(failure);
    }
    identity = context.appUserId;
    boundStore = context.store === 'apple' ? 'APP_STORE' : 'PLAY_STORE';
    packages.clear();
    // A previous payment may still be attached to the expired Apple identity.
    // Only a server-owned unfinished purchase authorizes this recovery on bind.
    if (boundStore === 'APP_STORE' && context.pendingOrderId) {
      await observeStoreSdkCall('bind_sync', () => Purchases.syncPurchases()).catch(failure);
    }
  },
  async unbind() {
    configureStorePurchaseDiagnostics(null);
    packages.clear();
    identity = null;
    boundStore = null;
    if (configuredKey && !(await Purchases.isAnonymous())) await Purchases.logOut().catch(failure);
  },
  async products(context: BillingStoreContext) {
    if (identity !== context.appUserId) throw new StorePurchaseError('unavailable');
    const offerings = await Purchases.getOfferings().catch(failure);
    const offering = offerings.all[context.offeringId];
    if (!offering) throw new StorePurchaseError('unavailable');
    const rows: StoreProduct[] = [];
    for (const allowed of context.products) {
      const identifier = allowed.basePlanId
        ? `${allowed.productId}:${allowed.basePlanId}`
        : allowed.productId;
      const value = offering.availablePackages.find(
        (item) =>
          item.product.identifier === identifier &&
          item.identifier === (allowed.interval === 'month' ? '$rc_monthly' : '$rc_annual'),
      );
      if (
        !value ||
        value.product.subscriptionPeriod !== (allowed.interval === 'month' ? 'P1M' : 'P1Y')
      )
        continue;
      const option = allowed.basePlanId
        ? (value.product.subscriptionOptions?.find(
            (item) =>
              item.isBasePlan &&
              item.id === allowed.basePlanId &&
              !item.isPrepaid &&
              !item.installmentsInfo,
          ) ?? null)
        : null;
      if (allowed.basePlanId && !option) continue;
      // Buy the base plan explicitly: never silently pick a trial or introductory offer.
      const price = option?.fullPricePhase?.price;
      if (option && !price) continue;
      packages.set(identifier, { value, option });
      rows.push({
        key: identifier,
        ...allowed,
        price: price ? price.amountMicros / 1_000_000 : value.product.price,
        priceString: price?.formatted ?? value.product.priceString,
        currencyCode: price?.currencyCode ?? value.product.currencyCode,
      });
    }
    if (rows.length !== context.products.length) throw new StorePurchaseError('unavailable');
    return rows;
  },
  async purchase(product, replacement, beforeLaunch) {
    const entry = packages.get(product.key);
    if (!identity || !entry) throw new StorePurchaseError('unavailable');
    if (boundStore === 'PLAY_STORE' && !replacement) {
      // Play can directly replace another basic solution for the same product, even if the logged-in Pressay account is different.
      const { mobileRuntime } = await import('../../../native/mobile-runtime');
      const owned = await mobileRuntime.hasPlaySubscription(product.productId).catch(() => {
        throw new StorePurchaseError('unavailable', false);
      });
      if (owned) throw new StorePurchaseError('conflict', false);
    }
    if (boundStore === 'APP_STORE') {
      // Transfer an expired Apple receipt before a new period makes the old owner active again.
      try {
        await observeStoreSdkCall('prepurchase_sync', () => Purchases.syncPurchases());
      } catch (error) {
        try {
          failure(error);
        } catch (mapped) {
          throw new StorePurchaseError(
            mapped instanceof StorePurchaseError ? mapped.kind : 'unavailable',
            false,
            mapped instanceof StorePurchaseError ? mapped.sdkCode : undefined,
            mapped instanceof StorePurchaseError ? mapped.sdkReason : undefined,
          );
        }
      }
    }
    // Switching between basic solutions for the same product using the methods configured in the Play Console.
    const change =
      replacement && replacement.productId !== product.productId
        ? {
            oldProductIdentifier: replacement.productId,
            prorationMode: PRORATION_MODE.DEFERRED,
          }
        : null;
    const observeReturn = observeStorePurchaseReturn();
    beforeLaunch?.();
    const result = await observeStoreSdkCall('purchase', () =>
      entry.option
        ? Purchases.purchaseSubscriptionOption(entry.option, change)
        : Purchases.purchasePackage(entry.value),
    ).catch(failure);
    observeReturn(result);
  },
  async restore() {
    if (!identity) throw new StorePurchaseError('unavailable');
    const customer = await Purchases.restorePurchases().catch(failure);
    return Object.values(customer.subscriptionsByProductIdentifier).some(
      (item) => item.store === boundStore && item.isActive,
    );
  },
};
