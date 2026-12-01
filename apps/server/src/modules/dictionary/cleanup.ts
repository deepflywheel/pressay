import type { FastifyInstance } from 'fastify';

import { dictionaryRepository } from '../../data-access/dictionary.repository.js';
import { logServerEvent } from '../../platform/logger.js';

/** Background recycling is independent of HTTP requests; Node's timers share the same lifecycle with existing server-side maintenance tasks. */
export function registerDictionaryCleanup(app: FastifyInstance): void {
  let running: Promise<void> | undefined;
  const run = (): void => {
    if (running) return;
    running = dictionaryRepository
      .pruneExpired()
      .catch((error: unknown) => {
        logServerEvent('error', { eventName: 'dictionary.cleanup.failed', error });
      })
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(run, 24 * 60 * 60 * 1_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await running;
  });
  run();
}
