/**
 * Local file layout: Three identical ends, ownership is represented by the directory.
 * Only names are provided here; the root directory is determined by each platform.
 */

export const LOCAL_FILE = {
  /** Device-level: Current session. */
  auth: 'auth.json',
  /** Device-level: The preferences of this machine. */
  device: 'device.json',
  /** Device-level: Status of the mobile keyboard extension/IME. */
  keyboard: 'keyboard.json',
  /** Account-level: Identity and preference caching. */
  account: 'account.json',
  /** Account-level history and recording metadata. */
  database: 'account.sqlite',
  /** Account-level (Desktop Only): Unconfirmed run events. */
  clientEvents: 'client-events.json',
  /** Upgrade source: Desktop legacy history. */
  history: 'history.jsonl',
  /** Upgrade source: Old history from the mobile host app. */
  historyApp: 'history.app.jsonl',
  /** Upgrade source: Mobile keyboard extension / IME old history. */
  historyKeyboard: 'history.keyboard.jsonl',
  /** Account-level: Local copy of the dictionary. */
  dictionary: 'dictionary.json',
  /** Account-level (only for movement): Derived injection dictionary. */
  vocabulary: 'vocabulary.json',
  /** Account-level (only for mobile): The keyboard extension/IME logs the words observed in the direct writing observation window, which are then idempotently merged into the dictionary after being read by the host app. */
  dictionaryKeyboard: 'dictionary.keyboard.jsonl',
  /** Old version mobile account directory's cancellation marker, for migration and supplementation only. */
  pendingDelete: 'pending-delete',
  /** Instant Level (Only Movement): A typed command from the keyboard to explicitly confirm the quota receipt. */
  quotaNoticeAck: 'quota-notice-ack.json',
  /** Instant Level (iOS Only): A receipt for exceeding the quota reported by the host app to the currently visible keyboard. */
  quotaNotice: 'quota-notice.json',
} as const;

export const LOCAL_DIRECTORY = {
  accountDeletions: 'account-deletions',
  accounts: 'accounts',
  runs: 'runs',
  recordings: 'recordings',
} as const;

/** Account Directory Name: `userId` is always percent-encoded (`encodeURIComponent` semantics), with identical three endpoints. */
export function accountDirectoryName(userId: string): string {
  return encodeURIComponent(userId);
}
