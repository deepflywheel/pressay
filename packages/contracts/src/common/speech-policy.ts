import { z } from 'zod';

import { withContractFieldInvariant } from './field-semantics.js';

/**
 * Account-level provider preference: `auto` or a forward-compatible opaque provider ID.
 * The client may receive an ID that is not recognized by their code, and it should only be displayed as "Auto" at the lowest level, without any errors reported.
 */
export const SPEECH_PROVIDER_AUTO = 'auto' as const;

/** Provider ID is an opaque string; `auto` is reserved for account preferences, not a provider ID. */
export const SPEECH_PROVIDER_ID_SCHEMA = withContractFieldInvariant(
  z
    .string()
    .min(1)
    .max(64)
    .refine((id) => id !== SPEECH_PROVIDER_AUTO, 'auto 不是 provider id'),
  'speech.provider-id-excludes-auto',
);
export type SpeechProviderId = z.infer<typeof SPEECH_PROVIDER_ID_SCHEMA>;

export const PREFERRED_SPEECH_PROVIDER_SCHEMA = z.union([
  z.literal(SPEECH_PROVIDER_AUTO),
  SPEECH_PROVIDER_ID_SCHEMA,
]);
export type PreferredSpeechProvider = z.infer<typeof PREFERRED_SPEECH_PROVIDER_SCHEMA>;

/**
 * The Admin directory displays vendor connection requirements; not used as client request parameters for creating runs.
 * The client declares the protocols it can fully support using supportedProviderIds, and the adapter sets up handshake authentication based on the grant.
 */
export const SPEECH_CLIENT_CAPABILITY_SCHEMA = z.enum(['websocket_headers']);
export type SpeechClientCapability = z.infer<typeof SPEECH_CLIENT_CAPABILITY_SCHEMA>;

/**
 * User-visible provider catalog items: Only contain privacy transparency and required selection facts.
 * No models, endpoints, keys, or internal health information.
 */
export const SPEECH_PROVIDER_DIRECTORY_ITEM_SCHEMA = z.object({
  id: SPEECH_PROVIDER_ID_SCHEMA,
  displayName: z.string().min(1).max(120),
  /** User-readable descriptions of audio processing locations, such as "United States" and "Beijing, China". */
  processingRegion: z.string().min(1).max(120),
  /** Data region code, used for client-side grouping display; routing decisions are still only on the server side. */
  dataRegion: z.enum(['us', 'eu', 'apac', 'cn']),
  /** provider-side original audio remains confidential. */
  audioRetention: z.string().min(1).max(500),
  /** Disclosure of whether/s how audio is used for training by the provider. */
  trainingUse: z.string().min(1).max(500),
  privacyPolicyUrl: z.string().url(),
  /** Can be considered as an Auto candidate; false indicates that the user must explicitly select it. */
  autoEligible: z.boolean(),
});
export type SpeechProviderDirectoryItem = z.infer<typeof SPEECH_PROVIDER_DIRECTORY_ITEM_SCHEMA>;

/** Provider Strategy Snapshot: Minimum structure for Admin start/stop responses and audits before/after. */
export const SPEECH_PROVIDER_POLICY_SNAPSHOT_SCHEMA = z.object({
  enabledProviderIds: z.array(SPEECH_PROVIDER_ID_SCHEMA),
  revision: z.number().int().nonnegative(),
});
export type SpeechProviderPolicySnapshot = z.infer<typeof SPEECH_PROVIDER_POLICY_SNAPSHOT_SCHEMA>;
