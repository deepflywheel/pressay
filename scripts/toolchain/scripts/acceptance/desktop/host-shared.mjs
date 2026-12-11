/**
 * Parts of the desktop host drivers that do not depend on the operating system: the renderer
 * bridge over the Chromium debugging port, the diagnostic log reader, and WAV helpers.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Renderer access over the debugging port of a candidate started with it. */
export function createBridge(debugPort) {
  /** Debuggable renderers; empty while the candidate is still starting. */
  const pages = async () => {
    try {
      return await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    } catch {
      return [];
    }
  };

  /** Evaluates an expression in a renderer that has the desktop bridge and returns its JSON value. */
  async function bridge(expression, page = 'hub.html') {
    const list = await pages();
    const target = list.find((item) => item.url.includes(page)) ?? list[0];
    if (!target)
      throw new Error('no debuggable renderer; is the candidate running with the debug port?');
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    try {
      const reply = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('renderer evaluation timed out')), 20_000);
        socket.addEventListener('message', (event) => {
          const message = JSON.parse(event.data);
          if (message.id !== 1) return;
          clearTimeout(timer);
          resolve(message);
        });
        socket.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: {
              expression: `(async () => JSON.stringify(await (${expression})))()`,
              awaitPromise: true,
              returnByValue: true,
            },
          }),
        );
      });
      if (reply.result?.exceptionDetails) {
        throw new Error(
          reply.result.exceptionDetails.exception?.description ?? 'renderer evaluation failed',
        );
      }
      const value = reply.result?.result?.value;
      return value === undefined ? undefined : JSON.parse(value);
    } finally {
      socket.close();
    }
  }

  return { pages, bridge };
}

/** Reader for the desktop diagnostic log; `mark()` then `since(mark)` brackets one action. */
export function createLog(devlog) {
  return {
    mark: () => (existsSync(devlog) ? readFileSync(devlog, 'utf8').split('\n').length - 1 : 0),
    since(mark) {
      if (!existsSync(devlog)) return [];
      return readFileSync(devlog, 'utf8')
        .split('\n')
        .slice(mark)
        .filter(Boolean)
        .flatMap((line) => {
          try {
            const entry = JSON.parse(line);
            const attributes = { ...entry.attributes };
            delete attributes['pressay.app'];
            return [{ time: entry.time, name: entry['event.name'] ?? '', attributes }];
          } catch {
            return [];
          }
        });
    },
  };
}

/** Writes `seconds` of 48 kHz mono 16-bit silence. */
export function writeSilence(file, seconds) {
  const samples = Math.round(seconds * 48_000);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples * 2, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(48_000, 24);
  header.writeUInt32LE(96_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples * 2, 40);
  writeFileSync(file, Buffer.concat([header, Buffer.alloc(samples * 2)]));
}

/** Duration of a PCM WAV file, from its byte rate and data chunk. */
export function wavSeconds(file) {
  const bytes = readFileSync(file);
  const byteRate = bytes.readUInt32LE(28);
  const data = bytes.indexOf('data', 12, 'latin1');
  const length =
    data < 0 ? bytes.length - 44 : Math.min(bytes.readUInt32LE(data + 4), bytes.length - data - 8);
  return length / byteRate;
}
