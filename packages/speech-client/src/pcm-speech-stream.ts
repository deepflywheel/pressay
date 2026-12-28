import {
  SpeechError,
  type ConnectSpeechClientGrantOptions,
  type SpeechStream,
  type SpeechStreamSummary,
} from '@deepflywheel/speech/client';

import { DICTIONARY_INJECTION_LIMIT } from '@pressay/contracts';

interface AudioEncoder {
  encode(pcm: Uint8Array): Uint8Array;
  finish(): Uint8Array;
  free(): void;
}

/** Internal PCM entry of Pressay; the provider boundary always receives only Ogg Opus. */
interface PcmSpeechStream extends Omit<SpeechStream, 'sendAudio'> {
  sendAudio(pcm: Uint8Array): boolean;
}

/** The product includes an encoder and PCM counter; the shared Speech packet only receives encoded bytes and accumulated input duration. */
export function createPcmSpeechStream(
  options: ConnectSpeechClientGrantOptions,
  connect: (options: ConnectSpeechClientGrantOptions) => SpeechStream,
  createEncoder: () => AudioEncoder,
): PcmSpeechStream {
  let encoder: AudioEncoder;
  try {
    encoder = createEncoder();
    if (
      !encoder ||
      typeof encoder.encode !== 'function' ||
      typeof encoder.finish !== 'function' ||
      typeof encoder.free !== 'function'
    )
      throw new Error('encoder missing');
  } catch {
    throw new SpeechError('audio_encoding_failed', '音频编码失败', false);
  }
  let freed = false;
  let ended = false;
  let pcmBytes = 0;
  let encodedBytes = 0;
  let encodingFailed = false;
  let finishPromise: ReturnType<SpeechStream['finish']> | undefined;
  const free = () => {
    if (freed) return;
    freed = true;
    try {
      encoder.free();
    } catch {
      /* Release that does not cover the original failure. */
    }
  };
  const end = (summary: SpeechStreamSummary) => {
    if (ended) return;
    ended = true;
    free();
    const incomplete =
      (summary.reason === 'finalized' || summary.reason === 'finish_timeout') &&
      summary.audioBytes !== encodedBytes;
    options.handlers.onEnd?.({
      ...summary,
      audioBytes: pcmBytes,
      ...(encodingFailed
        ? { reason: 'error' as const, errorCode: 'audio_encoding_failed' as const }
        : incomplete
          ? { reason: 'error' as const, errorCode: 'closed' as const }
          : {}),
    });
  };
  let stream: SpeechStream;
  try {
    // Keep user terms first. Never send screen text or mistaken spellings to ASR.
    const terms = options.context?.terms ?? [];
    const hint =
      (options.provider ?? options.grant.provider) === 'soniox' &&
      terms.length < DICTIONARY_INJECTION_LIMIT &&
      !terms.some((word) => word.trim().toLowerCase() === 'pressay');
    stream = connect({
      ...options,
      ...(hint ? { context: { ...options.context, terms: [...terms, 'Pressay'] } } : {}),
      handlers: { ...options.handlers, onEnd: end },
    });
  } catch (error) {
    free();
    throw error;
  }
  void stream.ready.catch(free);
  const failEncoding = () => {
    encodingFailed = true;
    // Product error callbacks may abort synchronously; it is necessary to save the coding root cause first.
    options.handlers.onError?.(new SpeechError('audio_encoding_failed', '音频编码失败', false));
    stream.abort();
    free();
  };
  const sendEncoded = (bytes: Uint8Array, totalPcmBytes: number) => {
    const accepted = stream.sendAudio(bytes, (totalPcmBytes * 1_000) / (2 * options.sampleRateHz));
    if (accepted) {
      pcmBytes = totalPcmBytes;
      encodedBytes += bytes.byteLength;
    }
    return accepted;
  };
  return {
    get supportsAudioProgress() {
      return stream.supportsAudioProgress;
    },
    ready: stream.ready,
    sendAudio(pcm) {
      if (ended || freed || finishPromise) return false;
      try {
        return sendEncoded(encoder.encode(pcm), pcmBytes + pcm.byteLength);
      } catch {
        failEncoding();
        return false;
      }
    },
    finish(timeoutMs) {
      if (finishPromise) return finishPromise;
      if (ended || freed) return stream.finish(timeoutMs);
      let resolve!: (value: Awaited<ReturnType<SpeechStream['finish']>>) => void;
      finishPromise = new Promise((done) => {
        resolve = done;
      });
      try {
        if (!sendEncoded(encoder.finish(), pcmBytes)) {
          stream.abort();
          free();
          resolve('closed');
        } else {
          free();
          void stream.finish(timeoutMs).then(resolve, () => {
            stream.abort();
            resolve('closed');
          });
        }
      } catch {
        failEncoding();
        resolve('closed');
      }
      return finishPromise;
    },
    abort() {
      stream.abort();
      free();
    },
  };
}
