/**
 * Minimum implementation of mobile local Devlog: in-process ring buffer + development console output.
 * Only structured fields (endpoints, issue paths, etc.) are recorded; the request body, transcripts, or host content are not recorded.
 */
export interface DevlogEntry {
  /** `info` refers to development period traces (such as boot page switching): only logs are displayed in the console, and the development period warning bar covering the interface is not displayed. */
  readonly level: 'error' | 'warn' | 'info';
  readonly at: string;
  readonly event: string;
  readonly details: Readonly<Record<string, string | number | boolean | readonly string[]>>;
}

const CAPACITY = 200;
const entries: DevlogEntry[] = [];

export function devlog(
  level: DevlogEntry['level'],
  event: string,
  details: DevlogEntry['details'],
): void {
  const entry: DevlogEntry = { level, at: new Date().toISOString(), event, details };
  entries.push(entry);
  if (entries.length > CAPACITY) entries.splice(0, entries.length - CAPACITY);
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    if (level === 'info') console.log(`[devlog:${level}] ${event}`, details);
    else console.warn(`[devlog:${level}] ${event}`, details);
  }
}

export function recentDevlog(): readonly DevlogEntry[] {
  return entries;
}

/** Test Case: Clear buffer. */
export function resetDevlogForTests(): void {
  entries.length = 0;
}
