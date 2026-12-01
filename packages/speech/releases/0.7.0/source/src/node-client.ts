import {
  connectSpeechStreamWithGrantUsingSocket,
  type ConnectSpeechClientGrantOptions,
} from './client.js';
import type { SpeechStream } from './contract.js';
import { createNodeSocket } from './transport/node-socket.js';

/** The Node and Electron main runtimes share grant, protocol, and terminal-state semantics with the browser entry point. */
export function connectSpeechStreamWithGrantOnNode(
  options: ConnectSpeechClientGrantOptions,
): SpeechStream {
  return connectSpeechStreamWithGrantUsingSocket(options, createNodeSocket);
}
