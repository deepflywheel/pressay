export type NoticeKind =
  | 'learning'
  | 'delivery'
  | 'file-asr'
  | 'message'
  | 'quota'
  | 'version-required'
  | 'version-recommended';

export interface Notice {
  remaining?: number;
  owner?: string;
  id: number;
  kind: NoticeKind;
  text: string;
  tone: 'info' | 'warning' | 'error';
  /** Button label, with what it does; checked against the host session that showed it. */
  action: string | null;
  perform: (() => void) | null;
}

// Receipts are independent events. A newer state replaces the previous state of its kind.
export function enqueue(queue: Notice[], next: Notice): Notice[] {
  const pending =
    next.kind === 'delivery' ? queue : queue.filter((entry) => entry.kind !== next.kind);
  return [...pending, next];
}

export function takeNext(queue: Notice[], owner: string | null): Notice | null {
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i].owner && queue[i].owner !== owner) queue.splice(i, 1);
  }
  const index = queue.findIndex((entry) => entry.kind === 'delivery');
  return queue.splice(Math.max(index, 0), 1)[0] ?? null;
}
