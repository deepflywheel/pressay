import {
  SPEECH_FLOW_REFINE_TIMEOUT_MS,
  SPEECH_FLOW_SERVER_MESSAGE_SCHEMA,
  SPEECH_FLOW_TICKET_TIMEOUT_MS,
  type SpeechFlowServerMessage,
  type SpeechRunConfig,
} from '@pressay/contracts';
import { createFileVoiceRun, toWebSocketUrl } from './api-client';
import {
  NetworkUnavailableError,
  SERVICE_FAILURE_MESSAGE,
  VoiceRunCancelledError,
  normalizeServiceFailure,
  openBusinessSocket,
  speechFlowFailure,
} from './voice-channel';

/** Final version of the document text organization (`refined`). */
export interface FileTranscriptRefinement {
  refinedText: string;
  wordCount: number;
  detectedLanguage: string | null;
}

/**
 * Send a complete completed document for text recognition and organize it once, retrieve the final draft.
 * The same channel is used as for automatic file recovery in run: `POST /v1/speech/runs` with `fileTaskId` + `fileTranscript` only receives text organization channel.
 * (No grant, no real-time ASR requested), after connection, send `start`, send `stop` once ready, etc. `refined`. This is its independent state after detaching from `VoiceRun`.
 * For historical page users to actively "retry" or "retranscribe": no audio recording, no snapshot generation, no delivery to the host.
 *
 * File tasks must have been successfully completed (Complete first, then claim the ticket, in the same order as in the run). Any failure at any step will result in an error, and the decision to retain the original text or the original document is up to the caller.
 * Ticket creation failed, retaining structured `ApiError` (errors with clear actions such as quota, session, etc. are mapped as usual); channel failure, timeout, and hard model failure
 * `raw_recovery` (The final version is the original text, without any organization) According to service failures; `signal` suspension or `current()` false (account replacement) will be resolved immediately.
 */
export async function refineFileTranscript(input: {
  token: string;
  /** Idempotent Key: The request for organizing the same file task is reused, and if it times out, it is retried without creating a duplicate run. */
  requestId: string;
  fileTaskId: string;
  fileTranscript: string;
  config: SpeechRunConfig;
  current(): boolean;
  signal?: AbortSignal;
}): Promise<FileTranscriptRefinement> {
  const stale = () => !input.current() || input.signal?.aborted === true;
  if (stale()) throw new VoiceRunCancelledError();
  let ticket: Awaited<ReturnType<typeof createFileVoiceRun>>;
  try {
    const { token, requestId, fileTaskId, fileTranscript } = input;
    ticket = await createFileVoiceRun(token, requestId, fileTaskId, fileTranscript);
  } catch (error) {
    throw normalizeServiceFailure(error);
  }
  if (stale()) throw new VoiceRunCancelledError();
  return new Promise<FileTranscriptRefinement>((resolve, reject) => {
    const socket = openBusinessSocket(toWebSocketUrl(ticket.channelPath, ticket.ticket));
    let settled = false;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
      try {
        socket.close();
      } catch {
        /* Closed */
      }
      settle();
    };
    const fail = (error: Error) => finish(() => reject(error));
    const onAbort = () => {
      // Try to inform the server to cancel; the channel will be closed immediately.
      try {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'cancel' }));
      } catch {
        /* Channel disconnected */
      }
      fail(new VoiceRunCancelledError());
    };
    // Connection, readiness, and organization share a watchdog: the upper limit of text organization plus a margin for ticket collection.
    const timer = setTimeout(
      () => fail(new Error(SERVICE_FAILURE_MESSAGE)),
      SPEECH_FLOW_TICKET_TIMEOUT_MS + SPEECH_FLOW_REFINE_TIMEOUT_MS,
    );
    input.signal?.addEventListener('abort', onAbort);
    socket.onopen = () => {
      if (settled) return;
      // The "run" identity has been incorporated into the path; "start" only declares the configuration. The server-side injects a frozen complete original, and no additional transcription is allowed on the client side.
      socket.send(JSON.stringify({ type: 'start', config: input.config }));
    };
    socket.onmessage = (event) => {
      if (settled) return;
      if (stale()) {
        onAbort();
        return;
      }
      let message: SpeechFlowServerMessage;
      try {
        const parsed = SPEECH_FLOW_SERVER_MESSAGE_SCHEMA.safeParse(JSON.parse(String(event.data)));
        if (!parsed.success) throw new Error('protocol_mismatch');
        message = parsed.data;
      } catch {
        fail(new Error(SERVICE_FAILURE_MESSAGE));
        return;
      }
      if (message.type === 'ready') {
        socket.send(JSON.stringify({ type: 'stop' }));
      } else if (message.type === 'error') {
        // The file text cannot be "unheard of": an empty conclusion is given during the identification phase, and this is considered a service failure.
        fail(
          message.reason === 'no_speech_detected'
            ? new Error(SERVICE_FAILURE_MESSAGE)
            : speechFlowFailure(message.reason),
        );
      } else if (message.type === 'refined') {
        const { refinedText, wordCount, detectedLanguage, quality } = message;
        if (quality === 'raw_recovery' || !refinedText.trim())
          fail(new Error(SERVICE_FAILURE_MESSAGE));
        else finish(() => resolve({ refinedText, wordCount, detectedLanguage }));
      }
    };
    socket.onerror = () => fail(new NetworkUnavailableError());
    socket.onclose = () => fail(new NetworkUnavailableError());
  });
}
