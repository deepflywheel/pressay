import { startAttempt, traceRequest, withTicketTrace } from '../diagnostics/speech-trace.js';
import type { ClientAsrDiagnostics } from '@pressay/contracts';
import { createHash, randomUUID } from 'node:crypto';
import {
  resolveSpokenLanguages,
  SPEECH_FILE_REQUEST_TIMEOUT_MS,
  type SpeechFileLimitReason,
  type CompleteSpeechFileBody,
} from '@pressay/contracts';
import { accountStore } from '../account/account-store.js';
import { RECORDING_MAX_PCM_BYTES, type RecordingManifest } from '@pressay/local-storage';
import {
  transcribeFileWithGrant,
  SpeechFileError,
  type DirectSpeechFileResult,
} from '@deepflywheel/speech/file-client-node';
import type { RecordingRecoveryResult } from '../../shared/ipc-contract.js';
import { apiClient, type ApiResult } from '../api/api-client.js';
import { authStore } from '../account/auth-store.js';
import { localData, ownerEpoch } from '../storage/local-data.js';
import { recordingStore } from '../storage/recording-store.js';
import { inspectStoredRecording } from '../audio/recording-audio.js';
import { historyStore } from '../storage/history-store.js';
import { dictionaryStore } from '../dictionary/dictionary-store.js';
import { refineFileTranscript, type FileRefineFailure } from './file-text-refine.js';
import { resolveInterfaceLocale } from '../settings/settings-view.js';

function completion(
  manifest: RecordingManifest,
  requestId: string,
  status: CompleteSpeechFileBody['status'],
): CompleteSpeechFileBody {
  return {
    requestId,
    status,
    ...(manifest.sampleCount > 0
      ? { mode: manifest.mode, durationMs: Math.ceil(manifest.sampleCount / 16) }
      : {}),
  };
}

type FileStep = NonNullable<ClientAsrDiagnostics['fileAsrFailureStep']>;
type FileResult = NonNullable<ClientAsrDiagnostics['fileAsrResult']>;
type ReportFileAttempt = (step: FileStep, result?: FileResult) => void;
class FileRecoveryFailure extends Error {
  constructor(
    readonly result: FileResult,
    message: string,
    readonly network = false,
  ) {
    super(message);
  }
}
/** Automatic recovery due to failure to connect to Pressay service: The caller will attribute the failure to connection issues rather than service failure. */
export function isFileRecoveryNetworkFailure(error: unknown): boolean {
  return error instanceof FileRecoveryFailure && error.network;
}
/** Authorization retry backoff; repeated use of the last item. The rate limit per minute is far lower than Grant's 30 requests per minute. */
const GRANT_RETRY_BACKOFF_MS = [1_000, 2_000, 3_000] as const;
export interface FileRecoveryOptions {
  /**
   * Automatic recovery authorization retry window: Within this call, for this many milliseconds
   * The authorization request cannot be connected or times out, so a retry is performed using the same requestId. If the default value is non-positive, only one request is made.
   */
  readonly manual?: boolean;
  readonly grantRetryForMs?: number;
}
class FileRecoveryLimited extends Error {
  constructor(readonly reason: SpeechFileLimitReason) {
    super('File recovery limited');
  }
}
/**
 * Proactive retry failed to successfully re-identify, reorganization did not succeed. `preserved`: The original text on this line was incomplete, but it has been preserved according to the recovery rules to maintain the original text.
 * Neither the original text nor the oral original text was changed.
 */
class FileRecoveryRefineFailed extends Error {
  constructor(
    readonly reason: FileRefineFailure,
    readonly preserved: boolean,
  ) {
    super('File recovery refinement failed');
  }
}
/** Proactive retry identified success but no text, while the line originally had text: The original text remains unchanged, only indicating on the page. */
class FileRecoveryEmpty extends Error {
  constructor() {
    super('File recovery returned no text');
  }
}

/** Audio is directly transmitted from Main to ElevenLabs; the API client always accepts JSON metadata only. */
export class FileRecovery {
  private readonly active = new Map<string, { abort: AbortController; promise: Promise<string> }>();
  private readonly cleanups = new Map<string, Promise<void>>();
  /**
   * Active entry for historical pages: The options「Retry」and「Retry Transcription」on the interface are both marked with `retry`.
   * The entire recording must be re-identified, without being limited by existing text or the absence of words. Starting or continuing the recovery from the same point without `retry` is not allowed.
   */
  async recoverForHistory(id: string, retry = false): Promise<RecordingRecoveryResult> {
    try {
      await this.recover(id, false, false, undefined, retry);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        reason:
          error instanceof FileRecoveryLimited
            ? error.reason
            : error instanceof FileRecoveryEmpty
              ? 'empty'
              : // When the quota is exhausted, take clear actions; do not let it lead to a general failure. The rest should be explained in two sentences, depending on whether it has been preserved or not.
                error instanceof FileRecoveryRefineFailed
                ? error.reason === 'quota_exhausted'
                  ? 'quota_exhausted'
                  : error.preserved
                    ? 'refine_raw'
                    : 'refine_failed'
                : 'failed',
      };
    }
  }
  recover(
    id: string,
    automatic = false,
    deferComplete = false,
    report?: ReportFileAttempt,
    retry = false,
    options: FileRecoveryOptions = {},
  ): Promise<string> {
    const existing = this.active.get(id);
    if (existing) return existing.promise;
    const abort = new AbortController();
    const promise = this.runDiagnosed(
      id,
      automatic,
      abort,
      deferComplete,
      report,
      retry,
      options,
    ).finally(() => {
      if (this.active.get(id)?.abort === abort) this.active.delete(id);
    });
    this.active.set(id, { abort, promise });
    return promise;
  }
  cancel(id: string): void {
    this.active.get(id)?.abort.abort();
  }
  cancelAll(): void {
    for (const entry of this.active.values()) entry.abort.abort();
  }
  cancelUnavailable(): void {
    for (const [id, entry] of this.active) {
      try {
        if (!recordingStore.get(id)) entry.abort.abort();
      } catch {
        entry.abort.abort();
      }
    }
  }
  async abandon(id: string): Promise<void> {
    const guard = ownerEpoch.guard();
    this.cancel(id);
    await this.active.get(id)?.promise.catch(() => undefined);
    if (!guard.valid()) return;
    const manifest = recordingStore.get(id);
    if (!manifest || (!manifest.taskId && !manifest.attemptRequestId)) return;
    recordingStore.update(id, { abandonRequested: true });
    await this.cleanupAbandoned(id);
  }
  async resumeCleanup(): Promise<void> {
    for (const manifest of recordingStore.list()) {
      if (manifest.abandonRequested)
        await this.cleanupAbandoned(manifest.id).catch(() => undefined);
    }
  }
  private cleanupAbandoned(id: string): Promise<void> {
    const existing = this.cleanups.get(id);
    if (existing) return existing;
    const promise = this.performCleanup(id).finally(() => this.cleanups.delete(id));
    this.cleanups.set(id, promise);
    return promise;
  }
  private async performCleanup(id: string): Promise<void> {
    const guard = ownerEpoch.guard();
    const manifest = recordingStore.get(id);
    if (!manifest?.abandonRequested || !guard.valid()) return;
    const session = await authStore.accessTokenSnapshot();
    const current = () => guard.valid() && guard.ownerId === session?.userId;
    if (!session || !current()) return;
    const signal = AbortSignal.timeout(10_000);
    // Complete: Directly use the pre-persisted requestId; canceling will not retrieve the state and trigger a new authorization.
    const requestId = manifest.attemptRequestId ?? id;
    const response = await apiClient.completeSpeechFile(
      session.token,
      completion(manifest, requestId, 'abandoned'),
      signal,
    );
    if (!current()) return;
    const absent = !response.ok && response.action === 'give_up' && response.status === 404;
    if (!response.ok && !absent) throw new Error('File cleanup unavailable');
    recordingStore.update(id, {
      abandonRequested: false,
      ...(absent ? { attemptRequestId: randomUUID() } : {}),
    });
  }
  async remove(id: string): Promise<void> {
    const guard = ownerEpoch.guard();
    // The remote clearance is handled by the server, and the deletion on the local machine is still completed by the current account.
    await this.abandon(id).catch(() => undefined);
    if (guard.valid()) recordingStore.remove(id);
  }

  private async runDiagnosed(
    id: string,
    automatic: boolean,
    controller: AbortController,
    deferComplete: boolean,
    report?: ReportFileAttempt,
    retry = false,
    options: FileRecoveryOptions = {},
  ): Promise<string> {
    let step: FileStep = 'prepare';
    let failureResult: FileResult | undefined;
    const emit = (next: FileStep, result?: FileResult): void => {
      step = next;
      if (result !== undefined) failureResult = result;
      try {
        report?.(step, result);
      } catch {
        /* The diagnosis fails without changing the identification result. */
      }
    };
    emit('prepare');
    try {
      const text = await withTicketTrace(automatic ? id : null, 'file_complete', () =>
        this.run(id, automatic, controller, deferComplete, emit, retry, options),
      );
      emit(step, text.trim() ? 'succeeded' : 'empty');
      return text;
    } catch (error) {
      const result: FileResult = controller.signal.aborted
        ? 'cancelled'
        : (failureResult ??
          (error instanceof FileRecoveryFailure
            ? error.result
            : error instanceof Error && error.name === 'TimeoutError'
              ? 'timeout'
              : error instanceof FileRecoveryLimited
                ? 'rejected'
                : error instanceof FileRecoveryEmpty
                  ? 'empty'
                  : error instanceof SpeechFileError && error.createOutcome === 'rejected'
                    ? 'rejected'
                    : 'error'));
      emit(step, result);
      throw error;
    }
  }

  private async run(
    id: string,
    automatic: boolean,
    controller: AbortController,
    deferComplete: boolean,
    step: ReportFileAttempt,
    retry = false,
    options: FileRecoveryOptions = {},
  ): Promise<string> {
    // Active retrying only applies to user clicks on the history page; automatic backtracking never duplicates the recognition of existing text or recordings that are identified as non-word.
    const force = retry && !automatic && !deferComplete;
    const guard = ownerEpoch.guard();
    const languageHints = resolveSpokenLanguages(accountStore.preferences().spokenLanguages);
    const initialManifest = recordingStore.get(id);
    const signal = controller.signal;
    const current = (): void => {
      signal.throwIfAborted();
      if (!guard.ownerId || !guard.valid()) throw new Error('Recording ownership ended');
      const latest = recordingStore.get(id);
      if (!latest) throw new Error('Recording expired');
    };
    current();
    let manifest = initialManifest;
    if (
      !manifest ||
      (automatic &&
        ((manifest.state !== 'sealed' && manifest.recoveredText === undefined) ||
          manifest.cancelled))
    )
      throw new FileRecoveryFailure('recording_invalid', 'Recording is not complete');
    const session = await authStore.accessTokenSnapshot();
    current();
    if (!session || session.userId !== guard.ownerId)
      throw new Error('Recording owner unavailable');
    const token = session.token;
    const result = <T>(response: ApiResult<T>): T => {
      current();
      if (!response.ok) {
        if (response.action === 'reauth') authStore.invalidateSession(token);
        if (response.speechFileLimit) throw new FileRecoveryLimited(response.speechFileLimit);
        throw new FileRecoveryFailure(
          response.transportFailure ?? 'unavailable',
          'File recovery unavailable',
          response.action === 'network' && response.transportFailure !== 'cancelled',
        );
      }
      return response.data;
    };
    if (manifest.abandonRequested) {
      await this.cleanupAbandoned(id);
      current();
      manifest = recordingStore.get(id);
      if (!manifest || manifest.abandonRequested) throw new Error('File cleanup is pending');
    }
    // Last recognition indicates a conclusion on the local machine (with text or without words): Retrying is a new attempt, not reusing an already issued identity.
    const concluded = manifest.noSpeech === true || manifest.recoveredText !== undefined;
    const hadText =
      force && (Boolean(manifest.recoveredText?.trim()) || historyStore.hasRecordingText(id));
    if (!force && manifest.noSpeech) return '';
    if (!force && manifest.recoveredText !== undefined) {
      if (deferComplete) return manifest.recoveredText;
      // Manual recovery requires using local full text first; offline operations do not erase completed identifications.
      if (!automatic && manifest.recoveredText.trim())
        historyStore.restoreRecording(id, manifest.recoveredText);
      step('complete');
      const reported = await apiClient.completeSpeechFile(
        token,
        completion(manifest, manifest.attemptRequestId ?? id, 'succeeded'),
        signal,
      );
      current();
      if (automatic && result(reported).status !== 'succeeded')
        throw new Error('File recovery did not finish');
      if (!manifest.recoveredText.trim())
        recordingStore.update(id, { noSpeech: true, cancelled: false });
      return manifest.recoveredText;
    }
    if (manifest.sampleCount < 1)
      throw new FileRecoveryFailure('recording_empty', 'Recording empty');
    if (manifest.sampleCount * 2 > RECORDING_MAX_PCM_BYTES)
      throw new Error('Recording duration limit exceeded');
    const audio = recordingStore.readAudio(id);
    if (
      inspectStoredRecording(audio, manifest).sampleCount !== manifest.sampleCount ||
      createHash('sha256').update(audio).digest('hex') !== manifest.sha256
    )
      throw new FileRecoveryFailure('recording_invalid', 'Recording checksum mismatch');
    let attemptRequestId =
      options.manual || (force && concluded) ? randomUUID() : (manifest.attemptRequestId ?? id);
    // Only the automatic recovery initiated by the original run will retry the authorization; active recovery requires the user to click again.
    const grantRetryUntil =
      automatic && (options.grantRetryForMs ?? 0) > 0
        ? Date.now() + options.grantRetryForMs!
        : null;
    const grant = async () => {
      for (let attempt = 0; ; attempt += 1) {
        current();
        // Reuse this identity after response loss; do not cache or persist provider credentials.
        recordingStore.update(id, { attemptRequestId });
        // The last request within the window will not exceed the window limit: The window will be closed due to timeout, and no further attempts to process a complete request will be made.
        const grantSignal =
          grantRetryUntil === null
            ? signal
            : AbortSignal.any([
                signal,
                AbortSignal.timeout(Math.max(1, grantRetryUntil - Date.now())),
              ]);
        try {
          const response = result(
            await withTicketTrace(automatic ? id : null, 'file_grant', () =>
              apiClient.grantSpeechFile(
                token,
                {
                  requestId: attemptRequestId,
                },
                grantSignal,
              ),
            ),
          );
          if (response.task.requestId !== attemptRequestId)
            throw new Error('File recovery identity mismatch');
          recordingStore.update(id, { taskId: response.task.id });
          return response;
        } catch (error) {
          // Only retries for cases where "the request was not sent or no response was received"; server-side decisions such as quota, throttling, and authentication are not retried.
          if (grantRetryUntil === null || !isFileRecoveryNetworkFailure(error)) throw error;
          const waitMs =
            GRANT_RETRY_BACKOFF_MS[Math.min(attempt, GRANT_RETRY_BACKOFF_MS.length - 1)]!;
          if (Date.now() + waitMs >= grantRetryUntil) throw error;
          await new Promise<void>((resolve, reject) => {
            const onAbort = (): void => {
              clearTimeout(timer);
              reject(signal.reason);
            };
            const timer = setTimeout(() => {
              signal.removeEventListener('abort', onAbort);
              resolve();
            }, waitMs);
            signal.addEventListener('abort', onAbort, { once: true });
          });
        }
      }
    };
    step('grant');
    let issued = await grant();
    if (
      [...(force ? ['succeeded', 'acknowledged'] : []), 'failed', 'abandoned'].includes(
        issued.task.status,
      ) &&
      !automatic
    ) {
      attemptRequestId = randomUUID();
      issued = await grant();
    }
    if (issued.task.status !== 'running' || !issued.grant)
      throw new Error('File recovery did not finish');
    step('request');
    let transcript: DirectSpeechFileResult;
    const requestSignal = options.manual
      ? signal
      : AbortSignal.any([signal, AbortSignal.timeout(SPEECH_FILE_REQUEST_TIMEOUT_MS)]);
    try {
      const attempt = automatic
        ? startAttempt(id, 'file_request', issued.grant.provider)
        : undefined;
      const grantForRequest = issued.grant;
      transcript = await traceRequest(
        attempt,
        () =>
          transcribeFileWithGrant({
            grant: grantForRequest,
            audio,
            languageHints,
            context: { terms: issued.terms },
            signal: requestSignal,
          }),
        requestSignal,
      );
      requestSignal.throwIfAborted();
    } catch (error) {
      if (requestSignal.aborted && !signal.aborted) step('request', 'timeout');
      current();
      if (
        error instanceof SpeechFileError &&
        ['not_submitted', 'rejected'].includes(error.createOutcome ?? '')
      ) {
        await apiClient.completeSpeechFile(
          token,
          completion(manifest, attemptRequestId, 'failed'),
          signal,
        );
      }
      throw error;
    }
    current();
    const transcriptText = transcript.text.trim() ? transcript.text : '';
    if (force && hadText && !transcriptText) {
      // Proactive retries resulted in a blank output, while the line originally contained text: Recording, original text, and status remained unchanged. The issue was not corrected due to a single blank entry, leading to an "audio silence" error.
      result(
        await apiClient.completeSpeechFile(
          token,
          completion(manifest, attemptRequestId, 'succeeded'),
          signal,
        ),
      );
      throw new FileRecoveryEmpty();
    }
    // The entire text should be reliably saved to disk; if the report is lost or the system restarts, it will only be reconciled, without re-uploading.
    recordingStore.recovered(id, transcriptText);
    if (deferComplete) return transcriptText;
    step('complete');
    const task = result(
      await apiClient.completeSpeechFile(
        token,
        completion(manifest, attemptRequestId, 'succeeded'),
        signal,
      ),
    );
    if (task.status !== 'succeeded') throw new Error('File recovery did not finish');
    if (!transcriptText.trim()) {
      recordingStore.update(id, { noSpeech: true, cancelled: false });
      current();
      return '';
    }
    // Oral recording without historical lines (cancelled, silent, pending restoration): After successful organization, the completed text will be recorded as a historical line; the retention period is "never," so no new lines will be created, and no organization will be performed.
    const dictation = (manifest.inputMode ?? manifest.mode) === 'dictation';
    const standalone =
      force && dictation && !historyStore.hasRecordingRow(id) && historyStore.acceptsNewRows();
    if (force && dictation && (standalone || historyStore.canRetranscribe(id))) {
      // Active retry is "re-identification followed by reorganization": Organize the entire identified text along the text channel of the file, with the lines still being the final version.
      // Without the old cursor, old selection, or old proofing options; the cleanup is a normal text run, and the usage is recorded as usual.
      const preferences = accountStore.preferences();
      const refined = await refineFileTranscript({
        token,
        requestId: `${attemptRequestId}:file`,
        taskId: task.id,
        transcript: transcriptText,
        signal,
        config: {
          mode: 'dictation',
          outputLanguage: 'auto',
          displayLocale: resolveInterfaceLocale(),
          spokenLanguages: resolveSpokenLanguages(preferences.spokenLanguages),
          vocabulary: dictionaryStore.injection(),
        },
      });
      current();
      if (!refined.ok) {
        // Failed to organize: Lines with a complete main text are retained as is; unfinished fragments are still completed according to the restoration rules to identify the original text.
        // No recording with historical lines will not create a new line. The recognition of the original text is carried by the recording list, and retrying is possible.
        throw new FileRecoveryRefineFailed(
          refined.reason,
          historyStore.restoreRecording(id, transcriptText) || standalone,
        );
      }
      if (standalone) {
        // The completed version is recorded in history, while the original text remains on the recording list (`recoveredText` meaning unchanged): The completed version is displayed in history, and the oral original text in the feedback is still recognized as the result.
        // Identity and time recording of oneself; when there are existing lines with the same ID, the account has been replaced, or the retention period has just been changed to "never," the storage layer refuses to add new entries, leaving the original entries in the list unchanged.
        // The lines for file recovery do not include the spoken context: the spoken content at that moment was not saved with the recording, nor was it reread from the screen.
        historyStore.append({
          id,
          recordingId: id,
          status: 'closed',
          asrComplete: true,
          text: refined.text,
          transcript: transcriptText,
          mode: 'dictation',
          inputMode: 'dictation',
          appName: null,
          detectedLanguage: refined.detectedLanguage,
          durationMs: Math.ceil(manifest.sampleCount / 16),
          wordCount: refined.wordCount,
          createdAt: manifest.createdAt,
        });
      } else
        historyStore.retranscribeRecording(id, {
          text: refined.text,
          transcript: transcriptText,
          wordCount: refined.wordCount,
        });
      // Payment settled on the server side: refresh the account snapshot, and the quota reminder is derived from it.
      void authStore.syncUser().catch(() => undefined);
      // The recordings of instructions and translations, as well as those without associated spoken lines, only recover the recognized text. They are not reorganized, nor do they execute any instructions or translations.
    } else if (force || !automatic) historyStore.restoreRecording(id, transcriptText);
    current();
    return transcriptText;
  }
}
export const fileRecovery = new FileRecovery();
recordingStore.on('changed', () => fileRecovery.cancelUnavailable());
localData.on('changed', () => {
  fileRecovery.cancelAll();
  void fileRecovery.resumeCleanup().catch(() => undefined);
});
const cleanupTimer = setInterval(() => {
  void fileRecovery.resumeCleanup().catch(() => undefined);
}, 60_000);
cleanupTimer.unref();
