import { app } from 'electron';
import { RUNTIME_PROFILE_DEFINITION } from '@runtime-profile-definition';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { runtimeArtifacts } from '../runtime/desktop-artifacts.js';
import koffi from 'koffi';
import { inspectOggOpus } from '@deepflywheel/speech/file-client-node';
import {
  RECORDING_MAX_AUDIO_BYTES,
  RECORDING_MAX_PCM_BYTES,
  type RecordingManifest,
} from '@pressay/local-storage';

/** Xiph libopusenc is responsible for Ogg encapsulation, pre-skip, and end-frame trimming; the parameter alignment is Typeless macOS full-length encoding. */
const RECORDING_CODEC = {
  sampleRate: 16_000,
  channels: 1,
  bitrate: 32_000,
  frameMs: 20,
  vbr: true,
  signal: -1000,
} as const;
/** The Pressay recording strategy is only implemented at the product level; the Speech parser returns container metadata that is vendor-independent. */
export function inspectRecordingAudio(audio: Uint8Array, allowPartial = false) {
  if (audio.byteLength > RECORDING_MAX_AUDIO_BYTES) throw new Error('Recording exceeds size limit');
  const info = inspectOggOpus(audio, allowPartial);
  if (
    info.channels !== RECORDING_CODEC.channels ||
    info.inputSampleRate !== RECORDING_CODEC.sampleRate ||
    info.channelMappingFamily !== 0 ||
    (info.sealed && info.durationSamples48k % 3 !== 0)
  )
    throw new Error('Invalid Pressay recording format');
  const sampleCount = Math.floor(info.durationSamples48k / 3);
  if (sampleCount * 2 > RECORDING_MAX_PCM_BYTES)
    throw new Error('Recording duration limit exceeded');
  return { ...info, sampleCount };
}

/** Older versions could mark a page-aligned interrupted file recovered after transcription.
 * Callers must still verify the persisted sample count and digest before using the bytes. */
export function inspectStoredRecording(audio: Uint8Array, manifest: RecordingManifest) {
  const partial =
    manifest.state === 'incomplete' ||
    (manifest.state === 'recovered' && manifest.recoveredText !== undefined);
  const info = inspectRecordingAudio(audio, partial);
  if (info.byteLength !== audio.byteLength) throw new Error('Incomplete final recording page');
  return info;
}

function loadLibrary() {
  const file =
    process.platform === 'win32'
      ? 'pressay-opusenc.dll'
      : process.platform === 'darwin'
        ? 'libpressay-opusenc.dylib'
        : 'libpressay-opusenc.so';
  // The Dev/E2E standalone shell may also be marked as packaged by Electron; only the official installation package uses extraResources.
  const productionPackage = RUNTIME_PROFILE_DEFINITION.kind === 'production' && app.isPackaged;
  const candidates = productionPackage
    ? [path.join(process.resourcesPath, 'native', file)]
    : [
        path.join(
          runtimeArtifacts,
          'native/recording-codec',
          process.platform === 'win32'
            ? `win-${process.arch}`
            : process.platform === 'darwin'
              ? 'macos'
              : `linux-${process.arch}`,
          file,
        ),
      ];
  const library = candidates.find(existsSync);
  if (!library) throw new Error('Recording encoder unavailable; run build:native');
  const lib = koffi.load(library);
  return {
    comments: lib.func('void *ope_comments_create()'),
    freeComments: lib.func('void ope_comments_destroy(void *comments)'),
    create: lib.func(
      'void *ope_encoder_create_pull(void *comments, int rate, int channels, int family, _Out_ int *error)',
    ),
    ctl: lib.func('int ope_encoder_ctl(void *encoder, int request, ...)'),
    write: lib.func('int ope_encoder_write(void *encoder, const int16_t *pcm, int samples)'),
    page: lib.func(
      'int ope_encoder_get_page(void *encoder, _Out_ void **page, _Out_ int *length, int flush)',
    ),
    drain: lib.func('int ope_encoder_drain(void *encoder)'),
    header: lib.func('int ope_encoder_flush_header(void *encoder)'),
    destroy: lib.func('void ope_encoder_destroy(void *encoder)'),
  };
}
let api: ReturnType<typeof loadLibrary> | undefined;
export function createRecordingEncoder({ realtime = false }: { realtime?: boolean } = {}) {
  const lib = (api ??= loadLibrary());
  const comments = lib.comments();
  const error = [0];
  let handle: unknown;
  try {
    handle = lib.create(comments, RECORDING_CODEC.sampleRate, RECORDING_CODEC.channels, 0, error);
  } finally {
    lib.freeComments(comments);
  }
  if (!handle || error[0]) throw new Error('Recording encoder creation failed');
  function check(result: number): void {
    if (result < 0) throw new Error('Recording encoding failed');
  }
  function free(): void {
    if (handle) {
      lib.destroy(handle);
      handle = null;
    }
  }
  try {
    // opus_defines.h: bitrate, VBR, signal, 20ms; libopusenc only buffers up to one page, does not retain entire PCM segments.
    for (const [request, value] of [
      [4002, RECORDING_CODEC.bitrate],
      [4006, Number(RECORDING_CODEC.vbr)],
      [4024, RECORDING_CODEC.signal],
      [4040, 5004],
      [14000, 0],
      [14002, realtime ? RECORDING_CODEC.frameMs * 48 : 48_000],
      [14004, 0],
    ]) {
      check(lib.ctl(handle, request, 'int', value));
      // GET_BITRATE returns the underlying default value before the first frame encoding; EXPERT_FRAME_DURATION does not have a getter function in libopusenc.
      if (request !== 4002 && request !== 4040) {
        const actual = Buffer.alloc(4);
        check(lib.ctl(handle, request! + 1, 'void *', actual));
        if (actual.readInt32LE() !== value)
          throw new Error('Recording codec configuration mismatch');
      }
    }
    if (realtime) check(lib.header(handle));
  } catch (error) {
    free();
    throw error;
  }
  function pages(): Buffer {
    const chunks: Buffer[] = [];
    const pointer: unknown[] = [null];
    const length = [0];
    while (true) {
      const result = lib.page(handle, pointer, length, Number(realtime));
      check(result);
      if (!result) break;
      chunks.push(Buffer.from(koffi.decode(pointer[0], 'uint8_t', length[0]!) as Uint8Array));
    }
    return Buffer.concat(chunks);
  }
  return {
    encode(pcm: Uint8Array): Buffer {
      if (!handle) throw new Error('Encoder closed');
      check(lib.write(handle, pcm, pcm.length / 2));
      return pages();
    },
    finish(): Buffer {
      if (!handle) throw new Error('Encoder closed');
      try {
        check(lib.drain(handle));
        const bitrate = Buffer.alloc(4);
        check(lib.ctl(handle, 4003, 'void *', bitrate));
        if (bitrate.readInt32LE() !== RECORDING_CODEC.bitrate)
          throw new Error('Recording bitrate mismatch');
        return pages();
      } finally {
        free();
      }
    },
    free,
  };
}
