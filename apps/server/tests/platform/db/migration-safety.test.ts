import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  PENDING_CONTRACTIONS,
  type PendingContraction,
} from '../../../src/platform/db/contractions.js';
import {
  MIGRATION_SAFETY_BASELINE,
  checkMigrationSafety,
  compareVersions,
} from '../../../src/platform/db/migration-safety.js';
import { POSTGRES_MIGRATIONS, type Migration } from '../../../src/platform/db/migrations.js';

const serverVersion = (
  JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

const base: Migration = { id: MIGRATION_SAFETY_BASELINE, statements: ['SELECT 1'] };
const rules = (
  migrations: Migration[],
  contractions: PendingContraction[] = [],
  version = '1.2.0',
): string[] =>
  checkMigrationSafety([base, ...migrations], contractions, { version }).map(
    (v) => `${v.migration}:${v.rule}`,
  );

describe('门禁：当前迁移注册表与待收缩登记', () => {
  it('基线之后的新增迁移全部满足零中断规则，待收缩登记没有逾期项', () => {
    expect(
      checkMigrationSafety(POSTGRES_MIGRATIONS, PENDING_CONTRACTIONS, { version: serverVersion }),
    ).toEqual([]);
  });

  it('基线迁移仍在注册表里：基线挪动等于放过存量之后的迁移', () => {
    expect(
      POSTGRES_MIGRATIONS.some((migration) => migration.id === MIGRATION_SAFETY_BASELINE),
    ).toBe(true);
  });
});

describe('规则', () => {
  it('扩展阶段允许加表、加可空列、加带默认值的非空列', () => {
    expect(
      rules([
        {
          id: '0070_expand',
          statements: [
            'CREATE TABLE notes (id text PRIMARY KEY, body text NOT NULL)',
            'CREATE INDEX notes_body_idx ON notes (body)',
            'ALTER TABLE users ADD COLUMN nickname text',
            'ALTER TABLE users ADD COLUMN credits integer NOT NULL DEFAULT 0',
          ],
        },
      ]),
    ).toEqual([]);
  });

  it('删除、改名、改类型、收紧非空只允许出现在收缩阶段迁移里', () => {
    expect(
      rules([
        {
          id: '0070_bad',
          statements: [
            'ALTER TABLE users DROP COLUMN legacy',
            'DROP TABLE old_things',
            'ALTER TABLE users RENAME COLUMN a TO b',
            'ALTER TABLE users ALTER COLUMN plan TYPE text',
            'ALTER TABLE users ALTER COLUMN plan SET NOT NULL',
          ],
        },
      ]),
    ).toEqual([
      '0070_bad:drop-column',
      '0070_bad:drop-table',
      '0070_bad:rename',
      '0070_bad:alter-column-type',
      '0070_bad:set-not-null',
    ]);
  });

  it('非空列无默认值、未 NOT VALID 的约束一律拒绝', () => {
    expect(
      rules([
        {
          id: '0070_lock',
          statements: [
            'ALTER TABLE users ADD COLUMN flag boolean NOT NULL',
            "ALTER TABLE users ADD CONSTRAINT users_plan_check CHECK (plan <> '')",
            "ALTER TABLE users ADD CONSTRAINT users_ok CHECK (plan <> '') NOT VALID",
            'ALTER TABLE users ADD CONSTRAINT users_email_key UNIQUE USING INDEX users_email_idx',
          ],
        },
      ]),
    ).toEqual(['0070_lock:add-not-null-without-default', '0070_lock:constraint-without-not-valid']);
  });

  it('既有表上建删索引必须 CONCURRENTLY，且只能放在不包事务的 concurrent 迁移里', () => {
    expect(
      rules([
        { id: '0070_index', statements: ['CREATE INDEX users_plan_idx ON users (plan)'] },
        {
          id: '0071_index',
          statements: ['CREATE INDEX CONCURRENTLY users_plan_idx ON users (plan)'],
        },
        {
          id: '0072_index',
          concurrent: true,
          statements: ['CREATE INDEX CONCURRENTLY IF NOT EXISTS users_plan_idx ON users (plan)'],
        },
        { id: '0073_index', statements: ['DROP INDEX users_plan_idx'] },
        {
          id: '0074_index',
          concurrent: true,
          statements: ['DROP INDEX CONCURRENTLY IF EXISTS users_old_idx'],
        },
      ]),
    ).toEqual([
      '0070_index:index-without-concurrently',
      '0071_index:concurrently-inside-transaction',
      '0073_index:drop-index-without-concurrently',
    ]);
  });

  const contraction: PendingContraction = {
    key: 'users-legacy-plan',
    removes: 'users.legacy_plan',
    expand: '0070_plan_v2',
    safeAfter: '1.3.0',
    deadline: '1.5.0',
  };
  const expand: Migration = {
    id: '0070_plan_v2',
    statements: ['ALTER TABLE users ADD COLUMN plan_v2 text'],
  };
  const contract: Migration = {
    id: '0075_drop_legacy_plan',
    contract: contraction.key,
    statements: ['ALTER TABLE users DROP COLUMN legacy_plan'],
  };

  it('收缩迁移引用登记项且版本已到 safeAfter 才允许删除', () => {
    expect(rules([expand, contract], [contraction], '1.3.0')).toEqual([]);
    expect(rules([expand, contract], [contraction], '1.2.9')).toEqual([
      '0075_drop_legacy_plan:contract-before-safe-after',
    ]);
    expect(rules([expand, { ...contract, contract: 'missing' }], [contraction], '1.3.0')).toEqual([
      '0075_drop_legacy_plan:contract-unknown-key',
      '0075_drop_legacy_plan:drop-column',
    ]);
  });

  it('登记项到截止版本仍未收缩即失败；登记必须指向已存在的扩展迁移且截止晚于 safeAfter', () => {
    expect(rules([expand], [contraction], '1.4.9')).toEqual([]);
    expect(rules([expand], [contraction], '1.5.0')).toEqual([
      'users-legacy-plan:contraction-overdue',
    ]);
    expect(rules([], [{ ...contraction, safeAfter: '1.5.0' }], '1.0.0')).toEqual([
      'users-legacy-plan:contraction-unknown-expand',
      'users-legacy-plan:contraction-deadline-not-after-safe',
    ]);
  });

  it('基线及以前的存量迁移不检查', () => {
    expect(
      checkMigrationSafety(
        [{ id: '0068_old', statements: ['ALTER TABLE t DROP COLUMN c'] }, base],
        [],
        { version: '1.2.0' },
      ),
    ).toEqual([]);
  });

  it('版本号必须是 x.y.z', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(() => compareVersions('1.2', '1.2.0')).toThrow(/x\.y\.z/u);
  });
});
