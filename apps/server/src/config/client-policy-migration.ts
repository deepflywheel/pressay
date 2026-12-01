import {
  CLIENT_KINDS,
  CLIENT_VERSION_SCHEMA,
  CLIENT_POLICY_LINE_SCHEMA,
  type ClientPolicyTable,
} from '@pressay/contracts';
import { z } from 'zod';

export function parseClientPolicyTable(raw: string): ClientPolicyTable {
  const legacyLine = z
    .object({
      minimumVersion: CLIENT_VERSION_SCHEMA.nullish(),
      recommendedVersion: CLIENT_VERSION_SCHEMA.nullish(),
    })
    .strict();
  const values = z
    .partialRecord(z.enum([...CLIENT_KINDS, 'pressay-android']), legacyLine)
    .parse(JSON.parse(raw));
  const table: ClientPolicyTable = {};
  for (const kind of CLIENT_KINDS) {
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
