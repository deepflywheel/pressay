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
type LegacyRecord = { row: ReadableLine; source: string; hash: string };
type LegacyLog = {
  source: string;
  content: Buffer;
  lines: { original: Buffer; record?: LegacyRecord; rejected?: { entry: Entry; hash: string } }[];
};
function legacyLogs(directory: string, pending = sources): LegacyLog[] {
  const logs: LegacyLog[] = [];
  for (const source of sources) {
    if (!pending.includes(source)) continue;
    const content = readOptional(path.join(directory, source));
    if (!content) continue;
    const lines: LegacyLog['lines'] = [];
    for (const { original, line } of legacyLines(content)) {
      const row = line && parseHistoryLog(line)[0];
      if (!row || row.kind === 'unreadable') {
        const entry = line && object(line);
        if (entry && typeof entry.id === 'string' && typeof entry.createdAt === 'string')
          lines.push({ original, rejected: { entry, hash: digest(line) } });
        else lines.push({ original });
      } else lines.push({ original, record: { row, source, hash: digest(line) } });
    }
    logs.push({ source, content, lines });
  }
  return logs;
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

  // Decide across all files before repairing an interrupted migration. An unreadable
  // newer row can otherwise block every valid candidate via the SQL timestamp guard.
  private reconcileLogs(logs: LegacyLog[], fresh: boolean): Set<string> | undefined {
    const remember = this.db.prepare('INSERT OR IGNORE INTO legacy_lines VALUES(?,?)');
    const deleted = this.db.prepare('SELECT 1 FROM history_deletions WHERE id=?');
    const origins = new Map<HistoryEntry, LegacyRecord>();
    const receipt = this.db.prepare('SELECT 1 FROM legacy_lines WHERE source=? AND digest=?');
    const rejected = new Map<string, Entry[]>();
    const lines: ReadableLine[] = [];
    let changed = false;
    for (const log of logs) {
      for (const { record, rejected: invalid } of log.lines) {
        if (invalid && !fresh && receipt.get(log.source, invalid.hash)) {
          const id = String(invalid.entry.id);
          if (!rejected.has(id)) rejected.set(id, []);
          rejected.get(id)!.push(invalid.entry);
        }
        if (!record) continue;
        const { row, source, hash } = record;
        if (remember.run(source, hash).changes) changed = true;
        lines.push(row);
        if (row.kind === 'entry') origins.set(row.entry, record);
        else if (!deleted.get(row.tombstone.id)) {
          this.deleteEntry(row.tombstone.id);
          changed = true;
        }
      }
    }
    const winners = mergeHistoryLogs([lines], 'forever').filter((entry) => !deleted.get(entry.id));
    const read = () =>
      new Map(
        this.entries(null, -1, !fresh && winners.length === 1 ? winners[0]!.id : undefined).map(
          (entry) => [entry.id, entry],
        ),
      );
    const previous = fresh || !winners.length ? new Map<string, HistoryEntry>() : read();
    const verified = new Set<string>();
    const written: HistoryEntry[] = [];
    for (const entry of winners) {
      const current = previous.get(entry.id);
      if (current && Date.parse(current.createdAt) >= Date.parse(entry.createdAt)) {
        // Sealing a pending context is an expected change. Prefer an exact match
        // even if a rejected duplicate has the same timestamp and body.
        const sealed =
          entry.context &&
          !ENCRYPTED_CONTEXT_SCHEMA.safeParse(entry.context).success &&
          ENCRYPTED_CONTEXT_SCHEMA.safeParse(current.context).success;
        if (sameHistory(sealed ? { ...entry, context: current.context } : entry, current)) {
          verified.add(entry.id);
          continue;
        }
        // SQLite column affinity can make an invalid original look readable, e.g.
        // a numeric appName becomes text. Repair only a receipted version whose
        // identity, time, body and status still match. Preserve later user edits.
        const suspect = rejected
          .get(entry.id)
          ?.filter((raw) => raw.createdAt === current.createdAt);
        if (!suspect?.length) {
          if (Date.parse(current.createdAt) > Date.parse(entry.createdAt)) verified.add(entry.id);
          continue;
        }
        if (
          !suspect.some((raw) => raw.status === current.status && String(raw.text) === current.text)
        )
          continue;
      }
      // Reset pending pointers when replacing a rejected row. The normal update
      // trigger preserves them for user edits and keeps independent audio intact.
      if (!fresh) this.db.prepare('DELETE FROM history_details WHERE id=?').run(entry.id);
      const { source, hash } = origins.get(entry)!;
      const policy = fresh ? 'import' : 'update';
      if (entry.context && !ENCRYPTED_CONTEXT_SCHEMA.safeParse(entry.context).success)
        this.writeEntry({ ...entry, context: undefined }, policy, source, hash);
      else this.writeEntry(entry, policy);
      written.push(entry);
    }
    if (written.length || (fresh && lines.length)) {
      const actual = read();
      if (fresh && actual.size !== winners.length) throw Error('历史迁移回读不一致，已保留原文件');
      for (const entry of written) {
        const result = actual.get(entry.id);
        if (!result || !sameHistory(entry, result)) throw Error('历史迁移回读不一致，已保留原文件');
      }
    }
    // A new receipt, deletion or repair must commit before any file can be rewritten.
    return changed || written.length ? undefined : verified;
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
    const logs = legacyLogs(this.directory);
    this.reconcileLogs(logs, true);
    for (const { source } of logs) remember.run(source, null);
  }

  // Only remove source bytes in a separate transaction after a successful import.
  cleanSources(): void {
    const items = this.db.prepare('SELECT path,manifest_digest FROM legacy_cleanup').all();
    const pendingSources = items.map((item) => String(item.path));
    const purge = pendingSources.includes('purge-history');
    const logs = purge ? [] : legacyLogs(this.directory, pendingSources);
    const verified = this.reconcileLogs(logs, false);
    if (!verified) return;
    const deleted = this.db.prepare('SELECT 1 FROM history_deletions WHERE id=?');
    for (const item of items) {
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
        const log = logs.find((item) => item.source === name);
        if (log) {
          const { content } = log;
          const keep: Buffer[] = [];
          let pending = false;
          const key = this.publicKey;
          const locators = new Map(
            this.db
              .prepare('SELECT pending_digest,id FROM history_details WHERE pending_source=?')
              .all(name)
              .map((row) => [String(row.pending_digest), String(row.id)]),
          );
          for (const { original, record } of log.lines) {
            if (!record) {
              keep.push(original);
              continue;
            }
            const { row, hash } = record;
            const entryId = row.kind === 'entry' ? row.entry.id : row.tombstone.id;
            if (deleted.get(entryId)) continue;
            const id = locators.get(hash);
            if (!verified.has(entryId) || (id && id !== entryId)) {
              keep.push(original);
              pending = true;
              continue;
            }
            if (!id) continue;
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
