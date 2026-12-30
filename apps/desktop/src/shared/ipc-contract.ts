import type { DeletionAuthResponse } from '@pressay/contracts';
import type { SpeechErrorCode } from '@deepflywheel/speech/client';
import type {
  ClientAsrDiagnostics,
  SpeechAttemptTiming,
  EncryptedContext,
  FeedbackCapabilities,
  AuthUser,
  MyPreferences,
  ClientPolicy,
  DisplayLocale,
  DictionaryEntry,
  DictionaryWriteResult,
  RunPhase,
  SpeechRunConfig,
  SpeechFlowServerMessage,
  UsageQuota,
  UsageStats,
  CommerceEntitlement,
  GetSpeechProvidersResponse,
  SpeechProvider,
  ApiErrorCode,
  ClientAction,
  SpeechFlowErrorReason,
  OnboardingSurveyAnswer,
  DesktopLoginMethod,
} from '@pressay/contracts';
import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';
import type { DesktopDeviceSettings } from './device-settings.js';
import type { ShortcutBinding } from './shortcuts.js';
import type { FloatingBarAlert, AlertAction, AlertId, AlertMessage } from './alerts.js';
import type { UpdateState, PermissionState } from './desktop-status.js';
import type { MessageKey } from './i18n.js';
import type { SpeechFileLimitReason } from '@pressay/contracts';

export type DesktopInputMode = 'dictation' | 'translation' | 'command';
export type ShortcutField = 'voiceShortcut' | 'translationShortcut' | 'commandShortcut';
export type ShortcutValidation =
  | { readonly valid: true }
  | {
      readonly valid: false;
      readonly reason:
        | 'invalid'
        | 'unsupported'
        | 'anchor'
        | 'modifier'
        | 'reserved'
        | 'occupied'
        | 'conflict';
      readonly conflictField?: ShortcutField;
    };

export interface CaptureState {
  readonly activity?: number;
  readonly level: number;
  readonly capturing: boolean;
}

export type RecordingRecoveryResult =
  | { readonly ok: true }
  /**
   * `empty`: Active retry succeeded but no text was displayed; the original text remains unchanged.
   * `refine_failed`: Recognition successful, reorganization failed, original text retained; `refine_raw`: Same as above, but the line originally had incomplete text, preserved as identified.
   * `quota_exhausted`: Reorganized due to insufficient quota.
   */
  | {
      readonly ok: false;
      readonly reason:
        | SpeechFileLimitReason
        | 'failed'
        | 'empty'
        | 'refine_failed'
        | 'refine_raw'
        | 'quota_exhausted';
    };

/**
 * All channels between the main process and the rendering process should be declared only once here.
 *
 * preload generates the bridge based on this list, and the main process registers the handler according to the same list.
 * During startup, it will verify whether both sides are aligned (see main/ipc/register.ts).
 * The channel names are all `domain:action`, corresponding one by one to the `domain.action` on the bridge.
 *
 * The product has only one path: click, speak, click again, and paste the text when delivering.
 * Launch the application. No editing area, no standby surface; the rendering layer only has four regular windows and one that is only active during the run.
 * Appearing as a capsule, a notification window, and a persistent, invisible audio capture renderer.
 */

/**
 * Actions required by the client in case of a single API failure: Contract `CLIENT_ACTION` plus one scenario outside the contract—
 * The request never reached the server (`network`). All code failures related to consuming APIs are categorized by this type of branch, not by the code branch.
 */
export type ApiFailureAction = ClientAction | 'network';
export type EmailLoginResult =
  | { ok: true }
  | { ok: false; message: AlertMessage; action?: ApiFailureAction };

/**
 * Failed to run structured type: Channel error, take the reason on wire; failed to change ticket, take the HTTP error code.
 * Local failures are handled by the client's own enumeration. Telemetry classification only recognizes this type, and no further inference is made from the display text.
 */
export type VoiceFailureKind =
  | SpeechFlowErrorReason
  | ApiErrorCode
  | 'dev_speech_not_configured'
  | 'connection_failed'
  | 'microphone_denied'
  | 'microphone_missing'
  | 'microphone_busy'
  | 'capture_failed'
  | 'recording_failed'
  | 'audio_encoding_failed';

/**
 * A phase of a voice run. The rendering layer only renders according to the state, without self-derivation.
 *
 * The value is shared among all four terminals, `RunPhase`. The desktop no longer creates its own vocabulary.
 * The desktop knows one more thing about the presentation dimension—whether `T_confirm` has crossed it—that's up to `confirmed`.
 * Separate expression, not stuffed back into phase: Pre-recording is not run; it belongs to the judgment window dimension.
 * (`arbitration`'s `EngineState`).
 */
export type VoiceRunPhase = RunPhase;

/**
 * This run's mode: Click when there is no non-empty selection at that moment.
 * Phase does not represent mode: The oral mode and command mode share six states, and the capsule does not display mode labels.
 */
export type VoiceRunMode = 'dictation' | 'command';

export interface VoiceRunState {
  readonly phase: VoiceRunPhase;
  readonly mode: VoiceRunMode;
  readonly inputMode?: 'dictation' | 'translation' | 'command';
  readonly outputLanguage?: string | null;
  readonly translationLanguages?: readonly string[];
  /**
   * `T_confirm` Has it been crossed? Only `preparing` needs to distinguish between two things:
   * Pre-recorded candidates (unconfirmed, zero network, zero billing, zero history) and confirmed candidates with no first samples.
   * The remaining phases are always `true` (except for `idle`). The rendering layer does not need to judge each phase individually.
   */
  readonly confirmed: boolean;
  readonly runId: string | null;
  /** The reason for passing stability information across processes only in the failed state; any localized display text is determined by the renderer itself. */
  readonly failureKind: VoiceFailureKind | null;
}

/** Cross-process communication only supports stable semantics; the renderer must not infer sounds based on text or stages. */
export type FeedbackSound = 'ready-to-speak' | 'refinement-complete' | 'attention-required';

/**
 * The actual use of final-state text in the renderer, which determines whether the main process should send a confirmation back.
 * `discarded` indicates that the run has already ended at the rendering layer (in a late state), and the main process converges based on this.
 */
export type VoiceResultPurpose = 'dictation' | 'discarded';

/**
 * Confirmed local text recovery snapshot after running.
 *
 * The audio renderer is a real-time draft content owner, but the Main Process must hold the latest version.
 * Otherwise, when the renderer itself is the source of the failure, the text that has already appeared will disappear along with the process.
 * The snapshot only contains text and metadata for this round; it does not contain audio, nor does it imply any promise of continued delivery or automatic delivery later.
 */
export interface VoiceRecoverySnapshot {
  readonly runId: string;
  readonly serverRunId: string | null;
  /** This round of ASR text; only used for recovery chain, not for display of historical text. */
  readonly rawText: string;
  /** Current recoverable text in this round: the latest Formatted Snapshot plus the raw data that has not yet been accepted. */
  readonly runText: string;
  readonly durationMs: number;
  /** Use raw_recovery for an abnormal terminal state. Only a completed refinement may report that it finished. */
  readonly quality: 'raw_recovery';
}

/** Final draft organization quality; `raw_recovery` is the exact words spoken during the explicit delivery, not an empty final draft. */
export type VoiceResultQuality = 'formatted' | 'raw_recovery' | 'instruction';

/**
 * Reason for system enforcement of `T_stop`:
 * The provider stream in the recording disappeared, or it stopped after `finish()` and failed to deliver `finalized`. Both occur only when the local version has a stable final version.
 */
/**
 * Determination basis for the actual microphone opening point of the device:
 * `startup_mute` Crosses the device's silent start window and discards previous samples; `immediate` Continuous signal upon device activation.
 * `real_signal` The area to be cut contains a clear level, so the entire segment is retained; `timeout` The full judgment threshold is retained for the entire segment; `stopped` The process has been stopped before the judgment.
 */
export type VoiceDeviceLiveReason =
  | 'startup_mute'
  | 'immediate'
  | 'real_signal'
  | 'timeout'
  | 'stopped';

/** Sound capture startup segment duration: determining the starting point of the segment when the device is turned on, during the first batch of recordings, or when the device is in silent mode. */
export interface VoiceCaptureTiming {
  /** `getUserMedia` Time taken to execute the resolve operation. */
  readonly micOpenMs: number;
  /** Measure the time taken to start speaking until the first sample is collected (the block duration is deducted from the arrival time of the first block). */
  readonly firstSampleMs: number;
  /** Measure the time taken to speak into the device when the device is actually audible (`T_speak`). */
  readonly deviceLiveMs?: number;
  /** Criterion for determining the actual speaking point. */
  readonly liveReason?: VoiceDeviceLiveReason;
  /** Discarded device startup duration. */
  readonly trimmedMs?: number;
}

export type VoiceForcedStopReason = 'speech_stream_lost' | 'speech_finish_failed';

/** Final state of a single run: all facts related to the audio rendering process are handed over to the main process. */
export interface VoiceRunResult {
  readonly stopSentToFinalReceivedMs?: number | null;
  /** Local IPC: renderer's timeOrigin + monotonic time, Main converts to its own time origin. */
  readonly stopSentAt?: number | null;
  readonly asrFinishedAt?: number | null;
  readonly finalReceivedAt?: number | null;
  readonly runId: string;
  /** Server run identity accompanying the ticket; null for ticket paths such as connection failure. */
  readonly serverRunId: string | null;
  /**
   * Raw transcripts accumulated from `transcript` messages on the local machine. The final state `refined` no longer distributes them; the main process is used to guide the practice page.
   * "Compare with the original statement just now" and write the `transcript` of the line when it is deleted from history (only issued with active user feedback, not displayed in history).
   */
  readonly transcript: string;
  readonly refinedText: string;
  readonly durationMs: number;
  readonly detectedLanguage: string | null;
  /**
   * The fact that the word count owner is a server-side state; there is no server-side state for local literal delivery.
   * Use null to represent "calculated locally by the main process according to the same measurement rules".
   */
  readonly wordCount: number | null;
  /** Absence will be treated as `formatted`; `raw_recovery` will send a reply indicating that what was written is the original text. */
  readonly quality?: VoiceResultQuality;
  readonly purpose?: VoiceResultPurpose;
  /**
   * Empty final draft atomic recovery facts. The separate reportRecovery is responsible for running crash recovery; here it is included again.
   * Use `final` once to avoid race conditions between two IPC operations. Don't discard the locally formed text.
   */
  readonly recoverySnapshot?: VoiceRecoverySnapshot;
}

/** Guided practice focus; real results of the read-only input box stored in the official clipboard and notified via window. */
export type OnboardingPracticeTarget = 'editable' | 'readonly';

/**
 * Answer for one page of the questionnaire: questions, options, and self-filled instructions for "others". The platform and interface language are facts known to the main process.
 * Not reported by the page itself. Distributed according to the topic; only the options match the topic.
 */
export type OnboardingSurveyReply = OnboardingSurveyAnswer extends infer Answer
  ? Answer extends { readonly question: infer Question; readonly answer: infer Choice }
    ? { readonly question: Question; readonly answer: Choice; readonly otherText?: string }
    : never
  : never;

/** True voice final state of the guided exercise; not bound to external targets or written to history. */
export interface OnboardingPracticeResult {
  readonly practiceId: string;
  readonly inputMode: DesktopInputMode;
  readonly outputLanguage?: string;
  readonly delivery?: 'insert' | 'replace';
  readonly destination: 'field' | 'notice';
  readonly runId: string;
  /** This shortcut explicitly selects the wire mode. */
  readonly mode: VoiceRunMode;
  /** During rewriting, freeze the practice box selection marked with `T_press`; keep the read-only point as the original, and specify null for oral instructions. */
  readonly selection: string | null;
  /**
   * Oral: This is a cumulative raw transcription of the machine, intended only for comparison with the practice page "View the original words just spoken", not for historical records.
   * Rephrased: Instructions spoken by the user (Instructions are taken as stable transcripts, without further editing).
   */
  readonly transcript: string;
  readonly refinedText: string;
  readonly detectedLanguage: string | null;
  readonly durationMs: number;
}

/**
 * Settings visible to the rendering layer: device-level `device.json` and account preferences.
 * Additional main process parsed interface language — `device.localeOverride ?? preferences.locale ?? systemLocale`
 * The system language is known only to the main process. When not logged in, `preferences` is the default value for the contract.
 */
export interface DesktopSettingsView {
  readonly device: DesktopDeviceSettings;
  readonly preferences: MyPreferences;
  readonly locale: DisplayLocale;
  /** After selecting "Follow System", the language used will be determined solely based on the system's default language, regardless of local settings or the account language. */
  readonly systemLocale: DisplayLocale;
}

/** Set patches: divide by ownership into two parts; prefer to write local cache before PATCHing the account. */
export interface DesktopSettingsPatch {
  readonly device?: Partial<DesktopDeviceSettings>;
  readonly preferences?: Partial<MyPreferences>;
}

/** Access Status: Decision from the policy endpoint + Reminder of the closed soft file version within the session. */
export interface AdmissionState {
  readonly policy: ClientPolicy;
  readonly dismissedVersion: string | null;
}

/**
 * Account Statistics.`totalDurationMs` (Cumulative Oral Milliseconds) Added to the contract and server by the backend branch feat/pressay-stats-units;
 * This branch's contract does not have this field. The absence indicates an unknown value rather than zero. The homepage displays "—" accordingly.
 */
export type AccountStats = UsageStats & { readonly totalDurationMs?: number };

export type LocalCleanupStatus = 'clear' | 'pending' | 'unavailable';

export interface AuthState {
  readonly avatarUri?: string;
  readonly user: AuthUser | null;
  readonly preferences: MyPreferences | null;
  readonly signedIn: boolean;
  readonly quota: UsageQuota | null;
  readonly quotaBackupEnabled?: boolean;
  readonly stats: AccountStats | null;
  readonly entitlement: CommerceEntitlement | null;
  /**
   * Text feedback is always available. Recording attachments require explicit audio support.
   */
  readonly feedbackCapabilities?: FeedbackCapabilities | null;
}

/**
 * A feedback submission from a historical row.
 *
 * The rendering layer only provides identity and text written by the user: the attached records, environment, and audio bytes are all taken by the main process according to the current account.
 * Unable to obtain credentials or file paths, and unable to report a record that does not belong to the current account.
 * The line `historyId` contains only recordings and no historical lines; it is null. Neither can be null at the same time.
 */
export interface HistoryFeedbackRequest {
  /** Generated when the form is opened, reused upon retry; discarded when the form is closed. */
  readonly feedbackId: string;
  /** User-written feedback text; the main process is retested once more according to the contractual limit. */
  readonly feedbackText: string;
  readonly historyId: string | null;
  readonly recordingId: string | null;
}

/**
 * Submission result. Text and audio are delivered in two steps: `sent` indicates that the feedback has been successfully delivered.
 * `audio` Please also report whether the recording was included successfully; `failed` indicates that the text was not delivered, and the page remains in draft.
 */
export type HistoryFeedbackResult =
  | { readonly status: 'sent'; readonly audio: 'none' | 'attached' | 'failed' | 'unavailable' }
  | { readonly status: 'failed'; readonly reason: 'rate_limited' | 'failed' };

/** Audio channel request initiated by the rendering layer, with the main process returning a response and address. Does not carry any target application context. */
export interface VoiceChannelTicket {
  /** In the candidate stage, only connections are established; content can only be sent after official confirmation. */
  readonly preparing?: boolean;
  readonly url: string;
  readonly runId: string;
  /**
   * Identity issued when the server creates a run; the local `runId` is just a gesture association key within the process.
   * The final state `refined` is not echoed (a connection has only one run), so it is delivered with the ticket.
   */
  readonly serverRunId: string;
  /** The main process directly includes device selection, avoiding the need to perform another setting in IPC after using the shortcut to enable audio. */
  readonly microphoneDeviceId: string | null;
  readonly config: SpeechRunConfig;
  /** Secrets are only stored in the Main Process; the Renderer only needs to know that the current provider performs a rollback before the first frame. */
  readonly speechProvider: SpeechProvider;
  readonly fileRecoveryEnabled?: boolean;
}

/**
 * The run goes on without a realtime ticket, from the local recording only: by default the free plan's slower
 * quota backup; `grant_failed` means the ticket request has already failed for good, so waiting the fallback delay
 * after stop would only add dead time.
 */
export type VoiceQuotaBackupStart = Pick<VoiceChannelTicket, 'runId' | 'microphoneDeviceId'> & {
  readonly quotaBackup: true;
  readonly reason?: 'grant_failed';
};

/** File is a frozen plain text document on the server side; does not carry real-time provider authorization. */
export type VoiceFileTicket = Omit<VoiceChannelTicket, 'speechProvider'> & {
  readonly speechProvider: null;
  readonly fileResult?: Extract<SpeechFlowServerMessage, { type: 'refined' }>;
  readonly requestedAt?: number;
};

/**
 * Continuation of the ticket replacement process: The new run is started upon receiving the ticket; at `ticket: null`, `retryable` decides to retry the rendering layer.
 * Let's end here—the business rejection that cannot be retried has been handled by the main process on the spot according to the corresponding failure handling mechanism. The rendering layer should not report a second failure.
 */
export type VoiceChannelReconnect =
  | { readonly ticket: VoiceChannelTicket }
  | { readonly ticket: null; readonly retryable: boolean };

export type SpeechHostEvent =
  | { readonly runId: string; readonly type: 'audio_progress'; readonly processedAudioMs: number }
  | {
      readonly runId: string;
      readonly type: 'partial';
      readonly sequence?: number;
      readonly text: string;
      readonly startMs?: number;
      readonly endMs?: number;
    }
  | {
      readonly runId: string;
      readonly type: 'final';
      readonly sequence?: number;
      readonly text: string;
      readonly language?: string;
      readonly startMs?: number;
      readonly endMs?: number;
    }
  | {
      readonly runId: string;
      readonly type: 'error';
      readonly code: SpeechErrorCode;
      readonly retryable: boolean;
    }
  | {
      readonly runId: string;
      readonly type: 'end';
      readonly summary: VoiceRuntimeDiagnostic & { readonly event: 'speech_end' };
    };

export interface VoiceCaptureClock {
  readonly mainAtTicks: number;
  readonly native?: { readonly clockId: string; readonly atTicks: number };
  readonly capturing: boolean;
}

export interface VoiceStopRequest {
  readonly runId: string;
  readonly clockId: string;
  readonly stopAtTicks: number;
}

export interface VoicePrepareRequest {
  readonly runId: string;
  readonly microphoneDeviceId: string | null;
}

/**
 * An optional audio input device. The main process cannot enumerate the media device.
 * The microphone submenu of the tray relies on the list reported by the audio renderer.
 */
export interface AudioInputDevice {
  readonly deviceId: string;
  readonly label: string;
}

/** Voice Runtime has no content diagnostics; only latency, frame count, byte count, and final state categories are allowed. */
/** The recovery reason only carries a fixed category, without disclosing the upstream error text. */
export type VoiceRecoveryReason =
  | 'connect_failed'
  | 'send_rejected'
  | 'audio_mismatch'
  | 'internal_gap'
  | 'pending_preview'
  | 'missing_timing'
  | 'voiced_tail'
  | 'deadline_tail'
  | 'receipt_mismatch'
  | 'known_gap'
  | 'stream_lost'
  | 'finish_failed'
  | 'buffer_overflow'
  | 'reconnect_exhausted'
  | 'refine_timeout'
  | 'protocol_error'
  | 'server_rejected';

export type VoiceRuntimeDiagnostic =
  | {
      readonly event: 'realtime_asr_attempt';
      readonly attemptOnly?: true;
      readonly step?: ClientAsrDiagnostics['realtimeAsrFailureStep'];
      readonly result?: NonNullable<ClientAsrDiagnostics['realtimeAsrResult']>;
    }
  | {
      readonly event: 'asr_finish_started';
      readonly finishBudgetMs?: number;
      readonly submittedAudioMs?: number;
      readonly pendingAudioMs?: number;
    }
  | {
      readonly event: 'asr_finish_attempt';
      readonly waitMs: number;
      readonly result: NonNullable<ClientAsrDiagnostics['asrFinishResult']>;
    }
  | {
      readonly event: 'file_asr_started';
      readonly trigger?: SpeechAttemptTiming['trigger'];
      readonly pendingMs?: number;
    }
  | {
      readonly event: 'text_socket';
      readonly state: 'starting' | 'opened' | 'sent' | 'ready' | 'closed' | 'rejected' | 'timeout';
    }
  | { readonly event: 'file_asr_prepare_failed' }
  | {
      readonly event: 'recovery_decision';
      readonly previewDeltaMs?: number;
      readonly previewShortened?: boolean;
      readonly stage: 'capture' | 'connect' | 'asr_stream' | 'asr_finish' | 'refine' | 'reconnect';
      readonly reason: VoiceRecoveryReason;
      readonly gapMs?: number;
      readonly activeMs?: number;
      readonly action: 'reconnect' | 'truncate' | 'raw_recovery' | 'file_recovery' | 'fail';
      readonly provider?: SpeechProvider;
      readonly elapsedMs: number;
      readonly afterStop: boolean;
      readonly stableChars: number;
      readonly capturedFrames: number;
      readonly acceptedFrames: number;
    }
  | {
      readonly event: 'result_ready';
      readonly recoveryMatched?: boolean;
      readonly comparison?: {
        readonly previousGap: boolean;
        readonly previousTail: boolean;
        readonly rejected: boolean;
        readonly gapStartMs: number;
        readonly gapEndMs: number;
      };
      readonly recoveryDiff?: {
        readonly digitsChanged: boolean;
        readonly negationChanged: boolean;
        readonly timeChanged: boolean;
        readonly inserted: number;
        readonly deleted: number;
        readonly replaced: number;
      };
      readonly source: 'server' | 'local_raw';
      readonly quality: VoiceResultQuality;
      readonly coverage: 'complete' | 'partial' | 'unknown';
      readonly provider?: SpeechProvider;
      readonly elapsedMs: number;
      readonly stableChars: number;
      readonly capturedFrames: number;
      readonly acceptedFrames: number;
    }
  | {
      readonly event: 'connection_ready';
      readonly connection: 'pressay' | 'asr';
      readonly elapsedMs: number;
    }
  | {
      readonly event: 'connections_ready';
      readonly elapsedMs: number;
      readonly queuedFrames: number;
      readonly stopBeforeReady: boolean;
    }
  | {
      readonly event: 'input_drained';
      readonly capturedFrames: number;
      readonly acceptedFrames: number;
    }
  | {
      readonly event: 'speech_end';
      readonly errorCode?: SpeechErrorCode;
      readonly reason: 'finalized' | 'closed' | 'finish_timeout' | 'aborted' | 'error';
      readonly durationMs: number;
      readonly audioBytes: number;
      readonly finalCount: number;
    }
  /** The text channel is disconnected after being in the ready state; the run does not end, and the rendering layer begins to continue. */
  | {
      readonly event: 'channel_lost';
      readonly reason: 'closed' | 'error' | 'retryable_error' | 'offline';
      readonly afterStop: boolean;
    }
  /** The text channel has reconnected after ticket replacement, and the Raw History has been played completely. Only the connection budget is updated; the Main watchdog is not extended. */
  | {
      readonly event: 'channel_reconnected';
      readonly attempt: number;
      readonly outageMs: number;
      readonly replayedFinals: number;
      readonly afterStop: boolean;
    }
  /** The provider flow is disconnected after being ready and has not yet stopped: The disconnected audio is returned to the queue, and the rendering layer switches tickets to start a new flow. */
  | {
      readonly event: 'speech_stream_lost';
      readonly reason: 'error' | 'offline';
      readonly queuedFrames: number;
    }
  /** The audio capture process has received a change in the system's online status; the report is only made during the running process, and the main process immediately synchronizes the network prompt accordingly. */
  | {
      readonly event: 'network_changed';
      readonly online: boolean;
    }
  /** New flow is ready and queue is empty; the unstable partial that was disconnected at the moment was lost with the old flow, and the main process has sent a response accordingly. */
  | {
      readonly event: 'speech_stream_reconnected';
      readonly attempt: number;
      readonly gapMs: number;
      readonly queuedFrames: number;
    };

/**
 * The visible form of the capsule at this moment.
 *
 * It is the representation of phase on the capsule, not the phase itself: `complete` is the completed shot—the final state has been reached.
 * The pill is still filling the progress bar and leaving transparently; `idle` indicates there are no capsules on the screen.
 * The main process determines the display and hiding of the capsule window, while the rendering layer controls the pace of completion.
 */
export type CapsulePresentation = 'idle' | 'recording' | 'refining' | 'complete';

/** Reusable visual state injected only by Electron appearance regression; the main process never sends data. */
export interface CapsuleDiagnosticState {
  readonly runState: VoiceRunState;
  readonly capturing: boolean;
  readonly level: number;
  readonly elapsedMs: number;
}

export type DeliveryOutcome =
  /** Written into the target application (either native insertion or paste synthesis). */
  | 'inserted'
  /** Unable to be written automatically, the content has been copied to the clipboard and archived as copied. */
  | 'clipboard'
  /** Transaction not received, or automatic writing fails with the clipboard; text remains only in the failure history. */
  | 'blocked'
  /** User Abortion: No data was written, and it **is not** considered a failure. */
  | 'aborted';

/** Downgrade stability reason code: Shared for diagnostic events and support troubleshooting, prohibited from expanding into free text. */
export type DeliveryFallbackReason =
  | 'secure'
  | 'accessibility-denied'
  /** At the time of finalization, the foreground is the non-editing window of Pressay itself: pasting will fall into it, and the text will be lost when it is copied back to the clipboard. */
  | 'pressay-surface'
  /** No external application identity available; writing location cannot be determined. */
  | 'target-lost'
  /** The current focus of the command mode is strictly read-only (similar to the web text body): no injection, results are only visible to notifications and history. */
  | 'target-unwritable'
  | 'injection-failed'
  | 'clipboard-write-failed'
  | 'delivery-in-flight';

export interface DeliveryResult {
  readonly outcome: DeliveryOutcome;
  /** Exist only in clipboard/blocked state: Why it failed to be automatically written. */
  readonly reason?: DeliveryFallbackReason;
  /** When the target is not editable before delivery, use it to distinguish between normal clipboard results and degraded editing area. */
  readonly nonEditable?: true;
  /** When both the target and clipboard are not delivered, the local history is persisted. */
  readonly historyStored?: true;
}

export type TranslationSetupResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'expired' | 'save_failed' | 'focus_changed' };

export type EditableFocusVerdict = 'editable' | 'not-editable' | 'over-limit';

export interface DesktopBridge {
  readonly translationSetup: {
    get(): Promise<{ requestId: string } | null>;
    select(requestId: string, language: string): Promise<TranslationSetupResult>;
    cancel(requestId: string): Promise<void>;
  };

  readonly app: {
    getPlatform(): string;
    getVersion(): Promise<string>;
    restart(): Promise<void>;
    copyCommunityCode(png: string): Promise<void>;
    openExternal(url: string): Promise<void>;
    quit(): Promise<void>;
  };

  readonly auth: {
    getState(): Promise<AuthState>;
    /** Open the website handover page based on the entrance selected in the login window; do not open it if the entrance is invalid. */
    startBrowserLogin(method: DesktopLoginMethod): Promise<{ ok: boolean }>;
    requestLoginCode(email: string): Promise<EmailLoginResult>;
    verifyLoginCode(code: string): Promise<EmailLoginResult>;
    cancelLogin(): Promise<void>;
    signOut(): Promise<void>;
    /** Send a deletion verification code to the current account email; the challenge token remains in the main process. */
    deletionAuth(
      method: 'options' | 'apple' | 'google' | 'email_otp' | 'cancel',
      code?: string,
    ): Promise<DeletionAuthResponse | null>;
    requestDeletionCode(): Promise<
      { ok: true; resendAfterSeconds: number } | { ok: false; message: AlertMessage }
    >;
    /** Delete verification code confirmation permanently. */
    deleteAccount(code: string): Promise<{ ok: true } | { ok: false; message: AlertMessage }>;
    getLocalCleanup(): Promise<LocalCleanupStatus>;
    retryLocalCleanup(): Promise<LocalCleanupStatus>;
    onLocalCleanupChanged(listener: (status: LocalCleanupStatus) => void): () => void;
    /** `auto` or opaque provider id; the server rejects values that are not enabled. */
    updateSpeechProvider(
      provider: string,
    ): Promise<{ ok: true } | { ok: false; message: AlertMessage; action: ApiFailureAction }>;
    onBrowserFailed(listener: () => void): () => void;
    onStateChanged(listener: (state: AuthState) => void): () => void;
  };

  readonly speech: {
    /** Read the provider settings again every time they are opened; null indicates that the directory is unavailable, and only Auto is retained. */
    getProviders(): Promise<GetSpeechProvidersResponse | null>;
  };

  readonly settings: {
    get(): Promise<DesktopSettingsView>;
    update(patch: DesktopSettingsPatch): Promise<DesktopSettingsView>;
    onChanged(listener: (settings: DesktopSettingsView) => void): () => void;
  };

  readonly feedback: {
    onSound(listener: (sound: FeedbackSound) => void): () => void;
  };

  readonly audio: {
    /** The audio renderer reports the current list of audio input devices; it is reported once during devicechange and once more. */
    reportInputs(devices: readonly AudioInputDevice[]): void;
  };

  readonly permissions: {
    get(): Promise<PermissionState>;
    requestAccessibility(): Promise<PermissionState>;
    requestMicrophone(): Promise<PermissionState>;
    openSettings(pane: 'accessibility' | 'microphone'): Promise<void>;
    dragApplication(): void;
    /** Re-authenticate the main application identity immediately. */
    refreshAccessibility(): Promise<PermissionState>;
    /** Remove the TCC lines left by the old Pressay signature, and reapply for the current signature. */
    repairAccessibility(): Promise<PermissionState>;
    onChanged(listener: (state: PermissionState) => void): () => void;
  };

  readonly recordings: {
    list(): Promise<RecordingManifest[]>;
    listPlayable(): Promise<PlayableRecording[]>;
    /** `retry`: When the user actively selects "Retry" or "Retry Transcription", the entire recording is re-identified; by default, it starts or continues from the same point of restoration. */
    recover(id: string, retry?: boolean): Promise<RecordingRecoveryResult>;
    remove(id: string): Promise<void>;
    onChanged(listener: () => void): () => void;
  };
  readonly voice: {
    captureClock(runId: string): Promise<VoiceCaptureClock | null>;
    appendRecording(runId: string, sequence: number, frame: Uint8Array): Promise<void>;
    sealRecording(runId: string, complete: boolean, frames: number, samples: number): Promise<void>;
    cancelFileRecovery(runId: string): Promise<void>;
    prepareFileRecovery(
      runId: string,
    ): Promise<{ text: string; ticket: VoiceFileTicket | null } | null>;
    retryFile(runId: string): Promise<boolean>;
    recoverFile(runId: string): Promise<{ text: string; ticket: VoiceFileTicket | null } | null>;
    onRecordingConfirmed(listener: (runId: string) => void): () => void;
    /** Receive channel metadata; provider temporary credentials retained in the main process. */
    openChannel(avoidProvider?: SpeechProvider): Promise<VoiceChannelTicket | null>;
    /** After the text channel is disconnected, a new ticket is used to continue the same narration; this applies only to the currently ongoing run. */
    reconnectChannel(runId: string): Promise<VoiceChannelReconnect>;
    /** Let the Main Process create a unified SpeechStream using the granted grant that has been temporarily saved. */
    openSpeech(request: {
      runId: string;
      sampleRateHz: number;
      languageHints: readonly string[];
      terms: readonly string[];
    }): Promise<{ supportsAudioProgress: boolean } | { errorCode: SpeechErrorCode }>;
    sendSpeechAudio(runId: string, frame: Uint8Array, offset: number): void;
    finishSpeech(
      runId: string,
      timeoutMs: number,
    ): Promise<
      | 'closed'
      | 'incomplete'
      | {
          result: 'finalized' | 'timeout';
          audioBytes: number;
          finalCount: number;
          partialCount: number;
        }
    >;
    abortSpeech(runId: string): void;
    onSpeechEvent(listener: (event: SpeechHostEvent) => void): () => void;
    requestContextSupplement(runId: string): void;
    selectTranslationLanguage(runId: string, language: string): Promise<boolean>;
    onTranslationLanguageUpdated(
      listener: (value: { runId: string; language: string }) => void,
    ): () => void;
    onContextUpdated(
      listener: (update: { runId: string; context: EncryptedContext }) => void,
    ): () => void;
    /** Overcome the device startup sample, the first retained sample arrives (`T_speak`); only then does the recording truly begin. The timing is segmented by the rendering layer. */
    reportCapturing(runId: string, timing?: VoiceCaptureTiming): void;
    /** Report real-time full transcription for telemetry purposes only; the text can be restored via structured recovery snapshots. */
    reportTranscript(runId: string, text: string): void;
    /** First freeze sentence arrival, used to record the actual latency from pressing to the appearance of the main text color. */
    reportSentence(runId: string): void;
    /** Whenever the visible text on the local machine changes, freeze the latest version first. Even if the renderer fails, it cannot be removed. */
    reportRecovery(snapshot: VoiceRecoverySnapshot): void;
    /** The client has received the refining status from the server; this indicates that a message has arrived on this machine. */
    reportRefining(runId: string): void;
    /** ASR has been successfully concluded; notify Main immediately to save the timing, without relying on the final draft or final state. */
    reportAsrFinished(runId: string): void;
    /** The rendering layer has been forced to `T_stop` and will conclude as usual; the main process will then organize and send a receipt for the truncation. */
    reportForcedStop(runId: string, reason: VoiceForcedStopReason): void;
    /** Report the final state result. The final state only ends the run, and the delivery is adjudicated by the main process based on the frozen initiated application. */
    reportResult(payload: VoiceRunResult): void;
    /** `diagnostic` Only logged, never displayed on screen; screen text is derived from `kind` in the main process. */
    reportFailure(
      runId: string,
      diagnostic: string,
      retryable: boolean,
      kind: VoiceFailureKind,
    ): void;
    reportRuntime(runId: string, diagnostic: VoiceRuntimeDiagnostic): void;
    /** Capsule "Complete" segment and waveform segment: Equivalent to pressing the voice shortcut key again. */
    stop(): void;
    /**
     * Capsule "Close" segment and Esc: Abruptly terminate all ongoing tasks.
     * Except for the already injected writes—those are deliveries confirmed by the user, not tasks that need to be canceled.
     */
    cancel(): void;
    getState(): Promise<VoiceRunState>;
    onStateChanged(listener: (state: VoiceRunState) => void): () => void;
    /**
     * Broadcast of results of one run.
     *
     * The fast rewind compresses the visible phase into an instant, and the fleeting changes on the screen are imperceptible to screen-readers.
     * Pass only the key, no sentence: Natural language is beyond the process boundary.
     */
    onAnnouncement(listener: (key: MessageKey) => void): () => void;
    /** The main process requires the rendering layer to start broadcasting the cache first, without waiting for network responses. */
    onPrepareRequested(listener: (request: VoicePrepareRequest) => void): () => void;
    /** The main process requires the rendering layer to start capturing audio. */
    onStartRequested(
      listener: (ticket: VoiceChannelTicket | VoiceQuotaBackupStart) => void,
    ): () => void;
    onStopRequested(listener: (request: VoiceStopRequest) => void): () => void;
    onCancelRequested(listener: () => void): () => void;
  };

  readonly history: {
    list(limit?: number): Promise<HistoryEntry[]>;
    remove(id: string): Promise<void>;
    copy(text: string): Promise<void>;
    /** Feedback for a historical row; submission, direct recording, and confirmation are all completed in the main process. */
    sendFeedback(request: HistoryFeedbackRequest): Promise<HistoryFeedbackResult>;
    onChanged(listener: () => void): () => void;
  };

  readonly dictionary: {
    list(): Promise<DictionaryEntry[]>;
    /** Both local writing and cross-device synchronization write-back will trigger; the page will then re-pull the list. */
    onChanged(listener: () => void): () => void;
    /**
     * Addendum: **Return to the ending rather than just a new list**: The word has been rejected by the morphological red line, or the word already exists in the dictionary.
     * All interfaces must be clearly stated—no silent responses will lead users to think they clicked the wrong button.
     */
    add(word: string): Promise<DictionaryWriteResult>;
    remove(id: string): Promise<DictionaryEntry[]>;
    /** Batch deletion. */
    removeMany(ids: readonly string[]): Promise<DictionaryEntry[]>;
    /** Both rewording or switching to the top position require explicit user initiation. */
    update(
      id: string,
      patch: { readonly word?: string; readonly pinned?: boolean },
    ): Promise<DictionaryWriteResult>;
  };

  readonly onboarding: {
    getSurveyEnabled(): Promise<boolean>;
    /** On the shortcut confirmation page, only the global key flow is observed. This gesture is prohibited from creating a voice run. */
    setShortcutDemoActive(active: boolean): void;
    /** Take over the unique voice shortcut; write back to the practice box by default, and read-only points are delivered via clipboard and notifications. */
    setPracticeActive(
      active: boolean,
      target?: OnboardingPracticeTarget,
      practiceId?: string,
      expectedMode?: DesktopInputMode,
    ): void;
    reportPracticeDelivered(runId: string, blocked?: boolean): void;
    onPracticeResult(listener: (result: OnboardingPracticeResult) => void): () => void;
    onPracticeWrongMode(listener: (practiceId: string, mode: DesktopInputMode) => void): () => void;
    /** Press and hold to cross the threshold; the page will prompt "No long press required" and the run will not start. */
    onPracticeHint(listener: (visible: boolean) => void): () => void;
    /**
     * Practice box current selection. The practice box is in Pressay's own window, and accessibility does not read it; the guidance window reports itself.
     * The main process freezes the last report in `T_press` and decides whether to dictate or rewrite based on it.
     */
    reportPracticeSelection(selection: string | null): void;
    /** Continue to submit this question on each page of the questionnaire; no feedback is required, and failure will not prevent the process from continuing. */
    answerSurvey(reply: OnboardingSurveyReply): void;
  };

  readonly windows: {
    openHub(route?: string): Promise<void>;
    closeSelf(): Promise<void>;
    completeOnboarding(): Promise<void>;
    openOnboarding(): Promise<void>;
    /**
     * The floating layer reports its own external dimensions, and the window changes accordingly.
     * The execution point of "Window is UI": The screen occupancy is always equal to the actual content, without the need for any click penetration.
     */
    resizeSurface(width: number, height: number): void;
    /** The main process requires that the floating layer's invalid dimensions be deduplicated and reported based on the current measurements. */
    onSurfaceRevalidateRequested(listener: () => void): () => void;
    /** The capsule renderer reports the visible state; the main process uses this to display or hide the capsule window (no capsules available in standby mode). */
    reportCapsulePresentation(presentation: CapsulePresentation): void;
    onHubRouteRequested(listener: (route: string) => void): () => void;
    /** Detect only within the target window page, transfer the length and decision results across processes. */
    onEditableFocusProbeRequested(
      listener: (requestId: number, textLength: number) => void,
    ): () => void;
    replyEditableFocusProbe(requestId: number, verdict: EditableFocusVerdict): void;
  };

  /** The capsule window is a pure display layer, and the audio data is forwarded by the audio renderer through the main process. */
  readonly capsule: {
    reportCapture(state: CaptureState): void;
    onCaptureChanged(listener: (state: CaptureState) => void): () => void;
    /** Appearance regression state-by-state screenshot entry; the production main process does not send this event. */
    onDiagnosticStateRequested(listener: (state: CapsuleDiagnosticState) => void): () => void;
  };

  readonly updates: {
    get(): Promise<UpdateState>;
    check(): Promise<UpdateState>;
    checkSilently(): Promise<UpdateState>;
    setDialogOpen(open: boolean): Promise<UpdateState>;
    install(): Promise<void>;
    onChanged(listener: (state: UpdateState) => void): () => void;
  };

  readonly admission: {
    get(): Promise<AdmissionState>;
    /** User has disabled deprecated alerts; no corresponding entry exists for unsupported. */
    dismissRecommended(): Promise<AdmissionState>;
    onChanged(listener: (state: AdmissionState) => void): () => void;
  };

  readonly alerts: {
    hold(instanceId: string, held: boolean): Promise<void>;
    get(): Promise<FloatingBarAlert | null>;
    runAction(action: AlertAction, alertId: AlertId, instanceId: string): Promise<void>;
    /** Closed by the user. Note the blocking prompt as "He knows" until he actually uses the blocked ability next time. */
    dismiss(alertId: AlertId, instanceId: string): Promise<void>;
    onChanged(listener: (alert: FloatingBarAlert | null) => void): () => void;
    /** Main process will hide the window: The rendering layer will first fade out, and the main process will hide after the fade-out duration has passed. */
    onLeave(listener: () => void): () => void;
  };

  readonly keyboard: {
    /** In the guidance process, it is necessary to demonstrate "pressing the shortcut key" by showing the actual key state. */
    onKeysChanged(listener: (keys: string[]) => void): () => void;
    /** Shortcut recording: The main process pauses after entry to trigger recording, only sending the key combination. */
    startCapture(): Promise<void>;
    validateBinding(field: ShortcutField, binding: ShortcutBinding): Promise<ShortcutValidation>;
    stopCapture(): Promise<void>;
    onCaptured(listener: (binding: ShortcutBinding) => void): () => void;
  };
}

export const DESKTOP_BRIDGE_KEY = 'pressay' as const;

declare global {
  interface Window {
    readonly pressay: DesktopBridge;
  }
}

/** The Hub only receives the identity and duration of available recordings; neither the audio bytes nor the local path originate from the main process. */
export interface PlayableRecording {
  readonly id: string;
  readonly expiresAt: string | null;
}
export interface RecordingPlaybackAudio {
  readonly bytes: Uint8Array;
  readonly expiresAt: string | null;
}
