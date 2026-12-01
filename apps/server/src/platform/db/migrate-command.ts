import { getPool } from './database.js';
import { listPendingPostgresMigrations, runPostgresMigrations } from './migrations.js';
import { getServerEnv } from '../../config/env.js';

/**
 * Independent migration entry (the release procedure「Container Release Transaction」Step 4).
 *
 * The publisher runs it as a one-time task before the rolling update: `apply` performs all pending migrations.
 * `status` Read-only list of migrations to be performed, for the publisher to determine whether the release can be automatically rolled back.
 * The results are written to standard output as a single line JSON. The publisher only parses this line; the schema verification at the start of the process is not omitted.
 */
export type MigrateMode = 'apply' | 'status';

export interface MigrateResult {
  readonly mode: MigrateMode;
  readonly migrations: readonly string[];
}

export function parseMigrateMode(argv: readonly string[]): MigrateMode {
  const mode = argv[0] ?? 'apply';
  if (argv.length > 1 || (mode !== 'apply' && mode !== 'status')) {
    throw new Error('用法：migrate [apply|status]');
  }
  return mode;
}

export async function runMigrate(mode: MigrateMode): Promise<MigrateResult> {
  // Complete verification of the run configuration: The migration task shares the same ciphertext with the service. The configuration must be complete; it cannot rely solely on the connection string to run.
  getServerEnv();
  const pool = getPool();
  const migrations =
    mode === 'apply'
      ? await runPostgresMigrations(pool)
      : await listPendingPostgresMigrations(pool);
  return { mode, migrations };
}
