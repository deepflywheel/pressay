/**
 * Local TCP fault proxy for the acceptance runners. The candidate is pointed at the proxy instead
 * of the development backend, so a case can take away only Pressay's path to the backend while the
 * rest of the machine stays online.
 *
 * Modes:
 *   pass      forward everything (the default)
 *   refuse    stop listening and reset open connections: the backend looks unreachable at once
 *   stall     keep listening and keep connections open, forward nothing in either direction: the
 *             system still looks online, requests hang until the client's own timeouts
 *   throttle  forward at most `bytesPerSecond` in each direction, plus `latencyMs` per chunk
 *   unauthorized  answer every NEW connection with a bare HTTP 401 instead of forwarding it (the
 *             answer a layer in front of the server gives; the server-side session stays valid).
 *             Connections that are already open keep forwarding; call `drop()` to reset them.
 *
 * Changing mode applies to connections that are already open, long-lived ones included.
 */
import net from 'node:net';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function createFaultProxy({ listenPort, targetPort, targetHost = '127.0.0.1' }) {
  let mode = 'pass';
  let limits = { bytesPerSecond: Infinity, latencyMs: 0 };
  const pairs = new Set();
  const history = [];
  let server = null;
  // Opt-in capture of client WebSocket text messages (see `capture`): the pattern and what matched.
  let capturePattern = null;
  const captured = [];

  /** Forwards queued chunks of one direction according to the current mode. */
  function pump(pair, direction) {
    const lane = pair[direction];
    if (lane.busy) return;
    lane.busy = true;
    void (async () => {
      while (lane.queue.length > 0 && !pair.closed) {
        if (mode === 'stall') break;
        const chunk = lane.queue[0];
        if (mode === 'throttle') {
          if (limits.latencyMs > 0) await sleep(limits.latencyMs);
          const budget = Math.max(1, Math.floor(limits.bytesPerSecond / 10));
          const part = chunk.subarray(0, budget);
          if (part.length < chunk.length) lane.queue[0] = chunk.subarray(part.length);
          else lane.queue.shift();
          lane.to.write(part);
          if (Number.isFinite(limits.bytesPerSecond)) await sleep(100);
        } else {
          lane.queue.shift();
          lane.to.write(chunk);
        }
      }
      lane.busy = false;
    })();
  }

  /**
   * Reads the client side of one connection as an HTTP upgrade followed by WebSocket frames, and
   * keeps the part of each text message that matches `capturePattern`. The development backend
   * does not compress WebSocket messages; client frames are masked and unmasked here.
   */
  function sniffer() {
    let buffer = Buffer.alloc(0);
    let state = 'headers';
    return (chunk) => {
      if (!capturePattern || state === 'off') return;
      buffer = Buffer.concat([buffer, chunk]);
      if (state === 'headers') {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) {
          if (buffer.length > 65536) state = 'off';
          return;
        }
        const headers = buffer.subarray(0, end).toString('latin1');
        buffer = buffer.subarray(end + 4);
        state = /^upgrade:\s*websocket/imu.test(headers) ? 'frames' : 'off';
        if (state === 'off') return;
      }
      while (buffer.length >= 2) {
        const masked = (buffer[1] & 0x80) !== 0;
        let length = buffer[1] & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (buffer.length < 10) return;
          length = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        const maskAt = offset;
        if (masked) offset += 4;
        if (buffer.length < offset + length) return;
        if ((buffer[0] & 0x0f) === 1) {
          const payload = Buffer.from(buffer.subarray(offset, offset + length));
          if (masked)
            for (let i = 0; i < payload.length; i += 1) payload[i] ^= buffer[maskAt + (i % 4)];
          const match = payload.toString('utf8').match(capturePattern);
          if (match) captured.push({ time: new Date().toISOString(), text: match[0] });
        }
        buffer = buffer.subarray(offset + length);
      }
    };
  }

  function accept(client) {
    if (mode === 'unauthorized') {
      // The request is never forwarded: reply once the first bytes of it have arrived, then close.
      client.on('error', () => {});
      client.once('data', () => {
        client.end(
          'HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}',
        );
      });
      return;
    }
    const upstream = net.connect(targetPort, targetHost);
    const pair = {
      closed: false,
      up: { queue: [], busy: false, to: upstream },
      down: { queue: [], busy: false, to: client },
      destroy() {
        pair.closed = true;
        client.destroy();
        upstream.destroy();
        pairs.delete(pair);
      },
    };
    pairs.add(pair);
    const sniff = sniffer();
    client.on('data', (chunk) => {
      sniff(chunk);
      pair.up.queue.push(chunk);
      pump(pair, 'up');
    });
    upstream.on('data', (chunk) => {
      pair.down.queue.push(chunk);
      pump(pair, 'down');
    });
    // While stalled, a close from either side is held back too: the peer must not learn of it.
    const end = () => {
      if (mode === 'stall') return;
      pair.destroy();
    };
    for (const socket of [client, upstream]) {
      socket.on('error', end);
      socket.on('close', end);
    }
  }

  const listen = () =>
    new Promise((resolve, reject) => {
      server = net.createServer(accept);
      server.once('error', reject);
      server.listen(listenPort, '127.0.0.1', resolve);
    });
  const unlisten = () =>
    new Promise((resolve) => {
      if (!server) return resolve();
      const closing = server;
      server = null;
      closing.close(() => resolve());
    });

  await listen();

  return {
    port: listenPort,
    url: `http://127.0.0.1:${listenPort}`,
    get mode() {
      return mode;
    },
    /** Mode changes with their times, as evidence. */
    history,

    async set(next, options = {}) {
      history.push({ time: new Date().toISOString(), mode: next, ...options });
      const previous = mode;
      mode = next;
      if (next === 'throttle') {
        limits = {
          bytesPerSecond: options.bytesPerSecond ?? 4000,
          latencyMs: options.latencyMs ?? 0,
        };
      }
      if (next === 'refuse') {
        // Reset open connections first: closing the listener waits for them to end.
        const closed = unlisten();
        for (const pair of [...pairs]) pair.destroy();
        await closed;
        return;
      }
      if (!server) await listen();
      if (previous === 'stall' && next !== 'stall') {
        // Connections frozen during the stall are dead to both ends by now; reset them so the
        // client reconnects instead of receiving a burst of stale bytes.
        for (const pair of [...pairs]) pair.destroy();
      }
      for (const pair of pairs) {
        pump(pair, 'up');
        pump(pair, 'down');
      }
    },

    /** Resets every open connection without changing the mode (a dropped long-lived connection). */
    drop() {
      history.push({ time: new Date().toISOString(), mode: 'drop' });
      for (const pair of [...pairs]) pair.destroy();
    },

    connections: () => pairs.size,

    /**
     * Starts keeping, from connections opened from now on, the part of each client WebSocket text
     * message that matches `pattern` (only that part, so transcripts are not kept); `null` stops.
     * Returns the list the matches go into, emptied.
     */
    capture(pattern) {
      capturePattern = pattern;
      captured.length = 0;
      return captured;
    },

    async close() {
      const closed = unlisten();
      for (const pair of [...pairs]) pair.destroy();
      await closed;
    },
  };
}
