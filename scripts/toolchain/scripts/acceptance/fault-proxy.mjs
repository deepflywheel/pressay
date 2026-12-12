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
    client.on('data', (chunk) => {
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

    async close() {
      const closed = unlisten();
      for (const pair of [...pairs]) pair.destroy();
      await closed;
    },
  };
}
