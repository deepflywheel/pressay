// During the rolling release period, the new and old versions share the underlying rows, row locks, unique constraints, and foreign keys.
export const expandBillingTransactions = [
  `ALTER TABLE billing_payments ALTER COLUMN order_id DROP NOT NULL,
     ADD COLUMN subscription_id uuid, ADD COLUMN offer_id text, ADD COLUMN provider_price_id text,
     ADD COLUMN quoted_amount_minor bigint, ADD COLUMN terms_version text, ADD COLUMN refund_policy_version text,
     ADD COLUMN acceptance_locale text, ADD COLUMN accepted_at timestamptz`,
  `ALTER TABLE billing_payments ADD CONSTRAINT billing_transactions_subscription_fk
     FOREIGN KEY (subscription_id) REFERENCES billing_subscriptions(id) ON DELETE RESTRICT NOT VALID`,
  `ALTER TABLE billing_tax_entries ALTER COLUMN order_id DROP NOT NULL`,
  `ALTER TABLE billing_grants DROP CONSTRAINT billing_grants_basis_check,
     ADD CONSTRAINT billing_grants_basis_check CHECK (
       (basis='payment' AND payment_id IS NOT NULL AND store_transaction_id IS NULL) OR
       (basis IN ('store_transaction','store_extension') AND payment_id IS NULL AND order_id IS NULL AND store_transaction_id IS NOT NULL)
     ) NOT VALID`,
  `UPDATE billing_payments p SET subscription_id=o.subscription_id,offer_id=o.offer_id,
     provider_price_id=o.provider_price_id,quoted_amount_minor=o.amount_minor,terms_version=o.terms_version,
     refund_policy_version=o.refund_policy_version,acceptance_locale=o.acceptance_locale,accepted_at=o.accepted_at
     FROM billing_orders o WHERE o.id=p.order_id`,
  // For the transaction of old services, only the order_id is provided. It refers to the same current order as those retrieved from historical data; the current price is not used in this case.
  `CREATE FUNCTION pressay_legacy_transaction_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       SELECT subscription_id,offer_id,provider_price_id,amount_minor,terms_version,refund_policy_version,
              acceptance_locale,accepted_at
       INTO STRICT NEW.subscription_id,NEW.offer_id,NEW.provider_price_id,NEW.quoted_amount_minor,
              NEW.terms_version,NEW.refund_policy_version,NEW.acceptance_locale,NEW.accepted_at
       FROM billing_orders WHERE id=NEW.order_id;
       RETURN NEW;
     END $$`,
  `CREATE TRIGGER pressay_legacy_transaction_snapshot BEFORE INSERT ON billing_payments
     FOR EACH ROW WHEN (NEW.order_id IS NOT NULL AND NEW.offer_id IS NULL)
     EXECUTE FUNCTION pressay_legacy_transaction_snapshot()`,
  `ALTER TABLE billing_payments ADD CONSTRAINT billing_transactions_locale_check
     CHECK (acceptance_locale IN ('en-US','zh-CN','zh-TW')) NOT VALID`,
  `ALTER TABLE billing_payments ADD CONSTRAINT billing_transactions_snapshot_check CHECK (
     (order_id IS NOT NULL OR subscription_id IS NOT NULL) AND offer_id IS NOT NULL
     AND provider_price_id IS NOT NULL AND quoted_amount_minor IS NOT NULL AND quoted_amount_minor > 0
     AND terms_version IS NOT NULL AND refund_policy_version IS NOT NULL
     AND acceptance_locale IS NOT NULL AND accepted_at IS NOT NULL) NOT VALID`,
  'CREATE VIEW billing_transactions AS SELECT * FROM billing_payments',
  'CREATE VIEW billing_store_orders AS SELECT * FROM billing_store_purchases',
];

export const validateBillingTransactions = [
  'ALTER TABLE billing_payments VALIDATE CONSTRAINT billing_transactions_subscription_fk',
  'ALTER TABLE billing_payments VALIDATE CONSTRAINT billing_transactions_snapshot_check',
  'ALTER TABLE billing_payments VALIDATE CONSTRAINT billing_transactions_locale_check',
  'ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_basis_check',
];

const requiredTransactionTables = ['billing_refunds', 'billing_disputes', 'billing_tax_entries'];
const transactionTables = ['billing_grants', ...requiredTransactionTables];

export const expandBillingTransactionIds = [
  `CREATE FUNCTION pressay_sync_transaction_id() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     IF TG_OP = 'INSERT' THEN
       NEW.transaction_id := COALESCE(NEW.transaction_id, NEW.payment_id);
       NEW.payment_id := COALESCE(NEW.payment_id, NEW.transaction_id);
     ELSIF NEW.transaction_id IS NOT DISTINCT FROM OLD.transaction_id THEN
       NEW.transaction_id := NEW.payment_id;
     ELSIF NEW.payment_id IS NOT DISTINCT FROM OLD.payment_id THEN
       NEW.payment_id := NEW.transaction_id;
     END IF;
     RETURN NEW;
   END $$`,
  ...transactionTables.flatMap((table) => [
    `ALTER TABLE ${table} ADD COLUMN transaction_id uuid,
       ADD CONSTRAINT ${table}_transaction_id_fkey FOREIGN KEY (transaction_id)
         REFERENCES billing_payments(id) ON DELETE RESTRICT NOT VALID,
       ADD CONSTRAINT ${table}_transaction_ids_match CHECK
         (transaction_id IS NOT DISTINCT FROM payment_id) NOT VALID`,
    // PostgreSQL sorts by name to ensure that the old columns are filled in before generating the source_key of the grant.
    `CREATE TRIGGER billing_align_transaction_ids BEFORE INSERT OR UPDATE ON ${table}
       FOR EACH ROW EXECUTE FUNCTION pressay_sync_transaction_id()`,
  ]),
  ...requiredTransactionTables.map(
    (table) =>
      `ALTER TABLE ${table} ADD CONSTRAINT ${table}_transaction_required CHECK (transaction_id IS NOT NULL) NOT VALID`,
  ),
  `ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_transaction_basis CHECK (
     (basis='payment' AND transaction_id IS NOT NULL AND store_transaction_id IS NULL) OR
     (basis IN ('store_transaction','store_extension') AND transaction_id IS NULL AND order_id IS NULL AND store_transaction_id IS NOT NULL)
   ) NOT VALID`,
];

export const backfillBillingTransactionIds = transactionTables.map(
  (table) =>
    `UPDATE ${table} SET transaction_id=payment_id WHERE transaction_id IS NULL AND payment_id IS NOT NULL`,
);

export const indexBillingTransactionIds = [
  'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS billing_grants_transaction_id_key ON billing_grants(transaction_id)',
  "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS billing_tax_entries_transaction_sale_idx ON billing_tax_entries(transaction_id) WHERE kind='sale'",
];

export const validateBillingTransactionIds = [
  ...transactionTables.flatMap((table) => [
    `ALTER TABLE ${table} VALIDATE CONSTRAINT ${table}_transaction_id_fkey`,
    `ALTER TABLE ${table} VALIDATE CONSTRAINT ${table}_transaction_ids_match`,
  ]),
  ...requiredTransactionTables.map(
    (table) => `ALTER TABLE ${table} VALIDATE CONSTRAINT ${table}_transaction_required`,
  ),
  'ALTER TABLE billing_grants VALIDATE CONSTRAINT billing_grants_transaction_basis',
  'ALTER TABLE billing_grants ADD CONSTRAINT billing_grants_transaction_id_key UNIQUE USING INDEX billing_grants_transaction_id_key',
];

// After the old process exits and rolls back the window, the name is changed in-situ within the same transaction. The transaction ID, foreign key targets, and historical order references are retained.
export const contractBillingTableNames = [
  // Maintain the original fulfillment key format, and the triggered event should only be taken from the official list of UUIDs.
  `CREATE OR REPLACE FUNCTION billing_grant_source_key() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     IF NEW.basis='payment' AND NEW.source_key='' THEN
       NEW.source_key := 'stripe:payment:' || NEW.transaction_id::text;
     END IF;
     RETURN NEW;
   END $$`,
  ...requiredTransactionTables.flatMap((table) => [
    `ALTER TABLE ${table} ALTER COLUMN transaction_id SET NOT NULL`,
    `ALTER TABLE ${table} DROP CONSTRAINT ${table}_transaction_required`,
  ]),
  ...transactionTables.flatMap((table) => [
    `DROP TRIGGER billing_align_transaction_ids ON ${table}`,
    `ALTER TABLE ${table} DROP COLUMN payment_id`,
  ]),
  'DROP FUNCTION pressay_sync_transaction_id()',
  'DROP VIEW billing_transactions, billing_store_orders',
  'ALTER TABLE billing_payments RENAME TO billing_transactions',
  'ALTER TABLE billing_store_purchases RENAME TO billing_store_orders',
  'DROP TRIGGER pressay_legacy_transaction_snapshot ON billing_transactions',
  'DROP FUNCTION pressay_legacy_transaction_snapshot()',
];
