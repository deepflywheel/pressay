import fs from 'node:fs';
import path from 'node:path';

import { isDfDevTestAccountEnabled } from '@deepflywheel/dev-account';

import { getServerEnv } from '../config/env.js';

import { getCurrentServerTrace, resolveServerDevlogDir } from './logger.js';

/**
 * Development machine local capture: The second channel beyond the canonical Devlog.
 *
 * Authorization condition is "data subject is the operator himself/herself + exit surface is zero": Only for `PRESSAY_CAPTURE=1`
 * Enabled when `pnpm dev` series scripts are explicitly set; this variable cannot be accessed by CI, staging, and production.
 * The record is not a DiagnosticsRecord. A strict decoder will reject the entire record, so it needs to be checked at the type level.
 * Unable to access bridge, ingest, CLI, or fixture across machine paths; the directory is located in the `artifacts/captures/` of this product.
 * Below, it has been overwritten by .gitignore. The full text is allowed, but credentials and the original audio are still prohibited.
 */
const CAPTURE_FILE_NAME = 'dictation.ndjson';

/**
 * Hard rejection: The env variable is just a switch; the running mode is what grants authorization. The criterion is `packages/dev-account/`.
 * Homomorphic fail-closed——All production, staging, signal deficiencies, or conflicts are rejected.
 * Environment parsing failed (production configuration missing will cause a fail-fast error). It is also considered as not on the development machine.
 */
function isDevelopmentOnlyRuntime(): boolean {
  try {
    const env = getServerEnv();
    if (env.isProduction) return false;
    return isDfDevTestAccountEnabled({
      runMode: env.RUN_MODE,
      nodeEnv: env.NODE_ENV,
      environment: env.DF_ENVIRONMENT,
    });
  } catch {
    return false;
  }
}

export function isDictationCaptureEnabled(): boolean {
  return process.env.PRESSAY_CAPTURE === '1' && isDevelopmentOnlyRuntime();
}

/** Default to the same-level directory of devlogs, never to DEV_LOG_DIR to avoid contaminating the canonical reader. */
export function resolveDictationCaptureDir(): string {
  const explicit = process.env.PRESSAY_CAPTURE_DIR;
  if (explicit) return path.resolve(explicit);
  return path.join(path.dirname(resolveServerDevlogDir()), 'captures');
}

/** Best effort: Each line automatically appends a time and the current W3C trace. Failure will not affect the oral narration of the main process. */
export function captureDictationExchange(record: Record<string, unknown>): void {
  if (!isDictationCaptureEnabled()) return;
  try {
    const dir = resolveDictationCaptureDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const trace = getCurrentServerTrace();
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      ...(trace ? { trace_id: trace.traceId, span_id: trace.spanId } : {}),
      ...record,
    });
    fs.appendFileSync(path.join(dir, CAPTURE_FILE_NAME), `${line}\n`, {
      mode: 0o600,
    });
  } catch {
    // The capture channel only serves for diagnostics; any failures are silently discarded.
  }
}
