import {
  contractDocumentPath,
  hasContractDocuments,
} from '../../../../packages/contracts/testing/documentation.mjs';
import { randomUUID } from 'node:crypto';
import { POSTGRES_MIGRATIONS, runPostgresMigrations } from '../../src/platform/db/migrations.js';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env['NODE_ENV'] = 'development';

import { parseEntityDocument } from '../../../../scripts/toolchain/scripts/contracts/grammar.mjs';
import {
  startEmbeddedPostgres,
  type EmbeddedPostgresDatabase,
} from '../helpers/embedded-postgres.js';

/**
 * Entity Contract Reconciliation (the contract verification rules "Validation Layer").
 *
 * Create a schema on embedded-postgres using a real migration chain, then read information_schema and
 * pg_constraint, compares each entity, column, and constraint in the entities/*.md parsed by grammar.mjs.
 * Adding an extra column to the document, creating an additional table for migration, or changes in default values or nullability are all failures here.
 */

/**
 * The company's Mail Package uses `CREATE TABLE IF NOT EXISTS` to lazily create tables that do not participate in the product migration chain during runtime.
 *
 * The production environment `mailIdempotencyDatabaseUrl` defaults to the product `DATABASE_URL`.
 * So it does indeed reside in the Pressay production library, but it is **structurally** invisible to this reconciliation.
 * The schema here is created by the product migration chain on embedded-postgres. Lazy table creation will never occur.
 * Not "no one cares if the test fails", but "the test cannot be captured".
 * Therefore, there is another test case to compare the actual table created for the mail package with this list.
 */
const RUNTIME_EXTERNAL_TABLES = new Set(['mail_idempotency']);

/** Migration executor's own registration table, declared to be excluded in the responsibilities and boundaries of entities/README.md. */
const EXCLUDED_TABLES = new Set(['schema_migrations', ...RUNTIME_EXTERNAL_TABLES]);

/** Entity type marker → information_schema.columns.data_type. */
const ENTITY_TYPE_TO_PG: Record<string, string> = {
  uuid: 'uuid',
  text: 'text',
  bytea: 'bytea',
  int: 'integer',
  bigint: 'bigint',
  boolean: 'boolean',
  timestamptz: 'timestamp with time zone',
  jsonb: 'jsonb',
  array: 'ARRAY',
};

const ON_DELETE_BY_CONFDELTYPE: Record<string, string> = {
  a: 'restrict',
  r: 'restrict',
  c: 'cascade',
  n: 'set null',
};

interface DocField {
  name: string;
  type: { kind: string; name?: string; values?: string[]; item?: { kind: string; name?: string } };
  nullable: boolean;
  default: string | null;
}

interface DocEntity {
  name: string;
  identity: {
    primaryKey: string[];
    persistence: { engine: string; table: string };
  };
  fields: DocField[];
  constraints: {
    unique: string[][];
    foreignKeys: { column: string; table: string; referencedColumn: string; onDelete: string }[];
    checks: string[];
  };
}

interface ColumnRow {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: 'YES' | 'NO';
  column_default: string | null;
  udt_name: string;
}

interface ConstraintRow {
  table_name: string;
  conname: string;
  contype: 'p' | 'u' | 'f' | 'c';
  confdeltype: string | null;
  definition: string;
  columns: string[];
  ref_table: string | null;
  ref_columns: string[] | null;
}

/** Remove `::type` conversion (including multi-word types like `timestamp with time zone`). */
function stripCasts(text: string): string {
  return text.replace(/::[a-z_]+(?: [a-z_]+)*(?:\[\])?/gu, '');
}

/** Remove the outermost pair of parentheses, and continue the loop until it is no longer entirely enclosed by a pair of parentheses. */
function stripOuterParens(text: string): string {
  let current = text.trim();
  for (;;) {
    if (!current.startsWith('(') || !current.endsWith(')')) return current;
    let depth = 0;
    for (let index = 0; index < current.length; index += 1) {
      if (current[index] === '(') depth += 1;
      if (current[index] === ')') depth -= 1;
      if (depth === 0 && index < current.length - 1) return current;
    }
    current = current.slice(1, -1).trim();
  }
}

/** CHECK expression normalization: remove CHECK prefix, remove cast, remove outer parentheses, press space. */
function normaliseCheck(definition: string): string {
  const body = definition.replace(/^CHECK\s*/iu, '');
  return stripOuterParens(stripCasts(body)).replace(/\s+/gu, ' ').trim();
}

/** Column default values normalization: `'free'::text` → `free`, `0` → `0`, `now()` → `now()`. */
function normaliseDefault(value: string | null): string | null {
  if (value === null) return null;
  const stripped = stripCasts(value).trim();
  const quoted = /^'(.*)'$/u.exec(stripped);
  return quoted ? (quoted[1] as string).replace(/''/gu, "'") : stripped;
}

/** Parse `col IN (...)` / `col = ANY (ARRAY[...])` enumeration states from normalized CHECK. */
function parseEnumCheck(normalised: string): { column: string; values: string[] } | null {
  const anyForm = /^"?(\w+)"? = ANY \(ARRAY\[(.*)\]\)$/u.exec(normalised);
  const inForm = /^(\w+) IN \((.*)\)$/u.exec(normalised);
  const match = anyForm ?? inForm;
  if (!match) return null;
  const values = [...(match[2] as string).matchAll(/'((?:[^']|'')*)'/gu)].map((m) =>
    (m[1] as string).replace(/''/gu, "'"),
  );
  return { column: match[1] as string, values };
}

function sortedSet(values: readonly string[]): string[] {
  return [...values].sort();
}

function columnSetKey(columns: readonly string[]): string {
  return sortedSet(columns).join(',');
}

function loadEntityDocs(retired = false): DocEntity[] {
  const entities: DocEntity[] = [];
  const directory = contractDocumentPath('entities');
  for (const file of readdirSync(directory).sort()) {
    if (
      !file.endsWith('.md') ||
      file === 'README.md' ||
      file.startsWith('_retired-') !== retired ||
      (file.startsWith('_') && !retired)
    )
      continue;
    const text = readFileSync(join(directory, file), 'utf8');
    const document = parseEntityDocument(text, file) as { entities: DocEntity[] };
    entities.push(...document.entities);
  }
  return entities;
}

let database: EmbeddedPostgresDatabase;
type Schema = Awaited<ReturnType<typeof readSchema>>;
let currentSchema: Schema;
let previousSchema: Schema;
const retiredEntities = hasContractDocuments ? loadEntityDocs(true) : [];
let tables: Set<string>;
const allEntities = hasContractDocuments ? loadEntityDocs() : [];
const entities = allEntities.filter(
  (entity) => entity.identity.persistence.engine === 'PostgreSQL',
);

beforeAll(async () => {
  database = await startEmbeddedPostgres({ migrate: 'preContraction' });
  previousSchema = await readSchema();
  await runPostgresMigrations(database.pool);
  currentSchema = await readSchema();
  tables = currentSchema.tables;
}, 120_000);

async function readSchema() {
  const { pool } = database;

  const tableRows = await pool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  const tables = new Set(tableRows.rows.map((row) => row.table_name));

  const columnRows = await pool.query<ColumnRow>(
    `SELECT table_name, column_name, data_type, is_nullable, column_default, udt_name
     FROM information_schema.columns WHERE table_schema = 'public'
     ORDER BY table_name, ordinal_position`,
  );
  const columnsByTable = new Map<string, Map<string, ColumnRow>>();
  for (const row of columnRows.rows) {
    const columns = columnsByTable.get(row.table_name) ?? new Map<string, ColumnRow>();
    columns.set(row.column_name, row);
    columnsByTable.set(row.table_name, columns);
  }

  const constraintRows = await pool.query<ConstraintRow>(
    `SELECT c.conrelid::regclass::text AS table_name,
            c.conname,
            c.contype,
            c.confdeltype,
            pg_get_constraintdef(c.oid) AS definition,
            (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
               FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ordinality)
               JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)::text[] AS columns,
            CASE WHEN c.confrelid = 0 THEN NULL ELSE c.confrelid::regclass::text END AS ref_table,
            (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
               FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ordinality)
               JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum)::text[] AS ref_columns
     FROM pg_constraint c
     WHERE c.connamespace = 'public'::regnamespace AND c.contype IN ('p', 'u', 'f', 'c')
     ORDER BY table_name, c.conname`,
  );
  const constraintsByTable = new Map<string, ConstraintRow[]>();
  for (const row of constraintRows.rows) {
    const list = constraintsByTable.get(row.table_name) ?? [];
    list.push(row);
    constraintsByTable.set(row.table_name, list);
  }
  return { tables, columnsByTable, constraintsByTable };
}

afterAll(async () => {
  await database?.stop();
});

describe.skipIf(!hasContractDocuments)('实体集合闭合（投影一致与集合闭合）', () => {
  it('每张 public 表都有 Entity 文档，每份文档的表都存在', () => {
    const documented = new Set(entities.map((entity) => entity.identity.persistence.table));
    const actual = [...tables].filter((table) => !EXCLUDED_TABLES.has(table));

    expect(sortedSet(actual)).toEqual(sortedSet([...documented]));
  });

  it('Mail Package 运行时自建表与职责边界声明一致', () => {
    // The mail package has added a lazy table creation mechanism, but it fails when updating the responsibilities with entities/README.md.
    const source = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.resolve('@deepflywheel/mail'))),
        'idempotency-postgres.js',
      ),
      'utf8',
    );
    const created = new Set(
      [...source.matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)/gu)].map((match) => match[1]!),
    );

    expect(sortedSet([...created])).toEqual(sortedSet([...RUNTIME_EXTERNAL_TABLES]));

    // Exclude cases where the owner must be declared, not simply skipped unnoticed.
    const boundaryPath = contractDocumentPath('entities', 'README.md');
    const boundary = readFileSync(boundaryPath, 'utf8');
    const mailDirectory = fileURLToPath(new URL('../../../../packages/mail/', import.meta.url));
    const mailLink = relative(dirname(boundaryPath), mailDirectory).split(sep).join('/');
    for (const table of created) {
      expect(boundary).toContain(table);
      expect(boundary).toContain(`[\`@deepflywheel/mail\`](${mailLink}/)`);
    }
  });

  it('持久化引擎闭合，浏览器实体由官网契约对账验证', () => {
    const browser = allEntities.filter(
      (entity) => entity.identity.persistence.engine !== 'PostgreSQL',
    );

    expect(
      browser.map((entity) => [entity.name, entity.identity.persistence.engine]).sort(),
    ).toEqual([['DesktopLoginContext', 'sessionStorage']]);
  });
});

describe.skipIf(!hasContractDocuments)('实体列与约束对账（文档事实源与统一语法）', () => {
  it('checks retired contracts against the schema before 0112 and requires their removal', () => {
    expect(retiredEntities.map((entity) => entity.identity.persistence.table).sort()).toEqual([
      'billing_commands',
      'quota_overrides',
    ]);
    for (const entity of retiredEntities)
      expect(tables.has(entity.identity.persistence.table)).toBe(false);
  });
  for (const entity of [...entities, ...retiredEntities]) {
    const table = entity.identity.persistence.table;

    it(`实体 ${entity.name} 的字段及约束与数据库表 ${table} 一致`, () => {
      const { columnsByTable, constraintsByTable } = retiredEntities.includes(entity)
        ? previousSchema
        : currentSchema;
      const mismatches: string[] = [];
      const actualColumns = columnsByTable.get(table) ?? new Map<string, ColumnRow>();
      const constraints = constraintsByTable.get(table) ?? [];

      // Column collection: Names must correspond one-to-one, with no order requirement.
      const docColumnNames = entity.fields.map((field) => field.name);
      const actualColumnNames = [...actualColumns.keys()];
      for (const name of docColumnNames) {
        if (!actualColumns.has(name))
          mismatches.push(`${entity.name}.${name}: doc says column exists, schema says absent`);
      }
      for (const name of actualColumnNames) {
        if (!docColumnNames.includes(name))
          mismatches.push(`${entity.name}.${name}: doc says absent, schema says column exists`);
      }

      // Column: Type, Nullable, Default Value; Enumeration columns require a check with the same value.
      const checks = constraints.filter((row) => row.contype === 'c');
      const enumMatchedChecks = new Set<string>();
      for (const field of entity.fields) {
        const actual = actualColumns.get(field.name);
        if (!actual) continue;
        const label = `${entity.name}.${field.name}`;

        const docType = field.type.kind === 'enum' ? 'text' : (field.type.name ?? field.type.kind);
        const expectedPgType = ENTITY_TYPE_TO_PG[docType];
        if (expectedPgType !== actual.data_type) {
          mismatches.push(`${label}: doc says ${docType}, schema says ${actual.data_type}`);
        }
        if (field.type.kind === 'array') {
          const item = field.type.item?.name;
          const udt = item === 'text' ? '_text' : item === 'uuid' ? '_uuid' : null;
          if (udt === null || actual.udt_name !== udt) {
            mismatches.push(
              `${label}: doc says ${item ?? 'unknown'}[], schema says ${actual.udt_name}`,
            );
          }
        }

        const actualNullable = actual.is_nullable === 'YES';
        if (field.nullable !== actualNullable) {
          mismatches.push(
            `${label}: doc says ${field.nullable ? '可空' : 'NOT NULL'}, schema says ${actualNullable ? 'NULL' : 'NOT NULL'}`,
          );
        }

        const actualDefault = normaliseDefault(actual.column_default);
        if (normaliseDefault(field.default) !== actualDefault) {
          mismatches.push(
            `${label}: doc says default ${field.default ?? '无'}, schema says default ${actualDefault ?? '无'}`,
          );
        }

        if (field.type.kind === 'enum') {
          const wanted = sortedSet(field.type.values ?? []);
          const matched = checks.find((row) => {
            const parsed = parseEnumCheck(normaliseCheck(row.definition));
            return (
              parsed !== null &&
              parsed.column === field.name &&
              columnSetKey(parsed.values) === wanted.join(',')
            );
          });
          if (matched) enumMatchedChecks.add(matched.conname);
          else {
            const present = checks
              .map((row) => parseEnumCheck(normaliseCheck(row.definition)))
              .filter((parsed) => parsed !== null && parsed.column === field.name)
              .map((parsed) => (parsed as { values: string[] }).values.join('|'));
            mismatches.push(
              `${label}: doc says enum(${wanted.join('|')}), schema says ${present.length > 0 ? `enum(${present.join(' / ')})` : 'no CHECK'}`,
            );
          }
        }
      }

      // Primary key.
      const pkey = constraints.find((row) => row.contype === 'p');
      const actualPkey = pkey ? columnSetKey(pkey.columns) : '';
      if (columnSetKey(entity.identity.primaryKey) !== actualPkey) {
        mismatches.push(
          `${entity.name}.主键: doc says (${entity.identity.primaryKey.join(', ')}), schema says (${pkey?.columns.join(', ') ?? '无'})`,
        );
      }

      // Unique constraint: A set of sets.
      const docUnique = sortedSet(entity.constraints.unique.map(columnSetKey));
      const actualUnique = sortedSet(
        constraints.filter((row) => row.contype === 'u').map((row) => columnSetKey(row.columns)),
      );
      if (docUnique.join(';') !== actualUnique.join(';')) {
        mismatches.push(
          `${entity.name}.唯一: doc says [${docUnique.join('; ')}], schema says [${actualUnique.join('; ')}]`,
        );
      }

      // Foreign Key: Column → Table.Column, Deletion Semantics.
      const fkKey = (fk: {
        column: string;
        table: string;
        referencedColumn: string;
        onDelete: string;
      }): string => `${fk.column} → ${fk.table}.${fk.referencedColumn}，${fk.onDelete}`;
      const docForeignKeys = sortedSet(entity.constraints.foreignKeys.map(fkKey));
      const actualForeignKeys = sortedSet(
        constraints
          .filter((row) => row.contype === 'f')
          .map((row) =>
            fkKey({
              column: row.columns.join('+'),
              table: row.ref_table ?? '?',
              referencedColumn: (row.ref_columns ?? []).join('+'),
              onDelete: ON_DELETE_BY_CONFDELTYPE[row.confdeltype ?? 'a'] ?? row.confdeltype ?? '?',
            }),
          ),
      );
      if (docForeignKeys.join(';') !== actualForeignKeys.join(';')) {
        mismatches.push(
          `${entity.name}.外键: doc says [${docForeignKeys.join('; ')}], schema says [${actualForeignKeys.join('; ')}]`,
        );
      }

      // Check constraints: CHECK statements for matching enum columns no longer appear as "check" lines; the rest are word-for-word (normalized) counterparts.
      const docChecks = sortedSet(entity.constraints.checks.map(normaliseCheck));
      const actualChecks = sortedSet(
        checks
          .filter((row) => !enumMatchedChecks.has(row.conname))
          .map((row) => normaliseCheck(row.definition)),
      );
      if (docChecks.join(';') !== actualChecks.join(';')) {
        mismatches.push(
          `${entity.name}.检查: doc says [${docChecks.join('; ')}], schema says [${actualChecks.join('; ')}]`,
        );
      }

      expect(mismatches).toEqual([]);
    });
  }
});

it('[events.stop-to-delivery-column] 新列迁移保留历史为 null 且拒绝负值', async () => {
  const client = await database.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE client_events DROP COLUMN stop_key_to_delivery_ms');
    const userId = randomUUID();
    const id = randomUUID();
    await client.query(
      "INSERT INTO users (id,email,created_at) VALUES ($1,'delivery-migration@pressay.ai',now())",
      [userId],
    );
    await client.query(
      `INSERT INTO client_events (id,user_id,name,mode,created_at)
      VALUES ($1,$2,'run_editable_inserted','dictation',now())`,
      [id, userId],
    );
    const migration = POSTGRES_MIGRATIONS.find((item) => item.id === '0045_client_events');
    const statement = migration!.statements.find((sql) =>
      sql.includes('ADD COLUMN stop_key_to_delivery_ms'),
    );

    expect(statement).toBeDefined();

    await client.query(statement!);

    expect(
      (await client.query('SELECT stop_key_to_delivery_ms FROM client_events WHERE id = $1', [id]))
        .rows,
    ).toEqual([{ stop_key_to_delivery_ms: null }]);
    await expect(
      client.query('UPDATE client_events SET stop_key_to_delivery_ms = -1 WHERE id = $1', [id]),
    ).rejects.toThrow();
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
