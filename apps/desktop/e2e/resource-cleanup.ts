import { rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * Holds all sockets for testing the HTTP Server from the moment the connection is established.
 *
 * `server.close()` The connection that has been upgraded to WebSocket will not be closed, and may continue to wait for keep-alive.
 * The fixture must explicitly destroy these connections by ownership, and cannot be reclaimed through Playwright's test timeout.
 */
export function trackServerConnections(server: Server): () => void {
  const sockets = new Set<Socket>();
  const onConnection = (socket: Socket): void => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };
  server.on('connection', onConnection);

  return () => {
    server.off('connection', onConnection);
    for (const socket of sockets) socket.destroy();
    sockets.clear();
  };
}

/**
 * E2E resources can only exist after successful creation; the teardown must also be idempotent in case of startup failure.
 * Can't throw another `close of undefined` to cover up the real Electron/HTTP startup errors.
 */
type CleanupApplication = {
  close(): Promise<void>;
  process?(): {
    readonly exitCode: number | null;
    readonly signalCode?: NodeJS.Signals | null;
    kill(signal?: NodeJS.Signals): boolean;
  };
};

export async function cleanupE2eResources(resources: {
  readonly app?: CleanupApplication;
  readonly apps?: readonly (CleanupApplication | undefined)[];
  /** Only for fault injection testing, shorten wait time; normal paths leave a complete exit window for Electron. */
  readonly appCloseTimeoutMs?: number;
  readonly userDataDirectory?: string;
  readonly userDataDirectories?: readonly string[];
  readonly servers?: readonly (Server | undefined)[];
  readonly closeServerConnections?: readonly ((() => void | Promise<void>) | undefined)[];
  /** For fault injection testing only; the normal path uses fs.rmSync. */
  readonly removeUserDataDirectory?: (directory: string) => void;
}): Promise<void> {
  for (const app of [resources.app, ...(resources.apps ?? [])]) {
    await closeApplication(app, resources.appCloseTimeoutMs ?? 10_000);
  }
  for (const closeConnections of resources.closeServerConnections ?? []) {
    if (closeConnections) await ignoreCleanupFailure(closeConnections);
  }
  for (const server of resources.servers ?? []) {
    if (!server) continue;
    await ignoreCleanupFailure(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    );
  }
  for (const userDataDirectory of [
    resources.userDataDirectory,
    ...(resources.userDataDirectories ?? []),
  ]) {
    if (!userDataDirectory) continue;
    await ignoreCleanupFailure(() =>
      resources.removeUserDataDirectory
        ? resources.removeUserDataDirectory(userDataDirectory)
        : rmSync(userDataDirectory, { recursive: true, force: true }),
    );
  }
}

/**
 * Electron occasionally gets stuck in the native exit process after all assertions are completed; unbounded waiting can mask the green light.
 * Playwright's afterEach timeout, causing subsequent workers to also carry the remaining processes. Exiting gracefully first.
 * A bounded window that forcibly terminates the child process initiated by this fixture after a timeout.
 */
async function closeApplication(
  app: CleanupApplication | undefined,
  timeoutMs: number,
): Promise<void> {
  if (!app) return;
  let timer: NodeJS.Timeout | undefined;
  const waiting = new AbortController();
  const child = app.process?.();
  const closed = await Promise.race([
    Promise.resolve()
      .then(() => app.close())
      .then(async () => {
        while (child?.exitCode === null && !child.signalCode) {
          await delay(20, undefined, { signal: waiting.signal });
        }
        return true;
      })
      .catch(() => false),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  waiting.abort();
  if (!closed) {
    await ignoreCleanupFailure(() => {
      const child = app.process?.();
      if (child?.exitCode === null) child.kill('SIGKILL');
    });
  }
}

/** Even if a synchronous throw error is caught in a Promise; otherwise, the call expression will explode before `.catch()` is established. */
async function ignoreCleanupFailure(action: () => void | Promise<void> | undefined): Promise<void> {
  await Promise.resolve()
    .then(action)
    .catch(() => undefined);
}
