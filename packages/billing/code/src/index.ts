// Billing cycle and benefit timing
export {
  addCalendarMonthsAtOffset,
  addUtcCalendarMonths,
  addUtcCalendarYears,
  calendarDateKeyAtOffset,
  calendarMonthWindowAtOffset,
  entitlementStatusAt,
  exceedsPrepaidHorizon,
  serviceWindowAfterPrepaid,
} from './core/calendar.js';
export type { ServiceWindow } from './core/calendar.js';

// Checkout domain model and validation
export {
  assertCheckoutProvisioningContext,
  assertProviderCheckoutSurfaceBound,
  checkoutSurfaceFromOpenAttempt,
  CheckoutInvariantError,
  purchaseTermsEqual,
} from './core/checkout.js';
export type {
  BillingCurrency,
  BillingOrder,
  BillingOrderStatus,
  CheckoutAttempt,
  CheckoutAttemptStatus,
  CheckoutEnvironment,
  CheckoutProvider,
  CheckoutProvisioningContext,
  ProviderCheckoutSurface,
  ProviderPriceBinding,
  PurchaseTerms,
  StripeCheckoutSurface,
  StripePriceBinding,
} from './core/checkout.js';

// Stable Identification and Order Pagination
export { createCrockfordIdentifier } from './core/identifiers.js';
export {
  decodeOrderCursor,
  encodeOrderCursor,
  InvalidOrderCursorError,
  ORDER_CURSOR_VERSION,
} from './core/order-cursor.js';
export type { OrderCursorAnchor } from './core/order-cursor.js';

// Application Cases and Runtime Ports
export { BillingWorkflowError } from './core/errors.js';
export type { BillingApplication, BillingApplicationTypes } from './ports/application.js';
export type { BillingIntervalHandle, BillingRuntimePort } from './ports/runtime.js';
export { nodeBillingRuntime } from './adapters/node-runtime.js';

// Checkout, Events, and Reconciliation Portals
export type {
  CheckoutCatalogPort,
  CheckoutCatalogSelection,
  CheckoutCreationSeed,
  CheckoutCustomerBinding,
  CheckoutCustomerPort,
  CheckoutPreparationPort,
  CheckoutPreparationResult,
  CheckoutRecoveryPort,
  CheckoutRecoveryResult,
  CreateCheckoutCommand,
  ExpiredCheckoutReconciliationPort,
  PreparedCheckout,
} from './ports/checkout.js';
export type {
  CheckoutSurfaceGatewayPort,
  CheckoutSurfaceStorePort,
  ProvisionedCheckoutSurface,
} from './ports/checkout-surface.js';
export type {
  VerifiedBillingEventInboxPort,
  VerifiedBillingEventIngestResult,
} from './ports/verified-event-inbox.js';
export type {
  LeasedBillingClaim,
  ReconciliationClaimInput,
  ReconciliationClaimPort,
  ReconciliationProcessorPort,
  ReconciliationRunner,
} from './ports/reconciliation.js';

// Checkout workflow
export { createCheckout } from './workflows/checkout.js';
export type {
  CreatedCheckout,
  CreateCheckoutFailure,
  CreateCheckoutResult,
} from './workflows/checkout.js';
export { provisionCheckoutSurface } from './workflows/checkout-surface.js';

// Payment confirmation and financial submission
export {
  PaymentReconciliationError,
  reconcilePendingPayment,
} from './workflows/payment-reconciliation.js';
export type { PaymentObservationStatus } from './workflows/payment-reconciliation.js';
export {
  FinancialSettlementError,
  settleFinancialObservation,
} from './workflows/financial-settlement.js';
export type { FinancialSettlementCommitResult } from './workflows/financial-settlement.js';
export {
  reconcileSubscriptionInvoice,
  SubscriptionInvoiceReconciliationError,
} from './workflows/subscription-invoice.js';
export type {
  SubscriptionInvoiceSequence,
  SubscriptionInvoiceSettlementState,
} from './workflows/subscription-invoice.js';

// Event reception and reconciliation execution
export {
  ingestVerifiedBillingEvent,
  VerifiedBillingEventIngestionError,
} from './workflows/verified-event-ingestion.js';
export type {
  VerifiedBillingEventIngestionFailureReason,
  VerifiedBillingEventIngestionSuccess,
} from './workflows/verified-event-ingestion.js';
export { reconcileOrderProjection } from './workflows/order-reconciliation.js';
export {
  processReconciliationClaim,
  runReconciliationClaim,
  startReconciliationRunner,
} from './workflows/reconciliation.js';
export type { ProcessReconciliationClaimInput } from './workflows/reconciliation.js';
