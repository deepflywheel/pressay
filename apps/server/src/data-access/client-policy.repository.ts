import {
  CLIENT_POLICY_LINE_SCHEMA,
  type ClientKind,
  type ClientPolicyLine,
} from '@pressay/contracts';
import { getPool } from '../platform/db/database.js';

const columns = 'minimum_version AS "minimumVersion", recommended_version AS "recommendedVersion"';

export async function readClientPolicy(kind: ClientKind): Promise<ClientPolicyLine> {
  const result = await getPool().query(
    `SELECT ${columns} FROM client_version_policies WHERE kind=$1`,
    [kind],
  );
  return CLIENT_POLICY_LINE_SCHEMA.parse(result.rows[0]);
}

export async function saveClientPolicy(kind: ClientKind, line: ClientPolicyLine): Promise<void> {
  await getPool().query(
    `INSERT INTO client_version_policies (kind, minimum_version, recommended_version)
    VALUES ($1,$2,$3) ON CONFLICT (kind) DO UPDATE SET minimum_version=EXCLUDED.minimum_version,
    recommended_version=EXCLUDED.recommended_version`,
    [kind, line.minimumVersion, line.recommendedVersion],
  );
}
