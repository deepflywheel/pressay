import { z } from 'zod';
import {
  ENCRYPTED_CONTEXT_SCHEMA,
  DICTATION_CONTEXT_SCHEMA,
  type DictationContext,
  type EncryptedContext,
} from '@pressay/contracts';

import type { HistoryRetention } from '@pressay/contracts';

/**
 * Historical Log.
 *
 * `text` is the final result; the details of the desktop instructions are retained on this machine and will be deleted together with the result.
 * Do not save the procedure version, write each sentence separately, or store the text operation results. Only associate with the local recording as an optional identity, without saving the file path.
 * Exception is optional `context`: The spoken context obtained at that moment is also attached to the feedback sent by the user, and is not displayed on the interface.
 * Exception is optional `transcript`: The original ASR transcription of this run is only included with the feedback actively provided by the user, and is not displayed on the interface.
 *
 * There is only one implementation for merging and compressing: two logs for mobile devices, and one log for desktop—this is its degenerate case.
 */

const text = () => z.string().optional().catch(undefined);
/**
 * Reading structure of old version plaintext history: Fields have the same name and meaning as the oral testimonies (contracts `DICTATION_CONTEXT_SCHEMA`).
 * Persistent shapes are not strict and have no upper length limit: tolerate each item individually, treat missing items as missing, pass unknown items through; the sender truncates them according to the contract limit before sending with feedback.
 */
export const HISTORY_CONTEXT_SCHEMA = z
  .object({
    appId: text(),
    appName: text(),
    windowTitle: text(),
    pageTitle: text(),
    pageUrl: text(),
    input: z
      .object({ before: text(), selected: text(), after: text() })
      .passthrough()
      .optional()
      .catch(undefined),
    relatedBefore: text(),
    relatedAfter: text(),
    visibleText: text(),
  })
  .passthrough();
export type HistoryContext = z.infer<typeof HISTORY_CONTEXT_SCHEMA>;

export const HISTORY_ENTRY_SCHEMA = z
  .object({
    id: z.string().min(1),
    /** Desktop local recording identity; only associated with identities, no saved path. */
    recordingId: z.guid().optional().catch(undefined),
    /** Closed: Whether the retention line has successfully completed the ASR milestone; the old record is unknown. */
    asrComplete: z.boolean().optional().catch(undefined),
    /** Output: inserted=Writing succeeded, copied=Copying completed, closed=Save and close, failed=There is text but both writing and clipboard operations failed. */
    status: z.enum(['inserted', 'copied', 'closed', 'failed']),
    text: z.string(),
    /** Oral original text (full ASR original transcription); old records and those where the original text cannot be obtained are not written, and bad values are treated as missing. */
    transcript: z.string().optional().catch(undefined),
    mode: z.enum(['dictation', 'command']).optional().catch(undefined),
    inputMode: z.enum(['dictation', 'translation', 'command']).optional().catch(undefined),
    delivery: z.enum(['replace', 'insert']).optional().catch(undefined),
    command: z
      .object({ original: z.string(), instruction: z.string() })
      .passthrough()
      .optional()
      .catch(undefined),
    appName: z.string().nullable(),
    /** Oral context of the moment; old records, instructions, and file restoration lines are not written, and invalid values are treated as missing. */
    context: z
      .union([ENCRYPTED_CONTEXT_SCHEMA, HISTORY_CONTEXT_SCHEMA])
      .nullable()
      .optional()
      .catch(undefined),
    detectedLanguage: z.string().nullable(),
    durationMs: z.number().int().nonnegative(),
    /** Only from run result metadata; no estimation of character count is allowed on either side. */
    wordCount: z.number().int().nonnegative(),
    createdAt: z.string().datetime(),
  })
  .passthrough();
export type HistoryEntry = z.infer<typeof HISTORY_ENTRY_SCHEMA>;

/** Protect the context when adding or modifying a single history item; retain the original row only during retention period compression. */
export function protectHistoryContext(
  entry: HistoryEntry,
  seal: (plain: DictationContext) => EncryptedContext | null,
): HistoryEntry {
  if (entry.context == null) return entry;
  const envelope = ENCRYPTED_CONTEXT_SCHEMA.safeParse(entry.context);
  if (envelope.success) return { ...entry, context: envelope.data };
  const plain = DICTATION_CONTEXT_SCHEMA.safeParse(entry.context);
  return { ...entry, context: plain.success ? seal(plain.data) : null };
}

/** Gravestone: Only written into the log by the main moving app, overriding any other entries with the same ID. */
export const HISTORY_TOMBSTONE_SCHEMA = z
  .object({
    id: z.string().min(1),
    deletedAt: z.string().datetime(),
  })
  .passthrough();
export type HistoryTombstone = z.infer<typeof HISTORY_TOMBSTONE_SCHEMA>;

export function makeHistoryTombstone(
  id: string,
  nowIso: string = new Date().toISOString(),
): HistoryTombstone {
  return { id, deletedAt: nowIso };
}

export type HistoryLogLine =
  | { readonly kind: 'entry'; readonly entry: HistoryEntry }
  | { readonly kind: 'tombstone'; readonly tombstone: HistoryTombstone }
  /** Unreadable lines: Retained as is; written back as originally during compression (The writer must not omit any lines other than those skipped on the read side). */
  | { readonly kind: 'unreadable'; readonly raw: string };

/** Line by line analysis; broken lines (incomplete or unknown shape) are marked separately to prevent the entire document from failing to be read. */
export function parseHistoryLog(text: string | null | undefined): HistoryLogLine[] {
  if (!text) return [];
  const lines: HistoryLogLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      lines.push({ kind: 'unreadable', raw });
      continue;
    }
    const entry = HISTORY_ENTRY_SCHEMA.safeParse(json);
    if (entry.success) {
      lines.push({ kind: 'entry', entry: entry.data });
      continue;
    }
    // A damaged entry can also carry a deletedAt extension. All native importers require
    // deletion markers to have neither entry discriminator before discarding the original.
    if (json && typeof json === 'object' && ('status' in json || 'createdAt' in json)) {
      lines.push({ kind: 'unreadable', raw });
      continue;
    }
    const tombstone = HISTORY_TOMBSTONE_SCHEMA.safeParse(json);
    if (tombstone.success) lines.push({ kind: 'tombstone', tombstone: tombstone.data });
    else lines.push({ kind: 'unreadable', raw });
  }
  return lines;
}

export function serializeHistoryLine(line: HistoryLogLine): string {
  if (line.kind === 'unreadable') return line.raw;
  return JSON.stringify(line.kind === 'entry' ? line.entry : line.tombstone);
}

/** Days corresponding to each retention period; the days appear only here, and the value names are used elsewhere. */
const RETENTION_DAYS: Record<Exclude<HistoryRetention, 'none' | 'forever'>, number> = {
  '1d': 1,
  '7d': 7,
  '30d': 30,
};

/**
 * Expiration Time: Entries that are earlier than this time have expired. Since `forever` has no expiration time, null is returned.
 * `none` Don't go here—it means "do not save". It should be discarded along with the monument, and handled in an earlier branch by the caller.
 */
export function historyRetentionCutoff(
  retention: Exclude<HistoryRetention, 'none'>,
  nowMs: number,
): number | null {
  if (retention === 'forever') return null;
  return nowMs - RETENTION_DAYS[retention] * 86_400_000;
}

/**
 * Merge raw logs or reuse parsed snapshots. The newest readable entry wins, retaining the first
 * occurrence on ties. A tombstone in any log hides all entries with the same id.
 */
export function mergeHistoryLogs(
  logs: readonly (string | null | undefined | readonly HistoryLogLine[])[],
  retention: HistoryRetention,
  nowMs: number = Date.now(),
): HistoryEntry[] {
  if (retention === 'none') return [];
  const deleted = new Set<string>();
  const byId = new Map<string, { entry: HistoryEntry; time: number }>();
  for (const log of logs) {
    const lines = typeof log === 'string' || log == null ? parseHistoryLog(log) : log;
    for (const line of lines) {
      if (line.kind === 'unreadable') continue;
      if (line.kind === 'tombstone') {
        deleted.add(line.tombstone.id);
        continue;
      }
      const { entry } = line;
      const time = Date.parse(entry.createdAt);
      const current = byId.get(entry.id);
      if (!current || time > current.time) byId.set(entry.id, { entry, time });
    }
  }
  const cutoff = historyRetentionCutoff(retention, nowMs);
  return [...byId.values()]
    .filter(({ entry, time }) => !deleted.has(entry.id) && (cutoff === null || time >= cutoff))
    .sort((left, right) => right.time - left.time)
    .map(({ entry }) => entry);
}

export interface HistoryCompaction {
  /** Whether any lines were discarded; if false, the writer cannot rewrite the file. */
  readonly changed: boolean;
  /** Compressed file content; an empty string is retained during the retention period of `none`. The writer should delete the file instead of creating an empty one. */
  readonly text: string;
}

/**
 * Compress the log: Only remove expired lines and lines that have been overwritten by this log monument. The monument and lines that cannot be read are retained as is.
 * The tombstone should be left to cover the line in another log.
 */
export function compactHistoryLog(
  text: string | null | undefined,
  retention: HistoryRetention,
  nowMs: number = Date.now(),
): HistoryCompaction {
  const lines = parseHistoryLog(text);
  if (retention === 'none') return { changed: lines.length > 0, text: '' };
  const cutoff = historyRetentionCutoff(retention, nowMs);
  const deleted = new Set(
    lines.flatMap((line) => (line.kind === 'tombstone' ? [line.tombstone.id] : [])),
  );
  const kept = lines.filter((line) => {
    if (line.kind !== 'entry') return true;
    if (deleted.has(line.entry.id)) return false;
    return cutoff === null || Date.parse(line.entry.createdAt) >= cutoff;
  });
  const changed = kept.length !== lines.length;
  return {
    changed,
    text: kept.length === 0 ? '' : `${kept.map(serializeHistoryLine).join('\n')}\n`,
  };
}
