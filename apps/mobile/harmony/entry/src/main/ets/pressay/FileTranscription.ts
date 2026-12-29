/**
 * File transcription of a local recording (Android `PressayFileUpload.transcribe`), shared by the main app's
 * recordings module and the input method: multipart POST of `recording.ogg` straight to the provider with the
 * one-time grant from POST /v1/speech/files/grant. Rejects with an Error whose code (and message) is
 * file_rejected for the provider's clear refusals, file_timeout for transport timeouts and file_unknown otherwise.
 */
import fs from '@ohos.file.fs';
import { rcp } from '@kit.RemoteCommunicationKit';

const REJECTED_STATUSES = [400, 401, 403, 413, 415, 422, 429];
export const FILE_REQUEST_TIMEOUT_MS = 120_000;

export function fileFailure(code: string): Error {
  const error = new Error(code);
  (error as Error & { code: string }).code = code;
  return error;
}

/**
 * `register` receives the HTTP session so the caller can cancel the upload; `stillCurrent` is checked before
 * sending and after the response (the account must not have changed).
 */
export async function transcribeRecordingFile(
  source: string | ArrayBuffer,
  grant: Record<string, unknown>,
  terms: unknown[],
  hints: unknown[],
  stillCurrent: () => boolean,
  register?: (session: rcp.Session | null) => void,
  manual = false,
  report?: (status?: number, category?: string) => void,
): Promise<string> {
  if (grant.provider !== 'elevenlabs' || grant.model !== 'scribe_v2' || grant.region !== 'us')
    throw fileFailure('file_unknown');
  const secret = typeof grant.credentialSecret === 'string' ? grant.credentialSecret : '';
  if (!secret || (typeof source === 'string' && !fs.accessSync(source)))
    throw fileFailure('file_unknown');
  const audio = typeof source === 'string' ? readFileBytes(source) : source;
  const keyterms = [
    ...new Set(
      terms
        .map((term) => (typeof term === 'string' ? term.trim() : ''))
        .filter((term) => term && term.length < 50 && !/[<>{}[\]\\]/.test(term)),
    ),
  ].slice(0, 100);
  const languages = [
    ...new Set(
      hints
        .filter((hint) => typeof hint === 'string')
        .map((hint) => (hint as string).toLowerCase().split('-')[0]),
    ),
  ];
  const fields: rcp.MultipartFormFields = {
    model_id: 'scribe_v2',
    file: {
      contentType: 'audio/ogg',
      remoteFileName: 'recording.ogg',
      contentOrPath: { content: audio },
    },
    webhook: 'false',
    diarize: 'false',
    tag_audio_events: 'false',
    timestamps_granularity: 'none',
  };
  if (languages.length === 1 && /^[a-z]{2,3}$/.test(languages[0]))
    fields.language_code = languages[0];
  if (keyterms.length > 0) fields.keyterms = keyterms;
  if (!stillCurrent()) throw fileFailure('recording_unavailable');
  const session = rcp.createSession({
    requestConfiguration: {
      transfer: {
        timeout: { connectMs: 15_000, transferMs: manual ? 0 : FILE_REQUEST_TIMEOUT_MS },
        autoRedirect: false,
      },
    },
  });
  register?.(session);
  try {
    const response = await session.post(
      `https://api.elevenlabs.io/v1/speech-to-text?token=${encodeURIComponent(secret)}`,
      new rcp.MultipartForm(fields),
    );
    if (!stillCurrent()) throw fileFailure('recording_unavailable');
    const status = response.statusCode;
    report?.(
      status,
      status === 429
        ? 'rate_limited'
        : status === 401 || status === 403
          ? 'authentication'
          : status >= 500
            ? 'provider_unavailable'
            : [413, 415, 422].includes(status)
              ? 'invalid_audio'
              : status >= 400
                ? 'rejected'
                : undefined,
    );
    if (response.statusCode < 200 || response.statusCode >= 300)
      throw fileFailure(
        REJECTED_STATUSES.includes(response.statusCode) ? 'file_rejected' : 'file_unknown',
      );
    let body: { text?: unknown } | null = null;
    try {
      body = response.toJSON() as { text?: unknown } | null;
    } catch {
      /* Invalid JSON. */
    }
    if (!body || typeof body.text !== 'string') {
      report?.(status, 'invalid_response');
      throw fileFailure('file_unknown');
    }
    return body.text;
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === 2300028) {
      report?.(undefined, 'timeout');
      throw fileFailure('file_timeout');
    }
    if (typeof code === 'number')
      report?.(
        undefined,
        code === 2300006
          ? 'dns'
          : code === 2300007
            ? 'connect'
            : code === 2300035 || code === 2300060
              ? 'tls'
              : 'unknown',
      );
    if (code === 'file_rejected' || code === 'file_unknown' || code === 'recording_unavailable')
      throw error;
    throw fileFailure('file_unknown');
  } finally {
    register?.(null);
    session.close();
  }
}

export function readFileBytes(path: string): ArrayBuffer {
  const size = fs.statSync(path).size;
  const out = new Uint8Array(size);
  const chunk = new ArrayBuffer(64 * 1024);
  const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
  try {
    let offset = 0;
    while (offset < size) {
      // `offset` is the position in the file; each chunk lands at the same place in `out`.
      const read = fs.readSync(file.fd, chunk, {
        offset,
        length: Math.min(chunk.byteLength, size - offset),
      });
      if (read <= 0) break;
      out.set(new Uint8Array(chunk, 0, read), offset);
      offset += read;
    }
  } finally {
    fs.closeSync(file);
  }
  return out.buffer;
}
