import type { LlmCallDiagnostics } from '../contract.js';

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** Only non-text metadata defined by the SDK is included; both exceptional and successful responses share a whitelist. */
export function bedrockDiagnostics(value: unknown, startedAt: number): LlmCallDiagnostics {
  const source = object(value);
  const metadata = object(source.$metadata);
  const latency = object(source.metrics).latencyMs;
  const attempts = metadata.attempts;
  const delay = metadata.totalRetryDelay;
  const requestId = metadata.requestId;
  const finite = (number: unknown): number is number =>
    typeof number === 'number' && Number.isFinite(number) && number >= 0;
  return {
    durationMs: performance.now() - startedAt,
    ...(finite(latency) ? { providerLatencyMs: latency } : {}),
    ...(finite(attempts) && Number.isInteger(attempts) && attempts > 0
      ? { sdkAttempts: attempts }
      : {}),
    ...(finite(delay) ? { sdkRetryDelayMs: delay } : {}),
    ...(typeof requestId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/u.test(requestId)
      ? { requestId }
      : {}),
  };
}
