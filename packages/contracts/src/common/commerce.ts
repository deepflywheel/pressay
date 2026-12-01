import { z } from 'zod';

export const ENTITLEMENT_SOURCE_SCHEMA = z.enum(['free', 'pro']);
export type EntitlementSource = z.infer<typeof ENTITLEMENT_SOURCE_SCHEMA>;

/**
 * The unique expression of business facts on wire: only "where the quota comes from".
 *
 * Price and "whether the checkout is open" are not here: Writing 12 / 120 as a literal value in the contract means that price adjustments require changes to the contract.
 * Update the client and release a new version; while `checkoutAvailable` remains false until payment is enabled, it is a field with only one value.
 * Both are listed on the website—it is originally a display area for prices and checkout. Changing the price should not surprise the five clients.
 */
export const COMMERCE_ENTITLEMENT_SCHEMA = z.object({
  source: ENTITLEMENT_SOURCE_SCHEMA,
});
export type CommerceEntitlement = z.infer<typeof COMMERCE_ENTITLEMENT_SCHEMA>;

export const CLIENT_PLATFORM_SCHEMA = z.enum(['web', 'macos', 'windows', 'ios', 'android']);
export type ClientPlatform = z.infer<typeof CLIENT_PLATFORM_SCHEMA>;

/**
 * Measurement scope (entities/{usage-record,cost-record}.md `feature`): It indicates which function initiated the particular operation.
 * `dictionary` It only records costs and does not enter the quota pool, therefore it does not fall within the scope of UsageRecord.
 * The value range can be found in `the product behavior` "Quota Measurement".
 */
export const USAGE_FEATURE_SCHEMA = z.enum(['dictate', 'command', 'dictionary']);
export type UsageFeature = z.infer<typeof USAGE_FEATURE_SCHEMA>;

export const USAGE_RECORD_FEATURE_SCHEMA = z.enum(['dictate', 'command']);
export type UsageRecordFeature = z.infer<typeof USAGE_RECORD_FEATURE_SCHEMA>;
