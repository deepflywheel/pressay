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
  /** 仅供无法设置 header 的 runtime 使用；与 headers 承载同一凭据，二者不得同时发送。 */
  subprotocols?: readonly string[],
) => SpeechSocket;
