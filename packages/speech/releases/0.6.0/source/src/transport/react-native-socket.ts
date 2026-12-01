import { SpeechError } from '../contract.js';
import type { SpeechSocketFactory } from './socket.js';

interface ReactNativeWebSocketConstructor {
  new (
    url: string,
    protocols?: string | string[] | null,
    options?: { readonly headers?: Readonly<Record<string, string>> },
  ): WebSocket;
}

/** 当前 JS runtime 是否为 React Native（Hermes / RN WebSocket 实现）。 */
export function isReactNativeRuntime(): boolean {
  return (globalThis as { navigator?: { product?: string } }).navigator?.product === 'ReactNative';
}

/**
 * React Native 的 WebSocket 实现支持连接期自定义 header（浏览器不支持）；
 * 需要 Authorization header 的供应商（如百炼）因此可以在 RN 直连。
 */
export const createReactNativeSocket: SpeechSocketFactory = (url, headers) => {
  const WebSocketConstructor = globalThis.WebSocket as unknown as
    | ReactNativeWebSocketConstructor
    | undefined;
  if (!WebSocketConstructor) {
    throw new SpeechError('invalid_config', '当前客户端 runtime 不支持 WebSocket', false);
  }
  const socket = headers && Object.keys(headers).length > 0
    ? new WebSocketConstructor(url, null, { headers })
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
        const data = (event as MessageEvent).data;
        if (typeof data === 'string') handler(data);
        else if (data instanceof ArrayBuffer) handler(new Uint8Array(data));
      });
    },
    onError(handler) {
      socket.addEventListener('error', handler);
    },
    onClose(handler) {
      socket.addEventListener('close', (event) => handler((event as CloseEvent | undefined)?.code));
    },
  };
};
