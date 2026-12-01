import type { PendingContraction } from './contractions.js';
import type { Migration } from './migrations.js';

/**
 * Zero-interruption migration check.
 *
 * During the release period, both new and old tasks are executed together with a library. When the migration is performed, the old tasks are still running, so the new migration can only provide backward-compatible extensions.
 * Deletion, renaming, type change, and tightening constraints can only occur during the contraction phase migration for references that are pending contraction registration.
 * Long-term locking notation (not allowed at any stage for indexes not created CONCURRENTLY on existing tables, and for constraints that are NOT VALID).
 * Migration of existing versions before the baseline is not checked: They have already been executed in production and will not be executed a second time.
 */
export const MIGRATION_SAFETY_BASELINE = '0069_client_event_audio_duration';

export interface MigrationSafetyViolation {
  readonly migration: string;
  readonly rule: string;
  readonly statement: string;
}

/** Only statements that can be executed during the contraction phase migration are allowed: executing the old version while it is still reading or writing will cause it to fail. */
const CONTRACT_ONLY: readonly (readonly [string, RegExp])[] = [
  ['drop-table', /\bDROP\s+TABLE\b/u],
  ['drop-column', /\bDROP\s+COLUMN\b/u],
  ['rename', /\bRENAME\b/u],
  ['alter-column-type', /\bALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE\b/u],
  ['set-not-null', /\bALTER\s+COLUMN\s+\S+\s+SET\s+NOT\s+NULL\b/u],
];

const ADD_NOT_NULL_COLUMN = /\bADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?("?\w+"?)\s+([^,]*)/gu;
const CREATE_INDEX =
  /\bCREATE\s+(UNIQUE\s+)?INDEX\s+(CONCURRENTLY\s+)?(IF\s+NOT\s+EXISTS\s+)?("?[\w.]+"?\s+)?ON\s+(ONLY\s+)?("?[\w.]+"?)/u;
const CREATE_TABLE = /\bCREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?("?[\w.]+"?)/gu;
const ADD_VALIDATED_CONSTRAINT = /\bADD\s+(CONSTRAINT\s+\S+\s+)?(CHECK|FOREIGN\s+KEY|UNIQUE)\b/u;

const normalize = (statement: string): string =>
  statement.replace(/\s+/gu, ' ').trim().toUpperCase();
const bare = (name: string): string => name.replaceAll('"', '').split('.').at(-1)!;

/** semver: comparison of major, minor, and patch updates; treating an illegal version as 0 will distort the deadline determination and result in immediate rejection. */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] => {
    if (!/^\d+\.\d+\.\d+$/u.test(value)) throw new Error(`版本号必须是 x.y.z：${value}`);
    return value.split('.').map(Number);
  };
  const a = parse(left);
  const b = parse(right);
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

export function checkMigrationSafety(
  migrations: readonly Migration[],
  contractions: readonly PendingContraction[],
  { version, baseline = MIGRATION_SAFETY_BASELINE }: { version: string; baseline?: string },
): MigrationSafetyViolation[] {
  const violations: MigrationSafetyViolation[] = [];
  const contractionByKey = new Map(contractions.map((entry) => [entry.key, entry]));
  const ids = new Set(migrations.map((migration) => migration.id));
  const contracted = new Set(migrations.map((migration) => migration.contract).filter(Boolean));
  const report = (migration: string, rule: string, statement = ''): void => {
    violations.push({ migration, rule, statement });
  };

  for (const entry of contractions) {
    if (!ids.has(entry.expand)) report(entry.key, 'contraction-unknown-expand');
    if (compareVersions(entry.safeAfter, entry.deadline) >= 0)
      report(entry.key, 'contraction-deadline-not-after-safe');
    if (!contracted.has(entry.key) && compareVersions(version, entry.deadline) >= 0)
      report(entry.key, 'contraction-overdue');
  }

  for (const migration of migrations) {
    if (migration.id <= baseline) continue;
    const contraction = migration.contract ? contractionByKey.get(migration.contract) : undefined;
    if (migration.contract && !contraction) report(migration.id, 'contract-unknown-key');
    if (contraction && compareVersions(version, contraction.safeAfter) < 0)
      report(migration.id, 'contract-before-safe-after');
    const createdHere = new Set<string>();
    for (const statement of migration.statements) {
      for (const match of normalize(statement).matchAll(CREATE_TABLE))
        createdHere.add(bare(match[2]!));
    }
    for (const statement of migration.statements) {
      const sql = normalize(statement);
      for (const [rule, pattern] of CONTRACT_ONLY) {
        if (pattern.test(sql) && !contraction) report(migration.id, rule, statement);
      }
      for (const match of sql.matchAll(ADD_NOT_NULL_COLUMN)) {
        const definition = match[3] ?? '';
        if (/\bNOT\s+NULL\b/u.test(definition) && !/\bDEFAULT\b/u.test(definition)) {
          report(migration.id, 'add-not-null-without-default', statement);
        }
      }
      if (
        ADD_VALIDATED_CONSTRAINT.test(sql) &&
        !/\b(NOT\s+VALID|USING\s+INDEX)\b/u.test(sql) &&
        !sql.startsWith('CREATE TABLE')
      ) {
        report(migration.id, 'constraint-without-not-valid', statement);
      }
      const index = CREATE_INDEX.exec(sql);
      if (index) {
        const concurrently = Boolean(index[2]);
        if (!concurrently && !createdHere.has(bare(index[6]!)))
          report(migration.id, 'index-without-concurrently', statement);
        if (concurrently && !migration.concurrent)
          report(migration.id, 'concurrently-inside-transaction', statement);
      }
      if (/\bDROP\s+INDEX\b/u.test(sql)) {
        if (!/\bDROP\s+INDEX\s+CONCURRENTLY\b/u.test(sql))
          report(migration.id, 'drop-index-without-concurrently', statement);
        else if (!migration.concurrent)
          report(migration.id, 'concurrently-inside-transaction', statement);
      }
    }
  }
  return violations;
}
