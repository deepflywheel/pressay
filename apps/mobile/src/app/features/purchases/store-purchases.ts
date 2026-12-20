import { ApiError } from '../../../services/api-error';
import type {
  BillingAccountView,
  BillingStoreContext,
  BillingStorePurchaseRequest,
  BillingStorePurchaseView,
  BillingStoreSubscriptionView,
  DisplayLocale,
} from '@pressay/contracts';

export type PurchaseChannel = 'apple' | 'google_play' | 'website' | 'unavailable';
export interface PurchaseInstallation {
  platform: string;
  channel: string;
  installer: string | null;
  development: boolean;
}
/** Installation is a routing hint. The server still verifies every store transaction. */
export function purchaseChannel(info: PurchaseInstallation): PurchaseChannel {
  if (info.platform === 'ios') return 'apple';
  if (info.platform !== 'android') return 'unavailable';
  if (info.channel === 'website') return 'website';
  if (info.channel === 'play' && (info.installer === 'com.android.vending' || info.development))
    return 'google_play';
  return 'unavailable';
}

export interface StoreProduct {
  key: string;
  productId: string;
  basePlanId: string | null;
  interval: 'month' | 'year';
  price: number;
  priceString: string;
  currencyCode: string;
}
export interface StoreSdk {
  bind(context: BillingStoreContext): Promise<void>;
  unbind(): Promise<void>;
  products(context: BillingStoreContext): Promise<StoreProduct[]>;
  purchase(
    product: StoreProduct,
    replacement: BillingStoreSubscriptionView | null,
    beforeLaunch?: () => void,
  ): Promise<void>;
  restore(): Promise<boolean>;
}
export class StorePurchaseError extends Error {
  constructor(
    readonly kind: 'cancelled' | 'rejected' | 'pending' | 'conflict' | 'unavailable',
    readonly purchaseStarted?: false,
    readonly sdkCode?: string,
    readonly sdkReason?: 'store-ui-init-failed',
  ) {
    super(kind);
  }
}
export interface PlayCancellation {
  read(token: string): Promise<string | null>;
  remember(token: string, id: string): Promise<void>;
  clear(token: string, id: string): boolean;
}
export interface StorePurchaseApi {
  context(
    token: string,
    store: 'apple' | 'google_play',
    timeoutMs?: number,
  ): Promise<BillingStoreContext>;
  prepare(token: string, request: BillingStorePurchaseRequest): Promise<BillingStorePurchaseView>;
  purchase(token: string, id: string, timeoutMs?: number): Promise<BillingStorePurchaseView>;
  outcome(
    token: string,
    id: string,
    outcome: 'started' | 'cancelled' | 'pending' | 'unknown' | 'resume',
    attemptId?: string,
  ): Promise<BillingStorePurchaseView>;
  reconcile(token: string, timeoutMs?: number): Promise<BillingAccountView>;
  account(token: string, timeoutMs?: number): Promise<BillingAccountView>;
}
export type PurchaseStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'purchasing'
  | 'confirming'
  | 'pending'
  | 'complete'
  | 'empty'
  | 'conflict'
  | 'error';
export interface PurchaseSnapshot {
  channel: PurchaseChannel;
  status: PurchaseStatus;
  context: BillingStoreContext | null;
  account: BillingAccountView | null;
  products: StoreProduct[];
  error: unknown;
}
const empty = (): PurchaseSnapshot => ({
  channel: 'unavailable',
  status: 'idle',
  context: null,
  account: null,
  products: [],
  error: null,
});

/** One owner and one serialized SDK queue per main App process; never consumed by the keyboard. */
export class StorePurchases {
  private token: string | null = null;
  private epoch = 0;
  private snapshot = empty();
  private listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private busy = false;
  private refreshRequested = false;
  private request: BillingStorePurchaseRequest | null = null;
  private sdkStarted = false;
  private pendingCancellation: { id: string; attemptId?: string } | null = null;
  constructor(
    private readonly ports: {
      sdk: StoreSdk;
      playCancellation?: PlayCancellation;
      api: StorePurchaseApi;
      installation(): Promise<PurchaseInstallation>;
      uuid(): string;
      now?(): number;
      wait?(milliseconds: number): Promise<void>;
    },
  ) {}
  getSnapshot = (): PurchaseSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private update(patch: Partial<PurchaseSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(operation);
    this.queue = next;
    return next;
  }
  setOwner(token: string | null) {
    if (this.token === token) return;
    this.token = token;
    this.epoch += 1;
    this.busy = false;
    this.refreshRequested = false;
    this.request = null;
    this.sdkStarted = false;
    this.pendingCancellation = null;
    this.snapshot = empty();
    this.update({});
    // An old in-flight purchase finishes under its old SDK identity before logout/login.
    void this.serial(() => this.ports.sdk.unbind()).catch(() => undefined);
  }
  private async finishOperation(epoch: number): Promise<void> {
    if (epoch !== this.epoch) return;
    this.busy = false;
    if (this.refreshRequested) {
      this.refreshRequested = false;
      await this.refresh();
    }
  }
  async refresh(afterManagement = false): Promise<void> {
    const token = this.token;
    const epoch = this.epoch;
    if (!token) return;
    if (this.busy) {
      if (afterManagement) this.refreshRequested = true;
      return;
    }
    this.busy = true;
    this.update({ status: 'loading', error: null });
    try {
      const installation = await this.ports.installation();
      const channel = purchaseChannel(installation);
      if (epoch !== this.epoch) return;
      this.update({ channel });
      if (channel === 'google_play' || this.pendingCancellation) {
        await this.flushCancellation(token, epoch, channel);
        if (epoch !== this.epoch) return;
      }
      const existingAccount = await this.ports.api.account(token);
      if (epoch !== this.epoch) return;
      this.update({ account: existingAccount });
      if (
        channel === 'website' ||
        channel === 'unavailable' ||
        existingAccount.availability === 'unsupported_realm'
      ) {
        this.update({ status: 'ready' });
        return;
      }
      const context = await this.ports.api.context(token, channel);
      if (epoch !== this.epoch) return;
      if (
        context.store !== channel ||
        (installation.development && context.environment !== 'sandbox')
      )
        throw new StorePurchaseError('unavailable');
      this.update({ context, account: context.account });
      const products = await this.serial(async () => {
        if (epoch !== this.epoch) return [];
        await this.ports.sdk.bind(context);
        if (epoch !== this.epoch) return [];
        return this.ports.sdk.products(context);
      });
      if (epoch !== this.epoch) return;
      this.update({ context, products, account: context.account, status: 'ready' });
      const recovering = channel === 'apple' && Boolean(context.pendingOrderId);
      const now = this.ports.now ?? Date.now;
      const deadline = now() + 30_000;
      if (recovering) this.update({ status: 'confirming' });
      const account = await this.ports.api.reconcile(token, recovering ? 30_000 : undefined);
      if (epoch !== this.epoch) return;
      this.update({ account });
      while (recovering) {
        if (now() >= deadline) {
          this.update({ status: 'pending' });
          return;
        }
        // The intent GET supports polling; context is limited to 10 calls/minute.
        const purchase = await this.ports.api.purchase(
          token,
          context.pendingOrderId!,
          deadline - now(),
        );
        if (epoch !== this.epoch) return;
        this.update({ account: purchase.account });
        if (purchase.state === 'fulfilled' || purchase.state === 'expired') break;
        const wait = this.ports.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
        await wait(Math.max(0, Math.min(2_000, deadline - now())));
        if (epoch !== this.epoch) return;
      }
      if (recovering && now() >= deadline) {
        this.update({ status: 'pending' });
        return;
      }
      let refreshedContext = recovering
        ? await this.ports.api.context(token, channel, deadline - now())
        : await this.ports.api.context(token, channel);
      while (epoch === this.epoch && refreshedContext.reconciliationPending) {
        this.update({ status: 'confirming', account: refreshedContext.account });
        const remaining = deadline - now();
        if (remaining <= 0) {
          this.update({ status: 'pending' });
          return;
        }
        const wait = this.ports.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
        await wait(Math.min(6_000, remaining));
        if (epoch !== this.epoch) return;
        if (now() >= deadline) {
          this.update({ status: 'pending' });
          return;
        }
        refreshedContext = await this.ports.api.context(token, channel, deadline - now());
      }
      if (epoch !== this.epoch) return;
      if (
        refreshedContext.appUserId !== context.appUserId ||
        refreshedContext.environment !== context.environment ||
        refreshedContext.store !== channel
      )
        throw new StorePurchaseError('unavailable');
      this.update({
        context: refreshedContext,
        account: refreshedContext.account,
        status: recovering && refreshedContext.pendingOrderId ? 'pending' : 'ready',
      });
    } catch (error) {
      if (epoch === this.epoch) this.update({ status: 'error', error });
    } finally {
      await this.finishOperation(epoch);
    }
  }
  private async flushCancellation(token: string, epoch: number, channel: PurchaseChannel) {
    const journal = channel === 'google_play' ? this.ports.playCancellation : undefined;
    const saved = journal ? await journal.read(token) : null;
    if (epoch !== this.epoch) return;
    const cancellation = this.pendingCancellation ?? (saved ? { id: saved } : null);
    if (!cancellation) return;
    const { id, attemptId } = cancellation;
    try {
      await this.reportOutcome(token, id, 'cancelled', attemptId);
    } catch (error) {
      // A terminal order can age out of server retention while the app is offline.
      if (!(saved && error instanceof ApiError && error.status === 404)) throw error;
    }
    if (epoch !== this.epoch) return;
    if (saved && !journal?.clear(token, id)) throw new StorePurchaseError('unavailable');
    this.pendingCancellation = null;
    this.request = null;
    this.sdkStarted = false;
  }
  async buy(
    key: string,
    locale: DisplayLocale,
    replacement: BillingStoreSubscriptionView | null = null,
  ): Promise<void> {
    const token = this.token;
    const epoch = this.epoch;
    const context = this.snapshot.context;
    const product = this.snapshot.products.find((item) => item.key === key);
    if (!token || !context || !product || this.busy || (!context.canPurchase && !replacement))
      return;
    if (
      replacement &&
      (context.store !== 'google_play' ||
        replacement.provider !== 'google_play' ||
        !replacement.canSwitchInterval)
    )
      return;
    this.busy = true;
    this.update({ status: 'purchasing', error: null });
    const journal = context.store === 'google_play' ? this.ports.playCancellation : undefined;
    const subscriptionId = replacement?.id ?? null;
    if (
      this.request &&
      !this.sdkStarted &&
      (this.request.productId !== product.productId ||
        this.request.basePlanId !== product.basePlanId ||
        this.request.subscriptionId !== subscriptionId)
    ) {
      // Preparation requests that do not enter the SDK cannot generate payments; they are discarded when changing packages to avoid misinterpreting failed preparations as payment processing.
      // The same requestId is used for retries within the same package, ensuring that the server can recover with idempotence in case of response loss. This maintains the same intent.
      this.request = null;
    }
    const request = (this.request ??= {
      requestId: this.ports.uuid(),
      store: context.store,
      productId: product.productId,
      basePlanId: product.basePlanId,
      subscriptionId,
      acceptance: {
        termsVersion: context.termsVersion,
        refundPolicyVersion: context.refundPolicyVersion,
        locale,
      },
    });
    let orderId: string | null = null;
    let attemptId: string | undefined;
    let awaitingSdk = false;
    let notStarted = false;
    if (request.productId !== product.productId || request.basePlanId !== product.basePlanId) {
      this.update({ status: 'pending' });
      this.busy = false;
      return;
    }
    try {
      if (context.store === 'google_play') {
        if (!journal) throw new StorePurchaseError('unavailable');
        if (this.pendingCancellation) {
          await this.flushCancellation(token, epoch, context.store);
          if (epoch === this.epoch) this.refreshRequested = true;
          return;
        }
      }
      let intent = await this.ports.api.prepare(token, request);
      if (epoch !== this.epoch) return;
      if (intent.state === 'expired' && !this.sdkStarted) {
        // The expired ones are the preparation requests that have not entered the SDK; payments with unknown results cannot be re-purchased along this path.
        this.request = { ...request, requestId: this.ports.uuid() };
        intent = await this.ports.api.prepare(token, this.request);
        if (epoch !== this.epoch) return;
      }
      orderId = intent.id;
      if (intent.state === 'prepared' && !this.sdkStarted) {
        // A lost 'started' acknowledgement is not evidence the SDK was invoked.
        // Persist this distinction before sending the request, including across sign-out.
        if (journal) {
          await journal.remember(token, intent.id);
          if (epoch !== this.epoch) return;
          notStarted = true;
        }
        const started = await this.ports.api.outcome(token, intent.id, 'started');
        if (epoch !== this.epoch) return;
        attemptId = started.attemptId;
        if (started.state === 'pending') {
          await this.serial(async () => {
            if (epoch !== this.epoch) return;
            // The Play ownership query may outlive this process or login. Keep
            // the non-launch record until the synchronous handoff to the SDK.
            const beforeLaunch = () => {
              if (epoch !== this.epoch || (journal && !journal.clear(token, intent.id)))
                throw new StorePurchaseError('unavailable', false);
              notStarted = false;
              this.sdkStarted = true;
              awaitingSdk = true;
            };
            if (journal) await this.ports.sdk.purchase(product, replacement, beforeLaunch);
            else {
              beforeLaunch();
              await this.ports.sdk.purchase(product, replacement);
            }
          });
          awaitingSdk = false;
        } else if (journal) {
          if (!journal.clear(token, intent.id)) throw new StorePurchaseError('unavailable');
          notStarted = false;
        }
        if (epoch !== this.epoch) return;
      } else if (intent.state === 'expired' || intent.state === 'attention') {
        this.update({ status: 'pending', account: intent.account });
        return;
      }
      this.update({ status: 'confirming' });
      const deadline = (this.ports.now ?? Date.now)() + 30_000;
      await this.ports.api.reconcile(token, 30_000);
      await this.confirm(token, epoch, intent.id, deadline);
    } catch (error) {
      if (epoch !== this.epoch) return;
      const kind = error instanceof StorePurchaseError ? error.kind : null;
      const unpurchased =
        notStarted ||
        kind === 'cancelled' ||
        kind === 'rejected' ||
        (error instanceof StorePurchaseError && error.purchaseStarted === false);
      if ((notStarted || (awaitingSdk && this.sdkStarted)) && orderId) {
        if (unpurchased)
          this.pendingCancellation = { id: orderId, ...(attemptId ? { attemptId } : {}) };
        try {
          if (journal && unpurchased) {
            if (!notStarted) {
              // A failed local write must not prevent immediate remote cancellation.
              await journal.remember(token, orderId).catch(() => undefined);
              if (epoch !== this.epoch) return;
            }
            await this.flushCancellation(token, epoch, context.store);
          } else
            await this.reportOutcome(
              token,
              orderId,
              unpurchased ? 'cancelled' : kind === 'pending' ? 'pending' : 'unknown',
              attemptId,
            );
          if (epoch !== this.epoch) return;
          if (unpurchased) {
            this.pendingCancellation = null;
            this.request = null;
            this.sdkStarted = false;
          }
        } catch {
          if (epoch !== this.epoch) return;
          this.update({ status: 'pending', error });
          return;
        }
      }
      this.update({
        status:
          kind === 'cancelled'
            ? 'ready'
            : kind === 'conflict'
              ? 'conflict'
              : kind === 'pending' || this.sdkStarted
                ? 'pending'
                : 'error',
        error: kind === 'cancelled' ? null : error,
      });
    } finally {
      await this.finishOperation(epoch);
    }
  }
  private reportOutcome(
    token: string,
    id: string,
    outcome: 'cancelled' | 'pending' | 'unknown',
    attemptId?: string,
  ) {
    return attemptId
      ? this.ports.api.outcome(token, id, outcome, attemptId)
      : this.ports.api.outcome(token, id, outcome);
  }
  /** Explicit user action only: keep the original Apple intent and product locked. */
  async resume(): Promise<void> {
    const token = this.token;
    const epoch = this.epoch;
    const context = this.snapshot.context;
    const pending = context?.resumablePurchase;
    const product = this.snapshot.products.find(
      (p) => p.productId === pending?.productId && p.basePlanId === pending?.basePlanId,
    );
    if (!token || this.busy || context?.store !== 'apple' || !pending || !product) return;
    this.busy = true;
    this.update({ status: 'purchasing', error: null });
    let attemptId: string | undefined;
    let awaitingSdk = false;
    try {
      const intent = await this.serial(async () => {
        if (epoch !== this.epoch) return null;
        // bind synchronizes the original unfinished Apple receipt before server reconciliation.
        await this.ports.sdk.bind(context);
        if (epoch !== this.epoch) return null;
        const products = await this.ports.sdk.products(context);
        if (epoch !== this.epoch) return null;
        const current = products.find(
          (p) => p.productId === pending.productId && p.basePlanId === pending.basePlanId,
        );
        this.update({ products });
        if (
          !current ||
          current.price !== product.price ||
          current.priceString !== product.priceString ||
          current.currencyCode !== product.currencyCode ||
          current.interval !== product.interval
        )
          throw new StorePurchaseError('unavailable', false);
        const claimed = await this.ports.api.outcome(token, pending.id, 'resume');
        if (epoch !== this.epoch) return null;
        if (claimed.state === 'fulfilled') return claimed;
        if (claimed.state !== 'pending' || !claimed.attemptId)
          throw new StorePurchaseError('unavailable');
        attemptId = claimed.attemptId;
        this.sdkStarted = true;
        awaitingSdk = true;
        await this.ports.sdk.purchase(current, null);
        awaitingSdk = false;
        return claimed;
      });
      if (epoch !== this.epoch || !intent) return;
      this.update({ status: 'confirming' });
      const deadline = (this.ports.now ?? Date.now)() + 30_000;
      await this.ports.api.reconcile(token, 30_000);
      if (epoch !== this.epoch) return;
      await this.confirm(token, epoch, pending.id, deadline);
    } catch (error) {
      if (epoch !== this.epoch) return;
      const kind = error instanceof StorePurchaseError ? error.kind : null;
      if (awaitingSdk && attemptId) {
        // Cancelling this sheet cannot cancel an earlier deferred transaction.
        try {
          await this.reportOutcome(
            token,
            pending.id,
            kind === 'cancelled' || kind === 'rejected'
              ? 'cancelled'
              : kind === 'pending'
                ? 'pending'
                : 'unknown',
            attemptId,
          );
        } catch {
          /* The lease remains bounded; keep the original payment guard. */
        }
      }
      if (epoch === this.epoch)
        this.update({ status: 'pending', error: kind === 'cancelled' ? null : error });
    } finally {
      await this.finishOperation(epoch);
    }
  }
  private async confirm(
    token: string,
    epoch: number,
    orderId?: string,
    deadline = (this.ports.now ?? Date.now)() + 30_000,
  ) {
    const now = this.ports.now ?? Date.now;
    const wait = this.ports.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    while (epoch === this.epoch) {
      const remaining = deadline - now();
      if (remaining <= 0) {
        this.update({ status: 'pending' });
        return;
      }
      const purchase = orderId ? await this.ports.api.purchase(token, orderId, remaining) : null;
      const account = purchase?.account ?? (await this.ports.api.account(token, remaining));
      if (epoch !== this.epoch) return;
      this.update({ account });
      if (account.hasPurchaseConflict) {
        this.update({ status: 'conflict' });
        return;
      }
      const hasStoreAccess = account.storeSubscriptions?.some(
        (subscription) =>
          subscription.provider === this.snapshot.context?.store &&
          (subscription.status === 'active' || subscription.status === 'payment_due') &&
          subscription.accessExpiresAt !== null &&
          Date.parse(subscription.accessExpiresAt) > now(),
      );
      if (
        hasStoreAccess &&
        account.entitlement.source === 'pro' &&
        (!purchase || purchase.state === 'fulfilled')
      ) {
        this.request = null;
        this.sdkStarted = false;
        this.update({
          status: 'complete',
          context: this.snapshot.context
            ? { ...this.snapshot.context, canPurchase: false, account }
            : null,
        });
        return;
      }
      if (now() >= deadline || purchase?.state === 'attention') {
        this.update({ status: 'pending' });
        return;
      }
      await wait(Math.min(2_000, deadline - now()));
    }
  }
  async restore(): Promise<void> {
    const token = this.token;
    const epoch = this.epoch;
    if (!token || !this.snapshot.context || this.busy) return;
    this.busy = true;
    this.update({ status: 'confirming', error: null });
    try {
      const found = await this.serial(async () =>
        epoch === this.epoch ? this.ports.sdk.restore() : false,
      );
      if (epoch !== this.epoch) return;
      const deadline = (this.ports.now ?? Date.now)() + 30_000;
      const account = await this.ports.api.reconcile(token, 30_000);
      if (epoch !== this.epoch) return;
      this.update({ account });
      if (!found) {
        this.update({ status: 'empty' });
        return;
      }
      await this.confirm(token, epoch, undefined, deadline);
    } catch (error) {
      if (epoch === this.epoch)
        this.update({
          status:
            error instanceof StorePurchaseError && error.kind === 'conflict' ? 'conflict' : 'error',
          error,
        });
    } finally {
      await this.finishOperation(epoch);
    }
  }
}
