import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AccountHistoryDatabase,
  withAccountDatabase,
} from '../../src/main/storage/account-sqlite.js';
import { encryptContext } from '../../src/main/storage/encrypt-context.js';
import { historyStore } from '../../src/main/storage/history-store.js';
import { localData } from '../../src/main/storage/local-data.js';
import { publicKey, readContext } from '../support/context-keys.js';

const versions = vi.hoisted(() => ({ suffix: '' }));
vi.mock('@pressay/local-storage/account.sql?raw', async (importOriginal) => {
  const schema = await importOriginal<{ default: string }>();
  return {
    get default() {
      return schema.default + versions.suffix;
    },
  };
});
vi.mock('electron', () => ({ app: { getPath: () => directory } }));
let directory: string;
const file = (name: string) => path.join(directory, name);
const row = (id: string) => ({
  id,
  status: 'closed',
  text: id,
  mode: 'dictation',
  createdAt: '2026-01-02T12:00:00.000Z',
  durationMs: 0,
  wordCount: 0,
  appName: null,
  detectedLanguage: null,
});
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'pressay-account-v1-'));
});
afterEach(() => {
  versions.suffix = '';
  rmSync(directory, { recursive: true, force: true });
});

it('缺失的旧上下文日志不影响已迁入的正文与按身份查询', () => {
  const entry = { ...row('old-context'), context: { visibleText: '旧上下文' } };
  const source = file('history.jsonl');
  writeFileSync(source, JSON.stringify(entry) + '\n');

  expect(withAccountDatabase(directory, (db) => db.entries())[0]).toMatchObject({
    id: entry.id,
    context: entry.context,
  });
  rmSync(source);

  const rows = withAccountDatabase(directory, (db) => db.entries());

  expect(rows).toMatchObject([{ id: entry.id, text: entry.text }]);
  expect(rows[0]?.context).toBeUndefined();
  expect(withAccountDatabase(directory, (db) => db.entries(null, 1, entry.id))).toEqual(rows);
});

it('永久历史超过千条仍全部可见，更早记录可按身份读取', () => {
  localData.bind('owner');
  try {
    withAccountDatabase(localData.directory!, (db) => {
      for (let index = 0; index < 1_001; index++) {
        db.writeEntry(
          { ...row(`history-${index}`), createdAt: new Date(index * 1_000).toISOString() },
          'append',
        );
      }
    });

    expect(historyStore.listForRenderer()).toHaveLength(1_001);
    expect(historyStore.listForRenderer().at(-1)?.id).toBe('history-0');
    expect(historyStore.find('history-0')?.id).toBe('history-0');
    expect(historyStore.find('missing')).toBeUndefined();
  } finally {
    localData.unbind();
  }
});

it('导入完整历史和独立录音，移动同刻以 App 为先，删除墓碑跨日志生效', () => {
  const associated = randomUUID();
  const separate = randomUUID();
  for (const id of [associated, separate]) {
    const folder = file('recordings/' + id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      path.join(folder, 'recording.json'),
      JSON.stringify({ id, taskId: 'task', additional: { nested: true } }),
    );
  }
  const encrypted = encryptContext({ visibleText: '旧密文' }, publicKey);
  const old = {
    ...row('translation'),
    inputMode: 'translation',
    recordingId: associated,
    future: { x: 1 },
    deletedAt: '2026-01-02T12:00:00.000Z',
    command: { instruction: '写', original: '选区' },
    context: encrypted,
  };
  const log = [
    old,
    { ...row('companion'), recordingId: associated },
    ...Array.from({ length: 1100 }, (_, i) => row(String(i))),
  ];
  writeFileSync(file('history.app.jsonl'), log.map((value) => JSON.stringify(value)).join('\n'));
  writeFileSync(
    file('history.keyboard.jsonl'),
    [
      JSON.stringify({ ...old, text: '另一同刻结果' }),
      JSON.stringify({ id: '5', deletedAt: old.createdAt }),
    ].join('\n'),
  );
  withAccountDatabase(directory, (store) => {
    expect(store.entries()).toHaveLength(1101);
    expect(store.entries().find((entry) => entry.id === old.id)).toMatchObject(old);
    const saved = store.db.prepare('SELECT * FROM history WHERE id=?').get(old.id);
    expect(saved).toMatchObject({
      mode: 'translation',
      audio_local_path: 'recordings/' + associated + '/audio.ogg',
      text: 'translation',
    });
    expect(JSON.parse(String(saved?.audio_context))).toEqual(encrypted);
    expect(saved).not.toHaveProperty('recordingId');
    expect(store.db.prepare('SELECT id FROM history WHERE status IS NULL').all()).toEqual([
      { id: separate },
    ]);
    store.deleteEntry('translation');
    store.deleteEntry('companion');
  });

  expect(existsSync(file('history.app.jsonl'))).toBe(false);
  withAccountDatabase(directory, (store) => {
    expect(store.recording(associated)).toMatchObject({
      taskId: 'task',
      additional: { nested: true },
    });
    expect(store.entries()).toHaveLength(1099);
    expect(
      store.db.prepare('SELECT count(*) AS n FROM history WHERE status IS NULL').get()?.n,
    ).toBe(2);
  });
});

it('缺公钥时只引用原行，删除先于补迁，密文提交后保留截断尾行原字节', () => {
  const source = file('history.jsonl');
  const context = { visibleText: '独有的离线上下文' };
  const invalid = Buffer.from([123, 34, 0xe5, 0xad]);
  const legacy = [
    JSON.stringify({ ...row('keep'), context }),
    JSON.stringify({ ...row('remove'), context }),
  ].join('\r\n');
  writeFileSync(source, Buffer.concat([Buffer.from(legacy + '\n'), invalid]));
  withAccountDatabase(directory, (store) => {
    expect(store.entries().map((item) => item.context)).toEqual([context, context]);
    expect(store.db.prepare('SELECT audio_context FROM history').all()).toEqual([
      { audio_context: null },
      { audio_context: null },
    ]);
    store.deleteEntry('remove');
  });

  expect(readFileSync(file('account.sqlite')).includes(Buffer.from(context.visibleText))).toBe(
    false,
  );
  expect(readFileSync(source, 'utf8')).not.toContain('"remove"');
  writeFileSync(file('account.json'), JSON.stringify({ encryptionPublicKey: publicKey }));
  const entries = withAccountDatabase(directory, (store) => store.entries());

  expect(entries.map((item) => item.id)).toEqual(['keep']);
  expect(readContext(entries[0]?.context)).toEqual(context);
  expect(readFileSync(source)).toEqual(invalid);
});

it('缺钥期间按明确保留期删除，后续取到公钥并重开也不会恢复过期行', () => {
  localData.bind('expiry-test');
  try {
    const owner = localData.directory!;
    mkdirSync(owner, { recursive: true });
    const source = path.join(owner, 'history.jsonl');
    const expired = {
      ...row('expired'),
      createdAt: '2001-01-01T00:00:00.000Z',
      context: { visibleText: '应删除的原文' },
    };
    const fresh = {
      ...row('fresh'),
      createdAt: new Date().toISOString(),
      context: { visibleText: '保留的原文' },
    };
    writeFileSync(source, [expired, fresh].map((item) => JSON.stringify(item)).join('\n'));
    historyStore.applyRetention('1d');

    expect(historyStore.list().map((item) => item.id)).toEqual(['fresh']);
    expect(readFileSync(source, 'utf8')).not.toContain('应删除的原文');
    writeFileSync(
      path.join(owner, 'account.json'),
      JSON.stringify({ encryptionPublicKey: publicKey }),
    );

    expect(readContext(historyStore.list()[0]?.context)).toEqual(fresh.context);
    expect(existsSync(source)).toBe(false);
    historyStore.applyRetention('forever');

    expect(historyStore.list().map((item) => item.id)).toEqual(['fresh']);
  } finally {
    localData.unbind();
  }
});

it('首次迁移提交后来源新增行，在清理前补导入', () => {
  const source = file('history.jsonl');
  writeFileSync(
    source,
    JSON.stringify({ ...row('pending'), context: { visibleText: '保留原文件' } }) + '\n',
  );
  withAccountDatabase(directory, (store) => expect(store.entries()).toHaveLength(1));
  writeFileSync(source, JSON.stringify(row('late')) + '\n', { flag: 'a' });
  const rows = withAccountDatabase(directory, (store) => store.entries());

  expect(rows.map((item) => item.id).sort()).toEqual(['late', 'pending']);
  expect(readFileSync(source, 'utf8')).not.toContain('"late"');
});

it('全新数据库为所有迁移记录 UTC 时间，重复打开保留原时间', () => {
  const before = Date.now();
  const saved = withAccountDatabase(directory, (store) =>
    store.db.prepare('SELECT id,applied_at FROM schema_migrations ORDER BY id').all(),
  );

  expect(saved.map((item) => item.id)).toEqual(['0001_initial_schema', '0002_migration_ledger']);
  for (const item of saved) {
    const time = String(item.applied_at);
    expect(time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(time)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(time)).toBeLessThanOrEqual(Date.now());
  }

  expect(saved[0]?.applied_at).toBe(saved[1]?.applied_at);
  // Fixed to an earlier recorded time to avoid overlapping with unexpected modifications at the same millisecond.
  const earlier = '2026-01-01T00:00:00.000Z';
  withAccountDatabase(directory, (store) =>
    store.db.prepare('UPDATE schema_migrations SET applied_at=?').run(earlier),
  );
  withAccountDatabase(directory, (store) =>
    expect(store.db.prepare('SELECT DISTINCT applied_at FROM schema_migrations').all()).toEqual([
      { applied_at: earlier },
    ]),
  );
});

it('已有 v1 升级失败时保留原表，成功升级保全历史且不伪造旧迁移时间', () => {
  const schema = readFileSync(
    new URL(import.meta.resolve('@pressay/local-storage/account.sql')),
    'utf8',
  ).replaceAll('\r\n', '\n');
  const v1 = schema.split('-- migration ')[1]!.split('\n').slice(1).join('\n').trim();
  const checksum = createHash('sha256').update(v1).digest('hex');
  const db = new DatabaseSync(file('account.sqlite'));
  try {
    db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)');
    db.exec(v1);
    db.prepare('INSERT INTO schema_migrations VALUES(1,?)').run(checksum);
    db.prepare('INSERT INTO write_history(entry,policy) VALUES(?,?)').run(
      JSON.stringify(row('v1-data')),
      'append',
    );
    versions.suffix = '-- migration 0003_marker\nINVALID SQL;';

    expect(() => withAccountDatabase(directory, () => {})).toThrow();
    expect(
      db
        .prepare('PRAGMA table_info(schema_migrations)')
        .all()
        .map((item) => item.name),
    ).toEqual(['version', 'checksum']);
    expect(db.prepare('SELECT * FROM schema_migrations').all()).toEqual([{ version: 1, checksum }]);
    expect(db.prepare('SELECT id FROM history').all()).toEqual([{ id: 'v1-data' }]);
  } finally {
    db.close();
  }
  versions.suffix = '';
  const before = Date.now();
  const saved = withAccountDatabase(directory, (store) => {
    expect(store.entries()).toMatchObject([row('v1-data')]);
    return store.db.prepare('SELECT id,applied_at FROM schema_migrations ORDER BY id').all();
  });

  expect(saved).toEqual([
    { id: '0001_initial_schema', applied_at: null },
    { id: '0002_migration_ledger', applied_at: expect.any(String) },
  ]);
  expect(Date.parse(String(saved[1]?.applied_at))).toBeGreaterThanOrEqual(before);
  expect(Date.parse(String(saved[1]?.applied_at))).toBeLessThanOrEqual(Date.now());
  withAccountDatabase(directory, (store) =>
    expect(
      store.db.prepare('SELECT id,applied_at FROM schema_migrations ORDER BY id').all(),
    ).toEqual(saved),
  );
});

it('跨多版连续升级，失败整体回滚，未来版本与校验和漂移均拒写', () => {
  const source = file('history.jsonl');
  writeFileSync(source, JSON.stringify(row('original')));
  const append = () =>
    withAccountDatabase(directory, (store) => store.writeEntry(row('next'), 'append'));
  const v3 = '-- migration 0003_marker\nCREATE TABLE marker(version INTEGER);\n';
  versions.suffix = v3 + '-- migration 0004_insert_marker\nINVALID SQL;';

  expect(append).toThrow();
  expect(existsSync(source)).toBe(true);
  versions.suffix = '';
  const earlier = '2026-01-01T00:00:00.000Z';
  withAccountDatabase(directory, (store) => {
    expect(store.entries()).toHaveLength(1);
    store.db.prepare('UPDATE schema_migrations SET applied_at=?').run(earlier);
  });
  versions.suffix = v3 + '-- migration 0004_insert_marker\nINSERT INTO marker VALUES(4);';
  append();
  withAccountDatabase(directory, (store) => {
    expect(store.db.prepare('SELECT id FROM schema_migrations ORDER BY id').all()).toEqual(
      ['0001_initial_schema', '0002_migration_ledger', '0003_marker', '0004_insert_marker'].map(
        (id) => ({ id }),
      ),
    );
    expect(store.db.prepare('SELECT * FROM marker').all()).toEqual([{ version: 4 }]);
    expect(
      store.db.prepare('SELECT count(*) AS n FROM schema_migrations WHERE applied_at IS NULL').get()
        ?.n,
    ).toBe(0);
    expect(
      store.db.prepare("SELECT DISTINCT applied_at FROM schema_migrations WHERE id<'0003'").all(),
    ).toEqual([{ applied_at: earlier }]);
    expect(
      store.db.prepare("SELECT DISTINCT applied_at FROM schema_migrations WHERE id>'0003'").all(),
    ).toHaveLength(1);
    expect(
      store.db
        .prepare("SELECT count(*) AS n FROM schema_migrations WHERE id>'0003' AND applied_at>?")
        .get(earlier)?.n,
    ).toBe(2);
  });
  versions.suffix = '';

  expect(append).toThrow('版本较新');
  const db = new DatabaseSync(file('account.sqlite'));
  try {
    db.exec(
      "DELETE FROM schema_migrations WHERE id > '0002_migration_ledger'; UPDATE schema_migrations SET checksum='bad'",
    );
  } finally {
    db.close();
  }

  expect(append).toThrow('迁移记录不一致');
});

it('迁移说明也是 ID 的一部分，校验和相同仍拒绝已登记 ID 漂移', () => {
  withAccountDatabase(directory, (store) => {
    store.writeEntry(row('keep'), 'append');
    store.db.exec("UPDATE schema_migrations SET id='0001_renamed' WHERE id='0001_initial_schema'");
  });

  expect(() => withAccountDatabase(directory, () => {})).toThrow('迁移记录不一致');
  const db = new DatabaseSync(file('account.sqlite'));
  try {
    expect(db.prepare('SELECT id FROM history').all()).toEqual([{ id: 'keep' }]);
  } finally {
    db.close();
  }
});

it.each(['3_marker', '0004_gap', '0003_', '0003_BAD'])('拒绝格式错误或断号的迁移 ID：%s', (id) => {
  withAccountDatabase(directory, () => {});
  versions.suffix = `-- migration ${id}\nCREATE TABLE invalid_marker(id TEXT);`;

  expect(() => withAccountDatabase(directory, () => {})).toThrow('迁移 ID 格式错误或序号不连续');
});

const migration = JSON.parse(
  readFileSync(
    new URL(
      '../../../../packages/local-storage/src/fixtures/history-migration.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  original: ReturnType<typeof row>;
  newer: Partial<ReturnType<typeof row>>;
  invalid: Record<string, unknown>[];
  tombstone: { id: string; deletedAt: string };
};

it.each(migration.invalid)(
  '新行与有效旧行同名但含无效字段 %j，重开后旧行仍可读且异常原文逐字节保留',
  (invalid) => {
    const original = migration.original;
    const malformed =
      JSON.stringify({
        ...original,
        ...migration.newer,
        ...invalid,
        deletedAt: original.createdAt,
      }) + '\r\n';
    const source = file('history.jsonl');
    writeFileSync(source, JSON.stringify(original) + '\n' + malformed);
    for (let i = 0; i < 2; i++) {
      expect(withAccountDatabase(directory, (db) => db.entries())).toMatchObject([original]);
      expect(readFileSync(source, 'utf8')).toBe(malformed);
    }
  },
);

it('提交前回读正文不符即回滚并原样保留来源，下次重试成功才清理', () => {
  const source = file('history.jsonl');
  const newer = { ...migration.original, ...migration.newer };
  const bytes = Buffer.from(
    [migration.original, newer].map((value) => JSON.stringify(value)).join('\r\n'),
  );
  writeFileSync(source, bytes);
  const reader = vi.spyOn(AccountHistoryDatabase.prototype, 'entries');
  try {
    reader.mockReturnValueOnce([{ ...newer, status: 'closed', mode: 'dictation', text: 'wrong' }]);
    expect(() => withAccountDatabase(directory, () => {})).toThrow('历史迁移回读不一致');
    expect(readFileSync(source)).toEqual(bytes);
  } finally {
    reader.mockRestore();
  }
  expect(withAccountDatabase(directory, (store) => store.entries())).toMatchObject([newer]);
  expect(existsSync(source)).toBe(false);
});

it('有效删除标记覆盖同名历史，日期不完整的删除标记保留原字节且旧行仍可读', () => {
  const source = file('history.jsonl');
  const bad = JSON.stringify({ id: 'other', deletedAt: '2026-01-02' });
  writeFileSync(
    source,
    [migration.original, migration.tombstone, row('other')]
      .map((value) => JSON.stringify(value))
      .join('\n') +
      '\n' +
      bad,
  );
  expect(withAccountDatabase(directory, (store) => store.entries())).toMatchObject([row('other')]);
  expect(readFileSync(source, 'utf8')).toBe(bad);
});

function interruptedImport(current: object, files: Record<string, object[]>) {
  withAccountDatabase(directory, () => {});
  const db = new DatabaseSync(file('account.sqlite'));
  try {
    db.prepare("INSERT INTO write_history(entry,policy) VALUES(?, 'append')").run(
      JSON.stringify(current),
    );
    for (const [name, entries] of Object.entries(files)) {
      db.prepare('INSERT INTO legacy_cleanup(path) VALUES(?)').run(name);
      const lines = entries.map((entry) => JSON.stringify(entry));
      for (const line of lines) {
        db.prepare('INSERT INTO legacy_lines VALUES(?,?)').run(
          name,
          createHash('sha256').update(line).digest('hex'),
        );
      }
      writeFileSync(file(name), lines.join('\n'));
    }
  } finally {
    db.close();
  }
}

it('旧摘要对应不可读行时修复并提交，若清理前再次中断则仍保留唯一有效的原始行', () => {
  const source = file('history.jsonl');
  const entry = row('kept');
  interruptedImport({ ...entry, status: 'unknown' }, { 'history.jsonl': [entry] });
  expect(() =>
    withAccountDatabase(directory, (store) => {
      expect(store.entries()).toMatchObject([entry]);
      throw Error('interrupted');
    }),
  ).toThrow('interrupted');
  expect(readFileSync(source, 'utf8')).toBe(JSON.stringify(entry));
  expect(withAccountDatabase(directory, (store) => store.entries())).toMatchObject([entry]);
  expect(existsSync(source)).toBe(false);
});

const old = migration.original;
const newer = { ...old, ...migration.newer };
const rejected = { ...newer, status: 'unknown', createdAt: '2026-01-03T00:00:00.000Z' };

it('恢复清理跨文件选择最新合法行，保留更晚的坏行原文及胜出行的待加密上下文', () => {
  const winner = { ...newer, context: { visibleText: 'latest private context' } };
  interruptedImport(rejected, {
    'history.app.jsonl': [old],
    'history.keyboard.jsonl': [winner],
    'history.jsonl': [rejected],
  });
  expect(withAccountDatabase(directory, (store) => store.entries())).toMatchObject([winner]);
  expect(existsSync(file('history.app.jsonl'))).toBe(false);
  expect(readFileSync(file('history.keyboard.jsonl'), 'utf8')).toBe(JSON.stringify(winner));
  expect(
    readFileSync(file('account.sqlite')).includes(Buffer.from(winner.context.visibleText)),
  ).toBe(false);
  writeFileSync(file('account.json'), JSON.stringify({ encryptionPublicKey: publicKey }));
  const entries = withAccountDatabase(directory, (store) => store.entries());
  expect(entries).toMatchObject([newer]);
  expect(readContext(entries[0]?.context)).toEqual(winner.context);
  expect(existsSync(file('history.keyboard.jsonl'))).toBe(false);
  expect(readFileSync(file('history.jsonl'), 'utf8')).toBe(JSON.stringify(rejected));
});

it('恢复清理回读出现同名但错误的正文时事务回滚并保留所有原件', () => {
  interruptedImport(rejected, { 'history.jsonl': [old, newer, rejected] });
  const db = new DatabaseSync(file('account.sqlite'));
  try {
    db.exec(`CREATE TRIGGER wrong_body AFTER UPDATE OF text ON history BEGIN
      UPDATE history SET text='different' WHERE id=NEW.id;
    END;`);
    expect(() => withAccountDatabase(directory, () => {})).toThrow('历史迁移回读不一致');
    expect(db.prepare('SELECT status FROM history').get()?.status).toBe('unknown');
    expect(readFileSync(file('history.jsonl'), 'utf8')).toBe(
      [old, newer, rejected].map((entry) => JSON.stringify(entry)).join('\n'),
    );
    db.exec('DROP TRIGGER wrong_body');
  } finally {
    db.close();
  }
  expect(withAccountDatabase(directory, (store) => store.entries())).toMatchObject([newer]);
  expect(readFileSync(file('history.jsonl'), 'utf8')).toBe(JSON.stringify(rejected));
});

it('恢复清理不会用同一时刻的原文覆盖用户改写，也不会仅凭相同身份删除原文', () => {
  const edited = { ...newer, text: 'user edit' };
  interruptedImport(edited, { 'history.jsonl': [newer] });
  expect(withAccountDatabase(directory, (store) => store.entries())).toMatchObject([edited]);
  expect(readFileSync(file('history.jsonl'), 'utf8')).toBe(JSON.stringify(newer));
});

it('恢复清理时跨来源墓碑仍覆盖所有版本', () => {
  interruptedImport(rejected, {
    'history.app.jsonl': [old, newer],
    'history.keyboard.jsonl': [migration.tombstone],
  });
  expect(withAccountDatabase(directory, (store) => store.entries())).toEqual([]);
  expect(existsSync(file('history.app.jsonl'))).toBe(false);
  expect(existsSync(file('history.keyboard.jsonl'))).toBe(false);
});

it.each([{ appName: 42 }, { durationMs: '1234' }, { wordCount: '1' }])(
  '旧版把不合法的字段 %j 转成可读的值时仍由跨文件最新有效的原行胜出',
  (invalid) => {
    const coerced = { ...newer, createdAt: rejected.createdAt, text: 'rejected', ...invalid };
    interruptedImport(coerced, {
      'history.app.jsonl': [old],
      'history.keyboard.jsonl': [newer],
      'history.jsonl': [coerced],
    });
    for (let i = 0; i < 2; i++) {
      expect(withAccountDatabase(directory, (store) => store.entries())).toMatchObject([newer]);
      expect(readFileSync(file('history.jsonl'), 'utf8')).toBe(JSON.stringify(coerced));
    }
  },
);

it('旧版强制转换过的行已被用户改写时保留全部原件与数据库改写', () => {
  const coerced = { ...newer, createdAt: rejected.createdAt, appName: 42 };
  const edited = { ...coerced, text: 'user edit' };
  interruptedImport(edited, { 'history.jsonl': [old, newer, coerced] });
  expect(withAccountDatabase(directory, (store) => store.entries())).toMatchObject([
    { text: edited.text },
  ]);
  expect(readFileSync(file('history.jsonl'), 'utf8')).toBe(
    [old, newer, coerced].map((entry) => JSON.stringify(entry)).join('\n'),
  );
});

it('坏行与有效行时间及正文完全相同时只修复一次并清理已验证的原行', () => {
  const coerced = { ...newer, appName: 42 };
  interruptedImport(coerced, { 'history.jsonl': [old, newer, coerced] });
  const writer = vi.spyOn(AccountHistoryDatabase.prototype, 'writeEntry');
  try {
    for (let i = 0; i < 2; i++) {
      expect(withAccountDatabase(directory, (store) => store.entries())).toMatchObject([newer]);
      expect(readFileSync(file('history.jsonl'), 'utf8')).toBe(JSON.stringify(coerced));
    }
    expect(writer).toHaveBeenCalledTimes(1);
  } finally {
    writer.mockRestore();
  }
});
