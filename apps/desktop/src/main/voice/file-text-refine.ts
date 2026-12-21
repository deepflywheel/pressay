import {
  SPEECH_FLOW_CONNECT_TIMEOUT_MS,
  SPEECH_FLOW_REFINE_TIMEOUT_MS,
  SPEECH_FLOW_SERVER_MESSAGE_SCHEMA,
  type SpeechRunConfig,
} from '@pressay/contracts';

import { apiClient, CLIENT_HEADER_VALUE } from '../api/api-client.js';
import { authStore } from '../account/auth-store.js';

/**
 * Independent step in the text channel of the file:
 * Use the successfully completed file task to retrieve the text organization channel, organize the entire recognized text once, and obtain the final draft.
 *
 * It shares the same channel and contract with automatic file recovery within run: `POST /v1/speech/runs` with `fileTaskId` + `fileTranscript`
 * Receive only text messages (`apiClient.createFileVoiceRun`), then proceed to `start` → `ready` → `stop` → `refined` on the same WebSocket.
 * When the entire document is handed over to the server, no transcription events are generated on the channel, and there are no intermediate snapshots.
 * The audio carried by the AudioChannel in the rendering layer is bound to the ongoing narration; the active retry on the historical page does not affect the ongoing run.
 * So, in the main process, it follows the same protocol, without going through the audio capture window, and does not automatically deliver results.
 *
 * Identifying text and finalizing the content is the user's responsibility: No logs are written for this module.
 */

export type FileRefineFailure = 'quota_exhausted' | 'failed';
export type FileRefineResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly wordCount: number;
      readonly detectedLanguage: string | null;
    }
  | { readonly ok: false; readonly reason: FileRefineFailure };

/** The smallest socket literal used in the channel: tests the injection of fake implementations, and at runtime, uses the WebSocket provided by the main process. */
export interface RefineSocket {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface FileRefineRequest {
  readonly token: string;
  /** Idempotent identity; attempting to reuse the same ticket for the same file operation. */
  readonly requestId: string;
  readonly taskId: string;
  readonly transcript: string;
  readonly config: SpeechRunConfig;
  readonly signal: AbortSignal;
  readonly openSocket?: (url: string) => RefineSocket;
}

const FAILED: FileRefineResult = { ok: false, reason: 'failed' };

export async function refineFileTranscript(request: FileRefineRequest): Promise<FileRefineResult> {
  const { signal } = request;
  if (signal.aborted) return FAILED;
  const { token, requestId, taskId, transcript } = request;
  const issued = await apiClient.createFileVoiceRun(token, requestId, taskId, transcript);
  if (signal.aborted) return FAILED;
  if (!issued.ok) {
    if (issued.action === 'reauth') authStore.invalidateSession(token);
    // Wait quota for the limit has been exhausted, returned as it was; failure to claim the remaining tickets is the same for all users.
    return { ok: false, reason: issued.action === 'wait_quota' ? 'quota_exhausted' : 'failed' };
  }
  // The file ticket does not contain ASR credentials; if it does, it is not a text editing channel and cannot be exchanged.
  if (issued.data.providerGrant !== null) return FAILED;
  const url = apiClient.voiceWebSocketUrl(issued.data.channelPath, issued.data.ticket);
  // The Electron main process uses Node's WebSocket, and the second parameter supports handshake request headers.
  const NodeSocket = WebSocket as unknown as new (
    url: string,
    options: { headers: Record<string, string> },
  ) => RefineSocket;
  const open =
    request.openSocket ??
    ((target: string) =>
      new NodeSocket(target, { headers: { 'X-DF-Client': CLIENT_HEADER_VALUE } }));

  return new Promise<FileRefineResult>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    let socket: RefineSocket | null = null;
    const finish = (result: FileRefineResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (socket) {
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
        try {
          socket.close();
        } catch {
          /* Failed to close without changing the established result. */
        }
      }
      resolve(result);
    };
    const onAbort = (): void => finish(FAILED);
    const arm = (ms: number): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => finish(FAILED), ms);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    arm(SPEECH_FLOW_CONNECT_TIMEOUT_MS);
    try {
      socket = open(url);
    } catch {
      finish(FAILED);
      return;
    }
    const channel = socket;
    channel.onopen = () => {
      try {
        channel.send(JSON.stringify({ type: 'start', config: request.config }));
      } catch {
        finish(FAILED);
      }
    };
    channel.onmessage = (event) => {
      let message;
      try {
        message = SPEECH_FLOW_SERVER_MESSAGE_SCHEMA.safeParse(JSON.parse(String(event.data)));
      } catch {
        finish(FAILED);
        return;
      }
      if (!message.success) {
        finish(FAILED);
        return;
      }
      switch (message.data.type) {
        case 'ready':
          // The entire text has been collected with the ticket: The request ends when it is ready, and the time limit for organization starts from this moment.
          try {
            channel.send(JSON.stringify({ type: 'stop' }));
          } catch {
            finish(FAILED);
            return;
          }
          arm(SPEECH_FLOW_REFINE_TIMEOUT_MS);
          return;
        case 'refined':
          // `raw_recovery` is the original preservation after a hard failure of the model; it is not a completed version. It is treated as unorganized and the preservation method is determined by the caller.
          if (message.data.quality !== 'formatted') {
            finish(FAILED);
            return;
          }
          finish({
            ok: true,
            text: message.data.refinedText,
            wordCount: message.data.wordCount,
            detectedLanguage: message.data.detectedLanguage,
          });
          return;
        case 'error':
          // The quota has been adjudicated when claiming tickets; errors on the channel (session failure, upstream unavailable, internal errors) have all failed to be resolved in this step.
          finish(FAILED);
          return;
        default:
          // File text channel does not publish intermediate snapshots; receipt does not affect the final state.
          return;
      }
    };
    channel.onerror = () => finish(FAILED);
    channel.onclose = () => finish(FAILED);
  });
}
