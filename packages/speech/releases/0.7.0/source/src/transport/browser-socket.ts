import { SpeechError } from '../contract.js';
import type { SpeechSocket, SpeechSocketFactory } from './socket.js';

/**
 * Adaptation of WebSocket without a header between Browser and Electron renderer.
 * The handshake credentials can only follow the list of sub-protocols declared by the provider; the provider only provides a header path with a fail-fast mechanism.
 */
export const createBrowserSocket: SpeechSocketFactory = (url, headers, subprotocols) => {
  const protocols = subprotocols && subprotocols.length > 0 ? [...subprotocols] : undefined;
  if (!protocols && headers && Object.keys(headers).length > 0) {
    throw new SpeechError('invalid_config', '客户端直连不支持自定义 WebSocket header', false);
  }
  const WebSocketConstructor = globalThis.WebSocket;
  if (!WebSocketConstructor) {
    throw new SpeechError('invalid_config', '当前客户端 runtime 不支持 WebSocket', false);
  }
  const socket = protocols
    ? new WebSocketConstructor(url, protocols)
    : new WebSocketConstructor(url);
  socket.binaryType = 'arraybuffer';
  return {
    get readyState() {
      return socket.readyState;
    },
    send(data) {
      socket.send(data);
    },
    close() {
      socket.close();
    },
    terminate() {
      socket.close();
    },
    onOpen(handler) {
      socket.addEventListener('open', handler);
    },
    onMessage(handler) {
      socket.addEventListener('message', (event) => {
        if (typeof event.data === 'string') handler(event.data);
        else if (event.data instanceof ArrayBuffer) handler(new Uint8Array(event.data));
      });
    },
    onError(handler) {
      socket.addEventListener('error', handler);
    },
    onClose(handler) {
      socket.addEventListener('close', (event) => handler((event as CloseEvent | undefined)?.code));
    },
  } satisfies SpeechSocket;
};
