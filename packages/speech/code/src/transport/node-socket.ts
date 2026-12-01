import WebSocket from 'ws';

import type { SpeechSocket, SpeechSocketFactory } from './socket.js';

export const createNodeSocket: SpeechSocketFactory = (url, headers) => {
  const socket = new WebSocket(url, headers ? { headers } : {});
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
      socket.terminate();
    },
    onOpen(handler) {
      socket.on('open', handler);
    },
    onMessage(handler) {
      socket.on('message', (data, binary) => {
        if (!binary) handler(data.toString());
        else if (Array.isArray(data)) handler(Buffer.concat(data));
        else
          handler(
            new Uint8Array(
              data instanceof ArrayBuffer ? data : data.buffer,
              data instanceof ArrayBuffer ? 0 : data.byteOffset,
              data.byteLength,
            ),
          );
      });
    },
    onError(handler) {
      socket.on('error', handler);
    },
    onClose(handler) {
      socket.on('close', handler);
    },
  } satisfies SpeechSocket;
};
