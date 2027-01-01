import { RECORDING_MANIFEST_SCHEMA, type RecordingManifest } from '@pressay/local-storage';
import type {
  CommandRequestBody,
  ClientAsrDiagnostics,
  ClientEventFailureReason,
  DiagnosticAttempt,
  DictationContext,
  EncryptedContext,
} from '@pressay/contracts';
import type { PurchaseInstallation, StoreSdk } from '../app/features/purchases/store-purchases';
import {
  Linking,
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
  TurboModuleRegistry,
} from 'react-native';
import { type RunPhase } from '@pressay/contracts';

import type { SettingsGuideKind, SettingsGuideScript } from '../ui/permission-guide/settings-guide';
import {
  MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA,
  type MobileQuotaNoticeCommand,
  type MobileQuotaNoticeAckCommand,
} from './quota-notice-command';

export interface PlatformInfo {
  /** Obtained from the system's input pattern list query, not recorded. */
  keyboardEnabled: boolean;
  keyboardSelected: boolean;
  /** Native reading from `keyboard.json.fullAccessGranted`; `state.keyboard` on the JS side is a projection of the same file. */
  keyboardFullAccess: boolean;
  /** Native reading from `keyboard.json.lastSeenAt`, converted to milliseconds (same scale as `Date.now()`); extended value never reached 0. */
  keyboardLastSeenAt: number;
  microphone: 'granted' | 'denied' | 'not-determined';
  /**
   * iOS "Wireless Data" Permission: On Chinese-market iPhones, users can turn off networking for a single app.
   * `restricted` It only indicates that the cellular network is turned off ("WLAN" and "Off" are both states). Whether it can connect to the network requires an actual request; Android does not return any information.
   */
  wirelessData?: 'allowed' | 'restricted' | 'unknown' | 'pending';
  /** Whether Android's front-end recording notification is visible and its three-level permissions; iOS does not request notification permissions and does not return. */
  notification?: 'granted' | 'denied';
  notificationPermission?: 'granted' | 'denied' | 'not-determined';
  notificationApp?: 'granted' | 'denied';
  notificationChannel?: 'granted' | 'denied';
  /** The last time the keyboard requested a recovery due to the host app being unreachable (in seconds); this message is displayed after the transition to show "Ready, please switch back". */
  voiceStandbyRecoveryRequestedAt: number;
  /** Only iOS Simulator + explicit launch parameters can be set to true to prevent isolated UI fixtures from accessing production APIs. */
  offlineQaFixture?: boolean;
  /** Only the iOS Simulator isolation fixture is available for page-by-page acceptance onboarding. */
  offlineQaOnboardingStep?: number;
  /** Simulator network disconnect fixture: Replicates the lifecycle of local tickets. */
  ticketLifecycleQaUrl?: string;
}

export interface AudioChunkEvent {
  base64: string;
}
export interface AudioCaptureInterruptedEvent {
  reason: 'microphone_busy' | 'user_stopped' | 'recording_failed';
}
/**
 * Keyboard run event (storage, contract `RUN_REQUEST_SCHEMA`):
 * The body of `start` consists of the fields in `request.json` and `action`. `commit` / `stop` represent respectively…
 * `confirmedAtTicks` / `stoppedAtTicks`; The host app's own `abort.json` is mapped to `cancel` in JS.
 * Oral testimony is handed over with the current request and cannot replace the input boxes of the host app itself.
 */
/**
 * The voice mode of "run" is determined by the entrance: the microphone capsule is used for oral commands, and the "help me write" key serves as an instruction.
 * The translation remains oral pipeline, with only an additional `outputLanguage` added to `commit`.
 */
export type KeyboardRunMode = 'dictation' | 'command';
/** Three successful ways to guide practice recognition: click to dictate, scroll up to translate, "Help me write". */
export type KeyboardPracticeMode = 'dictation' | 'translation' | 'command';

export interface KeyboardVoiceEvent {
  action: 'start' | 'commit' | 'stop' | 'cancel' | 'retry';
  requestId: string;
  /** start: The local account to which this operation belongs. */
  ownerId?: string;
  /**
   * Pushed-in entry: Default oral instruction; `command` and there is a selection area when pressed, `selection` is a frozen selection area.
   * On `commit`, `selection` is the rewrite range frozen at `T_confirm` (held "Help me write" key), replacing the one from `start`.
   */
  runMode?: KeyboardRunMode;
  selection?: string;
  writingContext?: CommandRequestBody['context'];
  /** Only follow `commit`: translate “run” into the target language frozen at `T_confirm` (=`commit.json.outputLanguage`); by default, it uses normal oral translation. */
  outputLanguage?: string;
  context?: DictationContext | EncryptedContext;
  /** Only with iOS's `start`: The host of this request—either the host app itself, other Apps that have been redirected with an identity, or those that have not been redirected at all. */
  hostKind?: 'self' | 'other' | 'unknown';
  /** Wall clock start time (ISO 8601); abandonment determination uses it, mach ticks are not comparable across restarts. */
  startedAt?: string;
  timeSourceId?: string;
  pressedAtTicks?: string;
  confirmedAtTicks?: string;
  stoppedAtTicks?: string;
}

/** The host app relays the real-time status of the voice output in the top bar of the keyboard. */
export interface KeyboardLivePayload {
  quotaBackup?: boolean;
  speechFallback?: boolean;
  /** Keyboard delivery may outlive the host's recognition/command pipeline. */
  deliveryWait?: { deadlineMs: number; quota: boolean };
  retryState?: 'ready' | 'running';
  transientAudio?: boolean;
  liveText: string;
  partialText: string;
}

/**
 * Keyboard run final state metadata: The keyboard writes its own history lines at the exit point (storage history log).
 * The host app no longer retains any history for keyboard input.
 */
export interface KeyboardRunMetadata {
  failureReason?: ClientEventFailureReason;
  durationMs: number;
  detectedLanguage: string | null;
  wordCount: number;
  /** End with truncation after being preempted by another application: The keyboard continues to be used as normal, and the explanation of the receipt is spoken out here. */
  truncation?: 'microphone_busy' | 'check_translation' | 'check_raw' | 'check_dictation';
  /** Oral instructions for the run command: Instructions detailing the keyboard input along with the frozen selection area, not included in the host. */
  instruction?: string;
  /** The delivery intent of the 'run' command: The keyboard input is written back to the current selection. */
  delivery?: 'replace' | 'insert';
  /** Translation result of the target language for "run": `raw_recovery` The keyboard does not write the host, only records history and returns receipts. */
  outputLanguage?: string;
  quality?: 'raw_recovery';
  /** When writing history lines on the keyboard, `transcript` is also written; if it cannot be obtained, it is absent. */
  transcript?: string;
  /** Realtime / file ASR diagnostics of the run; the keyboard spreads them into its run-terminal product event. */
  asrDiagnostics?: ClientAsrDiagnostics;
}

/** Terminal metadata of a keyboard run that produced no text (failure, no speech). */
export interface KeyboardRunFailureMetadata {
  failureReason?: ClientEventFailureReason;
  recoveryAction?: 'open_app' | 'upgrade_pro';
  asrDiagnostics?: ClientAsrDiagnostics;
}

/**
 * A single overall read of native storage (storage directory layout). Each field is either the **original text** or null.
 * (Null if not present). Native code does not perform JSON validation, does not rename fields, and does not delete them: Container-level judgment and field-level fault tolerance are all handled in JavaScript.
 * (Contract `readLocalContainer`) The isolation action is initiated by JS as the writer (`quarantineFile`).
 * Account-level files are only read when ownerId can be determined.
 */
export interface PersistedStore {
  confirmedDeletion?: boolean;
  device: string | null;
  auth: string | null;
  keyboard: string | null;
  account: string | null;
  dictionary: string | null;
  historyApp: string | null;
  /** The historical database is still accessible, but it still returns sessions with other local slices. */
  historyReadFailed?: boolean;
  historyKeyboard: string | null;
  /** The keyboard learns words in a direct observation window; the host app is read-only, and can be idempotently merged into the dictionary. */
  dictionaryKeyboard: string | null;
}

/**
 * Secret for website login handover PKCE. Hermes does not have Web Crypto.
 * The native platform CSPRNG and SHA-256; both are 43-bit base64url, stored only in the JS memory.
 */
export interface OAuthSecrets {
  verifier: string;
  challenge: string;
  flowId: string;
}

/** The host app owns and thus allows isolated files (corruption is isolated only by the writer). */
export type QuarantinableFile =
  | 'device.json'
  | 'account.json'
  | 'dictionary.json'
  | 'vocabulary.json';

export interface NativeHttpResponse {
  status: number;
  /** JSON object of response header name → value. */
  headers: string;
  body: string;
}

interface PressayNativeModule {
  manageAppleSubscriptions(): Promise<void>;
  getConstants?(): {
    bundledDevelopment?: boolean;
    clientKind?: 'pressay-android-play' | 'pressay-android-direct' | 'pressay-harmony';
    clientVersion?: string;
    /** Installed package metadata for About, separate from the normalized version used for requests. */
    versionName?: string;
    versionCode?: string;
    clientPolicyCache?: string;
  };
  writeClientPolicy(json: string): void;
  checkClientPolicy(reason: 'auto' | 'manual' | 'rejected'): Promise<string | null>;
  readClientPolicy(): string;
  keyboardVersionRejection?(): string;
  acknowledgeKeyboardVersionRejection?(token: string): void;
  dismissClientPolicy(): string;
  getPurchaseInstallation(): Promise<PurchaseInstallation>;
  readPlayCancellation(token: string): Promise<string | null>;
  rememberPlayCancellation(token: string, id: string): Promise<void>;
  clearPlayCancellation(token: string, id: string): boolean;
  hasPlaySubscription(productId: string): Promise<boolean>;
  /** When ownerId is null, the native system retrieves the userId from auth.json (only this field is parsed; if parsing fails, it indicates no login). */
  readStore(ownerId: string | null): Promise<PersistedStore>;
  writeDevice(json: string): Promise<void>;
  /** null means deleting the session file (logout, session expiration, deletion, unreadable). */
  writeAuth(json: string | null): Promise<void>;
  writeAccount(ownerId: string, json: string): Promise<void>;
  writeDictionary(ownerId: string, fileJson: string, vocabularyJson: string): Promise<void>;
  /** Adding historical rows to the account database or deleting tombstones. */
  appendHistory(ownerId: string, lineJson: string): Promise<void>;
  /** Update retry results based on identity within account transactions. */
  replaceHistoryEntry(ownerId: string, lineJson: string): Promise<void>;
  pruneHistory(ownerId: string, retention: string): Promise<void>;
  /** Rename the file owned by the host app to `corruptFileName(name)`; if the renaming fails, return false, and the original file remains in its original location. */
  quarantineFile(name: QuarantinableFile, ownerId: string | null): Promise<boolean>;
  deleteAccountData(ownerId: string): Promise<void>;
  /** After logging out and receiving confirmation from the server, remove the "Pending Deletion" marker from the directory. Upon startup, perform the deletion accordingly (to prevent orphaned directories from remaining permanently). */
  markAccountPendingDeletion(ownerId: string): Promise<void>;
  /** List of account directories on disk with the "Pending Deletion" tag, including ownerId. */
  listPendingAccountDeletions(): Promise<string[]>;
  /** Clean up the transient cross-process states such as run and keyboard dictionary commands; call when logging out and deleting keys. */
  clearTransient(): Promise<void>;
  getPlatformInfo(): Promise<PlatformInfo>;
  openKeyboardSettings(): Promise<void>;
  /** Only for iOS: First open the setup guide window, then open "Settings → Pressay"; if the script doesn't work, just open the settings. */
  openSettingsWithGuide?(scriptJson: string): Promise<void>;
  showKeyboardPicker(): Promise<void>;
  /** Is the current input method Pressay keyboard: iOS reads it as the input mode identifier for the first responder, Android reads it as the system default input method. */
  currentKeyboard(): Promise<string>;
  /** Only for iOS: The position of the system keyboard layout reference line in the main window; null when the window is not visible. */
  keyboardGuide?(): Promise<{ top: number; height: number; viewHeight: number } | null>;
  /** Attach guidance teaching markers to the keyboard: `dictation`, `command`, empty string removed; practice pages refreshed every second. */
  setOnboardingCoach(mode: string): Promise<void>;
  requestMicrophonePermission(): Promise<boolean>;
  startAudioCapture(): Promise<void>;
  confirmAudioCapture(confirmedAtTicks: string | null): Promise<void>;
  stopAudioCapture(): Promise<number | null>;
  finishAudioCapture(): Promise<void>;
  completeKeyboardVoiceRequest(
    requestId: string,
    text: string,
    error: string | null,
    metadataJson: string | null,
  ): Promise<void>;
  presentKeyboardQuotaNotice(commandJson: string): Promise<void>;
  completeKeyboardQuotaNoticeAck(commandId: string): Promise<void>;
  updateKeyboardVoiceRequest(
    requestId: string,
    phase: RunPhase,
    serverRunId: string | null,
  ): Promise<void>;
  updateKeyboardVoiceTiming(requestId: string, remainingMs: number): Promise<void>;
  updateKeyboardVoiceLive(requestId: string, payloadJson: string): Promise<void>;
  countWords(text: string): Promise<number>;
  saveCommunityCode(png: string): Promise<void>;
  copyText(text: string): Promise<void>;
  shareText(title: string, text: string): Promise<void>;
  createOAuthSecrets(): Promise<OAuthSecrets>;
  /** The user closes the authorization page and returns null (may be undefined in the new architecture). */
  openBrowserSignIn(url: string, callbackScheme: string): Promise<string | null | undefined>;
  /** HarmonyOS only: sends through Remote Communication Kit. Rejects on transport errors; any HTTP status resolves. */
  httpRequest?(
    method: string,
    url: string,
    headersJson: string,
    body: string | null,
    timeoutMs: number,
  ): Promise<NativeHttpResponse>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

interface RecordingNativeModule {
  isolatedGrant?(
    id: string,
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number,
  ): Promise<NativeHttpResponse | { timedOut: true }>;
  openOpus(): string | null;
  writeOpus(id: string, base64: string): string | null;
  finishOpus(id: string): string | null;
  freeOpus(id: string): boolean;
  begin(
    id: string,
    mode: NonNullable<RecordingManifest['inputMode']>,
    token: string,
  ): Promise<boolean>;
  beginTransient(
    id: string,
    mode: NonNullable<RecordingManifest['inputMode']>,
    token: string,
  ): Promise<boolean>;
  discardTransient(id: string): Promise<void>;
  seal(id: string, complete: boolean): Promise<string | null>;
  list(): Promise<string>;
  update(id: string, json: string, token: string): Promise<string>;
  remove(id: string): Promise<void>;
  upload(id: string, grant: string, terms: string, hints: string, token: string): Promise<string>;
  cancel(id: string): Promise<void>;
  audioBytes(id: string): Promise<number>;
  uploadFeedback(id: string, url: string, bytes: number, token: string): Promise<void>;
}
let joinedRecordingNative: RecordingNativeModule | null = null;
function recordingNative(): RecordingNativeModule {
  const value = NativeModules.PressayRecordings as RecordingNativeModule | undefined;
  if (!value) throw new Error('Recording runtime unavailable');
  // HarmonyOS: the synchronous Opus encoder is C++ (PressayRecordings), the file side is an ArkTS module.
  const files = NativeModules.PressayRecordingStore as RecordingNativeModule | undefined;
  if (!files) return value;
  joinedRecordingNative ??= {
    openOpus: () => value.openOpus(),
    writeOpus: (id, base64) => value.writeOpus(id, base64),
    finishOpus: (id) => value.finishOpus(id),
    freeOpus: (id) => value.freeOpus(id),
    begin: (id, mode, token) => files.begin(id, mode, token),
    beginTransient: (id, mode, token) => files.beginTransient(id, mode, token),
    discardTransient: (id) => files.discardTransient(id),
    seal: (id, complete) => files.seal(id, complete),
    list: () => files.list(),
    update: (id, json, token) => files.update(id, json, token),
    remove: (id) => files.remove(id),
    upload: (id, grant, terms, hints, token) => files.upload(id, grant, terms, hints, token),
    cancel: (id) => files.cancel(id),
    audioBytes: (id) => files.audioBytes(id),
    uploadFeedback: (id, url, bytes, token) => files.uploadFeedback(id, url, bytes, token),
  };
  return joinedRecordingNative;
}
/** Native upload failure is separate from HTTP API error actions; only a clear refusal can result in a failed outcome. */
export class FileTranscriptionError extends Error {
  constructor(
    readonly outcome: 'rejected' | 'timeout' | 'unknown',
    readonly category?: DiagnosticAttempt['errorCategory'],
    readonly httpStatus?: number,
  ) {
    super('File transcription unavailable');
  }
}
const NATIVE_FILE_OUTCOMES: Record<string, FileTranscriptionError['outcome']> = {
  file_timeout: 'timeout',
  file_rejected: 'rejected',
  file_unknown: 'unknown',
};
export const mobileRecordings = {
  begin: (
    id: string,
    mode: NonNullable<RecordingManifest['inputMode']>,
    token: string,
    allowTransient = false,
  ) =>
    allowTransient
      ? recordingNative().beginTransient(id, mode, token)
      : recordingNative().begin(id, mode, token),
  discardTransient: (id: string) => recordingNative().discardTransient(id),
  async seal(id: string, complete = true): Promise<RecordingManifest | null> {
    const value = await recordingNative().seal(id, complete);
    return value ? RECORDING_MANIFEST_SCHEMA.parse(JSON.parse(value)) : null;
  },
  async list(): Promise<RecordingManifest[]> {
    const rows: unknown = JSON.parse(await recordingNative().list());
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row) => {
      const result = RECORDING_MANIFEST_SCHEMA.safeParse(row);
      return result.success ? [result.data] : [];
    });
  },
  async update(
    id: string,
    patch: Partial<RecordingManifest>,
    token: string,
  ): Promise<RecordingManifest> {
    return RECORDING_MANIFEST_SCHEMA.parse(
      JSON.parse(await recordingNative().update(id, JSON.stringify(patch), token)),
    );
  },
  remove: (id: string) => recordingNative().remove(id),
  async upload(
    id: string,
    grant: unknown,
    terms: string[],
    hints: string[],
    token: string,
  ): Promise<string> {
    try {
      return await recordingNative().upload(
        id,
        JSON.stringify(grant),
        JSON.stringify(terms),
        JSON.stringify(hints),
        token,
      );
    } catch (error) {
      // A bridge may drop a custom `code` and keep only the message (RNOH ArkTS modules): accept either.
      const reason = error as { code?: string; message?: string } | null;
      const code = reason?.code ?? reason?.message ?? '';
      const status = Number(/^file_http_([1-5][0-9]{2})$/.exec(code)?.[1]);
      if (status)
        throw new FileTranscriptionError(
          [400, 401, 403, 413, 415, 422, 429].includes(status) ? 'rejected' : 'unknown',
          status === 429
            ? 'rate_limited'
            : status === 401 || status === 403
              ? 'authentication'
              : status >= 500
                ? 'provider_unavailable'
                : status === 413 || status === 415 || status === 422
                  ? 'invalid_audio'
                  : 'rejected',
          status,
        );
      for (const category of [
        'dns',
        'connect',
        'tls',
        'offline',
        'timeout',
        'invalid_response',
        'cancelled',
      ] as const)
        if (code === 'file_' + category)
          throw new FileTranscriptionError(
            category === 'timeout' ? 'timeout' : 'unknown',
            category,
          );
      throw new FileTranscriptionError(
        NATIVE_FILE_OUTCOMES[reason?.code ?? ''] ??
          NATIVE_FILE_OUTCOMES[reason?.message ?? ''] ??
          'unknown',
      );
    }
  },
  cancel: (id: string) => recordingNative().cancel(id),
  /**
   * Feedback includes a recording: The interface only receives `audio.ogg` bytes, and the path does not exceed the native boundary.
   * Native rejection occurs when the recording is unavailable (not belonging to the current account, not sealed, expired, or empty file). The caller should send a text message accordingly.
   */
  async audioBytes(id: string): Promise<number> {
    const bytes = Number(await recordingNative().audioBytes(id));
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('Recording unavailable');
    return bytes;
  },
  /**
   * Put the original bytes of the recording to the one-time upload address: `Content-Type: audio/ogg`, without an Authorization.
   * Number of bytes for native review session and declaration; the address enters the native mode only during this call, without logging.
   */
  uploadFeedback: (id: string, url: string, bytes: number, token: string) =>
    recordingNative().uploadFeedback(id, url, bytes, token),
};

const native = NativeModules.PressayMobileRuntime as PressayNativeModule | undefined;
const emitter = native ? new NativeEventEmitter(NativeModules.PressayMobileRuntime) : null;

function requireNative(): PressayNativeModule {
  if (!native) throw new Error('Pressay 原生运行时未连接');
  return native;
}

/**
 * Development machine host: The API for Debug is connected to the machine where Metro is located, both on the official development site and the development machine.
 * RN 0.77's URL.hostname has not been implemented; continue to use its getDevServer for the bundle URL.
 * Controlled matching, and retaining the square-bracketed IPv6 host. Only called by the development environment branch; for Android real devices.
 * The bundle host is the localhost that adb reverse maps to on the development machine.
 * developmentPlay includes a built-in bundle, which uses native build types to select fixed loops, without relying on Metro.
 */
/**
 * Native development build carrying its own JS bundle: Android developmentPlay, and HarmonyOS debug HAPs
 * (whose input method always runs a bundled keyboard JS). Such builds reach the development machine through
 * the device's loopback port forwarding (adb reverse / hdc rport), never production.
 */
function bundledDevelopmentBuild(): boolean {
  return (
    (Platform.OS === 'android' || (Platform.OS as string) === 'harmony') &&
    native?.getConstants?.().bundledDevelopment === true
  );
}

function developmentHost(): string {
  if (bundledDevelopmentBuild()) return '127.0.0.1';
  const source = TurboModuleRegistry.get<{ getConstants(): { scriptURL: string } }>('SourceCode');
  const host = source
    ?.getConstants()
    .scriptURL.match(/^https?:\/\/(\[[^\]]+\]|[^/:?#@]+)(?::\d+)?\//)?.[1];
  if (!host) throw new Error('development_bundle_url_unavailable');
  return host;
}

export const mobileRuntime = {
  /** Android, and HarmonyOS (whose main app and input method share the ruling through a file). */
  get androidPolicyBridge() {
    if (Platform.OS !== 'android' && (Platform.OS as string) !== 'harmony') return null;
    return {
      read: () => requireNative().readClientPolicy(),
      check: (reason: 'auto' | 'manual' | 'rejected') => requireNative().checkClientPolicy(reason),
      dismiss: () => requireNative().dismissClientPolicy(),
      observe: (notify: () => void) => {
        const subscription = emitter?.addListener('PressayClientPolicyChanged', notify);
        return () => subscription?.remove();
      },
    };
  },
  get clientIdentity() {
    return native?.getConstants?.();
  },
  keyboardVersionRejection(): string {
    return native?.keyboardVersionRejection?.() ?? '';
  },
  acknowledgeKeyboardVersionRejection(token: string): void {
    native?.acknowledgeKeyboardVersionRejection?.(token);
  },
  onKeyboardVersionRejected(listener: () => void): () => void {
    const subscription =
      Platform.OS === 'ios'
        ? emitter?.addListener('PressayKeyboardVersionRejected', listener)
        : undefined;
    return () => subscription?.remove();
  },
  get clientPolicyCache(): unknown {
    try {
      return JSON.parse(native?.getConstants?.().clientPolicyCache || 'null');
    } catch {
      return null;
    }
  },
  writeClientPolicy(snapshot: unknown): void {
    requireNative().writeClientPolicy(JSON.stringify(snapshot));
  },
  get developmentBuild(): boolean {
    return __DEV__ || bundledDevelopmentBuild();
  },
  hasPlaySubscription(productId: string): Promise<boolean> {
    return requireNative().hasPlaySubscription(productId);
  },
  playCancellation: {
    read: (token: string) => requireNative().readPlayCancellation(token),
    remember: (token: string, id: string) => requireNative().rememberPlayCancellation(token, id),
    clear: (token: string, id: string) => requireNative().clearPlayCancellation(token, id),
  },
  async purchaseInstallation(): Promise<PurchaseInstallation> {
    if (Platform.OS === 'ios')
      return { platform: 'ios', channel: 'apple', installer: null, development: __DEV__ };
    return requireNative().getPurchaseInstallation();
  },
  async purchaseSdk(): Promise<StoreSdk> {
    return (await import('../app/features/purchases/store-purchases-sdk')).storePurchasesSdk;
  },
  async manageAppleSubscriptions(): Promise<void> {
    return requireNative().manageAppleSubscriptions();
  },
  developmentApiBaseUrl(): string {
    return `http://${developmentHost()}:10040`;
  },
  /**
   * Website Development Site: Use 127.0.0.1 for loopback hosts—Google and Apple
   * The development whitelist only includes it; the local area network hosts use the same address, and the website for development and construction is based on pressay-dev.
   */
  developmentWebsiteOrigin(): string {
    const host = developmentHost();
    return `http://${host === 'localhost' || host === '127.0.0.1' || host === '[::1]' ? '127.0.0.1' : host}:10041`;
  },
  async readStore(ownerId: string | null = null): Promise<PersistedStore> {
    return requireNative().readStore(ownerId);
  },
  async writeDevice(json: string): Promise<void> {
    return requireNative().writeDevice(json);
  },
  async writeAuth(json: string | null): Promise<void> {
    return requireNative().writeAuth(json);
  },
  async writeAccount(ownerId: string, json: string): Promise<void> {
    return requireNative().writeAccount(ownerId, json);
  },
  async writeDictionary(ownerId: string, fileJson: string, vocabularyJson: string): Promise<void> {
    return requireNative().writeDictionary(ownerId, fileJson, vocabularyJson);
  },
  async appendHistory(ownerId: string, line: unknown): Promise<void> {
    return requireNative().appendHistory(ownerId, JSON.stringify(line));
  },
  async replaceHistoryEntry(ownerId: string, lineJson: string): Promise<void> {
    return requireNative().replaceHistoryEntry(ownerId, lineJson);
  },
  async pruneHistory(ownerId: string, retention: string): Promise<void> {
    return requireNative().pruneHistory(ownerId, retention);
  },
  async quarantineFile(name: QuarantinableFile, ownerId: string | null): Promise<boolean> {
    return requireNative().quarantineFile(name, ownerId);
  },
  async deleteAccountData(ownerId: string): Promise<void> {
    return requireNative().deleteAccountData(ownerId);
  },
  async markAccountPendingDeletion(ownerId: string): Promise<void> {
    return requireNative().markAccountPendingDeletion(ownerId);
  },
  async listPendingAccountDeletions(): Promise<string[]> {
    return requireNative().listPendingAccountDeletions();
  },
  async clearTransient(): Promise<void> {
    return requireNative().clearTransient();
  },
  async getPlatformInfo(): Promise<PlatformInfo> {
    return requireNative().getPlatformInfo();
  },
  async openKeyboardSettings(): Promise<void> {
    return requireNative().openKeyboardSettings();
  },
  /**
   * Go to System Settings. The four possible jumps in iOS are all "Settings → Pressay", with a guide window hovering above it.
   * Android doesn't have this small window for microphone permissions, while the rest are managed in the input method settings.
   */
  async openSettingsWithGuide(kind: SettingsGuideKind, script: SettingsGuideScript): Promise<void> {
    const native = requireNative();
    if (Platform.OS === 'ios' && native.openSettingsWithGuide)
      return native.openSettingsWithGuide(JSON.stringify(script));
    if (kind === 'microphone' || kind === 'network') return Linking.openSettings();
    return native.openKeyboardSettings();
  },
  async showKeyboardPicker(): Promise<void> {
    return requireNative().showKeyboardPicker();
  },
  async currentKeyboard(): Promise<'pressay' | 'other' | 'unknown'> {
    const kind = await requireNative().currentKeyboard();
    return kind === 'pressay' || kind === 'other' ? kind : 'unknown';
  },
  /** Position along the main window on the keyboard; null when this capability is not available (Android, old native shells) or the window is not readable. */
  async keyboardGuide(): Promise<{ top: number; height: number; viewHeight: number } | null> {
    const native = requireNative();
    return native.keyboardGuide ? native.keyboardGuide() : null;
  },
  async setOnboardingCoach(mode: KeyboardPracticeMode | null): Promise<void> {
    return requireNative().setOnboardingCoach(mode ?? '');
  },
  async openAppSettings(): Promise<void> {
    return Linking.openSettings();
  },
  async requestMicrophonePermission(): Promise<boolean> {
    if (Platform.OS === 'android' && Number(Platform.Version) >= 23) {
      const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
      return result === PermissionsAndroid.RESULTS.GRANTED;
    }
    return requireNative().requestMicrophonePermission();
  },
  startAudioCapture(): Promise<void> {
    return requireNative().startAudioCapture();
  },
  confirmAudioCapture(confirmedAtTicks: string | null = null): Promise<void> {
    return requireNative().confirmAudioCapture(confirmedAtTicks);
  },
  /** Reply: The number of samples already sent on the native side for this sampling; the caller must wait for all these samples to arrive before sealing them. */
  async stopAudioCapture(): Promise<number> {
    return Number(await requireNative().stopAudioCapture()) || 0;
  },
  finishAudioCapture(): Promise<void> {
    return requireNative().finishAudioCapture();
  },
  completeKeyboardVoiceRequest(
    requestId: string,
    text: string,
    error: string | null,
    metadata: KeyboardRunMetadata | KeyboardRunFailureMetadata | null = null,
  ): Promise<void> {
    return requireNative().completeKeyboardVoiceRequest(
      requestId,
      text,
      error,
      metadata ? JSON.stringify(metadata) : null,
    );
  },
  presentKeyboardQuotaNotice(
    command: Omit<MobileQuotaNoticeCommand, 'hostSessionGeneration'>,
  ): Promise<void> {
    return requireNative().presentKeyboardQuotaNotice(JSON.stringify(command));
  },
  completeKeyboardQuotaNoticeAck(commandId: string): Promise<void> {
    return requireNative().completeKeyboardQuotaNoticeAck(commandId);
  },
  updateKeyboardVoiceRequest(
    requestId: string,
    phase: RunPhase,
    serverRunId: string | null = null,
  ): Promise<void> {
    return requireNative().updateKeyboardVoiceRequest(requestId, phase, serverRunId);
  },
  updateKeyboardVoiceTiming(requestId: string, remainingMs: number): Promise<void> {
    if (Platform.OS !== 'ios') return Promise.resolve();
    return requireNative().updateKeyboardVoiceTiming(requestId, remainingMs);
  },
  /** iOS-specific: Write the complete draft snapshot and the unaccepted Raw tail into the App Group live inbox. */
  updateKeyboardVoiceLive(requestId: string, payload: KeyboardLivePayload): Promise<void> {
    if (Platform.OS !== 'ios') return Promise.resolve();
    return requireNative().updateKeyboardVoiceLive(requestId, JSON.stringify(payload));
  },
  countWords(text: string): Promise<number> {
    return requireNative().countWords(text);
  },
  saveCommunityCode(png: string): Promise<void> {
    return requireNative().saveCommunityCode(png);
  },
  copyText(text: string): Promise<void> {
    return requireNative().copyText(text);
  },
  shareText(title: string, text: string): Promise<void> {
    return requireNative().shareText(title, text);
  },
  openUrl(url: string): Promise<void> {
    return Linking.openURL(url);
  },
  createOAuthSecrets(): Promise<OAuthSecrets> {
    return requireNative().createOAuthSecrets();
  },
  /**
   * System Authorization Page (iOS ASWebAuthenticationSession, Android Custom Tabs): Return to original text.
   * The user has closed the session; there is only one session at the same time. Any new session will end with null.
   */
  openBrowserSignIn(url: string, callbackScheme: string): Promise<string | null | undefined> {
    return requireNative().openBrowserSignIn(url, callbackScheme);
  },
  /** Only iOS provides an independent URLSession for speech grants. */
  get isolatedGrantTransport() {
    const module = NativeModules.PressayRecordings as RecordingNativeModule | undefined;
    if (!module?.isolatedGrant) return null;
    return {
      send: module.isolatedGrant.bind(module),
      cancel: module.cancel.bind(module),
    };
  },
  /** HarmonyOS native HTTP (see `httpRequest`); null where the native module does not provide it. */
  get nativeHttpRequest(): NonNullable<PressayNativeModule['httpRequest']> | null {
    const httpRequest = native?.httpRequest;
    return httpRequest ? httpRequest.bind(native) : null;
  },
  onAudioChunk(listener: (event: AudioChunkEvent) => void): () => void {
    const subscription = emitter?.addListener('PressayAudioChunk', listener);
    return () => subscription?.remove();
  },
  /** iOS protected data unavailable (system screen lock): Preheating fails, not equivalent to normal background switching. */
  onVoiceTicketsInvalidated(listener: () => void): () => void {
    const subscription = emitter?.addListener('PressayVoiceTicketsInvalidated', listener);
    return () => subscription?.remove();
  },
  onAudioCaptureInterrupted(listener: (event: AudioCaptureInterruptedEvent) => void): () => void {
    const subscription = emitter?.addListener('PressayAudioCaptureTerminal', listener);
    return () => subscription?.remove();
  },
  onKeyboardPrepare(listener: () => void): () => void {
    const subscription = emitter?.addListener('PressayKeyboardPrepare', listener);
    return () => subscription?.remove();
  },
  onKeyboardVoiceRequest(listener: (event: KeyboardVoiceEvent) => void): () => void {
    const subscription = emitter?.addListener('PressayKeyboardVoiceRequest', listener);
    return () => subscription?.remove();
  },
  /** The keyboard just added a line to its history log (events with the same name at both ends); the host app rereads it on the front end immediately (usually only rereading when returning to the front end). */
  onKeyboardHistoryChanged(listener: () => void): () => void {
    const subscription = emitter?.addListener('PressayKeyboardHistoryChanged', listener);
    return () => subscription?.remove();
  },
  /** Return result: If `returned` is false, the scheme fails to jump back, and the interface switches to a slide-back boot process. */
  onKeyboardHandoff(
    listener: (event: { returned: boolean; requestId?: string }) => void,
  ): () => void {
    const subscription = emitter?.addListener('PressayKeyboardHandoff', (value: unknown) => {
      const event = value as { returned?: unknown; requestId?: unknown } | null;
      if (typeof event?.returned !== 'boolean') return;
      listener({
        returned: event.returned,
        ...(typeof event.requestId === 'string' ? { requestId: event.requestId } : {}),
      });
    });
    return () => subscription?.remove();
  },
  /**
   * The Android IME writes the speech result into the app's own input field, with only the mode enabled.
   * The keyboard run in iOS is executed by the host app itself. Whether it succeeds or not is determined in JavaScript, without using native events.
   */
  onKeyboardRunInserted(listener: (mode: KeyboardPracticeMode) => void): () => void {
    // Android emits it in-process; HarmonyOS relays the input method's common event (KeyboardEvents.ts).
    if (Platform.OS !== 'android' && (Platform.OS as string) !== 'harmony') return () => undefined;
    const subscription = emitter?.addListener('PressayKeyboardRunInserted', (value: unknown) => {
      const mode = (value as { mode?: unknown } | null)?.mode;
      if (mode === 'dictation' || mode === 'translation' || mode === 'command') listener(mode);
    });
    return () => subscription?.remove();
  },
  onKeyboardQuotaNoticeAck(listener: (event: MobileQuotaNoticeAckCommand) => void): () => void {
    const subscription = emitter?.addListener('PressayKeyboardQuotaNoticeAck', (value: unknown) => {
      const parsed = MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA.safeParse(value);
      if (parsed.success) listener(parsed.data);
    });
    return () => subscription?.remove();
  },
};

/** Mobile real-time encoding is executed in the native serial queue; the bridge only returns stable failures, never native exceptions. */
export function createLiveAudioEncoding() {
  return {
    format: 'ogg_opus' as const,
    sampleRateHz: 16_000,
    create() {
      const native = recordingNative();
      const id = native.openOpus();
      if (!id) throw new Error('audio_encoding_failed');
      let closed = false;
      const decode = (value: string | null) => {
        if (value === null) throw new Error('audio_encoding_failed');
        const binary = globalThis.atob(value),
          bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
      };
      return {
        encode(pcm: Uint8Array) {
          if (closed) throw new Error('audio_encoding_failed');
          let binary = '';
          for (const byte of pcm) binary += String.fromCharCode(byte);
          return decode(native.writeOpus(id, globalThis.btoa(binary)));
        },
        finish() {
          if (closed) throw new Error('audio_encoding_failed');
          return decode(native.finishOpus(id));
        },
        free() {
          if (!closed) {
            closed = true;
            native.freeOpus(id);
          }
        },
      };
    },
  };
}
