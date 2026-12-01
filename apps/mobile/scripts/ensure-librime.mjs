import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const builder = fileURLToPath(new URL('./build-librime.mjs', import.meta.url));

/**
 * The static library of librime linked via keyboard does not go into Git; it is produced idempotently by build-librime.mjs.
 * Call the native build script and start with this function: If the output is complete, proceed immediately; if missing, build it locally. If the build fails, it fails.
 */
export function ensureLibrime(platform) {
  execFileSync(process.execPath, [builder, platform], { stdio: 'inherit' });
}
