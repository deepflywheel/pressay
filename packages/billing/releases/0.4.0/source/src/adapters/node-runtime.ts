import { randomUUID } from 'node:crypto';

import type { BillingRuntimePort } from '../ports/runtime.js';

export const nodeBillingRuntime: BillingRuntimePort = Object.freeze({
  now: () => new Date(),
  randomUuid: () => randomUUID(),
  startInterval(operation: () => void, intervalMs: number) {
    const timer = setInterval(operation, intervalMs);
    timer.unref();
    return { stop: () => clearInterval(timer) };
  },
});
