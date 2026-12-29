/**
 * Local storage for the HarmonyOS main app (storage.md), with the same layout as Android PressayStore:
 * `<filesDir>/device.json`, `auth.json`, `keyboard.json`, `accounts/<encodeURIComponent(userId)>/...`.
 *
 * The native layer returns raw state files for JS to validate. Before rewriting history, it checks that entries
 * are readable by the shared schema. History is SQLite on Android; here `history.app.jsonl` carries the same
 * semantics: overwrite by id, delete via tombstones, prune by retention period, and hand rows to JS sorted by
 * createdAt descending (same shape as Android `history()` output).
 */
import { DICTIONARY_INJECTION_LIMIT } from '../generated/PressayDictionary.generated';
import fs from '@ohos.file.fs';
import hilog from '@ohos.hilog';
import util from '@ohos.util';
import type common from '@ohos.app.ability.common';
import { HISTORY_DATE, HISTORY_STATUSES } from '../generated/PressayHistoryFormat.generated';

interface LearningRow {
  id: string;
  word: string;
  heardAs: string[];
  deletedAt?: string | null;
}
interface LearningChange {
  op: 'learn';
  id: string;
  word: string;
  heardAs: string;
  createdAt: string;
  entryId?: string;
  previous?: string[];
}
function readLearningLines(text: string): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object') result.push(row);
    } catch {
      continue;
    }
  }
  return result;
}
function cancelledIds(lines: Record<string, unknown>[]): Set<string> {
  const result = new Set<string>();
  for (const line of lines)
    if (line.op === 'undo' && Array.isArray(line.targets))
      for (const id of line.targets) if (typeof id === 'string') result.add(id);
  return result;
}
function learningKey(word: string): string {
  return word.normalize('NFKC').trim().toLowerCase();
}

const FILE_DEVICE = 'device.json';
const FILE_AUTH = 'auth.json';
const FILE_KEYBOARD = 'keyboard.json';
const FILE_ONBOARDING_COACH = 'onboarding-coach.json';
/** Android `PressayOnboardingCoach.FRESH_MS`. */
const COACH_FRESH_MS = 5000;
const FILE_ACCOUNT = 'account.json';
const FILE_DICTIONARY = 'dictionary.json';
const FILE_VOCABULARY = 'vocabulary.json';
const FILE_HISTORY_APP = 'history.app.jsonl';
const FILE_HISTORY_KEYBOARD = 'history.keyboard.jsonl';
const FILE_DICTIONARY_KEYBOARD = 'dictionary.keyboard.jsonl';
const DIRECTORY_ACCOUNTS = 'accounts';
const DIRECTORY_ACCOUNT_DELETIONS = 'account-deletions';

/** Contract HISTORY_RETENTION_OPTIONS (none is handled separately). */
const RETENTION_DAYS: Record<string, number | null> = {
  forever: null,
  '30d': 30,
  '7d': 7,
  '1d': 1,
};

const DICTIONARY_LOG_LINE_LIMIT = 200;
const DISPLAY_LOCALES = ['zh-CN', 'zh-TW', 'en-US'];
const TRADITIONAL_REGIONS = ['tw', 'hk', 'mo'];
/**
 * Primary language subtags normalized to Chinese: Mandarin and a few Sinitic languages still written in Han
 * characters.
 */
const CHINESE_PRIMARY_TAGS = ['zh', 'yue', 'cmn', 'nan', 'hak'];

export function normalizeDisplayLocale(input: string): string {
  const subtags = input
    .toLowerCase()
    .split(/[-_]/)
    .filter((tag) => tag.length > 0);
  const primary = subtags[0];
  if (!primary || !CHINESE_PRIMARY_TAGS.includes(primary)) return 'en-US';
  const script = subtags.find((tag) => tag.length === 4);
  if (script === 'hant') return 'zh-TW';
  if (script === 'hans') return 'zh-CN';
  return subtags.slice(1).some((tag) => tag.length === 2 && TRADITIONAL_REGIONS.includes(tag))
    ? 'zh-TW'
    : 'zh-CN';
}

export function corruptFileName(name: string, now: Date = new Date()): string {
  return `${name}.corrupt-${now.toISOString().replace(/:/g, '-').replace(/\./g, '-')}`;
}

/**
 * Data group shared by the main app and the input method. AGC assigns this ID when the "input method in-app
 * data sharing" capability is approved, and writes it into the signing profile's `data-group-ids`; the ID is
 * fixed by AGC, not chosen by us. The HarmonyOS input method extension runs in its own sandbox and cannot see
 * the main app's filesDir; the two sides only read and write the same files inside this group directory.
 */
export const PRESSAY_DATA_GROUP = 'group.1516753898738609142';

export class PressayStore {
  /**
   * The root is `<group directory>/pressay`. If the signature lacks the data group, it falls back to
   * `<filesDir>/pressay`: the main app still works, but the input method cannot read the sign-in state.
   * Only the main app can see the legacy sandbox. The IME may already have initialized the shared root.
   */
  static async open(context: common.Context, migrateFrom?: string): Promise<PressayStore> {
    let groupDir: string | null = null;
    try {
      groupDir = await context.getGroupDir(PRESSAY_DATA_GROUP);
    } catch (error) {
      hilog.error(
        0x5052,
        'PressayStore',
        'getGroupDir failed: %{public}s',
        String((error as Error)?.message ?? error),
      );
    }
    if (!groupDir) return new PressayStore(`${context.filesDir}/pressay`);
    const store = new PressayStore(`${groupDir}/pressay`);
    if (migrateFrom && migrateFrom !== groupDir) {
      const legacy = `${migrateFrom}/pressay`;
      const marker = `${legacy}/.shared-imported`;
      if (fs.accessSync(legacy) && !fs.accessSync(marker)) {
        // A failed import must not let a new empty login overwrite the old one. Retry on the next open.
        store.withHistoryLock(() => {
          store.importDirectory(legacy, store.root);
          if (!store.writeAtomic(marker, '1')) throw new Error('state_write_failed');
        });
      }
    }
    return store;
  }

  /** Move missing entries only. Publish credentials last, after the account data is in place. */
  private importDirectory(source: string, target: string): void {
    const names = fs
      .listFileSync(source)
      .sort((a, b) => Number(a === FILE_AUTH) - Number(b === FILE_AUTH));
    for (const name of names) {
      const from = `${source}/${name}`;
      const to = `${target}/${name}`;
      if (fs.statSync(from).isDirectory()) {
        if (!fs.accessSync(to)) fs.moveDirSync(from, target, 0);
        else this.importDirectory(from, to);
      } else if (!fs.accessSync(to)) {
        fs.moveFileSync(from, to);
      } else if (name === FILE_HISTORY_APP || name === FILE_HISTORY_KEYBOARD) {
        // Retry-safe even if the process died between committing the merged file and unlinking its source.
        // Both logs can contain tombstones and unrecognized rows. Keep the shared copy first on equal dates.
        const current = fs.readTextSync(to);
        const seen = new Set(current.split('\n'));
        const missing = fs
          .readTextSync(from)
          .split('\n')
          .filter((line) => line && !seen.has(line));
        if (missing.length > 0) {
          const prefix = !current || current.endsWith('\n') ? current : current + '\n';
          if (!this.writeAtomic(to, prefix + missing.join('\n') + '\n'))
            throw new Error('state_write_failed');
        }
        this.remove(from);
      }
    }
  }

  constructor(readonly root: string) {
    mkdirs(root);
  }

  get deviceFile(): string {
    return `${this.root}/${FILE_DEVICE}`;
  }
  get authFile(): string {
    return `${this.root}/${FILE_AUTH}`;
  }
  get keyboardFile(): string {
    return `${this.root}/${FILE_KEYBOARD}`;
  }
  /**
   * Onboarding practice page currently shown by the main app (`{mode, at}`). The input method runs in its own
   * process here, so the app's in-memory flag (Android `PressayOnboardingCoach`) cannot reach it; like iOS, the
   * app refreshes this every second and the keyboard only trusts a value younger than COACH_FRESH_MS.
   */
  get onboardingCoachFile(): string {
    return `${this.root}/${FILE_ONBOARDING_COACH}`;
  }

  writeOnboardingCoach(mode: string | null): void {
    const value =
      mode === 'dictation' || mode === 'translation' || mode === 'command' ? mode : null;
    if (value === null) {
      this.remove(this.onboardingCoachFile);
      return;
    }
    this.writeAtomic(this.onboardingCoachFile, JSON.stringify({ mode: value, at: Date.now() }));
  }

  onboardingCoach(): 'dictation' | 'translation' | 'command' | null {
    const value = this.readObject(this.onboardingCoachFile);
    const mode = value?.mode;
    const at = typeof value?.at === 'number' ? value.at : 0;
    if (Date.now() - at >= COACH_FRESH_MS || Date.now() < at - COACH_FRESH_MS) return null;
    return mode === 'dictation' || mode === 'translation' || mode === 'command' ? mode : null;
  }

  accountDirectory(ownerId: string): string {
    return `${this.root}/${DIRECTORY_ACCOUNTS}/${encodeURIComponent(ownerId)}`;
  }
  accountFile(ownerId: string): string {
    return `${this.accountDirectory(ownerId)}/${FILE_ACCOUNT}`;
  }
  dictionaryFile(ownerId: string): string {
    return `${this.accountDirectory(ownerId)}/${FILE_DICTIONARY}`;
  }
  vocabularyFile(ownerId: string): string {
    return `${this.accountDirectory(ownerId)}/${FILE_VOCABULARY}`;
  }
  historyFile(ownerId: string): string {
    return `${this.accountDirectory(ownerId)}/${FILE_HISTORY_APP}`;
  }
  /** The IME appends here. The app shares the same lock for imports, erasure and retention. */
  keyboardHistoryFile(ownerId: string): string {
    return `${this.accountDirectory(ownerId)}/${FILE_HISTORY_KEYBOARD}`;
  }
  keyboardDictionaryLogFile(ownerId: string): string {
    return `${this.accountDirectory(ownerId)}/${FILE_DICTIONARY_KEYBOARD}`;
  }

  pendingDeletionFile(ownerId: string): string {
    if (!ownerId || ownerId === '.' || ownerId === '..') throw new Error('invalid_owner');
    return `${this.root}/${DIRECTORY_ACCOUNT_DELETIONS}/${encodeURIComponent(ownerId)}`;
  }

  hasPendingDeletion(ownerId: string): boolean {
    return fs.accessSync(this.pendingDeletionFile(ownerId));
  }

  pendingDeletionOwnerIds(): string[] {
    const directory = `${this.root}/${DIRECTORY_ACCOUNT_DELETIONS}`;
    if (!fs.accessSync(directory)) return [];
    return fs
      .listFileSync(directory)
      .filter((name) => !name.startsWith('.'))
      .map((name) => decodeURIComponent(name));
  }

  deleteConfirmedAccountData(ownerId: string): void {
    const directory = this.accountDirectory(ownerId);
    if (fs.accessSync(directory)) fs.rmdirSync(directory);
    const marker = this.pendingDeletionFile(ownerId);
    if (fs.accessSync(marker)) fs.unlinkSync(marker);
  }

  /** The main app may only quarantine, via the bridge, the few files it owns itself. */
  mainAppOwnedFile(name: string, ownerId: string | null): string | null {
    if (name === FILE_DEVICE) return this.deviceFile;
    if (!ownerId) return null;
    if (name === FILE_ACCOUNT) return this.accountFile(ownerId);
    if (name === FILE_DICTIONARY) return this.dictionaryFile(ownerId);
    if (name === FILE_VOCABULARY) return this.vocabularyFile(ownerId);
    return null;
  }

  quarantine(path: string): boolean {
    if (!fs.accessSync(path)) return false;
    const slash = path.lastIndexOf('/');
    try {
      fs.renameSync(
        path,
        `${path.substring(0, slash)}/${corruptFileName(path.substring(slash + 1))}`,
      );
      return true;
    } catch {
      return false;
    }
  }

  readText(path: string): string | null {
    if (!fs.accessSync(path)) return null;
    return fs.readTextSync(path);
  }

  storedOwnerId(): string | null {
    try {
      const value = JSON.parse(this.readText(this.authFile) ?? 'null') as {
        userId?: unknown;
      } | null;
      return typeof value?.userId === 'string' && value.userId ? value.userId : null;
    } catch {
      return null;
    }
  }

  // MARK: Input method read-only view (the main app writes, the input method only reads; same names and meaning
  // as Android PressayStore)

  private readObject(path: string): Record<string, unknown> | null {
    try {
      const value: unknown = JSON.parse(this.readText(path) ?? 'null');
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  /**
   * owner and token come from the same auth.json read (ownership.md, "Pre-network owner check and credential
   * lookup share one source").
   */
  authSnapshot(): { ownerId: string | null; accessToken: string | null } {
    const auth = this.readObject(this.authFile);
    const session = auth?.session as Record<string, unknown> | undefined;
    const ownerId = typeof auth?.userId === 'string' && auth.userId ? auth.userId : null;
    const accessToken =
      typeof session?.accessToken === 'string' && session.accessToken ? session.accessToken : null;
    if (
      this.statePending(this.authFile) ||
      (ownerId &&
        (this.hasPendingDeletion(ownerId) || this.statePending(this.accountFile(ownerId))))
    )
      return { ownerId: null, accessToken: null };
    return { ownerId, accessToken };
  }

  onSessionInvalidated: (() => void) | null = null;

  /**
   * A protected request answered 401 for `accessToken`: invalidate exactly that session, the same way the main app
   * does on session expiry (it deletes `auth.json`; Android `PressayStore.invalidateSession`). The input method
   * runs in its own process, so the file is first moved aside atomically and checked there: a session the main
   * app wrote in the meantime (another account or a fresh sign-in) is put back untouched. Account data stays for
   * the same account to sign back in. Returns whether the session was removed.
   */
  invalidateSession(accessToken: string, headers?: object): boolean {
    const rejected = this.authSnapshot();
    if (rejected.accessToken !== accessToken || !rejected.ownerId) return false;
    const values = (headers ?? {}) as Record<string, unknown>;
    const receipt = Object.keys(values).find(
      (key) => key.toLowerCase() === 'x-pressay-account-deleted',
    );
    if (
      receipt &&
      String(values[receipt]) === '1' &&
      !this.writeAtomic(this.pendingDeletionFile(rejected.ownerId), '{}')
    )
      return false;
    const aside = `${this.authFile}.invalidated-${Date.now()}`;
    try {
      fs.renameSync(this.authFile, aside);
    } catch {
      return false;
    }
    const moved = this.readObject(aside)?.session as Record<string, unknown> | undefined;
    if (moved?.accessToken === accessToken) {
      this.remove(aside);
      this.onSessionInvalidated?.();
      return true;
    }
    // A newer session landed between the check and the move: restore it unless the main app wrote yet another.
    try {
      if (!fs.accessSync(this.authFile)) fs.renameSync(aside, this.authFile);
      else this.remove(aside);
    } catch {
      /* the main app's next write recreates auth.json */
    }
    return false;
  }

  /** Data sending consent (mobile-gates.md): accounts without consent send no data to third-party AI providers. */
  hasDataSendingConsent(ownerId: string | null): boolean {
    if (!ownerId) return false;
    const device = this.readObject(this.deviceFile) ?? {};
    if (device.consentOwnerId === ownerId) return true;
    const owners = device.consentOwnerIds;
    if (!Array.isArray(owners) || owners.length > 64) return false;
    return owners.every((owner) => typeof owner === 'string') && owners.includes(ownerId);
  }

  /** Public key the account's dictation context is sealed with (account.json `encryptionPublicKey`). */
  encryptionPublicKey(ownerId: string | null): string | null {
    if (!ownerId) return null;
    const key = this.readObject(this.accountFile(ownerId))?.encryptionPublicKey;
    return typeof key === 'string' && key.trim() ? key : null;
  }

  preferences(ownerId: string | null): Record<string, unknown> {
    if (!ownerId || this.statePending(this.accountFile(ownerId))) return {};
    const preferences = this.readObject(this.accountFile(ownerId))?.preferences;
    return preferences !== null && typeof preferences === 'object'
      ? (preferences as Record<string, unknown>)
      : {};
  }

  /**
   * The injected vocabulary reads only the main app's derived vocabulary.json and rebuilds each `{word, heardAs}`
   * entry, so extra keys never leave the device.
   */
  vocabulary(ownerId: string): { word: string; heardAs: string[] }[] {
    const raw = this.readObject(this.vocabularyFile(ownerId))?.vocabulary;
    const terms: { word: string; heardAs: string[] }[] = [];
    if (Array.isArray(raw)) this.pushVocabulary(raw, terms);
    this.pushLearned(ownerId, terms);
    return terms;
  }

  private pushVocabulary(raw: unknown[], terms: { word: string; heardAs: string[] }[]): void {
    for (const item of raw) {
      if (terms.length >= DICTIONARY_INJECTION_LIMIT) break;
      const entry = item as { word?: unknown; heardAs?: unknown } | null;
      const word = typeof entry?.word === 'string' ? entry.word.trim() : '';
      if (!word) continue;
      const heardAs = Array.isArray(entry?.heardAs)
        ? (entry!.heardAs as unknown[])
            .filter((form: unknown) => typeof form === 'string' && form.trim())
            .map((form) => (form as string).trim())
        : [];
      terms.push({ word, heardAs });
    }
  }

  /**
   * Words the keyboard learned that the main app has not merged yet (Android `vocabularyWithLearned`): log
   * lines newer than vocabulary.json, de-duplicated by NFKC + lower case, within the injection limit.
   */
  private pushLearned(ownerId: string, terms: { word: string; heardAs: string[] }[]): void {
    const text = this.readText(this.keyboardDictionaryLogFile(ownerId));
    if (!text) return;
    let since = 0;
    try {
      const vocabulary = this.vocabularyFile(ownerId);
      if (fs.accessSync(vocabulary)) since = fs.statSync(vocabulary).mtime * 1000;
    } catch {
      since = 0;
    }
    const key = (word: string): string => word.normalize('NFKC').toLowerCase();
    const seen = new Set(terms.map((term) => key(term.word)));
    const cancelled = cancelledIds(readLearningLines(text));
    for (const line of text.split('\n')) {
      if (terms.length >= DICTIONARY_INJECTION_LIMIT) break;
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (
        !row ||
        cancelled.has(String(row.id)) ||
        row.op !== 'learn' ||
        typeof row.word !== 'string' ||
        typeof row.createdAt !== 'string'
      )
        continue;
      if (!(Date.parse(row.createdAt) > since)) continue;
      const word = row.word.trim();
      if (!word || seen.has(key(word))) continue;
      seen.add(key(word));
      const heardAs =
        typeof row.heardAs === 'string' && row.heardAs.trim() ? [row.heardAs.trim()] : [];
      terms.push({ word, heardAs });
    }
  }

  /**
   * The keyboard's learning log (`dictionary.keyboard.jsonl`, the input method is its only writer): one `learn`
   * line per candidate; the main app merges them into the dictionary idempotently by line id. Keeps the last
   * 200 lines (Android DICTIONARY_LOG_LINE_LIMIT).
   */
  private learningEntries(owner: string): Map<string, LearningRow> {
    const file = this.readObject(this.dictionaryFile(owner));
    const result = new Map<string, LearningRow>();
    const entries = Array.isArray(file?.entries) ? (file.entries as LearningRow[]) : [];
    for (const row of entries)
      if (row && typeof row.word === 'string' && Array.isArray(row.heardAs))
        result.set(learningKey(row.word), row);
    const consumed = new Set(
      Array.isArray(file?.keyboardLogConsumed) ? (file.keyboardLogConsumed as string[]) : [],
    );
    const lines = readLearningLines(this.readText(this.keyboardDictionaryLogFile(owner)) ?? '');
    const cancelled = cancelledIds(lines);
    for (const line of lines) {
      if (
        line.op !== 'learn' ||
        typeof line.id !== 'string' ||
        typeof line.word !== 'string' ||
        typeof line.heardAs !== 'string'
      )
        continue;
      const key = learningKey(line.word);
      const old = result.get(key);
      if (consumed.has(line.id)) {
        if (
          cancelled.has(line.id) &&
          old &&
          old.id === (line.entryId ?? line.id) &&
          old.heardAs[old.heardAs.length - 1] === line.heardAs
        ) {
          if (Array.isArray(line.previous)) old.heardAs = line.previous as string[];
          else old.deletedAt = String(line.createdAt);
        }
      } else if (!cancelled.has(line.id)) {
        result.set(key, {
          id: old?.id ?? line.id,
          word: old?.word ?? line.word,
          heardAs: [...(old?.heardAs ?? []), line.heardAs].slice(-3),
        });
      }
    }
    return result;
  }

  appendLearned(
    ownerId: string,
    candidates: { word: string; heardAs: string }[],
  ): LearningChange[] {
    if (!candidates.length || this.authSnapshot().ownerId !== ownerId) return [];
    const entries = this.learningEntries(ownerId);
    const changes: LearningChange[] = [];
    for (const candidate of candidates) {
      const key = learningKey(candidate.word);
      const old = entries.get(key);
      const form = candidate.heardAs.normalize('NFKC').trim();
      if (
        key === learningKey(form) ||
        (old &&
          !old.deletedAt &&
          old.heardAs.some((value) => learningKey(value) === learningKey(form)))
      )
        continue;
      const line: LearningChange = {
        op: 'learn',
        id: util.generateRandomUUID(false),
        word: old?.word ?? candidate.word,
        heardAs: form,
        createdAt: new Date().toISOString(),
      };
      if (old) {
        line.entryId = old.id;
        if (!old.deletedAt) line.previous = old.heardAs;
      }
      changes.push(line);
      entries.set(key, {
        id: old?.id ?? line.id,
        word: line.word,
        heardAs: [...(old?.heardAs ?? []), form].slice(-3),
      });
    }
    if (!changes.length) return [];
    const path = this.keyboardDictionaryLogFile(ownerId);
    const lines = (this.readText(path) ?? '').split('\n').filter((line) => line.trim());
    for (const change of changes) lines.push(JSON.stringify(change));
    return this.writeAtomic(path, lines.slice(-DICTIONARY_LOG_LINE_LIMIT).join('\n') + '\n')
      ? changes
      : [];
  }

  undoLearning(owner: string, changes: LearningChange[]): boolean {
    if (this.authSnapshot().ownerId !== owner) return false;
    const entries = this.learningEntries(owner);
    for (const line of changes) {
      const row = entries.get(learningKey(line.word));
      if (
        !row ||
        row.deletedAt ||
        row.word !== line.word ||
        row.id !== (line.entryId ?? line.id) ||
        row.heardAs[row.heardAs.length - 1] !== line.heardAs
      )
        return false;
    }
    return this.appendDictionaryUsage(
      owner,
      JSON.stringify({
        op: 'undo',
        id: util.generateRandomUUID(false),
        targets: changes.map((line) => line.id),
        createdAt: new Date().toISOString(),
      }),
    );
  }

  /**
   * One dictionary `use` line (`ImeDictionaryUsage`) into the keyboard's log, for the current account only. Keeps
   * the last 200 lines like `appendLearned`; `pushLearned` reads `learn` lines only, so use lines never become
   * injected terms.
   */
  appendDictionaryUsage(ownerId: string, line: string): boolean {
    if (!line || this.authSnapshot().ownerId !== ownerId) return false;
    const path = this.keyboardDictionaryLogFile(ownerId);
    const lines = (this.readText(path) ?? '').split('\n').filter((row) => row.trim());
    lines.push(line);
    return this.writeAtomic(path, `${lines.slice(-DICTIONARY_LOG_LINE_LIMIT).join('\n')}\n`);
  }

  /** UI language: `device.localeOverride ?? account.preferences.locale ?? normalized system locale`. */
  displayLocale(systemLocale: string): string {
    const override = this.readObject(this.deviceFile)?.localeOverride;
    if (typeof override === 'string' && DISPLAY_LOCALES.includes(override)) return override;
    const account = this.preferences(this.authSnapshot().ownerId).locale;
    if (typeof account === 'string' && DISPLAY_LOCALES.includes(account)) return account;
    return normalizeDisplayLocale(systemLocale);
  }

  /**
   * Write and fsync a temp file in the same directory, then rename over the target: readers only ever see the old
   * file or the complete new one.
   */
  writeAtomic(path: string, text: string): boolean {
    const temporary = `${path}.tmp-${util.generateRandomUUID(false)}`;
    try {
      mkdirs(path.substring(0, path.lastIndexOf('/')));
      const file = fs.openSync(
        temporary,
        fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC,
      );
      try {
        const bytes = new util.TextEncoder().encodeInto(text);
        if (fs.writeSync(file.fd, bytes.buffer) !== bytes.byteLength)
          throw new Error('short_write');
        fs.fsyncSync(file.fd);
      } finally {
        fs.closeSync(file);
      }
      fs.renameSync(temporary, path);
      return true;
    } catch {
      try {
        this.remove(temporary);
      } catch {
        /* Preserve the original failure. */
      }
      return false;
    }
  }

  /** Keep the old file for recovery, but withhold its authorization after a failed replacement. */
  statePending(path: string): boolean {
    return fs.accessSync(`${path}.pending`);
  }

  writeState(path: string, text: string | null): void {
    const marker = `${path}.pending`;
    try {
      if (text === null) this.remove(path);
      else if (!this.writeAtomic(path, text)) throw new Error('state_write_failed');
      this.remove(marker);
    } catch {
      const pending = fs.openSync(marker, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY);
      fs.closeSync(pending);
      throw new Error('state_write_failed');
    }
  }

  remove(path: string): void {
    if (fs.accessSync(path)) fs.unlinkSync(path);
  }

  // MARK: History

  /** A stable file descriptor serializes both processes across atomic log replacements. */
  private withHistoryLock<T>(action: () => T): T {
    return this.withLock('history.lock', action);
  }

  /** Synchronous operations (including dismissal) must never wait on a different process. */
  withLock<T>(name: 'history.lock' | 'client-policy.lock', action: () => T): T {
    const lock = fs.openSync(`${this.root}/${name}`, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE);
    try {
      lock.tryLock(true);
      return action();
    } finally {
      fs.closeSync(lock);
    }
  }

  /** A busy peer may be committing a rejection. Queue the comparison, never the HTTP request. */
  async withPolicyLock<T>(action: () => T): Promise<T> {
    const lock = fs.openSync(
      `${this.root}/client-policy.lock`,
      fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE,
    );
    try {
      try {
        lock.tryLock(true);
      } catch {
        await lock.lock(true);
      }
      return action();
    } finally {
      fs.closeSync(lock);
    }
  }

  history(ownerId: string): string | null {
    const rows = this.historyRows(ownerId);
    return rows.entries
      .filter((entry) => !rows.deleted.has(String(entry.id)))
      .sort(
        (left, right) => Date.parse(String(right.createdAt)) - Date.parse(String(left.createdAt)),
      )
      .map((entry) => JSON.stringify(entry))
      .join('\n');
  }

  /**
   * `append`: a new entry or tombstone; `update`: overwrite an existing entry by id (retry result). Both
   * deduplicate by id and keep the last write.
   */
  writeHistory(ownerId: string, lineJson: string): void {
    const row = JSON.parse(lineJson) as Record<string, unknown>;
    if (!row || typeof row.id !== 'string' || !row.id || (!isTombstone(row) && !isEntry(row)))
      throw new Error('invalid_history_row');
    const rows = this.historyRows(ownerId);
    if (isTombstone(row)) {
      if (!rows.deleted.has(row.id)) rows.tombstones.push(row);
      rows.deleted.add(row.id);
    } else {
      const index = rows.entries.findIndex((entry) => entry.id === row.id);
      if (index >= 0) rows.entries[index] = row;
      else rows.entries.push(row);
    }
    if (isTombstone(row)) {
      this.withHistoryLock(() => {
        this.saveHistory(ownerId, rows);
        this.rewriteKeyboardHistory(ownerId, null, rows.deleted);
      });
    } else this.saveHistory(ownerId, rows);
  }

  pruneHistory(ownerId: string, retention: string): void {
    if (retention !== 'none' && !(retention in RETENTION_DAYS)) return;
    const rows = this.historyRows(ownerId);
    const days = retention === 'none' ? 0 : RETENTION_DAYS[retention];
    if (days === null) return;
    const cutoff = Date.now() - days * 86_400_000;
    // An explicit "none" discards the whole log, as in compactHistoryLog. Otherwise preserve unknown rows.
    if (retention === 'none') rows.unreadable = [];
    const kept = (entry: Record<string, unknown>): boolean =>
      retention !== 'none' && Date.parse(String(entry.createdAt)) >= cutoff;
    rows.entries = rows.entries.filter(kept);
    // Keep tombstones in addition to erasing content, so a late import cannot resurrect deleted rows.
    this.withHistoryLock(() => {
      const deletedAt = new Date().toISOString();
      const retainedIds = new Set(rows.entries.map((entry) => String(entry.id)));
      const keyboard = this.parseHistoryRows(this.readText(this.keyboardHistoryFile(ownerId)));
      for (const entry of keyboard.entries) {
        if (
          typeof entry.id !== 'string' ||
          rows.deleted.has(entry.id) ||
          retainedIds.has(entry.id) ||
          kept(entry)
        )
          continue;
        rows.deleted.add(entry.id);
        rows.tombstones.push({ id: entry.id, deletedAt });
      }
      this.saveHistory(ownerId, rows);
      this.rewriteKeyboardHistory(ownerId, retention, rows.deleted);
    });
  }

  /** Tombstones also cover a crash between saving the app log and erasing the keyboard copy. */
  keyboardHistory(ownerId: string): string | null {
    const text = this.readText(this.keyboardHistoryFile(ownerId));
    if (text === null) return null;
    const deleted = this.historyRows(ownerId).deleted;
    const rows = this.parseHistoryRows(text);
    return [
      ...rows.entries.filter(
        (entry) => !deleted.has(String(entry.id)) && !rows.deleted.has(String(entry.id)),
      ),
      ...rows.tombstones,
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n');
  }

  // MARK: Keyboard history (input method side; Android PressayAccountDatabase.appendKeyboardHistory /
  // compactKeyboardHistory)

  /**
   * Append one row for the signed-in account. Nothing is written when the account changed since the run started,
   * there is no session, or the retention is "none" (do not save). Expired rows are dropped in the same rewrite.
   */
  appendKeyboardHistory(ownerId: string, entry: Record<string, unknown>): boolean {
    if (!isEntry(entry)) return false;
    return this.withHistoryLock(() => {
      const auth = this.authSnapshot();
      if (auth.ownerId !== ownerId || !auth.accessToken) return false;
      const retention = this.preferences(ownerId).historyRetention;
      if (retention === 'none') return false;
      const deleted = this.historyRows(ownerId).deleted;
      if (deleted.has(String(entry.id))) return false;
      const kept = this.keptKeyboardHistory(ownerId, retention, deleted);
      kept.lines.push(JSON.stringify(entry));
      return this.writeAtomic(this.keyboardHistoryFile(ownerId), `${kept.lines.join('\n')}\n`);
    });
  }

  /** Apply the account's retention to the keyboard log; rewrites only when a row goes. */
  compactKeyboardHistory(ownerId: string): void {
    const auth = this.authSnapshot();
    if (auth.ownerId !== ownerId || !auth.accessToken) return;
    const retention = this.preferences(ownerId).historyRetention;
    // Unknown or unreadable retention: never delete (a wrong deletion cannot be undone).
    if (retention !== 'none' && !(typeof retention === 'string' && retention in RETENTION_DAYS))
      return;
    this.withHistoryLock(() =>
      this.rewriteKeyboardHistory(ownerId, retention, this.historyRows(ownerId).deleted),
    );
  }

  private rewriteKeyboardHistory(ownerId: string, retention: unknown, deleted: Set<string>): void {
    const kept = this.keptKeyboardHistory(ownerId, retention, deleted);
    if (!kept.changed) return;
    const path = this.keyboardHistoryFile(ownerId);
    if (kept.lines.length === 0) this.remove(path);
    else if (!this.writeAtomic(path, `${kept.lines.join('\n')}\n`))
      throw new Error('state_write_failed');
  }

  private keptKeyboardHistory(
    ownerId: string,
    retention: unknown,
    deleted: Set<string>,
  ): { lines: string[]; changed: boolean } {
    const text = this.readText(this.keyboardHistoryFile(ownerId)) ?? '';
    if (retention === 'none') return { lines: [], changed: text.length > 0 };
    const days =
      typeof retention === 'string' && retention in RETENTION_DAYS
        ? RETENTION_DAYS[retention]
        : null;
    const cutoff = days === null ? null : Date.now() - days * 86_400_000;
    const lines: string[] = [];
    let changed = false;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      if (cutoff !== null || deleted.size > 0) {
        try {
          const row = JSON.parse(line) as Record<string, unknown>;
          if (
            isEntry(row) &&
            (deleted.has(String(row.id)) ||
              (cutoff !== null && Date.parse(String(row.createdAt)) < cutoff))
          ) {
            changed = true;
            continue;
          }
        } catch {
          // Unreadable lines stay as they are (same as compactHistoryLog).
        }
      }
      lines.push(line);
    }
    return { lines, changed };
  }

  private historyRows(ownerId: string): HistoryRows {
    return this.parseHistoryRows(this.readText(this.historyFile(ownerId)));
  }

  private parseHistoryRows(text: string | null): HistoryRows {
    const rows: HistoryRows = {
      entries: [],
      deleted: new Set<string>(),
      tombstones: [],
      unreadable: [],
    };
    if (text === null) return rows;
    const lines = text.split('\n');
    const entries = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as Record<string, unknown>;
        if (isTombstone(row) && typeof row.id === 'string') {
          rows.deleted.add(row.id);
          rows.tombstones.push(row);
          continue;
        }
        if (isEntry(row) && typeof row.id === 'string') {
          const prior = entries.get(row.id);
          if (!prior || Date.parse(String(row.createdAt)) > Date.parse(String(prior.createdAt)))
            entries.set(row.id, row);
          continue;
        }
      } catch {
        // A truncated final line is still part of the source. Preserve it without a new terminator.
      }
      rows.unreadable.push(i + 1 < lines.length ? line + '\n' : line);
    }
    rows.entries = Array.from(entries.values());
    return rows;
  }

  private saveHistory(ownerId: string, rows: HistoryRows): void {
    const lines = [
      ...rows.entries.filter((entry) => !rows.deleted.has(String(entry.id))),
      ...rows.tombstones,
    ].map((row) => JSON.stringify(row));
    const data = lines.join('\n') + (lines.length ? '\n' : '') + rows.unreadable.join('');
    if (!this.writeAtomic(this.historyFile(ownerId), data)) throw new Error('state_write_failed');
  }
}

interface HistoryRows {
  entries: Record<string, unknown>[];
  deleted: Set<string>;
  tombstones: Record<string, unknown>[];
  unreadable: string[];
}

function validCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isEntry(row: Record<string, unknown>): boolean {
  return (
    !!row &&
    typeof row.id === 'string' &&
    row.id.length > 0 &&
    typeof row.status === 'string' &&
    HISTORY_STATUSES.includes(row.status) &&
    typeof row.text === 'string' &&
    typeof row.createdAt === 'string' &&
    HISTORY_DATE.test(row.createdAt) &&
    (row.appName === null || typeof row.appName === 'string') &&
    (row.detectedLanguage === null || typeof row.detectedLanguage === 'string') &&
    validCount(row.durationMs) &&
    validCount(row.wordCount)
  );
}

/** Same as Android: a row with a valid deletedAt that is not an entry (no createdAt) is a tombstone. */
function isTombstone(row: Record<string, unknown>): boolean {
  return (
    !!row &&
    typeof row.id === 'string' &&
    row.id.length > 0 &&
    typeof row.deletedAt === 'string' &&
    HISTORY_DATE.test(row.deletedAt) &&
    row.createdAt === undefined &&
    row.status === undefined
  );
}

function mkdirs(path: string): void {
  if (!path || fs.accessSync(path)) return;
  mkdirs(path.substring(0, path.lastIndexOf('/')));
  fs.mkdirSync(path);
}
