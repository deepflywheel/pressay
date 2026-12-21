import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { URL } from 'node:url';
import { expect, it } from 'vitest';
import { parseHistoryLog } from '@pressay/local-storage';
import fixture from '../../../../packages/local-storage/src/fixtures/history-migration.json';

const sql = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const schema = sql('../../../../packages/local-storage/sqlite/account.sql');
const verify = sql('../../scripts/history-import-check.sql');

function open() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL);');
  db.exec(schema);
  const write = db.prepare('INSERT INTO write_history(entry,audio_path,policy) VALUES(?,?,?)');
  const check = db.prepare(verify);
  return {
    db,
    put: (row: unknown, policy = 'import', recordingId?: string) =>
      write.run(
        JSON.stringify(row),
        recordingId ? `recordings/${recordingId}/audio.ogg` : null,
        policy,
      ),
    verify: (row: unknown) => check.get(fixture.original.id, JSON.stringify(row)),
  };
}

it('旧迁移被中断后，同编号较新坏行不算迁移成功，修复可读行后才能清理原文', () => {
  const { db, put, verify } = open();
  try {
    for (const invalid of fixture.invalid) {
      const bad = { ...fixture.original, ...fixture.newer, ...invalid };
      put(bad);
      expect(parseHistoryLog(JSON.stringify(bad))[0]?.kind).toBe('unreadable');
      // A numeric appName is silently coerced to text by SQLite. The raw line is decisive.
      expect(verify(fixture.original)?.proof).toBe('newer');
      put(fixture.original, 'repair');
      const after = verify(fixture.original);
      expect(after?.proof).toBe('match');
      expect(parseHistoryLog(String(after?.entry))[0]).toMatchObject({
        kind: 'entry',
        entry: fixture.original,
      });
    }
  } finally {
    db.close();
  }
});

it('记录状态、正文、转录、录音关联或未知字段不一致时保留来源，合法更新和墓碑按原语义生效', () => {
  const { db, put, verify } = open();
  try {
    const original = { ...fixture.original, recordingId: fixture.original.id };
    put(original, 'import', original.recordingId);
    expect(verify(original)?.proof).toBe('match');
    for (const patch of [
      { status: 'failed' },
      { text: '不一致' },
      { transcript: '转录不一致' },
      { future: { revision: 10 } },
      { recordingId: '133ec0de-1ffe-4122-beb0-38f8fbc5cff7' },
    ])
      expect(verify({ ...original, ...patch })?.proof).toBe('different');
    put({ ...original, ...fixture.newer });
    expect(verify(original)?.proof).toBe('newer');
    db.prepare('INSERT INTO history_deletions VALUES(?)').run(fixture.tombstone.id);
    expect(verify(original)).toMatchObject({ deleted: 1, entry: null });
  } finally {
    db.close();
  }
});
