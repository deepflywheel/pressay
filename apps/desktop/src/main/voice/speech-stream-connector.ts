import { appendFileSync } from 'node:fs';
import path from 'node:path';

import {
  connectSpeechStreamWithGrantOnNode,
  type ConnectSpeechClientGrantOptions,
  type SpeechStream,
  type SpeechStreamSummary,
} from '@deepflywheel/speech/client-node';
import { RUNTIME_PROFILE_DEFINITION } from '@runtime-profile-definition';

export const E2E_SPEECH_JOURNAL_ENV = 'PRESSAY_FAKE_SPEECH_JOURNAL';
export const E2E_SPEECH_TRANSCRIPTS_ENV = 'PRESSAY_FAKE_SPEECH_TRANSCRIPTS';

export type SpeechStreamConnector = (options: ConnectSpeechClientGrantOptions) => SpeechStream;

/**
 * E2E only replaces the vendor transfer boundary; grant staging, SpeechStreamHost, IPC, owner lifecycle,
 * Both audio frames and finish are still undergoing formal implementation. Production/development builds will not be degraded even if the same-named environment variables are injected.
 */
export function resolveSpeechStreamConnector(
  environment: NodeJS.ProcessEnv = process.env,
  profileKind = RUNTIME_PROFILE_DEFINITION.kind,
): SpeechStreamConnector {
  const journalPath = environment[E2E_SPEECH_JOURNAL_ENV];
  if (profileKind !== 'e2e' || !journalPath) return connectSpeechStreamWithGrantOnNode;
  if (!path.isAbsolute(journalPath)) {
    throw new Error(`${E2E_SPEECH_JOURNAL_ENV} 必须是绝对路径`);
  }
  const encoded = environment[E2E_SPEECH_TRANSCRIPTS_ENV];
  const transcripts: unknown = encoded === undefined ? undefined : JSON.parse(encoded);
  if (
    transcripts !== undefined &&
    (!Array.isArray(transcripts) || !transcripts.every((text) => typeof text === 'string'))
  ) {
    throw new Error(`${E2E_SPEECH_TRANSCRIPTS_ENV} 必须是转录字符串数组`);
  }
  let nextTranscript = 0;
  return (options) => {
    const transcript = (transcripts as string[] | undefined)?.[nextTranscript++];
    if (transcripts !== undefined && transcript === undefined)
      throw new Error('E2E 语音连接超出转录夹具');
    return createJournaledSpeechStream(journalPath, options, transcript);
  };
}

function createJournaledSpeechStream(
  journalPath: string,
  options: ConnectSpeechClientGrantOptions,
  transcript?: string,
): SpeechStream {
  let audioBytes = 0;
  let previousAudioMs = 0;
  let ended = false;
  let recognitionEmitted = false;
  let finishPromise: Promise<'finalized'> | null = null;
  const record = (entry: Record<string, unknown>): void => {
    appendFileSync(journalPath, `${JSON.stringify(entry)}\n`, 'utf8');
  };
  const end = (summary: SpeechStreamSummary): void => {
    if (ended) return;
    ended = true;
    record({ kind: 'end', reason: summary.reason, audioBytes: summary.audioBytes });
    options.handlers.onEnd?.(summary);
  };

  record({
    kind: 'open',
    provider: 'provider' in options.grant ? options.grant.provider : options.provider,
    sampleRateHz: options.sampleRateHz,
  });

  return {
    supportsAudioProgress: true,
    ready: Promise.resolve(),
    sendAudio(frame, submittedAudioMs = 0) {
      if (ended) return false;
      audioBytes += frame.byteLength;
      const encoded = Buffer.from(frame);
      record({
        kind: 'audio',
        bytes: frame.byteLength,
        inputDurationMs: submittedAudioMs - previousAudioMs,
        oggPage: encoded.subarray(0, 4).toString('ascii') === 'OggS',
        opusHead: encoded.includes(Buffer.from('OpusHead')),
      });
      previousAudioMs = submittedAudioMs;
      options.handlers.onAudioProgress?.({ processedAudioMs: submittedAudioMs });
      // The product is coded, and the length no longer indicates duration; delivery of the fixture text is after a 200ms silence.
      if (!recognitionEmitted && frame.byteLength > 0 && submittedAudioMs > 200) {
        recognitionEmitted = true;
        options.handlers.onPartial?.({ text: transcript ?? 'e2e provider partial' });
        options.handlers.onFinal?.({ text: transcript ?? 'e2e provider final', language: 'zh' });
        record({ kind: 'recognition', partial: true, final: true });
      }
      return true;
    },
    finish() {
      finishPromise ??= Promise.resolve().then(() => {
        end({
          reason: 'finalized',
          durationMs: 0,
          audioBytes,
          finalCount: recognitionEmitted ? 1 : 0,
        });
        return 'finalized' as const;
      });
      return finishPromise;
    },
    abort() {
      end({ reason: 'aborted', durationMs: 0, audioBytes, finalCount: 0 });
    },
  };
}
