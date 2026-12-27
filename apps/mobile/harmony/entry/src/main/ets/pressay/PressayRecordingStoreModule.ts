/**
 * HarmonyOS file side of `RecordingNativeModule` (apps/mobile/src/native/mobile-runtime.ts): everything except the
 * synchronous Opus encoder, which stays in the C++ `PressayRecordings` module. JS joins the two on HarmonyOS.
 * Same semantics as Android `PressayRecordingsModule` + `PressayFileUpload`; every call is checked against the
 * current sign-in, and a call that sees the account change rejects as unavailable.
 */
import { TurboModule } from '@rnoh/react-native-openharmony/ts';
import type { TurboModuleContext } from '@rnoh/react-native-openharmony/ts';
import { rcp } from '@kit.RemoteCommunicationKit';
import { PressayStore } from './PressayStore';
import { RecordingStore } from './RecordingStore';
import { LocalRecorder } from './LocalRecorder';
import { readFileBytes, transcribeRecordingFile } from './FileTranscription';

/** The main app's own capture feeds the recorder of its active run (PressayMobileRuntimeModule `readData`). */
export const appRecorders = new Map<string, LocalRecorder>();

const FILE_REQUEST_TIMEOUT_MS = 120_000;

/** An error JS maps by its code (or message): file_rejected / file_unknown / recording_unavailable. */
function failure(code: string): Error {
  const error = new Error(code);
  (error as Error & { code: string }).code = code;
  return error;
}

export class PressayRecordingStoreModule extends TurboModule {
  static readonly NAME = 'PressayRecordingStore';

  private store!: PressayStore;
  private recordings!: RecordingStore;
  private readonly ready: Promise<void>;
  private readonly uploads = new Map<string, rcp.Session>();

  constructor(ctx: TurboModuleContext) {
    super(ctx);
    this.ready = PressayStore.open(ctx.uiAbilityContext).then((store) => {
      this.store = store;
      this.recordings = new RecordingStore(store);
    });
  }

  /** Current owner, optionally requiring the given access token to still be the signed-in one. */
  private owner(token?: string): string {
    const auth = this.store.authSnapshot();
    if (!auth.ownerId || (token !== undefined && auth.accessToken !== token))
      throw failure('recording_unavailable');
    return auth.ownerId;
  }

  private sameAuth(ownerId: string, token?: string): void {
    const auth = this.store.authSnapshot();
    if (auth.ownerId !== ownerId || (token !== undefined && auth.accessToken !== token))
      throw failure('recording_unavailable');
  }

  async begin(id: string, mode: string, token: string): Promise<boolean> {
    await this.ready;
    const owner = this.owner(token);
    if (mode !== 'dictation' && mode !== 'command' && mode !== 'translation') return false;
    const recorder = LocalRecorder.start(this.recordings, owner, id, mode);
    if (!recorder) return false;
    appRecorders.set(id, recorder);
    return true;
  }

  /** When history is off, the current run can still use automatic recovery without a file. */
  async beginTransient(id: string, mode: string, token: string): Promise<boolean> {
    await this.ready;
    const owner = this.owner(token);
    if (this.recordings.retention(owner) !== 'none') return this.begin(id, mode, token);
    if (mode !== 'dictation' && mode !== 'command' && mode !== 'translation') return false;
    const recorder = LocalRecorder.start(this.recordings, owner, id, mode, true);
    if (!recorder) return false;
    appRecorders.set(id, recorder);
    return true;
  }

  async discardTransient(id: string): Promise<void> {
    await this.ready;
    const recorder = appRecorders.get(id);
    if (recorder?.memoryOnly) {
      appRecorders.delete(id);
      recorder.discard();
    }
    this.recordings.discardTransient(id);
  }

  async seal(id: string, complete: boolean): Promise<string | null> {
    await this.ready;
    const recorder = appRecorders.get(id);
    if (recorder) {
      appRecorders.delete(id);
      const manifest = recorder.finish(complete);
      return manifest ? JSON.stringify(manifest) : null;
    }
    const owner = this.store.authSnapshot().ownerId;
    const manifest = owner ? this.recordings.read(owner, id) : null;
    return manifest ? JSON.stringify(manifest) : null;
  }

  async list(): Promise<string> {
    await this.ready;
    const owner = this.store.authSnapshot().ownerId;
    if (!owner) return '[]';
    return JSON.stringify(this.recordings.list(owner));
  }

  async update(id: string, patchJson: string, token: string): Promise<string> {
    await this.ready;
    const owner = this.owner(token);
    const patch = JSON.parse(patchJson) as Record<string, unknown>;
    const manifest = this.recordings.update(owner, id, patch);
    this.sameAuth(owner, token);
    return JSON.stringify(manifest);
  }

  async remove(id: string): Promise<void> {
    await this.ready;
    await this.cancel(id);
    const owner = this.store.authSnapshot().ownerId;
    if (owner) this.recordings.remove(owner, id);
  }

  /** File transcription of the recording (see FileTranscription.ts). */
  async upload(
    id: string,
    grantJson: string,
    termsJson: string,
    hintsJson: string,
    token: string,
  ): Promise<string> {
    await this.ready;
    const owner = this.owner(token);
    if (this.uploads.has(id)) throw failure('file_unknown');
    return transcribeRecordingFile(
      this.recordings.transcriptionSource(owner, id),
      JSON.parse(grantJson) as Record<string, unknown>,
      JSON.parse(termsJson) as unknown[],
      JSON.parse(hintsJson) as unknown[],
      () => {
        const auth = this.store.authSnapshot();
        return auth.ownerId === owner && auth.accessToken === token;
      },
      (session) => {
        if (session) this.uploads.set(id, session);
        else this.uploads.delete(id);
      },
    );
  }
  async cancel(id: string): Promise<void> {
    const session = this.uploads.get(id);
    this.uploads.delete(id);
    if (session) {
      try {
        session.cancel();
      } catch {
        /* already finished */
      }
    }
  }

  async audioBytes(id: string): Promise<number> {
    await this.ready;
    const owner = this.owner();
    const manifest = this.recordings.read(owner, id);
    if (!manifest || manifest.state === 'capturing') throw failure('recording_unavailable');
    return this.recordings.feedbackAudio(owner, id, readFileBytes).byteLength;
  }

  /** Feedback with the recording: HTTPS PUT of `audio.ogg` to a one-time address, no Authorization, no redirect. */
  async uploadFeedback(id: string, url: string, bytes: number, token: string): Promise<void> {
    await this.ready;
    const owner = this.owner(token);
    if (!url.startsWith('https://')) throw failure('recording_unavailable');
    const data = this.recordings.feedbackAudio(owner, id, readFileBytes);
    if (data.byteLength !== bytes) throw failure('recording_unavailable');
    const key = `feedback:${id}`;
    if (this.uploads.has(key)) throw failure('recording_unavailable');
    const session = rcp.createSession({
      requestConfiguration: {
        transfer: {
          timeout: { connectMs: 15_000, transferMs: FILE_REQUEST_TIMEOUT_MS },
          autoRedirect: false,
        },
      },
    });
    this.uploads.set(key, session);
    try {
      const response = await session.fetch(
        new rcp.Request(url, 'PUT', { 'Content-Type': 'audio/ogg' }, data),
      );
      this.sameAuth(owner, token);
      if (response.statusCode < 200 || response.statusCode >= 300)
        throw failure('recording_unavailable');
    } finally {
      this.uploads.delete(key);
      session.close();
    }
  }
}
