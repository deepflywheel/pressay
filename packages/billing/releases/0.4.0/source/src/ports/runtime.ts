export interface BillingIntervalHandle {
  stop(): void;
}

export interface BillingRuntimePort {
  now(): Date;
  randomUuid(): string;
  startInterval(operation: () => void, intervalMs: number): BillingIntervalHandle;
}
