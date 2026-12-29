import { deliverHistoryFeedback, feedbackAudioSize } from '@pressay/speech-client';
import os from 'node:os';

import {
  FEEDBACK_AUDIO_MAX_BYTES,
  FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH,
  FEEDBACK_ENTRY_TEXT_MAX_LENGTH,
  FEEDBACK_MESSAGE_MAX_LENGTH,
  type CreateFeedbackBody,
  type DictationContext,
  ENCRYPTED_CONTEXT_SCHEMA,
  type FeedbackEnvironment,
} from '@pressay/contracts';
import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';
import { z } from 'zod';

import { APP_VERSION } from '../app-version.js';
import { historyRowText } from '../../shared/history-row.js';
import type { HistoryFeedbackResult } from '../../shared/ipc-contract.js';
import { apiClient, type ApiFailure } from '../api/api-client.js';
import { listAudioInputs } from '../audio/audio-inputs.js';
import { authStore } from '../account/auth-store.js';
import { encryptContext } from '../storage/encrypt-context.js';
import { accountStore } from '../account/account-store.js';
import { deviceStore } from '../storage/device-store.js';
import { historyStore } from '../storage/history-store.js';
import { localData, ownerEpoch } from '../storage/local-data.js';
import { feedbackWithDiagnostics } from '@pressay/contracts';
import { logger } from '../diagnostics/logger.js';
import { permissionMonitor } from '../system/permission-monitor.js';
import { recordingStore } from '../storage/recording-store.js';
import { resolveInterfaceLocale } from '../settings/settings-view.js';

/**
 * Submission of historical record feedback.
 *
 * Only in the main process: Session credentials and recording files can only be obtained here. The page only requires providing identity and text written by the user.
 * The attached records, environment, and audio bytes are retrieved by this module using the current account. The system cannot report a record that does not belong to the current account.
 *
 * Step-by-step: First, submit the text and accompanying content. After successful submission, directly transfer the original `audio.ogg` bytes to the private storage and confirm it.
 * The success or failure of the recording does not affect the delivery of the feedback. There is no local inbox, and the feedback is not resent in the background. Any failures are handled locally by the form.
 *
 * Feedback text, accompanying text, and upload URL are user content and one-time credentials: The diagnostics in this module only record steps, status codes, and actions.
 * Do not include them in any logs, devlogs, or product events.
 */

/** Requests from the rendering layer: Shape is determined at the boundary; text length is re-verified according to the contractual constant, do not trust the page. */
const REQUEST_SCHEMA = z
  .object({
    feedbackId: z.guid(),
    feedbackText: z
      .string()
      .transform((value) => value.trim())
      .pipe(z.string().min(1).max(FEEDBACK_MESSAGE_MAX_LENGTH)),
    historyId: z.string().min(1).max(64).nullable(),
    recordingId: z.guid().nullable(),
  })
  .strict()
  .refine((value) => value.historyId !== null || value.recordingId !== null);

const UUID = z.guid();
const APP_NAME_MAX_LENGTH = 200;
const LANGUAGE_MAX_LENGTH = 32;
const OS_VERSION_MAX_LENGTH = 64;
const DEVICE_MODEL_MAX_LENGTH = 128;
const MICROPHONE_NAME_MAX_LENGTH = 200;

const TEXT_FAILED: HistoryFeedbackResult = { status: 'failed', reason: 'failed' };
const AUDIO_FAILED: HistoryFeedbackResult = { status: 'sent', audio: 'failed' };

/** Truncate by UTF-16 byte units (the unit of measurement for the contract upper limit), without making intermediate cuts at the proxy. */
function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  const last = value.charCodeAt(max - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Interface upper limit for each oral context item (`DICTATION_CONTEXT_SCHEMA`, UTF-16 code units). */
const CONTEXT_LIMITS = {
  appId: 512,
  appName: 256,
  windowTitle: 1000,
  pageTitle: 1000,
  pageUrl: 2048,
  relatedBefore: 1000,
  relatedAfter: 1000,
  visibleText: 10_000,
} as const satisfies Partial<Record<keyof DictationContext, number>>;
const CONTEXT_INPUT_LIMITS = { before: 10_000, selected: 30_000, after: 10_000 } as const;

function clipFields<K extends string>(
  source: unknown,
  limits: Record<K, number>,
): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  if (typeof source !== 'object' || source === null) return out;
  for (const key of Object.keys(limits) as K[]) {
    const value = (source as Record<string, unknown>)[key];
    if (typeof value === 'string') out[key] = clip(value, limits[key]);
  }
  return out;
}

/**
 * Historical spoken context saved as lines → Contract shape.
 * Persistent shapes are permissive: only fields recognized by the contract are retained, each truncated to the upper limit, and non-string items are discarded; nothing remains except null.
 */
function buildFeedbackContext(stored: unknown): DictationContext | null {
  if (typeof stored !== 'object' || stored === null) return null;
  const input = clipFields((stored as { input?: unknown }).input, CONTEXT_INPUT_LIMITS);
  const context: DictationContext = {
    ...clipFields(stored, CONTEXT_LIMITS),
    ...(Object.keys(input).length > 0 ? { input } : {}),
  };
  return Object.keys(context).length > 0 ? context : null;
}

interface FeedbackSource {
  readonly history: HistoryEntry | null;
  readonly recording: RecordingManifest | null;
}

function readRecording(id: string): RecordingManifest | null {
  try {
    return recordingStore.get(id);
  } catch {
    return null;
  }
}

/** The attached records are only taken from the current account's local history and recording storage. If they cannot be found, they will not be submitted. There is no need to supplement the content provided on the page. */
function resolveSource(
  historyId: string | null,
  recordingId: string | null,
): FeedbackSource | null {
  if (historyId !== null) {
    const history = historyStore.find(historyId);
    if (!history) return null;
    // Same association rule as the historical page: New lines are sorted by recordingId, and old lines only attempt to use the same id.
    const linked = history.recordingId ?? history.id;
    return { history, recording: UUID.safeParse(linked).success ? readRecording(linked) : null };
  }
  const recording = recordingId === null ? null : readRecording(recordingId);
  return recording ? { history: null, recording } : null;
}

function feedbackContext(stored: unknown) {
  const encrypted = ENCRYPTED_CONTEXT_SCHEMA.safeParse(stored);
  if (encrypted.success) return encrypted.data;
  const legacy = buildFeedbackContext(stored);
  return legacy ? encryptContext(legacy, accountStore.get()?.encryptionPublicKey) : null;
}

/**
 * Assemble the attached records (`FEEDBACK_ENTRY_SCHEMA`): Items that cannot be obtained are reported as null, no speculation; content exceeding the interface limit is truncated here.
 * `transcript` Takes the oral original text saved from historical lines; the text displayed in the line is the full text retrieved from the recording.
 * Old records and lines that cannot be obtained without them result in a null value.
 * `context` Retrieves the spoken context saved in historical lines; if there are no historical lines or the context is not present in any line, null is returned (same as the document "Spoken Context").
 */
export function buildFeedbackEntry({
  history,
  recording,
}: FeedbackSource): CreateFeedbackBody['entry'] {
  const recordingState = recording
    ? {
        state: recording.state,
        noSpeech: recording.noSpeech ?? null,
        cancelled: recording.cancelled ?? null,
      }
    : null;
  if (!history) {
    // Only audio available; no historical records. The text is only the retrieved recovery text. The duration is based on the actual number of samples saved (16 kHz).
    // The spoken text and the main text are from the same segment; no text has been recovered yet, hence it is null.
    const manifest = recording!;
    return {
      id: manifest.id,
      recordingId: manifest.id,
      mode: manifest.mode,
      inputMode: manifest.inputMode ?? null,
      status: null,
      delivery: null,
      text: clip(manifest.recoveredText ?? '', FEEDBACK_ENTRY_TEXT_MAX_LENGTH),
      transcript: manifest.recoveredText?.trim()
        ? clip(manifest.recoveredText, FEEDBACK_ENTRY_TEXT_MAX_LENGTH)
        : null,
      original: null,
      instruction: null,
      appName: null,
      context: null,
      detectedLanguage: null,
      durationMs: Math.ceil(manifest.sampleCount / 16),
      wordCount: 0,
      createdAt: manifest.createdAt,
      asrComplete: null,
      recording: recordingState,
    };
  }
  const command = history.command as { original?: unknown; instruction?: unknown } | undefined;
  const text = historyRowText(history, recording);
  // The full text displayed in the line is the recovered audio recording, and when the historical lines have not been rewritten, this full text is the original ASR text; otherwise, the version saved from the historical lines is used.
  const recovered = recording?.recoveredText?.trim() ? recording.recoveredText : undefined;
  const transcript = recovered !== undefined && text === recovered ? recovered : history.transcript;
  return {
    id: history.id,
    recordingId: recording?.id ?? history.recordingId ?? null,
    mode: history.mode ?? null,
    inputMode: history.inputMode ?? null,
    status: history.status,
    delivery: history.delivery ?? null,
    text: clip(text, FEEDBACK_ENTRY_TEXT_MAX_LENGTH),
    transcript:
      typeof transcript === 'string' && transcript.trim()
        ? clip(transcript, FEEDBACK_ENTRY_TEXT_MAX_LENGTH)
        : null,
    original:
      typeof command?.original === 'string'
        ? clip(command.original, FEEDBACK_ENTRY_TEXT_MAX_LENGTH)
        : null,
    instruction:
      typeof command?.instruction === 'string'
        ? clip(command.instruction, FEEDBACK_ENTRY_INSTRUCTION_MAX_LENGTH)
        : null,
    appName: history.appName === null ? null : clip(history.appName, APP_NAME_MAX_LENGTH),
    context: feedbackContext(history.context),
    detectedLanguage:
      history.detectedLanguage === null
        ? null
        : clip(history.detectedLanguage, LANGUAGE_MAX_LENGTH),
    durationMs: history.durationMs,
    wordCount: history.wordCount,
    createdAt: history.createdAt,
    asrComplete: history.asrComplete ?? null,
    recording: recordingState,
  };
}

function systemVersion(): string {
  // The `process.getSystemVersion()` of Electron indicates the system version recognized by users (macOS 15.x, Windows 10.0.x); the kernel version is only for reference.
  const electronProcess = process as NodeJS.Process & { getSystemVersion?: () => string };
  return electronProcess.getSystemVersion?.() || os.release() || 'unknown';
}

function deviceModel(): string | null {
  const cpu = os.cpus()[0]?.model.trim();
  return cpu ? clip(`${cpu} (${os.arch()})`, DEVICE_MODEL_MAX_LENGTH) : null;
}

/** Environment of the sending moment (`FEEDBACK_ENVIRONMENT_SCHEMA`); the two keyboard items belong to the host app, and the desktop value is always null. */
export function buildFeedbackEnvironment(): FeedbackEnvironment {
  const mac = process.platform !== 'win32';
  const permissions = permissionMonitor.current();
  // Selected Microphone: Follows the system default (not selected) and is set to null. If selected but the name cannot be found in the current list, it still reports null. No device ID is used for counting.
  const selected = deviceStore.get().microphoneDeviceId;
  const microphone =
    selected === null
      ? undefined
      : listAudioInputs().find((device) => device.deviceId === selected)?.label;
  return {
    platform: mac ? 'macos' : 'windows',
    clientVersion: APP_VERSION,
    osVersion: clip(systemVersion(), OS_VERSION_MAX_LENGTH),
    deviceModel: deviceModel(),
    locale: resolveInterfaceLocale(),
    microphoneName: microphone ? clip(microphone, MICROPHONE_NAME_MAX_LENGTH) : null,
    microphonePermission: permissions.microphone,
    accessibilityPermission: mac ? permissions.accessibility : null,
    keyboardEnabled: null,
    keyboardFullAccess: null,
  };
}

type FeedbackStep = 'create' | 'upload' | 'confirm';

/** Only steps, status codes, and actions are recorded; request bodies, response bodies, and upload addresses are not saved. */
function logFailure(step: FeedbackStep, failure?: ApiFailure): void {
  logger.event('warn', {
    eventName: 'desktop.feedback.submit.failed',
    attrs: {
      'feedback.step': step,
      ...(failure
        ? {
            'http.response.status_code': failure.status,
            ...(failure.code ? { 'error.code': failure.code } : {}),
            'client.action': failure.action,
          }
        : {}),
    },
  });
}

export class HistoryFeedback {
  private readonly active = new Set<AbortController>();

  /** Account switch or log out: Immediately terminate all in-transit submissions and uploads. */
  cancelAll(): void {
    for (const controller of this.active) controller.abort();
  }

  /**
   * Submit a feedback. If the same `feedbackId` is called again, it will be retried: the server will handle the duplication accordingly.
   * Delivered text will not be duplicated in the database, and unconfirmed recordings will be sent to a new upload address.
   */
  async submit(raw: unknown): Promise<HistoryFeedbackResult> {
    const request = REQUEST_SCHEMA.parse(raw);
    const controller = new AbortController();
    this.active.add(controller);
    try {
      return await this.run(request, controller.signal);
    } finally {
      this.active.delete(controller);
    }
  }

  private async run(
    request: z.infer<typeof REQUEST_SCHEMA>,
    signal: AbortSignal,
  ): Promise<HistoryFeedbackResult> {
    // At the moment of initiation, capture the owner level: It is only more difficult to log out from the same account than to log in again.
    const guard = ownerEpoch.guard();
    const current = (): boolean => !signal.aborted && guard.ownerId !== null && guard.valid();
    if (!current()) return TEXT_FAILED;
    const capabilities = authStore.feedbackCapabilities;
    const source = resolveSource(request.historyId, request.recordingId);
    if (!source) return TEXT_FAILED;

    // The recording is only allowed if it is "available for use" according to the criteria: current account, not expired, sealed, and verification is consistent.
    // The bytes are read once before submission. The declared number of bytes is the same as the one uploaded later, ensuring that it matches the signature.
    // Recording is mandatory and not determined by the page: The server accepts recordings, and if the record includes a recording, it will be attached.
    const wantsAudio = capabilities?.audio === true && source.recording !== null;
    const playback = wantsAudio ? recordingStore.readPlaybackAudio(source.recording!.id) : null;
    const audio = playback?.bytes;
    const audioBytes = feedbackAudioSize(
      audio?.byteLength ?? 0,
      Math.min(capabilities?.maxAudioBytes ?? 0, FEEDBACK_AUDIO_MAX_BYTES),
    );

    const session = await authStore.accessTokenSnapshot();
    if (!session || !current() || session.userId !== guard.ownerId) return TEXT_FAILED;
    const body: CreateFeedbackBody = feedbackWithDiagnostics(
      {
        feedbackId: request.feedbackId,
        message: request.feedbackText,
        entry: buildFeedbackEntry(source),
        environment: buildFeedbackEnvironment(),
        audioBytes,
      },
      capabilities?.diagnostics === true,
      source.recording?.diagnostics ?? source.history?.diagnostics,
    );
    let delivered = false;
    try {
      const result = await deliverHistoryFeedback({
        current,
        wantsAudio,
        audioBytes,
        create: async () => {
          const created = await apiClient.createFeedback(session.token, body, signal);
          if (!created.ok) {
            if (current()) {
              logFailure('create', created);
              if (created.action === 'reauth') authStore.invalidateSession(session.token);
            }
            throw created;
          }
          delivered = current();
          return created.data.audioUpload;
        },
        upload: async (grant) => {
          const uploaded = !!audio && (await apiClient.uploadFeedbackAudio(grant, audio, signal));
          if (!uploaded && current()) logFailure('upload');
          return uploaded;
        },
        confirm: async () => {
          const confirmed = await apiClient.confirmFeedbackAudio(
            session.token,
            request.feedbackId,
            signal,
          );
          if (!confirmed.ok && current()) {
            logFailure('confirm', confirmed);
            if (confirmed.action === 'reauth') authStore.invalidateSession(session.token);
          }
          return confirmed.ok;
        },
      });
      if (delivered && wantsAudio && audioBytes === null)
        return { status: 'sent', audio: 'unavailable' };
      if (result !== 'sent') return delivered ? AUDIO_FAILED : TEXT_FAILED;
      return { status: 'sent', audio: wantsAudio ? 'attached' : 'none' };
    } catch (error) {
      return (error as ApiFailure)?.status === 429
        ? { status: 'failed', reason: 'rate_limited' }
        : TEXT_FAILED;
    }
  }
}

export const historyFeedback = new HistoryFeedback();
localData.on('changed', () => historyFeedback.cancelAll());
