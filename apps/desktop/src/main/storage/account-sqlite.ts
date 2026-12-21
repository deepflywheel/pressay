import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import {
  HISTORY_ENTRY_SCHEMA,
  mergeHistoryLogs,
  parseHistoryLog,
  LOCAL_FILE,
  type HistoryEntry,
  type HistoryLogLine,
  type RecordingManifest,
} from '@pressay/local-storage';
import schema from '@pressay/local-storage/account.sql?raw';
import { ENCRYPTED_CONTEXT_SCHEMA } from '@pressay/contracts';
import { encryptContext } from './encrypt-context.js';
import { writeBytesAtomic } from './local-data.js';

const sources = ['history.app.jsonl', 'history.keyboard.jsonl', 'history.jsonl'];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const audioPath = (id: string) => 'recordings/' + id + '/audio.ogg';
type Entry = Record<string, unknown>;
function object(raw: string): Entry | null {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
// Each line is retained as is (including trailing newlines). Truncated UTF-8 characters are not included in the import, and are not re-encoded during cleaning.
function* legacyLines(bytes: Buffer) {
  let start = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  while (start < bytes.length) {
    const lf = bytes.indexOf(10, start);
    const end = lf < 0 ? bytes.length : lf;
    const original = bytes.subarray(start, lf < 0 ? end : end + 1);
    let line: string | undefined;
    try {
      line = decoder.decode(bytes.subarray(start, end));
    } catch {
      /* Left unchanged */
    }
    yield { original, line };
    start += original.length;
  }
}
function readOptional(file: string): Buffer | undefined {
  try {
    return readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
type ReadableLine = Exclude<HistoryLogLine, { kind: 'unreadable' }>;
function legacyRow(raw: string): ReadableLine | undefined {
  const parsed = parseHistoryLog(raw)[0];
  return parsed?.kind === 'unreadable' ? undefined : parsed;
}

/** Older rows can gain a derived mode and a recording link when read from SQLite. */
function sameHistory(before: HistoryEntry, after: HistoryEntry): boolean {
  const expected = { ...before };
  if (before.mode && !before.inputMode) expected.inputMode = before.mode;
  if (!before.mode && before.inputMode)
    expected.mode = before.inputMode === 'command' ? 'command' : 'dictation';
  if (!before.recordingId && after.recordingId === before.id) expected.recordingId = before.id;
  return isDeepStrictEqual(JSON.parse(JSON.stringify(expected)), JSON.parse(JSON.stringify(after)));
}
function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export class AccountHistoryDatabase {
  constructor(
    readonly db: DatabaseSync,
    readonly directory: string,
  ) {}
  private get publicKey(): string | undefined {
    const file = path.join(this.directory, 'account.json');
    return existsSync(file)
      ? (object(readFileSync(file, 'utf8'))?.encryptionPublicKey as string | undefined)
      : undefined;
  }

  writeEntry(
    row: Entry,
    policy: 'import' | 'append' | 'update',
    source: string | null = null,
    hash: string | null = null,
  ): void {
    const id = row.id as string;
    const recording =
      typeof row.recordingId === 'string' && uuid.test(row.recordingId)
        ? row.recordingId
        : uuid.test(id) &&
            (existsSync(path.join(this.directory, 'recordings', id)) ||
              this.db
                .prepare('SELECT 1 FROM history WHERE audio_local_path=? LIMIT 1')
                .get(audioPath(id)))
          ? id
          : null;
    this.db
      .prepare('INSERT INTO write_history VALUES(?,?,?,?,?)')
      .run(JSON.stringify(row), recording ? audioPath(recording) : null, policy, source, hash);
  }
  deleteEntry(id: string): void {
    this.db.prepare('INSERT OR IGNORE INTO history_deletions VALUES(?)').run(id);
  }
  putRecording(manifest: Entry): void {
    this.db
      .prepare('INSERT INTO write_audio VALUES(?,?)')
      .run(JSON.stringify(manifest), audioPath(manifest.id as string));
  }
  recording(id: string): RecordingManifest | null {
    const row = this.db
      .prepare(
        'SELECT audio_metadata FROM history WHERE audio_local_path=? AND audio_metadata IS NOT NULL LIMIT 1',
      )
      .get(audioPath(id));
    return row ? (object(String(row.audio_metadata)) as RecordingManifest | null) : null;
  }
  recordings(): Map<string, RecordingManifest | null> {
    const rows = this.db
      .prepare(
        'SELECT DISTINCT audio_local_path, audio_metadata FROM history WHERE audio_local_path IS NOT NULL',
      )
      .all();
    return new Map(
      rows.map((row) => [
        String(row.audio_local_path).split('/')[1]!,
        row.audio_metadata
          ? (object(String(row.audio_metadata)) as RecordingManifest | null)
          : null,
      ]),
    );
  }
  deleteRecording(id: string): void {
    this.db.prepare('INSERT INTO remove_audio VALUES(?)').run(audioPath(id));
  }
  entries(cutoff: number | null = null, limit = -1, id?: string): HistoryEntry[] {
    const pending = new Map<string, Map<string, unknown>>();
    const since = cutoff === null ? null : new Date(cutoff).toISOString();
    const byId = id === undefined ? '' : 'id = ? AND ';
    const args = id === undefined ? [since, since, limit] : [id, since, since, limit];
    return this.db
      .prepare(
        `SELECT * FROM history_entries WHERE ${byId}(? IS NULL OR julianday(createdAt)>=julianday(?))
      ORDER BY julianday(createdAt) DESC, id ASC LIMIT ?`,
      )
      .all(...args)
      .flatMap((row) => {
        const entry = JSON.parse(String(row.entry));
        if (typeof row.pending_source === 'string') {
          const source = row.pending_source;
          if (!pending.has(source)) {
            const contexts = new Map<string, unknown>();
            const content = readOptional(path.join(this.directory, source));
            for (const { line } of content ? legacyLines(content) : []) {
              if (!line) continue;
              const value = object(line);
              if (value?.context) contexts.set(digest(line), value.context);
            }
            pending.set(source, contexts);
          }
          entry.context = pending.get(source)?.get(String(row.pending_digest));
        }
        const parsed = HISTORY_ENTRY_SCHEMA.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      });
  }

  private importLine(line: ReadableLine, source: string, hash: string): void {
    this.db.prepare('INSERT OR IGNORE INTO legacy_lines VALUES(?,?)').run(source, hash);
    if (line.kind === 'tombstone') {
      this.deleteEntry(line.tombstone.id);
      return;
    }
    const row = line.entry;
    const context = row.context;
    if (
      context &&
      typeof context === 'object' &&
      !ENCRYPTED_CONTEXT_SCHEMA.safeParse(context).success
    ) {
      this.writeEntry({ ...row, context: undefined }, 'import', source, hash);
    } else this.writeEntry(row, 'import');
  }

  importLegacy(): void {
    const remember = this.db.prepare('INSERT INTO legacy_cleanup VALUES(?,?)');
    const recordings = path.join(this.directory, 'recordings');
    for (const dir of readdirSync(this.directory).includes('recordings')
      ? readdirSync(recordings, { withFileTypes: true })
      : []) {
      if (!dir.isDirectory() || !uuid.test(dir.name)) continue;
      const name = 'recordings/' + dir.name + '/recording.json';
      const file = path.join(this.directory, name);
      if (existsSync(path.join(recordings, dir.name, 'audio.ogg'))) {
        this.db
          .prepare('INSERT OR IGNORE INTO history(id,audio_local_path) VALUES(?,?)')
          .run(dir.name, audioPath(dir.name));
      }
      const bytes = readOptional(file);
      if (!bytes) continue;
      const value = object(bytes.toString('utf8'));
      if (!Buffer.from(bytes.toString('utf8')).equals(bytes)) continue;
      if (value?.id !== dir.name) continue;
      this.putRecording(value);
      this.db
        .prepare('UPDATE audio_modifications SET modified_ms=? WHERE path=?')
        .run(Math.floor(statSync(file).mtimeMs), audioPath(dir.name));
      remember.run(name, digest(bytes.toString('utf8')));
    }
    const imported: ReadableLine[] = [];
    for (const source of sources) {
      const file = path.join(this.directory, source);
      const bytes = readOptional(file);
      if (!bytes) continue;
      for (const { line: raw } of legacyLines(bytes)) {
        if (!raw) continue;
        const row = legacyRow(raw);
        if (!row) continue;
        imported.push(row);
        this.importLine(row, source, digest(raw));
      }
      remember.run(source, null);
    }
    // Exercise the real reader before committing any deletion receipts. This also checks
    // duplicate precedence, tombstones, pending context pointers and passthrough fields.
    if (imported.length) {
      const expected = mergeHistoryLogs([imported], 'forever');
      const actual = new Map(this.entries().map((entry) => [entry.id, entry]));
      if (
        actual.size !== expected.length ||
        expected.some((entry) => {
          const read = actual.get(entry.id);
          return !read || !sameHistory(entry, read);
        })
      )
        throw Error('历史迁移回读不一致，已保留原文件');
    }
  }

  // It must be run in another write transaction after the submission has been made. The import is persisted even if the source file is deleted and the process exits.
  cleanSources(): void {
    // An earlier binary may have committed a digest for a result the reader rejects.
    // Such a receipt alone never authorizes dropping the only readable copy.
    let readable: Set<string> | undefined;
    const deleted = this.db.prepare('SELECT 1 FROM history_deletions WHERE id=?');
    for (const item of this.db.prepare('SELECT path,manifest_digest FROM legacy_cleanup').all()) {
      const name = String(item.path);
      if (name === 'purge-history') {
        for (const source of sources) rmSync(path.join(this.directory, source), { force: true });
        this.db.prepare('DELETE FROM legacy_cleanup WHERE path=?').run(name);
        continue;
      }
      if (!sources.includes(name) && !/^recordings\/[0-9a-f-]{36}\/recording\.json$/iu.test(name))
        throw Error('旧来源路径无效');
      const file = path.join(this.directory, name);
      if (sources.includes(name)) {
        const content = readOptional(file);
        if (content) {
          const keep: Buffer[] = [];
          let pending = false;
          const key = this.publicKey;
          const locators = new Map(
            this.db
              .prepare('SELECT pending_digest,id FROM history_details WHERE pending_source=?')
              .all(name)
              .map((row) => [String(row.pending_digest), String(row.id)]),
          );
          const imported = new Set(
            this.db
              .prepare('SELECT digest FROM legacy_lines WHERE source=?')
              .all(name)
              .map((row) => String(row.digest)),
          );
          for (const { original, line } of legacyLines(content)) {
            const row = line && legacyRow(line);
            if (!row) {
              keep.push(original);
              continue;
            }
            const hash = digest(line);
            if (!imported.has(hash)) {
              // The file changes between the first read and cleanup, with previously unsubmitted lines being imported first.
              this.importLine(row, name, hash);
              keep.push(original);
              pending = true;
              continue;
            }
            const id = locators.get(hash);
            if (!id) {
              const entryId = row.kind === 'entry' ? row.entry.id : row.tombstone.id;
              if (deleted.get(entryId)) continue;
              if (row.kind === 'entry') {
                readable ??= new Set(this.entries().map((entry) => entry.id));
                if (readable.has(entryId)) continue;
              }
              keep.push(original);
              pending = true;
              continue;
            }
            const sealed =
              key &&
              row.kind === 'entry' &&
              encryptContext(row.entry.context as Record<string, string>, key);
            if (sealed) {
              this.db
                .prepare('UPDATE history SET audio_context=? WHERE id=? AND status IS NOT NULL')
                .run(JSON.stringify(sealed), id);
              this.db
                .prepare(
                  'UPDATE history_details SET pending_source=NULL,pending_digest=NULL WHERE id=?',
                )
                .run(id);
            }
            // Only after the new ciphertext is submitted can the original line be removed in the next cleanup.
            keep.push(original);
            pending = true;
          }
          // A concurrent append must be imported on the next pass before any rewrite.
          if (!content.equals(readFileSync(file))) continue;
          if (!keep.length) unlinkSync(file);
          else {
            const remaining = Buffer.concat(keep);
            if (!content.equals(remaining)) writeBytesAtomic(file, remaining, 0o600);
          }
          if (pending) continue;
        }
      } else {
        const bytes = readOptional(file);
        if (bytes && createHash('sha256').update(bytes).digest('hex') !== item.manifest_digest)
          continue;
        try {
          unlinkSync(file);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      this.db.prepare('DELETE FROM legacy_cleanup WHERE path=?').run(name);
    }
  }
}

function parseMigrations(source: string) {
  const blocks = source.replaceAll('\r\n', '\n').split('-- migration ').slice(1);
  if (!blocks.length) throw Error('本机数据库版本较新');
  const migrations = blocks.map((block, index) => {
    const version = index + 1;
    const start = block.indexOf('\n');
    const id = block.slice(0, start);
    if (!/^\d{4}_[a-z][a-z0-9_]*$/.test(id) || Number(id.slice(0, 4)) !== version)
      throw Error('迁移 ID 格式错误或序号不连续');
    const sql = block.slice(start + 1).trim();
    return { version, id, sql, checksum: digest(sql) };
  });
  return migrations;
}
let plan: { source: string; migrations: ReturnType<typeof parseMigrations> } | undefined;
function migrationPlan(source: string) {
  if (plan?.source !== source) plan = { source, migrations: parseMigrations(source) };
  return plan.migrations;
}

// macOS loads the existing Time Machine exclusion operations when the main process starts, overwriting the database and SQLite temporary logs.
const protectedDirectories = new Map<string, string>();
let protectDirectory: ((directory: string) => void) | undefined;
export function configureAccountBackupProtection(protect: (directory: string) => void): void {
  protectDirectory = protect;
  protectedDirectories.clear();
}
export function withAccountDatabase<T>(
  directory: string,
  fn: (store: AccountHistoryDatabase) => T,
): T {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (protectDirectory) {
    const stats = statSync(directory);
    const identity = `${stats.dev}:${stats.ino}`;
    if (protectedDirectories.get(directory) !== identity) {
      protectDirectory(directory);
      protectedDirectories.set(directory, identity);
    }
  }
  const file = path.join(directory, LOCAL_FILE.database);
  const db = new DatabaseSync(file);
  try {
    chmodSync(file, 0o600);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;');
    const store = new AccountHistoryDatabase(db, directory);
    const migrations = migrationPlan(schema);
    function appliedCount(): number {
      const columns = db.prepare('PRAGMA table_info(schema_migrations)').all();
      if (!columns.length) return 0;
      const legacy = columns.some((column) => column.name === 'version');
      const applied = db
        .prepare(
          legacy
            ? 'SELECT version,checksum FROM schema_migrations ORDER BY version'
            : 'SELECT id,checksum FROM schema_migrations ORDER BY id',
        )
        .all();
      if (applied.length > migrations.length || (legacy && applied.length > 1))
        throw Error('本机数据库版本较新');
      for (const [index, row] of applied.entries()) {
        const { version, id, checksum } = migrations[index]!;
        if ((legacy ? row.version !== version : row.id !== id) || row.checksum !== checksum)
          throw Error('本机迁移记录不一致');
      }
      return applied.length;
    }
    // Verify the ledger on every open, but only acquire a migration write lock for an upgrade.
    if (appliedCount() < migrations.length)
      transaction(db, () => {
        db.exec(
          'CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)',
        );
        const count = appliedCount();
        for (const { version, id, sql, checksum } of migrations.slice(count)) {
          db.exec(sql);
          if (version === 1) {
            store.importLegacy();
            db.prepare('INSERT INTO schema_migrations(version,checksum) VALUES(?,?)').run(
              version,
              checksum,
            );
          } else
            db.prepare('INSERT INTO schema_migrations(id,checksum) VALUES(?,?)').run(id, checksum);
        }
        const previousId = migrations[count - 1]?.id ?? '';
        db.prepare(
          "UPDATE schema_migrations SET applied_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id>?",
        ).run(previousId);
      });
    const cleanup = () => {
      if (db.prepare('SELECT 1 FROM legacy_cleanup LIMIT 1').get())
        transaction(db, () => store.cleanSources());
    };
    cleanup();
    const result = transaction(db, () => fn(store));
    cleanup();
    return result;
  } finally {
    db.close();
  }
}
