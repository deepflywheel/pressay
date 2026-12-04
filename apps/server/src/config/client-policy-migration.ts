import {
  CLIENT_VERSION_SCHEMA,
  CLIENT_POLICY_LINE_SCHEMA,
  type ClientKind,
  type ClientPolicyTable,
} from '@pressay/contracts';
import { z } from 'zod';

/**
 * The kinds that migration 0090 imports from the retired `DF_CLIENT_POLICY` configuration.
 * Frozen: 0090's CHECK constraint only admits these five, so later kinds (pressay-harmony, added by
 * migration 0106) must never flow into this import; they get their own rows in their own migration.
 */
const LEGACY_CLIENT_KINDS = [
  'pressay-macos',
  'pressay-windows',
  'pressay-ios',
  'pressay-android-play',
  'pressay-android-direct',
] as const satisfies readonly ClientKind[];

export function parseClientPolicyTable(raw: string): ClientPolicyTable {
  const legacyLine = z
    .object({
      minimumVersion: CLIENT_VERSION_SCHEMA.nullish(),
      recommendedVersion: CLIENT_VERSION_SCHEMA.nullish(),
    })
    .strict();
  const values = z
    .partialRecord(z.enum([...LEGACY_CLIENT_KINDS, 'pressay-android']), legacyLine)
    .parse(JSON.parse(raw));
  const table: ClientPolicyTable = {};
  for (const kind of LEGACY_CLIENT_KINDS) {
    const previous =
      values[kind] ?? (kind.startsWith('pressay-android-') ? values['pressay-android'] : undefined);
    // The old configuration without hard lines implies support for versions starting from 0.0.0. There is no recommended upgrade interval when there are no soft lines.
    const minimumVersion = previous?.minimumVersion ?? '0.0.0';
    table[kind] = CLIENT_POLICY_LINE_SCHEMA.parse({
      minimumVersion,
      recommendedVersion: previous?.recommendedVersion ?? minimumVersion,
    });
  }
  return table;
}
