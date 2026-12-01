export const SOCKET_OPEN = 1;

export interface SpeechSocket {
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(): void;
  terminate(): void;
  onOpen(handler: () => void): void;
  onMessage(handler: (data: string | Uint8Array) => void): void;
  onError(handler: () => void): void;
  onClose(handler: (code?: number) => void): void;
}

export type SpeechSocketFactory = (
  url: string,
  headers?: Readonly<Record<string, string>>,
  /** For runtime that cannot set headers; shares the same credentials with headers, and neither should be sent simultaneously. */
  subprotocols?: readonly string[],
) => SpeechSocket;
