import { SpeechFileError } from './error.js';
import {
  ELEVENLABS_FILE_ENDPOINT,
  ELEVENLABS_FILE_TIMEOUT_MS,
  type SpeechFileGrant,
  type DirectSpeechFileResult,
} from './direct-contract.js';
import type { SpeechRecognitionContext } from '../contract.js';

/** Only accept Ogg/Opus files that have been verified at a public entry point; do not persist the token or vendor text. */
export async function transcribeElevenLabsFile(options: {
  grant: Extract<SpeechFileGrant, { provider: 'elevenlabs' }>;
  audio: Uint8Array;
  languageHints?: readonly string[];
  context?: SpeechRecognitionContext;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
}): Promise<DirectSpeechFileResult> {
  const form = new FormData();
  form.set('model_id', options.grant.model);
  form.set(
    'file',
    new Blob([new Uint8Array(options.audio)], { type: 'audio/ogg' }),
    'recording.ogg',
  );
  form.set('webhook', 'false');
  form.set('diarize', 'false');
  form.set('tag_audio_events', 'false');
  form.set('timestamps_granularity', 'none');
  const hints = [
    ...new Set((options.languageHints ?? []).map((value) => value.toLowerCase().split('-')[0]!)),
  ];
  if (hints.length === 1 && /^[a-z]{2,3}$/.test(hints[0]!)) form.set('language_code', hints[0]!);
  const terms = [
    ...new Set(
      (options.context?.terms ?? [])
        .map((value) => value.trim())
        .filter(
          (value) =>
            value &&
            [...value].length < 50 &&
            value.split(/\s+/u).length <= 5 &&
            !/[<>{}\[\]\\]/u.test(value),
        ),
    ),
  ].slice(0, 100);
  for (const term of terms) form.append('keyterms', term);
  const url = new URL(ELEVENLABS_FILE_ENDPOINT);
  url.searchParams.set('token', options.grant.credentialSecret);
  options.signal?.throwIfAborted();
  const signal = AbortSignal.any([
    AbortSignal.timeout(ELEVENLABS_FILE_TIMEOUT_MS),
    ...(options.signal ? [options.signal] : []),
  ]);
  let response: Response;
  try {
    response = await (options.fetch ?? globalThis.fetch)(url.href, {
      method: 'POST',
      redirect: 'error',
      signal,
      body: form,
    });
  } catch {
    throw new SpeechFileError('create_unknown', '文件识别结果未知', false, 'unknown');
  }
  if (!response.ok) {
    const rejected = [400, 401, 403, 413, 415, 422, 429].includes(response.status);
    throw new SpeechFileError(
      rejected ? 'unavailable' : 'create_unknown',
      '文件识别未完成',
      false,
      rejected ? 'rejected' : 'unknown',
    );
  }
  let payload: { text?: unknown; transcription_id?: unknown } | null;
  try {
    payload = await response.json();
  } catch {
    throw new SpeechFileError('create_unknown', '文件识别响应无法确认', false, 'unknown');
  }
  if (typeof payload?.text !== 'string')
    throw new SpeechFileError('create_unknown', '文件识别响应无法确认', false, 'unknown');
  const requestId =
    response.headers.get('request-id') ||
    response.headers.get('x-request-id') ||
    (typeof payload.transcription_id === 'string' ? payload.transcription_id : undefined);
  return {
    provider: 'elevenlabs',
    ...(requestId ? { requestId } : {}),
    text: payload.text,
    usage: {},
  };
}
