export { corruptFileName, readLocalContainer, temporaryFileName } from './container.js';
export type { LocalContainerKind, LocalFileRead } from './container.js';

export { accountDirectoryName, LOCAL_DIRECTORY, LOCAL_FILE } from './paths.js';

export {
  ACCOUNT_FILE_SCHEMA,
  AUTH_FILE_SCHEMA,
  DEFAULT_KEYBOARD_FILE,
  DEFAULT_MOBILE_DEVICE_FILE,
  KEYBOARD_FILE_SCHEMA,
  LOCALE_OVERRIDE_SCHEMA,
  MOBILE_DEVICE_FILE_SCHEMA,
  QUOTA_NOTICE_ACKNOWLEDGMENT_SCHEMA,
} from './files.js';
export type { AccountFile, AuthFile, KeyboardFile, MobileDeviceFile } from './files.js';

export {
  compactHistoryLog,
  HISTORY_ENTRY_SCHEMA,
  historyRetentionCutoff,
  makeHistoryTombstone,
  mergeHistoryLogs,
  parseHistoryLog,
  protectHistoryContext,
  serializeHistoryLine,
} from './history.js';
export type { HistoryEntry, HistoryLogLine } from './history.js';

export {
  applyDictionaryLog,
  DICTIONARY_LOG_CONSUMED_FIELD,
  readDictionaryLogConsumed,
} from './dictionary-log.js';

export { onboardingProgressFor } from './onboarding-progress.js';

export { createOwnerEpoch } from './owner-epoch.js';
export type { OwnerGuard } from './owner-epoch.js';

export {
  RECORDING_CAPACITY_BYTES,
  RECORDING_FILE,
  RECORDING_MANIFEST_SCHEMA,
  RECORDING_MAX_AUDIO_BYTES,
  RECORDING_MAX_PCM_BYTES,
} from './recordings.js';
export type { RecordingManifest } from './recordings.js';

export { CLIENT_POLICY_SNAPSHOT_SCHEMA, ClientPolicySession } from './client-policy-session.js';
export type { ClientPolicySnapshot } from './client-policy-session.js';

export { applyDictionaryReceipt, mergeDictionaryPull } from './dictionary-sync.js';
export type { DictionaryMergeResult } from './dictionary-sync.js';
