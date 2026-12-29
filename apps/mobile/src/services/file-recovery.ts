import { resolveSpokenLanguages, type CompleteSpeechFileBody } from '@pressay/contracts';
import type { RecordingManifest } from '@pressay/local-storage';
import { FileTranscriptionError, mobileRecordings } from '../native/mobile-runtime';
import { completeSpeechFile, grantSpeechFile } from './api-client';
import { ApiError, FileRequestError } from './api-error';
import { makeUuid } from './uuid';

export interface RecordingRecoveryOptions {
  manualRetry?: boolean;
  token: string;
  current(): boolean;
  hints: string[];
  signal?: AbortSignal;
  readManifest?(): Promise<RecordingManifest | undefined>;
  /** Diagnostics only: the recovery entered the file grant / the recognition request. */
  onStep?(step: 'grant' | 'request'): void;
}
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
const unavailable = () => new Error('mobile.recording.unavailable');
/** Conclusion of the recognition: `text` is indeed a non-empty character recognized this time; if the old conclusion is continued and the result is blank, it will be null. */
export interface RecordingRecognition {
  manifest: RecordingManifest;
  text: string | null;
}
const inflight = new Map<string, Promise<RecordingRecognition>>();
function shared(
  id: string,
  start: () => Promise<RecordingRecognition>,
): Promise<RecordingRecognition> {
  const existing = inflight.get(id);
  if (existing) return existing;
  const work = start().finally(() => {
    if (inflight.get(id) === work) inflight.delete(id);
  });
  inflight.set(id, work);
  return work;
}

/** A restart never calls this entry automatically. Unknown submissions retain their identity. */
export function recoverRecording(
  id: string,
  options: RecordingRecoveryOptions,
  automatic = false,
  deferComplete = false,
): Promise<RecordingManifest> {
  return shared(id, () => recover(id, options, automatic, deferComplete)).then(
    (outcome) => outcome.manifest,
  );
}

/**
 * User-initiated "Retry" / "Retranscription": All will be re-identified, including recordings that have been judged as silent and those with existing text.
 * Attempt to create a new recording with established conclusions. The recording list will only be updated if non-empty text is obtained; when `preserveOnBlank` (this line already has text), the empty result does not change the list.
 * Completed lines will not become "audio silence" due to a single blank. Recordings with non-empty recovered text will not be overwritten with null values. The list remains unchanged in case of failure.
 */
export function retranscribeRecording(
  id: string,
  options: RecordingRecoveryOptions,
  preserveOnBlank = false,
): Promise<RecordingRecognition> {
  return shared(id, () => recover(id, options, false, false, { preserveOnBlank }));
}
async function recover(
  id: string,
  options: RecordingRecoveryOptions,
  automatic: boolean,
  deferComplete: boolean,
  forced?: { preserveOnBlank: boolean },
): Promise<RecordingRecognition> {
  const hints = resolveSpokenLanguages(options.hints);
  const check = () => {
    if (!options.current()) throw unavailable();
  };
  check();
  let manifest = options.readManifest
    ? await options.readManifest()
    : (await mobileRecordings.list()).find((row) => row.id === id);
  check();
  if (
    !manifest ||
    (automatic && (!['sealed', 'recovered'].includes(manifest.state) || manifest.cancelled))
  )
    throw unavailable();
  if (manifest.noSpeech && !forced) {
    if (deferComplete) return { manifest, text: null };
    if (manifest.attemptRequestId)
      await completeSpeechFile(
        options.token,
        completion(manifest, manifest.attemptRequestId, 'succeeded'),
      );
    check();
    return { manifest, text: null };
  }
  const update = async (patch: Partial<RecordingManifest>) => {
    check();
    const value = await mobileRecordings.update(id, patch, options.token);
    check();
    return value;
  };
  if (manifest.recoveredText !== undefined && !forced) {
    check();
    if (deferComplete) return { manifest, text: null };
    await completeSpeechFile(
      options.token,
      completion(manifest, manifest.attemptRequestId ?? id, 'succeeded'),
    );
    check();
    return { manifest, text: null };
  }
  if (!manifest.sampleCount || !manifest.sha256) throw unavailable();
  // Proactive re-identification of existing conclusions (textual or silent): The previous attempt has been concluded, switching to a new attempt identity.
  const concluded = manifest.noSpeech === true || manifest.recoveredText !== undefined;
  let requestId =
    options.manualRetry || (forced && concluded) ? makeUuid() : (manifest.attemptRequestId ?? id);
  const grant = async () => {
    manifest = await update({ attemptRequestId: requestId });
    const response = await grantSpeechFile(
      options.token,
      {
        requestId,
      },
      options.signal,
    );
    check();
    if (response.task.requestId !== requestId) throw unavailable();
    manifest = await update({ taskId: response.task.id });
    return response;
  };
  options.onStep?.('grant');
  let response = await grant();
  // During active re-identification, if the previous attempt was successfully settled on the server side (no conclusion left on the local side, such as a blank result not changing the list), the same rotation occurs.
  if (
    !automatic &&
    (['failed', 'abandoned'].includes(response.task.status) ||
      (forced && ['succeeded', 'acknowledged'].includes(response.task.status)))
  ) {
    requestId = makeUuid();
    response = await grant();
  }
  if (response.task.status !== 'running' || !response.grant)
    throw new Error('mobile.recording.result_unknown');
  let text: string;
  options.onStep?.('request');
  try {
    text = await mobileRecordings.upload(
      id,
      options.manualRetry ? { ...response.grant, manualRetry: true } : response.grant,
      response.terms,
      hints,
      options.token,
    );
  } catch (error) {
    check();
    if (error instanceof FileTranscriptionError && error.outcome === 'rejected')
      await completeSpeechFile(options.token, completion(manifest, requestId, 'failed'));
    // Preserve only the classified outcome. Never forward the native payload or infer billing from a timeout.
    if (error instanceof FileTranscriptionError)
      throw new FileRequestError(
        error.outcome === 'unknown' ? 'error' : error.outcome,
        error.category,
        error.httpStatus,
      );
    throw unavailable();
  }
  check();
  // Proactive re-identification of blank: Do not modify the list when there is already text or restored text; the original text and its state are retained.
  if (forced && !text.trim() && (forced.preserveOnBlank || manifest.recoveredText !== undefined)) {
    await completeSpeechFile(options.token, completion(manifest, requestId, 'succeeded'));
    check();
    return { manifest, text: null };
  }
  // Durable text precedes Complete. A lost report never causes another audio upload.
  manifest = await update({
    ...(text.trim() ? { recoveredText: text } : {}),
    state: 'recovered',
    noSpeech: !text.trim(),
    cancelled: false,
  });
  if (!deferComplete)
    await completeSpeechFile(options.token, completion(manifest, requestId, 'succeeded'));
  check();
  return { manifest, text: text.trim() ? text : null };
}

export class RecordingSession {
  readonly id: string;
  enabled = false;
  private sealed = false;
  private active = true;
  private recoveryCancelled = false;
  private recoveryAbort: AbortController | null = null;
  constructor(
    private readonly options: RecordingRecoveryOptions,
    private readonly mode: 'dictation' | 'command',
    id = makeUuid(),
    private readonly allowTransient = false,
  ) {
    this.id = id;
  }
  async begin(translating = false): Promise<void> {
    const inputMode = translating && this.mode === 'dictation' ? 'translation' : this.mode;
    if (!this.options.current()) throw unavailable();
    this.enabled = this.allowTransient
      ? await mobileRecordings.begin(this.id, inputMode, this.options.token, true)
      : await mobileRecordings.begin(this.id, inputMode, this.options.token);
    if (!this.options.current()) {
      await mobileRecordings.cancel(this.id);
      await this.discardTransient();
      throw unavailable();
    }
  }
  async saveDiagnostics(diagnostics: unknown) {
    if (this.enabled && this.options.current() && this.sealed)
      await mobileRecordings.update(this.id, { diagnostics }, this.options.token);
  }
  async seal(complete = true): Promise<RecordingManifest | null> {
    if (!this.enabled || this.sealed) return null;
    this.sealed = true;
    return mobileRecordings.seal(this.id, complete);
  }
  async prepareRetry(): Promise<boolean> {
    await inflight.get(this.id)?.catch(() => undefined);
    const manifest = await this.readManifest();
    if (
      !this.active ||
      !this.options.current() ||
      !manifest ||
      manifest.state !== 'sealed' ||
      manifest.cancelled ||
      manifest.noSpeech ||
      !manifest.sampleCount ||
      !manifest.sha256
    )
      return false;
    this.recoveryCancelled = false;
    this.recoveryAbort = null;
    return true;
  }
  recover(
    deferComplete = false,
    onStep?: RecordingRecoveryOptions['onStep'],
    manualRetry = false,
  ): Promise<RecordingManifest> {
    this.recoveryAbort ??= new AbortController();
    return recoverRecording(
      this.id,
      {
        ...this.options,
        manualRetry,
        ...(onStep ? { onStep } : {}),
        signal: this.recoveryAbort.signal,
        ...(this.allowTransient ? { readManifest: () => this.readManifest() } : {}),
        current: () => this.active && !this.recoveryCancelled && this.options.current(),
      },
      true,
      deferComplete,
    );
  }
  private async readManifest(): Promise<RecordingManifest | undefined> {
    return this.allowTransient
      ? mobileRecordings.update(this.id, {}, this.options.token).catch(() => undefined)
      : (await mobileRecordings.list()).find((row) => row.id === this.id);
  }
  private async discardTransient(): Promise<void> {
    if (this.allowTransient) await mobileRecordings.discardTransient(this.id);
  }
  async cancelRecovery(): Promise<void> {
    if (this.recoveryCancelled) return;
    this.recoveryCancelled = true;
    this.recoveryAbort?.abort();
    await mobileRecordings.cancel(this.id);
    if (!this.options.current()) return;
    const manifest = await this.readManifest();
    if (!this.options.current() || !manifest?.attemptRequestId) return;
    await mobileRecordings.update(this.id, { abandonRequested: true }, this.options.token);
    try {
      await completeSpeechFile(
        this.options.token,
        completion(manifest, manifest.attemptRequestId, 'abandoned'),
      );
      if (this.options.current())
        await mobileRecordings.update(this.id, { abandonRequested: false }, this.options.token);
    } catch {
      /* Retain the cleaning intention, and retry the same requestId next time during synchronization. */
    }
  }
  async abort(): Promise<void> {
    this.active = false;
    try {
      if (this.enabled) await this.cancelRecovery();
    } finally {
      await this.discardTransient();
    }
  }
  async finish(noSpeech = false): Promise<void> {
    try {
      await this.seal();
      if (this.enabled && noSpeech && this.options.current()) await this.discardSilent();
    } finally {
      await this.discardTransient();
    }
  }
  /**
   * A task confirmed silent returns to standby without leaving history (delivery contract), so its recording is
   * removed instead of being listed as "Audio is silent.". A file attempt that found no speech settles its server
   * task first; `removeRecording` then withdraws any granted task and keeps only a cleanup intent when that fails.
   */
  private async discardSilent(): Promise<void> {
    await inflight.get(this.id)?.catch(() => undefined);
    await removeRecording(this.id, this.options).catch(() => undefined);
  }
  async cancel(): Promise<void> {
    this.active = false;
    if (!this.enabled) return;
    try {
      await this.cancelRecovery();
      await this.seal(false);
      if (this.options.current())
        await mobileRecordings.update(this.id, { cancelled: true }, this.options.token);
    } finally {
      await this.discardTransient();
    }
  }
}

/** Deletion leaves only a content-free cleanup intent when the server is unreachable. */
export async function removeRecording(
  id: string,
  options: RecordingRecoveryOptions,
): Promise<void> {
  if (!options.current()) throw unavailable();
  await mobileRecordings.cancel(id);
  const manifest = (await mobileRecordings.list()).find((row) => row.id === id);
  if (!options.current()) throw unavailable();
  if (manifest?.attemptRequestId || manifest?.taskId) {
    await mobileRecordings.update(id, { abandonRequested: true }, options.token);
    try {
      await completeSpeechFile(
        options.token,
        completion(manifest, manifest.attemptRequestId ?? id, 'abandoned'),
      );
      if (options.current())
        await mobileRecordings.update(id, { abandonRequested: false }, options.token);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && options.current())
        await mobileRecordings.update(id, { abandonRequested: false }, options.token);
    }
  }
  if (options.current()) await mobileRecordings.remove(id);
}
export async function cleanupAbandonedRecordings(
  rows: RecordingManifest[],
  options: RecordingRecoveryOptions,
): Promise<void> {
  for (const row of rows.filter((item) => item.abandonRequested)) {
    if (!options.current()) return;
    try {
      await completeSpeechFile(
        options.token,
        completion(row, row.attemptRequestId ?? row.id, 'abandoned'),
      );
      if (!options.current()) return;
      await mobileRecordings.update(row.id, { abandonRequested: false }, options.token);
      if (row.sampleCount === 0) await mobileRecordings.remove(row.id);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404 && options.current()) {
        await mobileRecordings.update(row.id, { abandonRequested: false }, options.token);
        if (row.sampleCount === 0) await mobileRecordings.remove(row.id);
      }
    }
  }
}
