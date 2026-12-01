export function signWithRetry(
  signOnce: () => number | null,
  options?: {
    readonly attempts?: number;
    readonly backoffMs?: number;
    readonly sleep?: (ms: number) => Promise<unknown>;
  },
): Promise<void>;
