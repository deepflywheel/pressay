import {
  connectSpeechStreamWithGrantUsingSocket,
  type ConnectSpeechClientGrantOptions,
} from './client.js';
import type { SpeechStream } from './contract.js';
import { createNodeSocket } from './transport/node-socket.js';

/** Node/Electron Main runtime：与浏览器入口共享完整 grant、协议和终态语义。 */
export function connectSpeechStreamWithGrantOnNode(
  options: ConnectSpeechClientGrantOptions,
): SpeechStream {
  return connectSpeechStreamWithGrantUsingSocket(options, createNodeSocket);
}
