import { encryptContext } from '../../../services/encrypt-context';
import {
  FEEDBACK_AUDIO_MAX_BYTES,
  FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH,
  FEEDBACK_ENTRY_TEXT_MAX_LENGTH,
  type CreateFeedbackBody,
  type CreateFeedbackResponse,
  type DisplayLocale,
  type FeedbackCapabilities,
  type FeedbackContext,
  ENCRYPTED_CONTEXT_SCHEMA,
  type FeedbackEnvironment,
} from '@pressay/contracts';
import type { HistoryEntry } from '@pressay/local-storage';
import { Platform } from 'react-native';

import { mobileRecordings, mobileRuntime, type PlatformInfo } from '../../../native/mobile-runtime';
import {
  CLIENT_EVENT_ORIGIN,
  confirmFeedbackAudio,
  createFeedback,
} from '../../../services/api-client';
import type { RecordingHistoryEntry } from './recording-history';

/**
 * The accompanying content for historical record feedback and delivery.
 *
 * Feedback text, accompanying text, and upload URL are user-generated content or one-time credentials: This module does not include Devlog or product event updates.
 * The failure is returned to the interface in the form of "which step did not succeed".
 */

/** The contract defines the upper limit of the length for `appName` and `detectedLanguage` (FEEDBACK_ENTRY_SCHEMA). */
const APP_NAME_MAX_LENGTH = 200;
const DETECTED_LANGUAGE_MAX_LENGTH = 32;
const OS_VERSION_MAX_LENGTH = 64;
const DEVICE_MODEL_MAX_LENGTH = 128;

/** Truncate by UTF-16 code points (the unit of measurement for the contract upper limit), without cutting a proxy pair in half. */
export function clipFeedbackText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Contractual upper limit for each item in the dictation context (DICTATION_CONTEXT_SCHEMA); the list here includes all fields known to the contract. */
const CONTEXT_TEXT_LIMITS = {
  appId: 512,
  appName: 256,
  windowTitle: 1000,
  pageTitle: 1000,
  pageUrl: 2048,
  relatedBefore: 1000,
  relatedAfter: 1000,
  visibleText: 10_000,
} as const;
const CONTEXT_INPUT_LIMITS = { before: 10_000, selected: 30_000, after: 10_000 } as const;

/** Only fields in the upper limit table are selected: strings are truncated to the upper limit, and other types and fields outside the table are discarded. */
function clipKnownTexts<K extends string>(
  source: unknown,
  limits: Record<K, number>,
): Partial<Record<K, string>> {
  const result: Partial<Record<K, string>> = {};
  if (typeof source !== 'object' || source === null) return result;
  for (const key of Object.keys(limits) as K[]) {
    const value = (source as Record<string, unknown>)[key];
    if (typeof value === 'string') result[key] = clipFeedbackText(value, limits[key]);
  }
  return result;
}

/**
 * Attached is the recorded oral context: Only the version of the historical line that was saved at the time of the oral narration is included. No content is reread during transmission.
 * The request-side contract is strict, only retaining known fields of the contract and truncating them one by one; no context is saved, and a null value is returned if a field is truncated without leaving any remaining data.
 */
export function buildFeedbackContext(context: unknown): FeedbackContext | null {
  const result: FeedbackContext = clipKnownTexts(context, CONTEXT_TEXT_LIMITS);
  const input = clipKnownTexts(
    (context as { input?: unknown } | null | undefined)?.input,
    CONTEXT_INPUT_LIMITS,
  );
  if (Object.keys(input).length > 0) result.input = input;
  return Object.keys(result).length > 0 ? result : null;
}

function isoOrOriginal(value: string): string {
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : new Date(time).toISOString();
}

/**
 * Attached Record (FEEDBACK_ENTRY). `row` is the line displayed after the historical pages were merged, and `stored` is the original line in the historical log.
 * Only audio recordings are available; there are no historical records for time periods `stored`. In this case, historical fields such as exit status are all reported as null. No placeholder values filled in during merging are used to replace these null values.
 * The item cannot be retrieved, returning null; `transcript` retrieves the spoken text of that line (old records and writers who cannot retrieve the original text do not have it, returning null), resulting in truncation due to excessive length.
 * `context` Retrieves the spoken context saved in that line (old records, command lines, and lines with only recordings are not included, returning null).
 */
function feedbackContext(stored: unknown, publicKey?: string) {
  const encrypted = ENCRYPTED_CONTEXT_SCHEMA.safeParse(stored);
  if (encrypted.success) return encrypted.data;
  const legacy = buildFeedbackContext(stored);
  return legacy ? encryptContext(legacy, publicKey) : null;
}

export function buildFeedbackEntry(
  row: RecordingHistoryEntry,
  stored: HistoryEntry | null,
  publicKey?: string,
): CreateFeedbackBody['entry'] {
  const language = stored?.detectedLanguage ?? null;
  return {
    id: row.id,
    recordingId: row.recordingId ?? null,
    mode: stored ? (stored.mode ?? null) : (row.recording?.mode ?? null),
    inputMode: stored?.inputMode ?? null,
    status: stored?.status ?? null,
    delivery: stored?.delivery ?? null,
    // Take the version displayed in the history, including the original text manually restored, which is consistent with the form card.
    text: clipFeedbackText(row.text, FEEDBACK_ENTRY_TEXT_MAX_LENGTH),
    // Oral original text and main text from the same source: The entire original text that comes with the historical line, or manually restored (already attached to that line after merging).
    transcript: row.transcript
      ? clipFeedbackText(row.transcript, FEEDBACK_ENTRY_TEXT_MAX_LENGTH)
      : null,
    original: stored?.command
      ? clipFeedbackText(stored.command.original, FEEDBACK_ENTRY_TEXT_MAX_LENGTH)
      : null,
    instruction: stored?.command
      ? clipFeedbackText(stored.command.instruction, FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH)
      : null,
    appName: stored?.appName ? clipFeedbackText(stored.appName, APP_NAME_MAX_LENGTH) : null,
    context: feedbackContext(stored?.context, publicKey),
    // Language code is truncated and meaningless; no processing is available for excessive long presses.
    detectedLanguage: language && language.length <= DETECTED_LANGUAGE_MAX_LENGTH ? language : null,
    durationMs: row.durationMs,
    wordCount: row.wordCount,
    createdAt: isoOrOriginal(row.createdAt),
    asrComplete: stored?.asrComplete ?? null,
    recording: row.recording
      ? {
          state: row.recording.state,
          noSpeech: row.recording.noSpeech ?? null,
          cancelled: row.recording.cancelled ?? null,
        }
      : null,
  };
}

export interface FeedbackEnvironmentInput {
  platform: 'ios' | 'android';
  clientVersion: string;
  osVersion: string;
  deviceModel: string | null;
  locale: DisplayLocale;
  /** System query result at the sending time; if the query fails, it returns null, and the related fields also report null. */
  info: Pick<PlatformInfo, 'keyboardEnabled' | 'keyboardFullAccess' | 'microphone'> | null;
}

/** Environment of the sending moment (FEEDBACK_ENVIRONMENT): Items specific to the desktop are not available, and the value is null for local items. */
export function buildFeedbackEnvironment(input: FeedbackEnvironmentInput): FeedbackEnvironment {
  const deviceModel = input.deviceModel?.trim() ?? '';
  return {
    platform: input.platform,
    clientVersion: input.clientVersion,
    osVersion: clipFeedbackText(input.osVersion, OS_VERSION_MAX_LENGTH),
    deviceModel: deviceModel ? clipFeedbackText(deviceModel, DEVICE_MODEL_MAX_LENGTH) : null,
    locale: input.locale,
    microphoneName: null,
    microphonePermission: input.info?.microphone ?? null,
    accessibilityPermission: null,
    keyboardEnabled: input.info?.keyboardEnabled ?? null,
    // Full access is a concept in iOS keyboard extensions; there is no corresponding feature in Android.
    keyboardFullAccess: input.platform === 'ios' ? (input.info?.keyboardFullAccess ?? null) : null,
  };
}

/**
 * Read the environment at the time of sending. Permissions and keyboard status are reused from the existing system queries of the host app (`getPlatformInfo`);
 * The system version and model are determined using the platform constants of React Native. The platform constants for iOS do not include the hardware model, resulting in a `deviceModel` error with a null value.
 */
export async function readFeedbackEnvironment(locale: DisplayLocale): Promise<FeedbackEnvironment> {
  const info = await mobileRuntime.getPlatformInfo().catch(() => null);
  const android = Platform.OS === 'android' ? Platform.constants : null;
  return buildFeedbackEnvironment({
    platform: CLIENT_EVENT_ORIGIN.platform === 'android' ? 'android' : 'ios',
    clientVersion: CLIENT_EVENT_ORIGIN.clientVersion,
    osVersion: (android?.Release ? String(android.Release) : '') || String(Platform.Version),
    deviceModel: android ? [android.Manufacturer, android.Model].filter(Boolean).join(' ') : null,
    locale,
    info,
  });
}

/**
 * Can the number of bytes of the recording be attached with the feedback? If not, set it to null. The form will not display the recording switch option (and no explanation for the absence will be provided).
 * The criterion for "available recording" in storage is reviewed by the native recording library. Additionally, the recording must be accepted by the server, and the file size must not exceed the limit.
 */
export async function probeFeedbackAudio(
  row: RecordingHistoryEntry,
  capabilities: FeedbackCapabilities,
  audioBytes: (id: string) => Promise<number> = mobileRecordings.audioBytes,
): Promise<number | null> {
  if (!capabilities.audio || !row.recording) return null;
  try {
    const bytes = await audioBytes(row.recording.id);
    return bytes <= Math.min(capabilities.maxAudioBytes, FEEDBACK_AUDIO_MAX_BYTES) ? bytes : null;
  } catch {
    return null;
  }
}

/** `sent` All delivered; `audio_failed` Text has been delivered, but the audio has not been uploaded or confirmed; `aborted` The account at the time of initiation is no longer the current account. */
export type FeedbackSubmitResult = 'sent' | 'audio_failed' | 'aborted';

export interface FeedbackSubmitInput {
  token: string;
  /** Reuse on retry: The same `feedbackId` is only stored in one line, and the server will reissue the upload address before confirmation. */
  body: CreateFeedbackBody;
  /** Local recording identity when the audio recording was attached; present or absent with `body.audioBytes`. */
  recordingId: string | null;
  /** At the time of initiation, the owner level review is captured; if it is false, the process is aborted and no further steps are taken. */
  current(): boolean;
  signal?: AbortSignal;
}

export interface FeedbackSubmitDeps {
  create(
    token: string,
    body: CreateFeedbackBody,
    signal?: AbortSignal,
  ): Promise<CreateFeedbackResponse>;
  upload(recordingId: string, url: string, bytes: number, token: string): Promise<void>;
  confirm(token: string, feedbackId: string, signal?: AbortSignal): Promise<unknown>;
}

const defaultDeps: FeedbackSubmitDeps = {
  create: createFeedback,
  upload: (recordingId, url, bytes, token) =>
    mobileRecordings.uploadFeedback(recordingId, url, bytes, token),
  confirm: confirmFeedbackAudio,
};

/**
 * Two-step delivery: First, submit the text and accompanying materials. After successful completion, directly upload the recording to the one-time address and confirm it.
 * Text submission failed and an error was reported on the interface; the draft is retained. The recording step failed, but this does not affect the feedback that has been sent. Return to `audio_failed`.
 * Review the account before and after each step, and no subsequent requests will be sent after the account is switched or logged out.
 */
export async function submitFeedback(
  input: FeedbackSubmitInput,
  deps: FeedbackSubmitDeps = defaultDeps,
): Promise<FeedbackSubmitResult> {
  if (!input.current()) return 'aborted';
  let response: CreateFeedbackResponse;
  try {
    response = await deps.create(input.token, input.body, input.signal);
  } catch (error) {
    if (!input.current()) return 'aborted';
    throw error;
  }
  if (!input.current()) return 'aborted';
  const { audioBytes } = input.body;
  // No audio attached; server does not accept audio recordings, or no upload address has been provided for confirmed audio recordings: The feedback has been sent as expected.
  if (!response.audioUpload || audioBytes === null || !input.recordingId) return 'sent';
  try {
    await deps.upload(input.recordingId, response.audioUpload.url, audioBytes, input.token);
    if (!input.current()) return 'aborted';
    await deps.confirm(input.token, input.body.feedbackId, input.signal);
  } catch {
    return input.current() ? 'audio_failed' : 'aborted';
  }
  return input.current() ? 'sent' : 'aborted';
}
