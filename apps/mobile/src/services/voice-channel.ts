import type { ClientEventFailureReason, SpeechFlowErrorReason } from '@pressay/contracts';
import { CLIENT_HEADER_VALUE } from './api-client';
import { ApiError, FileRequestError, NoResponseError } from './api-error';

export const SERVICE_FAILURE_MESSAGE = '语音服务暂时不可用，请重试';
const NETWORK_FAILURE_MESSAGE = 'mobile.voice.error.network_unavailable';
/** Server-side diagnostic message never appears on the screen; the display text is only retrieved from this table based on the reason and handed over to translate() for multilingualization. */
const CHANNEL_ERROR_COPY: Record<SpeechFlowErrorReason, string> = {
  unauthorized: '登录状态已失效，请重新登录',
  invalid_message: SERVICE_FAILURE_MESSAGE,
  upstream_unavailable: SERVICE_FAILURE_MESSAGE,
  no_speech_detected: '没有听到内容',
  internal_error: SERVICE_FAILURE_MESSAGE,
};
export class PressayChannelConnectionError extends Error {}

// RN provides a third native handshake parameter, while the standard DOM WebSocket specification only requires two parameters.
export function openBusinessSocket(url: string): WebSocket {
  const WebSocket = globalThis.WebSocket as unknown as new (
    url: string,
    protocols: null,
    options: { headers: Record<string, string> },
  ) => WebSocket;
  return new WebSocket(url, null, { headers: { 'X-DF-Client': CLIENT_HEADER_VALUE } });
}

export class NetworkUnavailableError extends PressayChannelConnectionError {
  readonly reason = 'network_unavailable' as const;
  constructor(readonly timedOut = false) {
    super(NETWORK_FAILURE_MESSAGE);
    this.name = 'NetworkUnavailableError';
  }
}

/**
 * "Cancel is the control flow signal, not an interface description."
 *
 * It was originally `new Error('已取消')`, the consumption point is determined by `message === '已取消'`; thus, this sentinel
 * The text is scanned by a copy scanner and included in the user-visible text directory for machine translation. It also needs to be delivered in three languages.
 * Once the wording of a translation version is changed, the discrimination becomes silent, and no tests will turn red. Use type discrimination.
 * The basis for judgment is completely independent of the copy.
 */
export class VoiceRunCancelledError extends Error {
  constructor() {
    super('voice-run-cancelled');
    this.name = 'VoiceRunCancelledError';
  }
}
export class AudioEncodingError extends Error {
  readonly reason = 'audio_encoding_failed' as const;
  constructor() {
    super(SERVICE_FAILURE_MESSAGE);
    this.name = 'AudioEncodingError';
  }
}

export class MicrophoneBusyError extends Error {
  readonly reason = 'microphone_busy' as const;
  constructor() {
    super('mobile.voice.error.microphone_busy');
    this.name = 'MicrophoneBusyError';
  }
}

export function speechFlowFailure(
  reason: Exclude<SpeechFlowErrorReason, 'no_speech_detected'>,
): Error {
  switch (reason) {
    case 'unauthorized':
      return new ApiError(CHANNEL_ERROR_COPY[reason], 401, 'unauthorized');
    case 'upstream_unavailable':
      return new ApiError(CHANNEL_ERROR_COPY[reason], 503, 'upstream_unavailable');
    case 'internal_error':
      return new ApiError(CHANNEL_ERROR_COPY[reason], 500, 'internal_error');
    case 'invalid_message':
      return new ApiError(CHANNEL_ERROR_COPY[reason], 400, 'invalid_request');
  }
}

export class VoiceCaptureError extends Error {
  constructor() {
    super(SERVICE_FAILURE_MESSAGE);
  }
}

export class VoiceTimeoutError extends Error {
  constructor() {
    super(SERVICE_FAILURE_MESSAGE);
  }
}

// React Native capture errors have their own local code space, independent of HTTP actions.
const captureReasons = new Map<string, 'timeout' | 'capture_failed'>([
  ['audio_drain_timeout', 'timeout'],
  ['audio_start_failed', 'capture_failed'],
  ['audio_not_capturing', 'capture_failed'],
  ['recording_failed', 'capture_failed'],
]);

export function nativeCaptureFailureReason(error: unknown) {
  if (error instanceof VoiceTimeoutError) return 'timeout';
  if (error instanceof VoiceCaptureError) return 'capture_failed';
  if (error instanceof ApiError || !error || typeof error !== 'object' || !('code' in error))
    return;
  return typeof error.code === 'string' ? captureReasons.get(error.code) : undefined;
}

/** Classify structured failures only. Never serialize exception text or infer a stage from the run mode. */
export function keyboardFailureReason(
  error: unknown,
  rewriting: boolean,
): ClientEventFailureReason {
  if (error instanceof AudioEncodingError) return 'audio_encoding_failed';
  if (error instanceof MicrophoneBusyError) return 'microphone_unavailable';
  const capture = nativeCaptureFailureReason(error);
  if (capture) return capture;
  if (error instanceof NetworkUnavailableError || error instanceof NoResponseError)
    return error.timedOut ? 'timeout' : 'network_unavailable';
  if (error instanceof FileRequestError)
    return error.result === 'timeout' ? 'timeout' : 'service_unavailable';
  if (error instanceof ApiError) {
    if (error.action === 'reauth') return 'authentication_failed';
    if (error.action === 'wait_quota') return 'quota_exhausted';
    if (error.status === 408 || error.status === 504) return 'timeout';
    if (error.action === 'retry_later' || error.status >= 500) return 'service_unavailable';
    if (error.action === 'fix_input' || rewriting) return 'command_failed';
  }
  if (rewriting) return 'command_failed';
  if (error instanceof PressayChannelConnectionError) return 'service_unavailable';
  return 'unknown';
}

export function normalizeServiceFailure(error: unknown): Error {
  if (
    error instanceof ApiError ||
    error instanceof VoiceTimeoutError ||
    error instanceof VoiceCaptureError ||
    error instanceof AudioEncodingError ||
    error instanceof NetworkUnavailableError ||
    error instanceof MicrophoneBusyError
  ) {
    return error;
  }
  if (
    error instanceof NoResponseError ||
    error instanceof TypeError ||
    (error instanceof Error &&
      (error.name === 'AbortError' ||
        /network request failed|network is unreachable|unable to resolve host|timed? out|网络请求超时/iu.test(
          error.message,
        )))
  ) {
    return new NetworkUnavailableError(error instanceof NoResponseError && error.timedOut);
  }
  return error instanceof Error && error.message === SERVICE_FAILURE_MESSAGE
    ? error
    : new Error(SERVICE_FAILURE_MESSAGE);
}
