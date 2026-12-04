import { z } from 'zod';
import type { ClientPlatform } from './commerce.js';
import { withContractFieldInvariant } from './field-semantics.js';

export const CLIENT_KINDS = [
  'pressay-macos',
  'pressay-windows',
  'pressay-ios',
  'pressay-android-play',
  'pressay-android-direct',
  'pressay-harmony',
] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

export const CLIENT_KIND_PLATFORM = {
  'pressay-macos': 'macos',
  'pressay-windows': 'windows',
  'pressay-ios': 'ios',
  'pressay-android-play': 'android',
  'pressay-android-direct': 'android',
  // HarmonyOS reports as the android platform everywhere else in the product (plans, store, quota).
  'pressay-harmony': 'android',
} as const satisfies Record<ClientKind, Exclude<ClientPlatform, 'web'>>;
export type InstalledClientPlatform = (typeof CLIENT_KIND_PLATFORM)[ClientKind];

export const CLIENT_DOWNLOAD_URLS = {
  'pressay-macos': 'https://pressay.ai/en/download/',
  'pressay-windows': 'https://pressay.ai/en/download/',
  'pressay-ios': 'https://apps.apple.com/app/id6793432219',
  'pressay-android-play': 'https://play.google.com/store/apps/details?id=com.deepflywheel.pressay',
  'pressay-android-direct': 'https://pressay.ai/en/download/',
  'pressay-harmony': 'https://pressay.ai/en/download/',
} as const satisfies Record<ClientKind, string>;

export const CLIENT_VERSION_SCHEMA = z
  .string()
  .regex(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?![\s\S])/u);

/** The version segment has no leading zeros. First, compare the length, and then compare the digits character by character to avoid losing precision in large integers. */
export function compareClientVersions(left: string, right: string): number {
  const target = right.split('.');
  for (const [index, part] of left.split('.').entries()) {
    const other = target[index]!;
    if (part.length !== other.length) return part.length - other.length;
    if (part !== other) return part < other ? -1 : 1;
  }
  return 0;
}

/** Version self-prefication. The header names on the Node/Fastify side are all in lowercase. */
export const DF_CLIENT_HEADER = 'x-df-client';
export const DF_CLIENT_CAPABILITIES_HEADER = 'x-df-client-capabilities';
export const QUOTA_BACKUP_CAPABILITY = 'quota-backup';

export interface ClientIdentity {
  readonly kind: ClientKind;
  readonly version: string;
}

/** Assemble `X-DF-Client` header values. */
export function formatClientHeader(identity: ClientIdentity): string {
  return `${identity.kind}/${identity.version}`;
}

/**
 * Parsing header values; invalid shape, treated as unreported (return null), released by the adjudication side according to product registration.
 * The 'kind' is a closed enumeration: Unknown 'kind' is also treated as unreported, rather than guessing the closest one.
 */
export function parseClientHeader(value: string | null | undefined): ClientIdentity | null {
  if (!value) return null;
  const separator = value.indexOf('/');
  if (separator <= 0) return null;
  const name = value.slice(0, separator);
  const kind = name === 'pressay-android' ? 'pressay-android-direct' : name;
  const version = value.slice(separator + 1);
  if (!(CLIENT_KINDS as readonly string[]).includes(kind)) return null;
  if (!CLIENT_VERSION_SCHEMA.safeParse(version).success) return null;
  return { kind: kind as ClientKind, version };
}

export const CLIENT_POLICY_STATUSES = ['supported', 'deprecated', 'unsupported'] as const;
export type ClientPolicyStatus = (typeof CLIENT_POLICY_STATUSES)[number];
export const CLIENT_POLICY_STATUS_SCHEMA = z.enum(CLIENT_POLICY_STATUSES);

export const CLIENT_POLICY_LINE_FIELDS_SCHEMA = z
  .object({
    minimumVersion: CLIENT_VERSION_SCHEMA,
    recommendedVersion: CLIENT_VERSION_SCHEMA,
  })
  .strict();
function orderedLines<T extends z.ZodType<{ minimumVersion: string; recommendedVersion: string }>>(
  schema: T,
) {
  return withContractFieldInvariant(
    schema.refine(
      (line) => compareClientVersions(line.minimumVersion, line.recommendedVersion) <= 0,
      'minimumVersion 不得高于 recommendedVersion',
    ),
    'client-policy.version-lines',
  );
}
export const CLIENT_POLICY_LINE_SCHEMA = orderedLines(CLIENT_POLICY_LINE_FIELDS_SCHEMA);
export const CLIENT_POLICY_LINE_RESPONSE_SCHEMA = orderedLines(
  CLIENT_POLICY_LINE_FIELDS_SCHEMA.strip(),
);

export type ClientPolicyLine = z.infer<typeof CLIENT_POLICY_LINE_SCHEMA>;
export type ClientPolicyTable = Partial<Record<ClientKind, ClientPolicyLine>>;

export const CLIENT_POLICY_DECISION_SCHEMA = z.object({
  status: CLIENT_POLICY_STATUS_SCHEMA,
  minimumVersion: CLIENT_VERSION_SCHEMA,
  recommendedVersion: CLIENT_VERSION_SCHEMA,
});
export type ClientPolicyDecision = z.infer<typeof CLIENT_POLICY_DECISION_SCHEMA>;

/** `GET /api/client-policy` Response (Contract CLIENT_POLICY). */
export const CLIENT_POLICY_SCHEMA = CLIENT_POLICY_DECISION_SCHEMA.extend({
  downloadUrl: withContractFieldInvariant(
    z
      .string()
      .url()
      .refine((value) => value.startsWith('https://'), '必须为 HTTPS URL'),
    'client-policy.download-url',
  ),
});
export type ClientPolicy = z.infer<typeof CLIENT_POLICY_SCHEMA>;

/** The caller must first verify their identity and read the policies configured for this channel. */
export function resolveClientPolicy(
  identity: ClientIdentity,
  line: ClientPolicyLine,
): ClientPolicy {
  let status: ClientPolicyStatus = 'supported';
  if (compareClientVersions(identity.version, line.minimumVersion) < 0) status = 'unsupported';
  else if (compareClientVersions(identity.version, line.recommendedVersion) < 0)
    status = 'deprecated';
  return { ...line, status, downloadUrl: CLIENT_DOWNLOAD_URLS[identity.kind] };
}
