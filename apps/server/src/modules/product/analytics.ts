import type { FastifyInstance } from 'fastify';
import { productAnalyticsRepository } from '../../data-access/product-analytics.repository.js';
import { logServerEvent } from '../../platform/logger.js';

export function registerProductAnalytics(app: FastifyInstance): void {
  let running: Promise<void> | undefined;
  const run = (): void => {
    if (running) return;
    running = productAnalyticsRepository
      .maintain()
      .catch((error: unknown) => {
        logServerEvent('error', { eventName: 'product.analytics.failed', error });
      })
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(run, 60 * 60 * 1_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await running;
  });
  run();
}
